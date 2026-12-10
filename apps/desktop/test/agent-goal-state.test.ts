import { describe, expect, it } from 'vitest';
import { checkMachine } from '@caotang/machine/testing';
import type { BudgetMeter } from '@caotang/harness';
import { goalAbort, goalActionView, goalRunMachine, runningGoal, type GoalRun, type GoalRunEvent } from '../src/app/agent-goal-state.js';

const abort = new AbortController();
const meter = {} as BudgetMeter;
const scope = { mode: 'full' } as const;
const preparing: GoalRun = { kind: 'preparing', action: 'resume', goalId: 'g1', abort };
const running: GoalRun = { ...preparing, kind: 'running', meter, scope };
const settling: GoalRun = { kind: 'settling', action: 'resume', goalId: 'g1' };

describe('the agent controller goal action', () => {
  it('agrees with every registered state/event pair', () => {
    const events: GoalRunEvent[] = [
      { type: 'prepare', action: 'start', goalId: 'g1', abort },
      { type: 'run', meter, scope },
      { type: 'ran' },
      { type: 'discard' },
      { type: 'release' },
    ];
    expect(checkMachine(goalRunMachine, { states: [{ kind: 'idle' }, preparing, running, settling, { kind: 'discarding' }], events })).toEqual([]);
  });

  it.each<[GoalRun, ReturnType<typeof goalActionView>, AbortController | null, boolean]>([
    [{ kind: 'idle' }, { goalAction: null, activeGoalId: null }, null, false],
    [preparing, { goalAction: 'resume', activeGoalId: 'g1' }, abort, false],
    [running, { goalAction: 'running', activeGoalId: 'g1' }, abort, true],
    [settling, { goalAction: 'resume', activeGoalId: 'g1' }, null, false],
    [{ kind: 'discarding' }, { goalAction: 'discard', activeGoalId: null }, null, false],
  ])('shows %o to the panel, with its Stop and its meter', (run, view, stop, isRunning) => {
    expect(goalActionView(run)).toEqual(view);
    expect(goalAbort(run)).toBe(stop);
    expect(runningGoal(run) !== null).toBe(isRunning);
  });
});
