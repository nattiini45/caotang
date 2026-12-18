/**
 * The restore dialog's state for one agent turn: what a restore would take back, the dialog's
 * choices, and the sentences the panel reports after it. Composed by `components/AgentPanel.tsx`.
 */
/* lingui-set comment="Agent panel copy. Interpolated values: message and restored are restore outcome sentences, step is a step or tool name, name is a context label or tool name, id is a context ref id." */

import { plural, t } from '@lingui/core/macro';
import type { AgentController } from '../../app/agent.js';

/**
 * A restore the writer is asked to confirm: the turn, what it did, and the later changes the restore would also take back.
 * `both` also rewinds the conversation once the project is back. `note` is the scope note of a turn that called an external tool.
 */
export interface PendingRestore {
  readonly turnId: string;
  readonly summary: string;
  readonly later: readonly string[];
  readonly both: boolean;
  readonly note?: string;
  /** The step (status-card id) the restore begins at; absent for the whole turn. */
  readonly stepId?: string;
  /** The planner proved this restore can leave the later changes standing: the dialog then offers to keep them. */
  readonly exact?: boolean;
}

/** The restore dialog's state for a turn: the later changes it would also take back are read now, from the undo stack. */
export function restoreOf(agent: AgentController, turnId: string, summary: string, both: boolean, stepId?: string): PendingRestore {
  const note = agent.snapshot().turns.find((turn) => turn.turnId === turnId)?.checkpoint?.note;
  return { turnId, summary, later: agent.laterChanges(turnId), both, ...(note === undefined ? {} : { note }), ...(stepId === undefined ? {} : { stepId }) };
}

/** What a restore that kept the later edits says. */
export function onlyLine(step: boolean, kept: number): string {
  const what = step ? t`that step` : t`that turn`;
  return t`Restored to before ${what}. Your ${plural(kept, { one: '# later change was', other: '# later changes were' })} kept.`;
}

/** What a finished step restore says: how many later changes went back with it, if any. */
export function restoredStepLine(later: number): string {
  if (later === 0) return t`Restored to before that step.`;
  return t`Restored to before that step. ${plural(later, { one: '# later change was', other: '# later changes were' })} taken back with it.`;
}

/** What a finished restore says: how many later changes went back with the turn, if any. */
export function restoredLine(later: number): string {
  if (later === 0) return t`Restored to before that turn.`;
  return plural(later, { one: 'Restored to before that turn. # later change was taken back with it.', other: 'Restored to before that turn. # later changes were taken back with it.' });
}
