/**
 * Unattended runs — agent-harness §11. A run the writer starts and leaves alone: every write-confirm
 * card is staged for the morning's review, never approved, and the planner is told the truth about the
 * deferred step so it can go on with what does not depend on it.
 *
 * The pieces here are the harness half: the one decider an unattended run may have, the job and policy
 * types, and the morning report's shape. The queue, the storage and the review surface are the background
 * task queue's (#50); the deadline and the caps are the run limits' (#63); resuming is the durable run
 * log's (#65).
 */

import type { RunLimits, BudgetMeter, BudgetStop } from './budget.js';
import type { Decision, PendingCard, TurnReport } from './events.js';
import type { PlanStep } from '../plan.js';
import type { Goal, GoalRun } from './goal.js';

/** A job an unattended run works through, one at a time. */
export type UnattendedJob =
  | { readonly kind: 'intent'; readonly id: string; readonly intent: string }
  | { readonly kind: 'goal'; readonly id: string; readonly goal: Goal };

export interface UnattendedPolicy {
  /** Required: a deadline, plus maxTokens or maxCostUsd. A run without them is refused before any request. */
  readonly limits: RunLimits & { readonly deadline: number };
  /** Write-auto steps (`meta.set`, `notes.append`) apply without review when the writer ticked it for this run. Default false: they are staged too. */
  readonly applyWriteAuto: boolean;
  /** What the run does when one job fails: go on with the next, or stop the night there. Default continue. */
  readonly onJobFailure: 'continue' | 'stop';
  /** Consecutive provider failures (auth, egress, 5xx/429 after the gateway's own retries) before the run pauses. Default 3. */
  readonly pauseAfterProviderFailures: number;
  /** The profile that pays for the run's calls. Default background. */
  readonly role: 'background' | 'drafting';
  /** "Start at 01:00": the job list waits for this time; the tab must stay open. Absent means start now. */
  readonly startAt?: number;
}

/** What one staged card becomes in the morning's review: its steps and the proposals exactly as the loop built them. */
export interface StagedCardItem {
  readonly turnId: string;
  readonly kind: PendingCard['kind'];
  readonly steps: readonly { readonly step: PlanStep; readonly proposal: unknown }[];
}

/**
 * The only decider an unattended run gets. It never answers 'approve' for a write: a card holding a step
 * whose risk is not a read is staged, so nothing is applied and the planner continues. A read-only card is
 * approved, because a read is what the planner needed to go on. An external write is cancelled outright —
 * its call is the effect and cannot be staged, so it is refused in an unattended job.
 */
export function stagingDecider(): (pending: PendingCard) => Promise<Decision> {
  return async (pending: PendingCard): Promise<Decision> => {
    const steps = pending.card.steps.filter((step) => step.status !== 'done');
    const externalWrite = steps.some((step) => step.tool.startsWith('mcp__') && step.risk !== 'read');
    if (externalWrite) return { action: 'cancel' };
    const write = steps.some((step) => step.risk !== 'read');
    // The card's steps and their proposals reach the review through the session's `staged` event, which the
    // loop emits with them exactly as it built them; the decider itself only answers.
    return write ? { action: 'stage' } : { action: 'approve' };
  };
}

export type UnattendedStop = BudgetStop | { readonly reason: 'deadline' | 'provider' | 'writer' | 'interrupted' };

/** What the morning's Inbox shows for the run: per job, what was staged, what failed and why, the spend against the limits, and the stop. */
export interface MorningReport {
  readonly runId: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly stop?: UnattendedStop;
  readonly jobs: readonly {
    readonly id: string;
    readonly intent: string;
    readonly status: 'done' | 'failed' | 'skipped' | 'paused';
    readonly staged: number;
    /** Writes that applied without review: positive only when the writer ticked applyWriteAuto. */
    readonly applied: number;
    readonly result?: TurnReport | GoalRun;
    readonly reason?: string;
  }[];
  readonly spend: ReturnType<BudgetMeter['spend']>;
}

/** The problem a policy is refused for, in words; undefined when it may start. */
export function unattendedPolicyProblem(policy: UnattendedPolicy): string | undefined {
  if (typeof policy.limits.deadline !== 'number' || !Number.isFinite(policy.limits.deadline)) {
    return 'An unattended run needs a deadline. Set the time it must stop by.';
  }
  if (policy.limits.maxTokens === undefined && policy.limits.maxCostUsd === undefined) {
    return 'An unattended run needs a token or cost limit. Set the most it may spend.';
  }
  return undefined;
}
