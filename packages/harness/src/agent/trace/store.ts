/**
 * The trace store — agent-harness §5.2: the in-tab, memory-only `caotang.trace/1` store. It interns each message once
 * by its exact canonical form under an ordinal id (`m1`, `m2`…), redacts every string it keeps, stamps `v`, `seq`
 * and `sessionId`, cuts each record to its byte cap, and holds the newest turns under `TRACE_LIMITS`, dropping whole
 * turns oldest first while never dropping the turn most recently started.
 *
 * `trace/gateway.ts` and the agent loop write into it through `TraceSink`; `trace/kinds.ts` leaves the text out of an
 * export; `toJsonl` writes a message ahead of the first request that lists it, so a one-turn export is complete.
 * `trace.ts` re-exports `createTraceStore` as the module's public name.
 */

import { redactDeep, textOf, type ChatMessage } from '@caotang/gateway';

import { canonicalJson } from '../../util.js';
import { ENVELOPE_CHARS, fit, rawBytes, utf8, TRACE_LIMITS, type TraceLimits } from './cap.js';
import { omitRecord } from './kinds.js';
import {
  TRACE_FORMAT,
  TRACE_REVIEWS,
  TRACE_VERSION,
  type MessageRecord,
  type TraceExportOptions,
  type TraceInput,
  type TraceMessage,
  type TraceRecord,
  type TraceStore,
  type TraceStoreOptions,
} from './records.js';

interface Bucket {
  readonly turnId: string;
  intent: string;
  readonly records: TraceRecord[];
  readonly messageIds: Set<string>;
  bytes: number;
  startedAt: number;
  lastSeq: number;
}

interface Stored {
  readonly record: MessageRecord;
  /** The canonical form it is found by. */
  readonly form: string;
  readonly bytes: number;
  /** The characters cut from the content alone, not from tool-call arguments or reasoning. */
  readonly contentCut: number;
  refs: number;
}

const GROUP_RECORDS = (record: { readonly turnId?: string }): string => record.turnId ?? TRACE_REVIEWS;

function messageOf(message: ChatMessage): TraceMessage {
  return {
    role: message.role,
    // Merge: a part array (the PR's image parts) is traced as its text, each image as its placeholder; the bytes never enter a trace.
    content: textOf(message.content),
    ...(message.toolCalls === undefined || message.toolCalls.length === 0
      ? {}
      : { toolCalls: message.toolCalls.map((call) => ({ id: call.id, name: call.name, argumentsJson: call.argumentsJson })) }),
    ...(message.toolCallId === undefined ? {} : { toolCallId: message.toolCallId }),
    ...(message.isError === undefined ? {} : { isError: message.isError }),
    ...(message.reasoning === undefined || message.reasoning.length === 0
      ? {}
      : { reasoning: message.reasoning.map((block) => ({ text: block.text, ...(block.raw === undefined ? {} : { bytes: rawBytes(block.raw) }) })) }),
  };
}

