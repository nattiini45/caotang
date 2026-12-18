/** Restoring a goal run (agent-harness §7.2): every iteration's undo group, newest first. */

import type { CommandError, Result, UndoOutcome } from '@caotang/bus';

import type { GoalRun } from './goal.js';
import type { AgentSession } from './loop.js';

export interface RestoredTurn {
  readonly turnId: string;
  readonly result: Result<UndoOutcome, CommandError>;
  /** True when the whole iteration was taken back: the undo was ok and no write was left in place. */
  readonly complete: boolean;
}

/**
 * Restores the whole run at once: every iteration's undo group, newest first, which is "restore to before this goal". It stops after the
 * first iteration it could not take back completely, so an older iteration is not undone under newer writes that are still in the
 * project. The failed entries stay in that group, so the restore can be tried again. An iteration that was taken back completely has no
 * group left, so a second call skips it (`not-found`) and carries on with the older iterations; the result lists only those it tried.
 *
 * A `not-found` is read as "already taken back", the only way a group leaves the undo store during a goal run. The same skip happens if
 * the session handed in does not own these turns, or if the group was forgotten by other means: the list is then shorter than the run,
 * or empty, and nothing in it says why. Pass the session that ran the goal, and compare the entries with `run.iterations` to be sure.
 */
export function restoreGoal(session: AgentSession, run: GoalRun): readonly RestoredTurn[] {
  const out: RestoredTurn[] = [];
  for (const record of [...run.iterations].reverse()) {
    if (record.report.undoGroupId === undefined) continue;
    const result = session.restore(record.turnId);
    if (!result.ok && result.error.code === 'not-found') continue;
    const complete = result.ok && result.value.failures.length === 0;
    out.push({ turnId: record.turnId, result, complete });
    if (!complete) break;
  }
  return out;
}
