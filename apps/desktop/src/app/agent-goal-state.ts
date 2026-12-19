import { defineMachine, type MachineTable } from '@caotang/machine';
import type { BudgetMeter, WriteScope } from '@caotang/harness';

import type { AgentSnapshot } from './agent-types.js';

type GoalAction = 'start' | 'resume';

/**
 * The durable goal action this controller is under (agent-harness §7.2). A start or a resume prepares, then runs with one meter and
 * write scope shared by its iterations, then settles while the records are read again; a discard only deletes a record. While any of
 * them lasts, no other turn starts.
 */
export type GoalRun =
  | { readonly kind: 'idle' }
  | { readonly kind: 'preparing'; readonly action: GoalAction; readonly goalId: string; readonly abort: AbortController }
  | { readonly kind: 'running'; readonly action: GoalAction; readonly goalId: string; readonly abort: AbortController; readonly meter: BudgetMeter; readonly scope: WriteScope }
  | { readonly kind: 'settling'; readonly action: GoalAction; readonly goalId: string }
  | { readonly kind: 'discarding' };

export type GoalRunEvent =
  | { readonly type: 'prepare'; readonly action: GoalAction; readonly goalId: string; readonly abort: AbortController }
  | { readonly type: 'run'; readonly meter: BudgetMeter; readonly scope: WriteScope }
  | { readonly type: 'ran' }
  | { readonly type: 'discard' }
  | { readonly type: 'release' };

export const goalRunTable: MachineTable<GoalRun, GoalRunEvent> = {
  id: 'agent.goal', initial: 'idle', final: [],
  on: {
    idle: { prepare: ['preparing'], discard: ['discarding'] },
    preparing: { run: ['running'], ran: ['settling'], release: ['idle'] },
    running: { ran: ['settling'] },
    settling: { release: ['idle'] },
    discarding: { release: ['idle'] },
  },
};

export const goalRunMachine = defineMachine(goalRunTable, (state, event): GoalRun => {
  switch (event.type) {
    case 'prepare':
      return state.kind === 'idle' ? { kind: 'preparing', action: event.action, goalId: event.goalId, abort: event.abort } : state;
    case 'discard':
      return state.kind === 'idle' ? { kind: 'discarding' } : state;
    case 'run':
      return state.kind === 'preparing' ? { ...state, kind: 'running', meter: event.meter, scope: event.scope } : state;
    case 'ran':
      return state.kind === 'preparing' || state.kind === 'running' ? { kind: 'settling', action: state.action, goalId: state.goalId } : state;
    case 'release':
      return state.kind === 'preparing' || state.kind === 'settling' || state.kind === 'discarding' ? { kind: 'idle' } : state;
  }
});

/** The run under way, with its meter and scope, or `null`. */
export const runningGoal = (run: GoalRun): Extract<GoalRun, { kind: 'running' }> | null => run.kind === 'running' ? run : null;

/** The controller that Stop aborts while a goal prepares or runs. */
export const goalAbort = (run: GoalRun): AbortController | null => run.kind === 'preparing' || run.kind === 'running' ? run.abort : null;

/** What the panel shows of the goal action: which one, and the goal it is for. */
export function goalActionView(run: GoalRun): Pick<AgentSnapshot, 'goalAction' | 'activeGoalId'> {
  switch (run.kind) {
    case 'idle':
      return { goalAction: null, activeGoalId: null };
    case 'discarding':
      return { goalAction: 'discard', activeGoalId: null };
    case 'running':
      return { goalAction: 'running', activeGoalId: run.goalId };
    default:
      return { goalAction: run.action, activeGoalId: run.goalId };
  }
}
