/**
 * A run's lifecycle status — [agent-harness.md §5.1](docs/architecture/agent-harness.md): the table every write to a run's
 * `status` is checked against, the machine that steps it, and the refusal an illegal status change throws.
 *
 * It sits beside `run-log-store.ts` rather than in it because the agent session rows read the table's final statuses too
 * (`agent-sessions.ts`), and the run log already imports the session rows: the two modules must not import each other.
 */
import { canMove, type Machine, type MachineTable } from '@caotang/machine';

/** Where a run stands. `interrupted` is a run a reload, a crash or a closed tab left unfinished; only the writer resumes or discards it. */
export type RunStatus = 'running' | 'awaiting-approval' | 'interrupted' | 'finished' | 'failed';

type RunStatusState = { [K in RunStatus]: { readonly kind: K } }[RunStatus];
type RunStatusEvent = { [K in RunStatus]: { readonly type: K } }[RunStatus];

/** A live run may move to any status, itself included. */
const LIVE_MOVES = {
  running: ['running'], 'awaiting-approval': ['awaiting-approval'], interrupted: ['interrupted'], finished: ['finished'], failed: ['failed'],
} as const;

export const runStatusTable: MachineTable<RunStatusState, RunStatusEvent> = {
  id: 'run.status',
  initial: 'running',
  final: ['finished', 'failed'],
  on: {
    running: LIVE_MOVES,
    'awaiting-approval': LIVE_MOVES,
    interrupted: { running: ['running'], interrupted: ['interrupted'], finished: ['finished'], failed: ['failed'] },
    finished: {},
    failed: {},
  },
};

export const runStatusMachine: Machine<RunStatusState, RunStatusEvent> = {
  table: runStatusTable,
  step: (state, event) => canMove(runStatusTable, state.kind, event.type) ? { kind: event.type } : state,
};

export class RunStatusTransitionError extends Error {
  constructor(readonly runId: string, readonly from: RunStatus, readonly to: RunStatus) {
    super(`run "${runId}" cannot change status from ${from} to ${to}`);
    this.name = 'RunStatusTransitionError';
  }
}

/** Accepts same-state writes, including terminal rows, but refuses an illegal lifecycle move. */
export function assertRunStatusTransition(runId: string, from: RunStatus, to: RunStatus): void {
  if (runStatusMachine.step({ kind: from }, { type: to }).kind !== to) throw new RunStatusTransitionError(runId, from, to);
}
