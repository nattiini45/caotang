import { describe, expect, it } from 'vitest';

import type { Decision, PendingCard } from '../../src/agent/events.js';
import { runUnattendedJobs, stagingDecider, unattendedPolicyProblem, type UnattendedJob, type UnattendedPolicy } from '../../src/agent/unattended.js';
import { createBudgetMeter } from '../../src/agent/budget.js';
import type { PlanStepView } from '../../src/agent/cards.js';

function step(tool: string, risk: string, status: PlanStepView['status'] = 'ready'): PlanStepView {
  return {
    index: 0,
    origin: 0,
    tool,
    expect: '',
    risk,
    params: {},
    status,
    badges: [],
    stale: false,
    cut: false,
  } as PlanStepView;
}

function card(steps: readonly PlanStepView[]): PendingCard {
  return {
    kind: 'plan',
    turnId: 'turn-1',
    card: {
      id: 'card-1',
      turnId: 'turn-1',
      kind: 'plan',
      revision: 0,
      previewRevision: 0,
      from: 0,
      steps,
      approvable: true,
      canAcceptCut: false,
      cut: false,
    } as PendingCard['card'],
  };
}

const RISKS = ['read', 'read-auto', 'write-auto', 'write-confirm'] as const;
const STATUSES: readonly PlanStepView['status'][] = ['ready', 'deferred', 'refused', 'done'];

describe('stagingDecider (agent-harness §11)', () => {
  it('never answers approve for a card holding a write step, over generated cards', async () => {
    const decide = stagingDecider();
    // The property: for every combination of risk, status and count, a card with any write step is never approved.
    for (const riskA of RISKS) {
      for (const riskB of RISKS) {
        for (const status of STATUSES) {
          const pending = card([step('scene.draft', riskA), step('codex.read', riskB, status)]);
          const decision: Decision = await decide(pending);
          const liveWrite = [riskA, riskB].some((risk, i) => risk !== 'read' && (i === 1 ? status : 'ready') !== 'done');
          if (liveWrite) {
            expect(decision.action, `risks ${riskA}/${riskB} status ${status}`).not.toBe('approve');
          }
        }
      }
    }
  });

  it.each<[string, { readonly applyWriteAuto?: boolean } | undefined, readonly PlanStepView[], Decision['action']]>([
    // A read-only card is approved, because the read is what the planner needed.
    ['a read', undefined, [step('scene.read', 'read')], 'approve'],
    ['two reads', undefined, [step('scene.read', 'read'), step('codex.read', 'read')], 'approve'],
    ['a confirm-class write', undefined, [step('scene.draft', 'write-confirm')], 'stage'],
    ['a write-auto write', undefined, [step('meta.set', 'write-auto')], 'stage'],
    // The write-auto opt-in: with it a write-auto card applies, without it the card is staged.
    ['a write-auto write with the tick', { applyWriteAuto: true }, [step('meta.set', 'write-auto')], 'approve'],
    ['a write-auto write with the tick off', { applyWriteAuto: false }, [step('meta.set', 'write-auto')], 'stage'],
    // A confirm-class write is staged even with the tick, and a mixed card takes its write-auto steps with it.
    ['a mixed card with the tick', { applyWriteAuto: true }, [step('meta.set', 'write-auto'), step('scene.draft', 'write-confirm')], 'stage'],
    ['a confirm-class write with the tick', { applyWriteAuto: true }, [step('scene.draft', 'write-confirm')], 'stage'],
    // An external write is cancelled outright: the call is the effect and cannot be staged. An external read is trusted.
    ['an external write', undefined, [step('mcp__notes__save', 'write-confirm')], 'cancel'],
    ['an external read', undefined, [step('mcp__notes__search', 'read')], 'approve'],
  ])('answers %s with %s', async (_name, options, steps, action) => {
    expect((await stagingDecider(options)(card(steps))).action).toBe(action);
  });
});

const POLICY: UnattendedPolicy = {
  limits: { deadline: Date.now() + 3_600_000, maxTokens: 100_000 },
  applyWriteAuto: false,
  onJobFailure: 'continue',
  pauseAfterProviderFailures: 3,
  role: 'background',
};

describe('unattendedPolicyProblem (agent-harness §11)', () => {
  const base = POLICY;

  it('refuses a run without a deadline before any request', () => {
    const policy = { ...base, limits: { maxTokens: 100_000 } } as UnattendedPolicy;
    expect(unattendedPolicyProblem(policy)).toMatch(/deadline/);
  });

  it('refuses a run without a token or cost limit before any request', () => {
    const policy = { ...base, limits: { deadline: Date.now() + 3_600_000 } } as UnattendedPolicy;
    expect(unattendedPolicyProblem(policy)).toMatch(/limit/);
  });

  it('accepts a deadline with either limit', () => {
    expect(unattendedPolicyProblem(base)).toBeUndefined();
    expect(unattendedPolicyProblem({ ...base, limits: { deadline: Date.now() + 3_600_000, maxCostUsd: 2 } })).toBeUndefined();
  });
});

