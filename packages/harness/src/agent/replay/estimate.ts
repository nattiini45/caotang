/**
 * What a replay would cost before it runs — agent-harness §8.1: the recording's own provider-reported input tokens
 * for the calls that would run, the target's output cap per call (thinking included) and its price.
 *
 * The caller confirms this before a replay spends anything; `replay/engine.ts` runs under the same `maxModelCalls`
 * bound the estimate multiplies by. `replay.ts` re-exports these names.
 */

import type { ModelLimits, ThinkingLevel } from '@caotang/gateway';

import { DEFAULT_MAX_MODEL_CALLS } from '../events.js';
import { callAt, recordedCalls } from './recording.js';
import { ReplayRefusal, type RecordedCall, type ReplayMode, type ReplaySource, type ReplayTarget } from './types.js';

export interface ReplayEstimateRequest {
  readonly mode: ReplayMode;
  readonly source: ReplaySource;
  readonly turnId: string;
  readonly callIndex?: number;
  readonly target?: ReplayTarget;
  /** The most model calls the replayed turn may make. Absent, the recording's own count bounds the estimate. */
  readonly maxModelCalls?: number;
}

/** What a replay would cost before it is run: the recording's own input tokens, the target's output cap, and its price. */
export interface ReplayEstimate {
  readonly promptTokens: number;
  readonly maxCompletionTokens: number;
  readonly modelCalls: number;
  /** Absent when the target's model has no price row. */
  readonly costUsd?: number;
}

/**
 * The estimate a writer confirms before a replay spends anything (§8.1). Prompt tokens are the recording's own provider-reported
 * input tokens for the calls that would run, which is what the same request costs again; the output bound is the target's cap per
 * call, thinking included, as the review's estimate is.
 */
export function estimateReplay(
  input: ReplayEstimateRequest,
  limits: (profileId?: string, model?: string, thinking?: ThinkingLevel) => ModelLimits,
): ReplayEstimate {
  const calls = callsToRun(input);
  const target = input.target;
  // A cassette answers from the recording and sends nothing, so it is priced at nothing rather than against whichever profile
  // happens to be active: the dialog's own promise is that this mode costs no key and no money.
  if (input.mode === 'cassette') {
    return { promptTokens: 0, maxCompletionTokens: 0, modelCalls: 0 };
  }
  const model = limits(target?.profileId, target?.model, target?.thinking);
  if (target === undefined) {
    throw new ReplayRefusal('no-target', 'Choose the profile to replay on first: a replay is sent to a saved profile of the writer’s.');
  }
  const promptTokens = calls.reduce((sum, call) => sum + (call.response?.['gen_ai.usage.input_tokens'] ?? 0), 0);
  const cap = model.maxOutputTokens + (model.thinkingTokens ?? 0);
  // A turn's worst case is its own allowance, not the recording's call count: a model that plans more steps spends more, and the
  // number a writer confirms is a maximum, so it is the session's bound.
  const allowance = input.maxModelCalls ?? DEFAULT_MAX_MODEL_CALLS;
  const calls2 = input.mode === 'call' ? calls.length : allowance;
  const maxCompletionTokens = cap * calls2;
  const price = model.pricePer1k;
  return {
    promptTokens,
    maxCompletionTokens,
    modelCalls: calls2,
    ...(price === undefined
      ? {}
      : { costUsd: (promptTokens / 1000) * price.prompt + (maxCompletionTokens / 1000) * price.completion }),
  };
}

function callsToRun(input: ReplayEstimateRequest): readonly RecordedCall[] {
  const calls = recordedCalls(input.source, input.turnId);
  if (input.mode !== 'call') return calls;
  const call = callAt(calls, input.callIndex);
  return [call];
}
