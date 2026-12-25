import type { LlmCategory, ReviewExecutionPlan, ReviewPlan } from '@caotang/coherence';
import type { ContextOverrides, StepCost } from '@caotang/harness';
import type { ThinkingLevel } from '@caotang/gateway';

export interface QueuedReviewRoute {
  readonly profileId: string;
  readonly model: string;
  /**
   * The level the role saved: passed to the gateway with the call and used for its cost. A level the model does not list is settled
   * by the gateway against that model's row: a model with no fallback effort keeps the default cap and costs no thinking for a saved
   * Off, while a model with a fallback effort (MiniMax's Medium) still sends it and is priced for it.
   */
  readonly thinking?: ThinkingLevel;
  /** The level the approval shows: the saved one when the model lists it, else the row's unasked default. Display only. */
  readonly shownThinking?: ThinkingLevel;
  readonly label: string;
}

export interface QueuedReviewCallBound {
  readonly extractCalls: number;
  readonly verifyCallsAtMost: number;
}

export interface QueuedReviewPreview {
  readonly id: string;
  readonly plan: ReviewPlan;
  readonly route: QueuedReviewRoute;
  readonly callBound: QueuedReviewCallBound;
  readonly cost: StepCost | undefined;
  readonly costUnknownReason: string | null;
  readonly scopeTitles: readonly string[];
  readonly exclusions: readonly string[];
}

export type QueuedReviewPrepared =
  | { readonly ok: true; readonly preview: QueuedReviewPreview }
  | { readonly ok: false; readonly reason: string };

export interface QueuedReviewApproval {
  readonly plan: ReviewExecutionPlan;
  readonly route: QueuedReviewRoute;
  readonly callBound: QueuedReviewCallBound;
  readonly scopeDocIds: readonly string[];
  readonly categories: readonly LlmCategory[];
  readonly maxFindings: number;
  readonly fingerprint: string;
  readonly contextOverrides?: ContextOverrides;
}

export const reviewCallCap = (bound: QueuedReviewCallBound): number => bound.extractCalls + bound.verifyCallsAtMost;

export function freezeDeep<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) freezeDeep((value as Record<string, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}
