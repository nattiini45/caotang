/**
 * Unattended runs — agent-harness §14. A run the writer starts and leaves alone: every write-confirm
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
import { defined } from '../util.js';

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
export function stagingDecider(options: { readonly applyWriteAuto?: boolean } = {}): (pending: PendingCard) => Promise<Decision> {
  return async (pending: PendingCard): Promise<Decision> => {
    const steps = pending.card.steps.filter((step) => step.status !== 'done');
    const externalWrite = steps.some((step) => step.tool.startsWith('mcp__') && step.risk !== 'read');
    if (externalWrite) return { action: 'cancel' };
    // With the writer's per-run tick a write-auto step applies without review, as it does inside an approved plan today;
    // everything confirm-class is still staged, and without the tick the write-auto steps are staged with it.
    const write = steps.some((step) => step.risk !== 'read' && !(options.applyWriteAuto === true && step.risk === 'write-auto'));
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

/**
 * How one job ended, as the port reports it. `providerFailure` counts toward the run's pause. A failed or cancelled job
 * carries the `staged` and `applied` counts of the work it left behind, so the morning report names it (absent reads as zero).
 */
export type UnattendedJobOutcome =
  | { readonly ok: true; readonly report: TurnReport | GoalRun; readonly staged: number; readonly applied: number }
  | { readonly ok: false; readonly reason: string; readonly providerFailure?: boolean; readonly staged?: number; readonly applied?: number };

/**
 * Runs one job to its end with the staging decider as its session's decider. The desktop wires real sessions; a test wires the mock.
 * The run's Stop signal reaches the job, so the writer's Stop interrupts the active turn, not only the queue behind it.
 */
export type UnattendedJobRunner = (job: UnattendedJob, decide: ReturnType<typeof stagingDecider>, signal?: AbortSignal) => Promise<UnattendedJobOutcome>;

export interface UnattendedRunnerOptions {
  readonly runJob: UnattendedJobRunner;
  readonly meter: BudgetMeter;
  readonly now?: () => number;
  /** The writer's Stop: ends the whole run, not only the current job. */
  readonly signal?: AbortSignal;
  /**
   * Jobs an interrupted earlier session of this run already finished, by id: Resume skips them, so the
   * continuation never stages a duplicate. Their rows are carried into the report as done.
   */
  readonly completedJobIds?: readonly string[];
}

const DEFAULT_PAUSE_AFTER = 3;

/**
 * The goal a goal job runs as under staging: every write is staged and nothing is applied, so an iteration that staged
 * its work leaves the project's checks exactly where they were. The goal therefore stops at the first iteration that
 * brought no check closer (`stallAfter: 1`); another iteration would only stage the same work again. What it staged
 * waits for the morning review, and the goal's checks are measured on the project again once the writer applies it.
 */
export function unattendedGoal(goal: Goal): Goal {
  return { ...goal, stallAfter: 1 };
}

/**
 * Works the jobs one at a time under the shared meter, never in parallel, and assembles the morning report.
 * A job is not started once the deadline has passed or the meter has stopped; consecutive provider failures
 * pause the run with everything staged so far kept. The runner never retries a job on its own and never
 * switches profile or provider.
 */
export async function runUnattendedJobs(
  jobs: readonly UnattendedJob[],
  policy: UnattendedPolicy,
  options: UnattendedRunnerOptions,
): Promise<MorningReport> {
  const now = options.now ?? (() => Date.now());
  const startedAt = now();
  const decide = stagingDecider({ applyWriteAuto: policy.applyWriteAuto });
  const pauseAfter = policy.pauseAfterProviderFailures || DEFAULT_PAUSE_AFTER;
  type Row = MorningReport['jobs'][number];
  const rows: Row[] = [];
  let consecutiveProviderFailures = 0;
  let stop: UnattendedStop | undefined;

  const intentOf = (job: UnattendedJob): string => (job.kind === 'intent' ? job.intent : job.goal.intent ?? 'the goal');
  const unrun = (job: UnattendedJob, status: Row['status'], reason: string, kept: { readonly staged?: number; readonly applied?: number } = {}): Row => ({ id: job.id, intent: intentOf(job), status, staged: kept.staged ?? 0, applied: kept.applied ?? 0, reason });
  const markRest = (from: number, status: Row['status'], reason: string): void => {
    for (const rest of jobs.slice(from)) rows.push(unrun(rest, status, reason));
  };
  /** Why the next job may not start, checked in this order: the writer's Stop, the deadline, the meter. */
  const blocked = (): readonly [UnattendedStop, string] | undefined => {
    if (options.signal?.aborted === true) return [{ reason: 'writer' }, 'The writer stopped the run.'];
    if (now() >= policy.limits.deadline) return [{ reason: 'deadline' }, 'The deadline passed.'];
    const meterStop = options.meter.stopped();
    return meterStop === undefined ? undefined : [meterStop, 'The run reached its limit.'];
  };

  const resumed = new Set(options.completedJobIds ?? []);
  for (const [index, job] of jobs.entries()) {
    if (resumed.has(job.id)) {
      rows.push(unrun(job, 'done', 'Finished before the interruption.'));
      continue;
    }
    const block = blocked();
    if (block !== undefined) {
      stop = block[0];
      markRest(index, 'skipped', block[1]);
      break;
    }
    const runnable = job.kind === 'goal' ? { ...job, goal: unattendedGoal(job.goal) } : job;
    const outcome = await options.runJob(runnable, decide, options.signal);
    if (outcome.ok) {
      consecutiveProviderFailures = 0;
      rows.push({ id: job.id, intent: intentOf(job), status: 'done', staged: outcome.staged, applied: outcome.applied, result: outcome.report });
      continue;
    }
    consecutiveProviderFailures = outcome.providerFailure === true ? consecutiveProviderFailures + 1 : 0;
    // A failed or cancelled job keeps the counts of what it left for the writer's review, so the report never hides it.
    rows.push(unrun(job, 'failed', outcome.reason, outcome));
    if (consecutiveProviderFailures >= pauseAfter) {
      stop = { reason: 'provider' };
      markRest(index + 1, 'paused', `The provider failed ${pauseAfter} times in a row: ${outcome.reason}`);
      break;
    }
    if (policy.onJobFailure === 'stop') {
      markRest(index + 1, 'skipped', 'The run stops on a failed job.');
      break;
    }
  }

  return {
    runId: `unattended-${startedAt}`,
    startedAt,
    endedAt: now(),
    ...defined({ stop }),
    jobs: rows,
    spend: options.meter.spend(),
  };
}