export function createTraceStore(options: TraceStoreOptions): TraceStore {
  const limits: TraceLimits = {
    maxTurns: options.maxTurns ?? TRACE_LIMITS.maxTurns,
    maxBytes: options.maxBytes ?? TRACE_LIMITS.maxBytes,
    recordCap: options.recordCap ?? TRACE_LIMITS.recordCap,
  };
  const buckets = new Map<string, Bucket>();
  const messages = new Map<string, Stored>();
  const idsByForm = new Map<string, string>();
  const listeners = new Set<() => void>();
  let seq = 0;
  let total = 0;
  let nextMessage = 1;
  /** The turn most recently started: the one eviction never drops, so the latest turn is always viewable. */
  let current: string | undefined;

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const bucketOf = (turnId: string, at: number): Bucket => {
    let bucket = buckets.get(turnId);
    if (bucket === undefined) {
      bucket = { turnId, intent: '', records: [], messageIds: new Set(), bytes: 0, startedAt: at, lastSeq: 0 };
      buckets.set(turnId, bucket);
    }
    return bucket;
  };

  const drop = (bucket: Bucket): void => {
    buckets.delete(bucket.turnId);
    total -= bucket.bytes;
    for (const id of bucket.messageIds) {
      const stored = messages.get(id);
      if (stored === undefined) continue;
      stored.refs -= 1;
      if (stored.refs <= 0) {
        messages.delete(id);
        idsByForm.delete(stored.form);
        total -= stored.bytes;
      }
    }
  };

  const evict = (): void => {
    while (buckets.size > limits.maxTurns || total > limits.maxBytes) {
      let oldest: Bucket | undefined;
      for (const bucket of buckets.values()) {
        if (bucket.turnId === current) continue;
        if (oldest === undefined || bucket.lastSeq < oldest.lastSeq) oldest = bucket;
      }
      if (oldest === undefined) return;
      drop(oldest);
    }
  };

  /** Stores a message once and returns its id. */
  const intern = (message: ChatMessage, at: number, bucket: Bucket): string => {
    const clean = redactDeep(messageOf(message));
    const form = canonicalJson(clean);
    let id = idsByForm.get(form);
    if (id === undefined) {
      id = `m${nextMessage}`;
      nextMessage += 1;
      seq += 1;
      const envelope = utf8({ v: TRACE_VERSION, seq, at, sessionId: options.sessionId, kind: 'message', id, message: {}, truncated: { chars: ENVELOPE_CHARS } });
      const contentBefore = typeof clean.content === 'string' ? clean.content.length : 0;
      const cut = fit(clean as unknown as Record<string, unknown>, limits.recordCap - envelope);
      const contentCut = typeof clean.content === 'string' ? contentBefore - clean.content.length : 0;
      const record: MessageRecord = { v: TRACE_VERSION, seq, at, sessionId: options.sessionId, kind: 'message', id, message: clean, ...(cut > 0 ? { truncated: { chars: cut } } : {}) };
      const bytes = utf8(record);
      messages.set(id, { record, form, bytes, contentCut, refs: 0 });
      idsByForm.set(form, id);
      total += bytes;
    }
    if (!bucket.messageIds.has(id)) {
      bucket.messageIds.add(id);
      const stored = messages.get(id);
      if (stored !== undefined) stored.refs += 1;
    }
    return id;
  };

  const write = (input: TraceInput): void => {
    const group = GROUP_RECORDS(input);
    const bucket = bucketOf(group, input.at);
    let draft: Record<string, unknown>;
    if (input.kind === 'model.request') {
      const ids = input.messages.map((message) => intern(message, input.at, bucket));
      draft = redactDeep({ ...input, messages: ids }) as Record<string, unknown>;
    } else {
      draft = redactDeep({ ...input }) as Record<string, unknown>;
    }
    if (input.kind === 'turn.start') {
      current = group;
      bucket.intent = String(draft['intent']);
      bucket.startedAt = input.at;
    }
    const envelope = utf8({ v: TRACE_VERSION, seq: seq + 1, sessionId: options.sessionId, truncated: { chars: ENVELOPE_CHARS } });
    const cut = fit(draft, limits.recordCap - envelope);
    seq += 1;
    const record = { v: TRACE_VERSION, seq, sessionId: options.sessionId, ...draft, ...(cut > 0 ? { truncated: { chars: cut } } : {}) } as unknown as TraceRecord;
    const bytes = utf8(record);
    bucket.records.push(record);
    bucket.bytes += bytes;
    bucket.lastSeq = seq;
    total += bytes;
    evict();
    notify();
  };

  const bucketsInOrder = (): Bucket[] => {
    const all = [...buckets.values()];
    return [...all.filter((bucket) => bucket.turnId !== TRACE_REVIEWS), ...all.filter((bucket) => bucket.turnId === TRACE_REVIEWS)];
  };

  const records = (turnId?: string): readonly TraceRecord[] => {
    const wanted = turnId === undefined ? bucketsInOrder() : [buckets.get(turnId)].filter((bucket): bucket is Bucket => bucket !== undefined);
    return wanted.flatMap((bucket) => bucket.records).sort((a, b) => a.seq - b.seq);
  };

  const toJsonl = (exportOptions: TraceExportOptions = {}): string => {
    const chosen = records(exportOptions.turnId);
    const lines: TraceRecord[] = [];
    const sent = new Set<string>();
    const first = chosen[0];
    lines.push({
      v: TRACE_VERSION,
      seq: 0,
      at: first?.at ?? 0,
      sessionId: options.sessionId,
      kind: 'header',
      format: TRACE_FORMAT,
      app: options.app ?? 'caotang',
      project: { name: options.project?.() ?? '' },
    });
    const referenced = new Map<string, Stored>();
    for (const record of chosen) {
      if (record.kind !== 'model.request') continue;
      for (const id of record.messages) {
        const stored = messages.get(id);
        if (stored !== undefined) referenced.set(id, stored);
      }
    }
    // A message goes out ahead of the first record that follows its own seq, so the file stays in seq order.
    const pending = [...referenced.values()].map((stored) => stored.record).sort((a, b) => a.seq - b.seq);
    for (const record of chosen) {
      while (pending.length > 0 && (pending[0] as MessageRecord).seq < record.seq) {
        const message = pending.shift() as MessageRecord;
        if (!sent.has(message.id)) lines.push(message);
        sent.add(message.id);
      }
      lines.push(record);
    }
    for (const message of pending) if (!sent.has(message.id)) lines.push(message);
    const body = exportOptions.omitText === true ? lines.map(omitRecord) : lines;
    return body.map((record) => `${JSON.stringify(record)}\n`).join('');
  };

  return {
    write,
    turns: () =>
      bucketsInOrder().map((bucket) => ({ turnId: bucket.turnId, intent: bucket.intent, bytes: bucket.bytes, records: bucket.records.length, startedAt: bucket.startedAt })),
    records,
    message: (id) => messages.get(id)?.record.message,
    messageCut: (id) => messages.get(id)?.record.truncated?.chars ?? 0,
    messageContentCut: (id) => messages.get(id)?.contentCut ?? 0,
    toJsonl,
    clear: () => {
      buckets.clear();
      messages.clear();
      idsByForm.clear();
      total = 0;
      current = undefined;
      notify();
    },
    get bytes() {
      return total;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
