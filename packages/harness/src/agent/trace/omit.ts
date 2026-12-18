/**
 * Leaving the text out of a trace export — agent-harness §5.2, "Leave out manuscript text": `omitText` replaces every
 * text the writer or the model wrote with `{omitted:{chars}}` while structure, timing, tool names, risk, outcome, token
 * counts and finish reasons stay.
 *
 * `trace/kinds.ts` calls `omitMessage`, `omitReport` and the stub helpers from its per-kind `omit` rows;
 * `trace/store.ts` applies `omitRecord` to an export only, never to what it keeps, so the store itself stays whole.
 * `trace.ts` re-exports `omitMessage` for the tests.
 */

import type { TurnReport } from '../events.js';
import type { Omitted, Text, TraceMessage, TraceToolCall } from './records.js';

export const omit = (text: string): Omitted => ({ omitted: { chars: text.length } });
export const omitAny = (value: unknown): Omitted => omit(typeof value === 'string' ? value : (JSON.stringify(value) ?? ''));
export const omitText = (text: Text): Text => (typeof text === 'string' ? omit(text) : text);

export function omitParams(params: Readonly<Record<string, unknown>>): Record<string, Omitted> {
  return Object.fromEntries(Object.entries(params).map(([key, value]) => [key, omitAny(value)]));
}

export function omitCalls(calls: readonly TraceToolCall[]): TraceToolCall[] {
  return calls.map((call) => ({ id: call.id, name: call.name, argumentsJson: omitText(call.argumentsJson) }));
}

/** A message with its texts left out. Exported for the tests. */
export function omitMessage(message: TraceMessage): TraceMessage {
  return {
    role: message.role,
    content: omitText(message.content),
    ...(message.toolCalls === undefined ? {} : { toolCalls: omitCalls(message.toolCalls) }),
    ...(message.toolCallId === undefined ? {} : { toolCallId: message.toolCallId }),
    ...(message.isError === undefined ? {} : { isError: message.isError }),
    ...(message.reasoning === undefined ? {} : { reasoning: message.reasoning.map((block) => ({ text: omitText(block.text), ...(block.bytes === undefined ? {} : { bytes: block.bytes }) })) }),
  };
}

/**
 * The report with only its structure: statuses, tool names, outcomes, counts and the numbers of the meter. A report's texts
 * (reply, summary, step results, questions, notes) and every tool parameter value are stubs.
 */
export function omitReport(report: TurnReport): Record<string, unknown> {
  return {
    turnId: report.turnId,
    status: report.status,
    summary: omit(report.summary),
    ...(report.text === undefined ? {} : { text: omit(report.text) }),
    steps: report.steps.map((step) => ({ index: step.index, tool: step.tool, status: step.status })),
    cards: report.cards,
    trace: report.trace.map((row) => ({
      tool: row.tool,
      callId: row.callId,
      outcome: row.outcome,
      ...(row.code === undefined ? {} : { code: row.code }),
      ...(row.agentPath === undefined ? {} : { agentPath: row.agentPath }),
      params: omitParams(row.params),
    })),
    ...(report.undoGroupId === undefined ? {} : { undoGroupId: report.undoGroupId }),
    ...(report.askBack === undefined ? {} : { askBack: omitAny(report.askBack) }),
    tokens: report.tokens,
    dropped: report.dropped.map(omit),
    modelCalls: report.modelCalls,
    ...(report.stop === undefined ? {} : { stop: report.stop }),
    ...(report.budgetStop === undefined ? {} : { budgetStop: report.budgetStop }),
    ...(report.spend === undefined ? {} : { spend: report.spend }),
    ...(report.steering === undefined ? {} : { steering: report.steering.map((note) => ({ noteId: note.noteId, text: omit(note.text), ...(note.deliveredAtCall === undefined ? {} : { deliveredAtCall: note.deliveredAtCall }) })) }),
    mode: report.mode,
    budgetUse: report.budgetUse,
    ...(report.heldSteps === undefined ? {} : { heldSteps: report.heldSteps.length }),
    ...(report.hooks === undefined
      ? {}
      : { hooks: report.hooks.map((run) => ({ hookId: run.hookId, event: run.event, tool: run.tool, action: run.decision.action, ms: run.ms })) }),
    ...(report.command === undefined ? {} : { command: report.command }),
  };
}
