/**
 * The trace's record kinds, one row each — agent-harness §5.2: the fields a stored row of that kind must carry (what
 * `trace.schema.json` lists as `required` and `trace/parse.ts` refuses a missing one of) and what an `omitText` export
 * does to its texts.
 *
 * A new record kind adds one row under its `kind`; `REQUIRED_FIELDS`, `omitRecord` and the reader all read this table,
 * so the schema check and the text-free export cannot disagree about a kind. `trace.ts` re-exports both names, and the
 * tests hold `REQUIRED_FIELDS` to `trace.schema.json`.
 */

import type { TurnReport } from '../events.js';
import { omitAny, omitCalls, omitMessage, omitParams, omitReport, omitText } from './omit.js';
import type { TraceKind, TraceRecord } from './records.js';

/** The type a required field is held to. `text` is a string or an `omitted` stub. */
export type FieldType = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'text' | 'any';

type OmitRule<K extends TraceKind> = (record: Extract<TraceRecord, { kind: K }>) => TraceRecord;

interface KindSpec<K extends TraceKind> {
  readonly required: Readonly<Record<string, FieldType>>;
  readonly omit: OmitRule<K>;
}

type TraceKindTable = { readonly [K in TraceKind]: KindSpec<K> };

const unchanged = (record: TraceRecord): TraceRecord => record;

const TRACE_KINDS: TraceKindTable = {
  header: {
    required: { format: 'string', app: 'string', project: 'object' },
    omit: (record) => ({ ...record, project: { name: omitText(record.project.name) } }),
  },
  'turn.start': {
    required: { turnId: 'string', intent: 'text' },
    omit: (record) => ({ ...record, intent: omitText(record.intent) }),
  },
  machine: {
    required: { turnId: 'string', machine: 'string', from: 'string', event: 'string', to: 'string' },
    omit: unchanged,
  },
  message: {
    required: { id: 'string', message: 'object' },
    omit: (record) => ({ ...record, message: omitMessage(record.message) }),
  },
  'model.request': {
    required: { callId: 'number', profileId: 'string', 'gen_ai.request.model': 'string', messages: 'array' },
    omit: unchanged,
  },
  'model.response': {
    required: {
      callId: 'number',
      finishedAt: 'number',
      attempts: 'number',
      tries: 'array',
      'gen_ai.response.finish_reasons': 'array',
      content: 'text',
      'gen_ai.usage.input_tokens': 'number',
      'gen_ai.usage.output_tokens': 'number',
      usageSource: 'string',
    },
    omit: (record) => ({
      ...record,
      content: omitText(record.content),
      ...(record.reasoningText === undefined ? {} : { reasoningText: omitText(record.reasoningText) }),
      ...(record.toolCalls === undefined ? {} : { toolCalls: omitCalls(record.toolCalls) }),
      // The message quotes the start of the provider's body, which can be the reply text or an echo of the prompt.
      ...(record.error === undefined ? {} : { error: { ...record.error, message: omitText(record.error.message) } }),
    }),
  },
  'model.queued': {
    required: { callId: 'number', profileId: 'string', 'gen_ai.request.model': 'string', outcome: 'string', waitedMs: 'number' },
    omit: unchanged,
  },
  context: {
    required: { turnId: 'string', callIndex: 'number', layers: 'array', dropped: 'array' },
    omit: (record) => ({ ...record, dropped: record.dropped.map(omitText) }),
  },
  'tool.call': {
    required: { turnId: 'string', callId: 'string', tool: 'string', risk: 'string', params: 'object' },
    omit: (record) => ({ ...record, params: omitParams(record.params) }),
  },
  'tool.result': {
    required: { turnId: 'string', callId: 'string', outcome: 'string', finishedAt: 'number' },
    omit: (record) => {
      const { body, ...rest } = record;
      return body === undefined ? record : { ...rest, body: omitAny(body) };
    },
  },
  'tool.progress': {
    required: { turnId: 'string', callId: 'string', progress: 'number' },
    omit: (record) => (record.message === undefined ? record : { ...record, message: omitText(record.message) }),
  },
  card: {
    required: { turnId: 'string', card: 'object' },
    omit: unchanged,
  },
  'rule.approved': {
    required: { turnId: 'string', callId: 'string', tool: 'string', rule: 'object' },
    omit: (record) => ({ ...record, rule: { ...record.rule, ...(record.rule.note === undefined ? {} : { note: omitText(record.rule.note) }) } }),
  },
  ladder: {
    required: { turnId: 'string', callId: 'string', attempt: 'number', reason: 'text' },
    omit: (record) => ({ ...record, reason: omitText(record.reason) }),
  },
  hook: {
    required: { turnId: 'string', hookId: 'string', name: 'text', event: 'string', tool: 'string', action: 'string', text: 'text', ms: 'number' },
    omit: (record) => ({ ...record, name: omitText(record.name), text: omitText(record.text), ...(record.failed === undefined ? {} : { failed: omitText(record.failed) }) }),
  },
  'turn.end': {
    required: { turnId: 'string', report: 'object' },
    omit: (record) => ({ ...record, report: omitReport(record.report as TurnReport) }),
  },
};

/** The fields each kind must carry, and their types: what `trace.schema.json` lists as `required`. `text` is a string or an `omitted` stub. */
export const REQUIRED_FIELDS: Readonly<Record<TraceKind, Readonly<Record<string, FieldType>>>> = Object.fromEntries(
  (Object.keys(TRACE_KINDS) as TraceKind[]).map((kind) => [kind, TRACE_KINDS[kind].required]),
) as Readonly<Record<TraceKind, Readonly<Record<string, FieldType>>>>;

/** A record with its texts left out (see the module header for what stays). Exported for the tests. */
export function omitRecord(record: TraceRecord): TraceRecord {
  const spec = TRACE_KINDS[record.kind] as { readonly omit: (record: TraceRecord) => TraceRecord };
  return spec.omit(record);
}