describe('runUnattendedJobs (agent-harness §11)', () => {
  const job = (id: string): UnattendedJob => ({ kind: 'intent', id, intent: `job ${id}` });
  const policy = POLICY;
  const okOutcome = { ok: true as const, report: {} as never, staged: 2, applied: 0 };

  it('runs the jobs one at a time and reports each staged count', async () => {
    const order: string[] = [];
    const meter = createBudgetMeter(policy.limits);
    const report = await runUnattendedJobs([job('a'), job('b')], policy, {
      meter,
      now: () => 0,
      runJob: async (j) => {
        order.push(j.id);
        return okOutcome;
      },
    });
    expect(order).toEqual(['a', 'b']);
    expect(report.jobs.map((row) => row.status)).toEqual(['done', 'done']);
    expect(report.jobs[0]?.staged).toBe(2);
    expect(report.stop).toBeUndefined();
  });

  it('the deadline ends the run before the next job and names the stop in the report', async () => {
    let clock = 0;
    const meter = createBudgetMeter(policy.limits);
    const report = await runUnattendedJobs([job('a'), job('b'), job('c')], { ...policy, limits: { ...policy.limits, deadline: 10_000 } }, {
      meter,
      now: () => clock,
      runJob: async () => {
        clock = 10_001;
        return okOutcome;
      },
    });
    expect(report.jobs.map((row) => row.status)).toEqual(['done', 'skipped', 'skipped']);
    expect(report.jobs[2]).toEqual({ id: 'c', intent: 'job c', status: 'skipped', staged: 0, applied: 0, reason: 'The deadline passed.' });
    expect(report.stop).toEqual({ reason: 'deadline' });
  });

  it('three consecutive provider failures pause the run with the reason, and nothing else is tried', async () => {
    const calls: string[] = [];
    const meter = createBudgetMeter(policy.limits);
    const report = await runUnattendedJobs([job('a'), job('b'), job('c'), job('d')], policy, {
      meter,
      now: () => 0,
      runJob: async (j) => {
        calls.push(j.id);
        return { ok: false as const, reason: 'the provider is unreachable', providerFailure: true };
      },
    });
    expect(calls).toEqual(['a', 'b', 'c']);
    expect(report.stop).toEqual({ reason: 'provider' });
    expect(report.jobs.at(-1)?.status).toBe('paused');
    expect(report.jobs.at(-1)?.reason).toContain('the provider is unreachable');
  });

  it('a non-provider failure does not count toward the pause, and the run continues', async () => {
    const meter = createBudgetMeter(policy.limits);
    let flip = false;
    const report = await runUnattendedJobs([job('a'), job('b'), job('c'), job('d')], policy, {
      meter,
      now: () => 0,
      runJob: async () => {
        flip = !flip;
        return flip ? { ok: false as const, reason: 'the planner reply did not parse', providerFailure: true } : { ok: false as const, reason: 'the plan was empty' };
      },
    });
    expect(report.stop).toBeUndefined();
    expect(report.jobs).toHaveLength(4);
  });

  it('the writer’s stop ends the whole run, not only the current job', async () => {
    const controller = new AbortController();
    const meter = createBudgetMeter(policy.limits);
    const report = await runUnattendedJobs([job('a'), job('b')], policy, {
      meter,
      now: () => 0,
      signal: controller.signal,
      runJob: async () => {
        controller.abort();
        return okOutcome;
      },
    });
    expect(report.stop).toEqual({ reason: 'writer' });
    expect(report.jobs[1]?.status).toBe('skipped');
    expect(report.jobs[1]?.reason).toBe('The writer stopped the run.');
  });

  it('a meter that stopped ends the run before the next job', async () => {
    const meter = createBudgetMeter(policy.limits);
    const report = await runUnattendedJobs([job('a'), job('b')], policy, {
      meter,
      now: () => 0,
      runJob: async () => {
        meter.stop({ dimension: 'tokens', limit: 100_000, spent: 100_001 });
        return okOutcome;
      },
    });
    expect(report.jobs[1]?.status).toBe('skipped');
    expect(report.jobs[1]?.reason).toBe('The run reached its limit.');
    expect((report.stop as { dimension: string }).dimension).toBe('tokens');
  });


  it('Resume after an interruption runs only the unfinished jobs, with no duplicates', async () => {
    const order: string[] = [];
    const meter = createBudgetMeter(policy.limits);
    const report = await runUnattendedJobs([job('a'), job('b'), job('c')], policy, {
      meter,
      now: () => 0,
      completedJobIds: ['a'],
      runJob: async (j) => {
        order.push(j.id);
        return okOutcome;
      },
    });
    expect(order).toEqual(['b', 'c']);
    expect(report.jobs.map((row) => row.status)).toEqual(['done', 'done', 'done']);
    expect(report.jobs[0]?.reason).toBe('Finished before the interruption.');
  });

  it('onJobFailure stop skips the rest after the first failure', async () => {
    const meter = createBudgetMeter(policy.limits);
    const report = await runUnattendedJobs([job('a'), job('b')], { ...policy, onJobFailure: 'stop' }, {
      meter,
      now: () => 0,
      runJob: async () => ({ ok: false as const, reason: 'the plan was empty' }),
    });
    expect(report.jobs.map((row) => row.status)).toEqual(['failed', 'skipped']);
    expect(report.jobs.map((row) => row.reason)).toEqual(['the plan was empty', 'The run stops on a failed job.']);
  });
});
