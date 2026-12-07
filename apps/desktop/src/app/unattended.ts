/**
 * The app side of an unattended run (agent-harness §14): the wake lock that keeps the tab honest, and the
 * wiring that runs one job's planner session with the staging decider, collecting what it stages into the
 * background queue's store so the morning review is the one the writer already knows.
 *
 * Correctness never depends on the lock: the durable run log's interrupted-run card offers Resume after a
 * sleep or a reload, and the runner's keyed items never stage a duplicate.
 */

import { runUnattendedJobs, type Decision, type MorningReport, type PendingCard, type UnattendedJob, type UnattendedJobOutcome, type UnattendedPolicy } from '@caotang/harness';
import type { BudgetMeter } from '@caotang/harness';

/** The screen wake lock, held while a run is alive and asked again whenever the tab becomes visible. */
export interface WakeLock {
  release(): Promise<void>;
}

export type WakeLockRequest = () => Promise<WakeLock | undefined>;

/** Asks the platform for a screen wake lock; where there is none (or it is refused) the run continues without one. */
export function createWakeLockRequest(target: Pick<Navigator, 'wakeLock'> | undefined): WakeLockRequest {
  return async () => {
    const wakeLock = target?.wakeLock;
    if (wakeLock === undefined) return undefined;
    try {
      const sentinel = await wakeLock.request('screen');
      return { release: () => sentinel.release().then(() => undefined) };
    } catch {
      return undefined;
    }
  };
}

/** What one job's session produced, as the runner port reports it. */
export type UnattendedSessionRun = (job: UnattendedJob, decide: (pending: PendingCard) => Promise<Decision>, signal?: AbortSignal) => Promise<UnattendedJobOutcome>;

export interface UnattendedRunHandle {
  readonly report: Promise<MorningReport>;
  stop(): void;
}

/**
 * Runs the jobs through the harness runner, holding the wake lock for the run's life and releasing it however
 * the run ends. The deadline the policy carries is a hard edge: the runner checks it before every job, and the
 * meter's signal cuts a job mid-turn.
 */
export function startUnattendedRun(
  jobs: readonly UnattendedJob[],
  policy: UnattendedPolicy,
  options: {
    readonly meter: BudgetMeter;
    readonly runJob: UnattendedSessionRun;
    readonly wakeLock?: WakeLockRequest;
    readonly now?: () => number;
  },
): UnattendedRunHandle {
  const controller = new AbortController();
  const lockPromise = options.wakeLock?.();
  const report = (async () => {
    let lock: WakeLock | undefined;
    try {
      lock = await lockPromise;
      return await runUnattendedJobs(jobs, policy, {
        meter: options.meter,
        signal: controller.signal,
        ...(options.now === undefined ? {} : { now: options.now }),
        runJob: (job, decide, signal) => options.runJob(job, decide, signal),
      });
    } finally {
      await lock?.release();
    }
  })();
  return {
    report,
    stop: () => controller.abort(),
  };
}
