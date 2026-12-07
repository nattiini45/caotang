import { describe, expect, it } from 'vitest';

import type { Decision, PendingCard } from '../../src/agent/events.js';
import { stagingDecider, unattendedPolicyProblem, type UnattendedPolicy } from '../../src/agent/unattended.js';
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

  it('approves a read-only card, because the read is what the planner needed', async () => {
    const decide = stagingDecider();
    expect((await decide(card([step('scene.read', 'read')]))).action).toBe('approve');
    expect((await decide(card([step('scene.read', 'read'), step('codex.read', 'read')]))).action).toBe('approve');
  });

  it('stages a write card', async () => {
    const decide = stagingDecider();
    expect((await decide(card([step('scene.draft', 'write-confirm')]))).action).toBe('stage');
    expect((await decide(card([step('meta.set', 'write-auto')]))).action).toBe('stage');
  });

  it('cancels an external write outright: the call is the effect and cannot be staged', async () => {
    const decide = stagingDecider();
    expect((await decide(card([step('mcp__notes__save', 'write-confirm')]))).action).toBe('cancel');
    // An external read is trusted.
    expect((await decide(card([step('mcp__notes__search', 'read')]))).action).toBe('approve');
  });
});

describe('unattendedPolicyProblem (agent-harness §11)', () => {
  const base: UnattendedPolicy = {
    limits: { deadline: Date.now() + 3_600_000, maxTokens: 100_000 },
    applyWriteAuto: false,
    onJobFailure: 'continue',
    pauseAfterProviderFailures: 3,
    role: 'background',
  };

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

