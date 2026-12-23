/**
 * The gateway's side of the trace — agent-harness §5.2, provider-gateway §3.1: the observer `traceGateway` turns a
 * call's `GatewayTraceEvent`s into `model.request`, `model.queued` and `model.response` records, keyed by the
 * gateway's `callId` so a request and its reply meet. A request is written when the call is made, so a call still in
 * flight is already in the trace; a fallback switch is recorded under the call it moved.
 *
 * It writes through a `TraceSink`; the gateway guards the observer call, so a sink that throws cannot reach the
 * gateway. `trace/store.ts` implements the sink; `trace.ts` re-exports `traceGateway`.
 */

import type { GatewayTraceEvent } from '@caotang/gateway';

import { rawBytes } from './cap.js';
import type { TraceSink, TraceTry } from './records.js';

/**
 * The observer to give `createGateway({ observe })`: it turns a call's events into `model.request` and `model.response` records.
 * The request is written when it is made, so a call still in flight is already in the trace; its response carries the attempts, the
 * time to first token and the usage. Cut off from the store by a `try`: a sink that throws cannot reach the gateway.
 */
export function traceGateway(sink: TraceSink): (event: GatewayTraceEvent) => void {
  interface Open {
    readonly turnId?: string;
    readonly callIndex?: number;
    readonly agentPath?: string;
    firstTokenAt?: number;
    readonly tries: TraceTry[];
    fallbacks?: { from: { profileId: string; model: string }; to: { profileId: string; model: string }; reason: string; at: number }[];
  }
  const open = new Map<number, Open>();
  return (event) => {
    if (event.type === 'request') {
      const { req } = event;
      const call: Open = {
        ...(req.turnId === undefined ? {} : { turnId: req.turnId }),
        ...(req.callIndex === undefined ? {} : { callIndex: req.callIndex }),
        ...(req.agentPath === undefined ? {} : { agentPath: req.agentPath }),
        tries: [],
      };
      open.set(event.id, call);
      sink.write({
        kind: 'model.request',
        at: event.at,
        callId: event.id,
        ...(call.turnId === undefined ? {} : { turnId: call.turnId }),
        ...(call.callIndex === undefined ? {} : { callIndex: call.callIndex }),
        ...(call.agentPath === undefined ? {} : { agentPath: call.agentPath }),
        profileId: event.profileId,
        ...(event.preset === undefined ? {} : { preset: event.preset }),
        'gen_ai.request.model': event.model,
        ...(req.role === undefined ? {} : { role: req.role }),
        ...(req.thinking === undefined ? {} : { thinking: req.thinking }),
        messages: req.messages,
        ...(req.tools === undefined || req.tools.length === 0 ? {} : { tools: req.tools.map((tool) => ({ name: tool.name })) }),
        ...(req.responseFormat === undefined ? {} : { responseFormat: req.responseFormat === 'text' ? ('text' as const) : ('json' as const) }),
        ...(req.responseFormat === undefined || req.responseFormat === 'text' ? {} : { responseFormatHint: req.responseFormat.jsonSchemaHint }),
      });
      return;
    }
    if (event.type === 'queued') {
      sink.write({
        kind: 'model.queued',
        at: event.at,
        callId: event.id,
        ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
        ...(event.callIndex === undefined ? {} : { callIndex: event.callIndex }),
        ...(event.agentPath === undefined ? {} : { agentPath: event.agentPath }),
        profileId: event.profileId,
        'gen_ai.request.model': event.model,
        ...(event.role === undefined ? {} : { role: event.role }),
        outcome: event.outcome,
        waitedMs: event.waitedMs,
      });
      return;
    }
    const call = open.get(event.id);
    if (call === undefined) return;
    if (event.type === 'first-token') {
      call.firstTokenAt = event.at;
    } else if (event.type === 'fallback') {
      // A switch is recorded under the call it moved, so the export says which provider answered after which fault.
      call.fallbacks = [...(call.fallbacks ?? []), { from: event.from, to: event.to, reason: event.reason, at: event.at }];
    } else if (event.type === 'attempt') {
      call.tries.push({ attempt: event.attempt, outcome: event.outcome, ...(event.status === undefined ? {} : { status: event.status }), ...(event.errorKind === undefined ? {} : { errorKind: event.errorKind }), at: event.at });
    } else {
      open.delete(event.id);
      sink.write({
        kind: 'model.response',
        at: event.at,
        callId: event.id,
        ...(call.turnId === undefined ? {} : { turnId: call.turnId }),
        ...(call.callIndex === undefined ? {} : { callIndex: call.callIndex }),
        ...(call.agentPath === undefined ? {} : { agentPath: call.agentPath }),
        ...(call.firstTokenAt === undefined ? {} : { firstTokenAt: call.firstTokenAt }),
        finishedAt: event.at,
        attempts: event.attempts,
        tries: call.tries,
        ...(call.fallbacks === undefined ? {} : { fallbacks: call.fallbacks }),
        'gen_ai.response.finish_reasons': [event.finishReason],
        content: event.content,
        ...(event.reasoningText === '' ? {} : { reasoningText: event.reasoningText }),
        ...(event.reasoning === undefined || event.reasoning.length === 0 ? {} : { reasoningBlocks: event.reasoning.map((block) => ({ bytes: block.raw === undefined ? 0 : rawBytes(block.raw) })) }),
        ...(event.toolCalls === undefined || event.toolCalls.length === 0 ? {} : { toolCalls: event.toolCalls.map((tool) => ({ id: tool.id, name: tool.name, argumentsJson: tool.argumentsJson })) }),
        'gen_ai.usage.input_tokens': event.usage.promptTokens,
        'gen_ai.usage.output_tokens': event.usage.completionTokens,
        usageSource: event.usageSource,
        ...(event.error === undefined ? {} : { error: event.error }),
      });
    }
  };
}
