/**
 * Reading a recording back — agent-harness §8.1: `indexTrace` makes a `ReplaySource` of a file's records, and
 * `recordedCalls`, `recordedDecisions`, `languagesOf` and `intentOf` read a turn's requests, messages, card decisions
 * and pinned languages out of it. A recorded request is rebuilt as a `ChatRequest` for the target, or refused when its
 * text was left out or it asked for JSON without keeping the schema (`no-schema`).
 *
 * `replay/estimate.ts` and `replay/engine.ts` read through here; `replay.ts` re-exports the public readers.
 */

import type { ChatMessage, ChatRequest } from '@caotang/gateway';

import type { CardRecord, TurnReport } from '../events.js';
import type { ModelResponseRecord, Text, ToolCallRecord, TraceInput, TraceMessage, TraceRecord, TurnStartRecord } from '../trace.js';
import { ReplayRefusal, type RecordedCall, type ReplaySource, type ReplayTarget } from './types.js';

/** An indexed recording: a `TraceStore`, or an imported file's records, read the same way. */
export function indexTrace(records: readonly TraceRecord[]): ReplaySource {
  const messages = new Map<string, TraceMessage>();
  for (const record of records) if (record.kind === 'message') messages.set(record.id, record.message);
  return {
    records: (turnId?: string): readonly TraceRecord[] =>
      turnId === undefined ? records : records.filter((record) => 'turnId' in record && record.turnId === turnId),
    message: (id: string): TraceMessage | undefined => messages.get(id),
  };
}

export function plain(text: Text, what: string): string {
  if (typeof text === 'string') return text;
  throw new ReplayRefusal('text-omitted', `${what} was left out of this recording, so it cannot be replayed; export the trace with its text to replay it.`);
}

function chatMessageOf(message: TraceMessage): ChatMessage {
  return {
    role: message.role,
    content: plain(message.content, `A ${message.role} message's text`),
    ...(message.toolCalls === undefined
      ? {}
      : {
          toolCalls: message.toolCalls.map((call) => ({
            id: call.id,
            name: call.name,
            argumentsJson: plain(call.argumentsJson, `The arguments of ${call.name}`),
          })),
        }),
    ...(message.toolCallId === undefined ? {} : { toolCallId: message.toolCallId }),
    ...(message.isError === undefined ? {} : { isError: message.isError }),
    // A provider's reasoning payload is never kept, only its size, so a replay starts its reasoning fresh (§8.1).
  };
}

/** The model requests one turn made, in the order it made them, each with its messages and its reply. */
export function recordedCalls(source: ReplaySource, turnId: string): RecordedCall[] {
  const records = source.records(turnId);
  const responses = new Map<number, ModelResponseRecord>();
  for (const record of records) if (record.kind === 'model.response') responses.set(record.callId, record);
  const calls: RecordedCall[] = [];
  for (const record of records) {
    if (record.kind !== 'model.request') continue;
    const messages: ChatMessage[] = [];
    let whole = true;
    for (const id of record.messages) {
      const message = source.message(id);
      // A message its turn no longer holds makes the call un-replayable; say so rather than send a shorter prompt.
      if (message === undefined) {
        whole = false;
        break;
      }
      messages.push(chatMessageOf(message));
    }
    if (!whole) continue;
    const response = responses.get(record.callId);
    calls.push({ request: record, messages, ...(response === undefined ? {} : { response }) });
  }
  return calls;
}

/** The decisions the writer made on the recording's cards, in order. */
export function recordedDecisions(source: ReplaySource, turnId: string): CardRecord[] {
  return source
    .records(turnId)
    .filter((record): record is TraceRecord & { kind: 'card' } => record.kind === 'card')
    .map((record) => record.card);
}

/** The recorded call at `callIndex` (the first when absent), or a refusal naming the call the recording does not hold. */
export function callAt(calls: readonly RecordedCall[], callIndex: number | undefined): RecordedCall {
  if (calls.length === 0) throw new ReplayRefusal('no-call', 'This recording holds no model call to replay.');
  const found = callIndex === undefined ? calls[0] : calls.find((call) => call.request.callIndex === callIndex);
  if (found === undefined) throw new ReplayRefusal('no-call', `This recording has no model call ${callIndex ?? 1}.`);
  return found;
}

export function recordedRequest(call: RecordedCall, target: ReplayTarget, turnId: string): ChatRequest {
  return {
    messages: call.messages.map((message) => ({ ...message })),
    profileId: target.profileId,
    ...(target.model === undefined ? {} : { model: target.model }),
    ...(target.thinking === undefined ? {} : { thinking: target.thinking }),
    // The instruction the recording carried, never one made up here: a `json` request keeps the schema it was sent with, and a
    // recording that predates the hint cannot be replayed truthfully, so it says so.
    ...(call.request.responseFormat === undefined
      ? {}
      : call.request.responseFormat === 'text'
        ? { responseFormat: 'text' as const }
        : call.request.responseFormatHint === undefined
          ? (() => {
              throw new ReplayRefusal(
                'no-schema',
                'This recording asked for JSON without keeping the schema it asked for, so a call replay would send a different instruction; replay the whole turn instead, or record again.',
              );
            })()
          : { responseFormat: { jsonSchemaHint: call.request.responseFormatHint as object } }),
    turnId,
  };
}

export function recordedReport(source: ReplaySource, turnId: string): TurnReport | undefined {
  for (const record of source.records(turnId)) {
    if (record.kind === 'turn.end') return record.report as TurnReport;
  }
  return undefined;
}

export function toolCallsOf(records: readonly (TraceRecord | TraceInput)[]): readonly ToolCallRecord[] {
  return records.filter((record): record is ToolCallRecord => record.kind === 'tool.call');
}

export function languagesOf(source: ReplaySource, turnId: string): TurnStartRecord['languages'] {
  for (const record of source.records(turnId)) if (record.kind === 'turn.start') return record.languages;
  return undefined;
}

export function intentOf(source: ReplaySource, turnId: string): string | undefined {
  for (const record of source.records(turnId)) {
    if (record.kind !== 'turn.start') continue;
    return typeof record.intent === 'string' ? record.intent : undefined;
  }
  return undefined;
}
