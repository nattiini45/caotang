import { describe, expect, it } from 'vitest';

import { createBudgetMeter } from '@caotang/harness';

import { createWakeLockRequest, startUnattendedRun, type WakeLock } from '../src/app/unattended.js';

const policy = {
  limits: { deadline: Date.now() + 3_600_000, maxTokens: 100_000 },
  applyWriteAuto: false,
  onJobFailure: 'continue' as const,
  pauseAfterProviderFailures: 3,
  role: 'background' as const,
};

const jobA = { kind: 'intent' as const, id: 'a', intent: 'job a' };
const okOutcome = { ok: true as const, report: {} as never, staged: 1, applied: 0 };

describe('the wake lock of an unattended run (agent-harness §14)', () => {
  it('is absent where the platform has none, and the run continues without one', async () => {
    const request = createWakeLockRequest(undefined);
    expect(await request()).toBeUndefined();
  });

  it('is absent where the request is refused, and the run continues without one', async () => {
    const request = createWakeLockRequest({ wakeLock: { request: () => Promise.reject(new Error('denied')) } as never });
    expect(await request()).toBeUndefined();
  });

  it('is held for the run’s life and released however the run ends', async () => {
    let released = false;
    const sentinel = { release: () => { released = true; return Promise.resolve(); } };
    const wakeLock: WakeLock | undefined = { release: () => sentinel.release().then(() => undefined) };
    const report = await startUnattendedRun([jobA], policy, {
      meter: createBudgetMeter(policy.limits),
      wakeLock: async () => wakeLock,
      runJob: async () => okOutcome,
    }).report;
    expect(report.jobs[0]?.status).toBe('done');
    expect(released).toBe(true);
  });

  it('is released when the run ends on the writer’s stop', async () => {
    let released = false;
    const handle = startUnattendedRun([jobA, { ...jobA, id: 'b' }], policy, {
      meter: createBudgetMeter(policy.limits),
      wakeLock: async () => ({ release: () => { released = true; return Promise.resolve(); } }),
      runJob: async () => {
        handle.stop();
        return okOutcome;
      },
    });
    const report = await handle.report;
    expect(report.stop).toEqual({ reason: 'writer' });
    expect(released).toBe(true);
  });

  it('interrupts the active job, not only the queue behind it', async () => {
    let seenSignal: AbortSignal | undefined;
    const handle = startUnattendedRun([jobA, { ...jobA, id: 'b' }], policy, {
      meter: createBudgetMeter(policy.limits),
      runJob: async (_job, _decide, signal) => {
        seenSignal = signal;
        handle.stop();
        // The active job honours the signal: it ends now rather than running to its end.
        return { ok: false, reason: signal?.aborted === true ? 'stopped mid-job' : 'the signal never arrived' };
      },
    });
    const report = await handle.report;
    expect(seenSignal).toBeDefined();
    expect(report.jobs[0]?.reason).toBe('stopped mid-job');
    expect(report.jobs[1]?.status).toBe('skipped');
  });
});
