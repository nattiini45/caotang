/**
 * The session's undo and restore (agent-harness §5, editor-engine §7, command-bus §5): the Undo button, the Activity panel's Undo, and
 * "restore to before this turn" in whole or for one checkpoint only. Every path takes back groups of the one undo store the session and
 * the harness share, newest first, and leaves stored text moved, so each ends in the host's `afterUndo`.
 */

import { plural, t } from '@lingui/core/macro';
import { isolate } from '@caotang/i18n';
import { restorePlan, type ActivityLog, type CommandError, type RestorePlan, type Result, type UndoGroup, type UndoOutcome, type UndoStore } from '@caotang/bus';
import { nodeById, type Autosave, type ProjectState } from '@caotang/store';

export type SessionUndoOutcome = { readonly kind: 'done' } | { readonly kind: 'empty' } | { readonly kind: 'failed'; readonly message: string };

/* lingui-set comment="Session restore messages. Interpolated values: reason is why a restore stopped." */

/**
 * What "restore to before this turn" reports: how many later changes went back with it, or why it stopped part way.
 * The session does not decide the words of the second case; the panel shows them as they are. `undone` is the groups that
 * were taken back whole, newest first, even when the restore stopped: the controller marks the turns they belong to.
 */
export type RestoreResult =
  | { readonly ok: true; readonly later: number; readonly undone: readonly string[] }
  | { readonly ok: false; readonly message: string; readonly undone: readonly string[] };

/** What the undo reads of its session. */
export interface UndoHost {
  readonly state: ProjectState;
  readonly undo: UndoStore;
  readonly log: ActivityLog;
  readonly autosave: Autosave;
  /** Resolves when the store holds every change so far, and refuses when it cannot (`ProjectSession.saved`). */
  saved(): Promise<void>;
  /** Stored text moved without a write of the session's own: forget its own-write records, save, and re-render. */
  afterUndo(): void;
}

/** What the session says when an older change is asked to be undone while a later one stands (see `undoGroup`). */
function laterChangesFirst(): string {
  return t`Undo the later changes first. Taking back this one now could also take back text written after it.`;
}

/** What the session says when a change is asked to be taken back after it already was. */
function alreadyUndone(): string {
  return t`That change has already been undone, so there is nothing to take back.`;
}

/**
 * Why "restore only this" refused, in words that name the cause: a later change that meets this one, one the planner cannot read, a
 * checkpoint it could not find, or an error in the check itself. Nothing was restored in any of them.
 */
function refusalOf(plan: Extract<RestorePlan, { kind: 'with-later' }>, id: string): string {
  switch (plan.reason) {
    case 'overlap':
      return 'A change made after it touches the same part of the project (your edits since the dialog opened may be one of them), so nothing was restored. The full restore takes every later change back too; everything is as it was.';
    case 'unclassified':
      return plan.blockedBy.includes(id)
        ? 'That change cannot be told apart from the ones made after it, so nothing was restored. The full restore takes every later change back too; everything is as it was.'
        : 'A change made after it cannot be told apart from it, so nothing was restored. The full restore takes every later change back too; everything is as it was.';
    case 'defect':
      return 'Caotang hit an error while checking which later changes this one touches, so nothing was restored and everything is as it was. The full restore still takes every later change back too.';
    case 'unknown':
      return 'That checkpoint could not be checked (it may no longer be on the undo stack), so nothing was restored and everything is as it was.';
  }
}

export class SessionUndo {
  constructor(private readonly host: UndoHost) {}

  /**
   * The most recent undo group's last digest, phrased for the Undo button; `null` when there is nothing to undo. The writer's own
   * typing is named by its scene, in the writer's words, and not by the log's sentence with its revision number.
   * The log keeps that sentence for the Activity panel.
   */
  label(): string | null {
    const last = this.host.undo.groups().at(-1);
    if (last === undefined) return null;
    const newest = this.host.log.entriesForGroup(last.id).at(-1);
    if (newest?.command === 'doc.write' && newest.issuedBy === 'user') {
      const title = newest.affected[0]?.title;
      return title === undefined ? t`your typing` : t`your typing in “${{ title: isolate(title) }}”`;
    }
    return this.summaryOf(last);
  }

  /** What a group did, in the words the activity log gives its last row, or the group's own label when it has no row. */
  private summaryOf(group: UndoGroup): string {
    return this.host.log.entriesForGroup(group.id).at(-1)?.summary ?? group.label;
  }

  /**
   * The group `undoLast` takes back: the newest in the undo store, or `null` when there is none. It is the only group that
   * can be undone (see `undoGroup`), so it is the only one the activity panel offers an Undo for.
   */
  newestGroupId(): string | null {
    return this.host.undo.groups().at(-1)?.id ?? null;
  }

  /**
   * Undo the most recent group. Pending typing is saved first, so it becomes a group of its own and is undone in its turn
   * rather than being silently discarded.
   */
  async undoLast(): Promise<SessionUndoOutcome> {
    await this.host.saved();
    const newest = this.newestGroupId();
    if (newest === null) return { kind: 'empty' };
    return this.undoNow(newest);
  }

  /**
   * Undo one group, but only the newest one: the Activity panel's Undo. An older group's compensations put a body back to
   * what it was before that change, which would also take back every edit made after it, and the bus does not re-base those
   * later snapshots (command-bus §5). So an older group is refused, with the reason, until the groups after it are undone.
   * Pending typing is saved first, as for `undoLast`, and that save can itself be the newest group. A group that has already
   * been undone is not there to undo. A turn's checkpoint is not undone here: `restoreBefore` takes it back.
   */
  async undoGroup(id: string): Promise<SessionUndoOutcome> {
    await this.host.saved();
    if (this.host.undo.group(id) === undefined) return { kind: 'failed', message: alreadyUndone() };
    if (this.newestGroupId() !== id) return { kind: 'failed', message: laterChangesFirst() };
    return this.undoNow(id);
  }

  /**
   * "Restore to before this turn" (agent-harness §5, editor-engine §7): puts the project back as it was before the group `id`
   * was made. Every group made after it is taken back first, newest first, and then `id` itself, so each document and each
   * binder change returns in the order it was made, which is the only order in which a body snapshot is exact (command-bus
   * §5). Pending typing is saved first, and typing made after the turn is taken back with it, as the confirmation says.
   * Nothing older than `id` is touched.
   *
   * With `step`, the group itself is not taken back whole: the later groups go first as above, and then `step` runs the group's own
   * restore to before one step of it (`UndoStore.undoFrom`, through the agent session that knows the step), so the steps before it
   * stay. The group is then not in `undone`: it is still on the stack, with those steps.
   */
  async restoreBefore(id: string, step?: () => Result<UndoOutcome, CommandError>): Promise<RestoreResult> {
    try { await this.host.saved(); }
    catch {
      return { ok: false, message: t`The project could not be saved, so nothing was restored. Keep this tab open and retry the failed save before restoring again.`, undone: [] };
    }
    const groups = this.host.undo.groups();
    const at = groups.findIndex((group) => group.id === id);
    if (at === -1) return { ok: false, message: alreadyUndone(), undone: [] };
    const undone: string[] = [];
    for (const group of groups.slice(at).reverse()) {
      const live = this.host.undo.group(group.id);
      if (this.newestGroupId() !== group.id || live === undefined || live.entries.length !== group.entries.length || live.entries.some((entry, index) => entry !== group.entries[index])) {
        return { ok: false, message: t`The project changed while restoring. Your newer changes were kept. Review the restore again.`, undone };
      }
      const held = live.entries.length;
      const own = step !== undefined && group.id === id;
      const taken = own ? this.settle(step()) : this.undoNow(group.id);
      if (taken.kind !== 'done') {
        const reason = taken.kind === 'failed' ? taken.message : t`a change could not be taken back`;
        // A group that fails keeps only what failed, so one that lost entries had part of it taken back, whatever `undone` holds.
        const partly = (this.host.undo.group(group.id)?.entries.length ?? 0) < held;
        const count = undone.length;
        const later = count === 0 ? '' : ` ${t`${plural(count, { one: '# later change was already taken back.', other: '# later changes were already taken back.' })}`}`;
        const some = partly ? ` ${own ? t`Part of the step was taken back too.` : t`Part of that change was taken back too.`}` : '';
        return {
          ok: false,
          message: own
            ? t`The restore stopped part way, because the step could not be taken back: ${{ reason }}.${{ later }}${{ some }} Nothing before the step was touched.`
            : t`The restore stopped part way, because a later change could not be taken back: ${{ reason }}.${{ later }}${{ some }} Changes made before that one were not touched.`,
          undone,
        };
      }
      if (!own) undone.push(group.id);
      try { await this.host.saved(); }
      catch {
        return { ok: false, message: t`Some changes were taken back in this tab, but they could not be saved. Keep this tab open and retry the failed save before restoring again.`, undone };
      }
    }
    return { ok: true, later: Math.max(0, undone.length - (step === undefined ? 1 : 0)), undone };
  }

  /**
   * Whether the checkpoint `id` (from the step `fromCallId` on, when given) can be taken back without the changes made after it.
   * Pending typing is saved first, so it is one of those changes; typing that could not be saved leaves nothing proved. The answer is `restorePlan`'s: `exact` only on a proof that the
   * target and every later group touch different nodes, and `with-later` for everything else, including anything it cannot read.
   */
  async restorePlanFor(id: string, fromCallId?: string): Promise<RestorePlan> {
    await this.host.autosave.flush();
    return this.planNow(id, fromCallId);
  }

  private planNow(id: string, fromCallId?: string): RestorePlan {
    const { state } = this.host;
    const ancestorsOf = (nodeId: string): readonly string[] => {
      const chain: string[] = [];
      for (let at = nodeById(state, nodeId); at !== undefined && at.parentId !== null; at = nodeById(state, at.parentId)) chain.push(at.parentId);
      return chain;
    };
    const groups = this.host.undo.groups();
    const target = { groupId: id, ...(fromCallId === undefined ? {} : { fromCallId }) };
    // The planner proves independence against the undo stack and the activity log only. Typing a flush could not store (a revision
    // conflict, a failed write) is in neither, so while any document is still dirty the stack is not the whole truth and nothing is proved.
    if (this.host.autosave.dirtyDocIds().length > 0) {
      const at = groups.findIndex((group) => group.id === id);
      return { kind: 'with-later', undo: target, later: at === -1 ? [] : groups.slice(at + 1).map((group) => group.id).reverse(), blockedBy: [], overlap: [], reason: 'unknown' };
    }
    return restorePlan(groups, this.host.log.entries(), target, ancestorsOf, (error) => console.error('restorePlan defect', error));
  }

  /**
   * "Restore only this (keep your later edits)": takes back the checkpoint `id`, or its steps from `fromCallId` on, and nothing after it.
   * The plan is made again here, after the typing is saved, because the writer's edits since the dialog opened may now meet the change; if
   * it is no longer exact nothing is restored and the writer is told, since the full restore would take those edits back and they chose
   * not to. A compensation that fails is reported and stops there, with what was done kept, as `restoreBefore` does.
   */
  async restoreExact(id: string, fromCallId?: string): Promise<RestoreResult & { readonly kept: number }> {
    await this.host.autosave.flush();
    const plan = this.planNow(id, fromCallId);
    if (plan.kind !== 'exact') {
      const unsaved = this.host.autosave.dirtyDocIds().length > 0;
      return {
        ok: false,
        message: unsaved
          ? t`Some of your typing could not be saved yet, so nothing was restored and your edits are as they were. Try again once it is saved.`
          : refusalOf(plan, id),
        undone: [],
        kept: 0,
      };
    }
    // Counted here, after the flush has saved any pending typing as a group of its own and before a whole-turn restore takes the group off the stack.
    const kept = this.laterChangesAfter(id).length;
    const taken = fromCallId === undefined ? this.undoNow(id) : this.settle(this.host.undo.undoFrom(id, fromCallId));
    if (taken.kind !== 'done') {
      const reason = taken.kind === 'failed' ? taken.message : t`a change could not be taken back`;
      return { ok: false, message: t`The restore stopped part way, because the change could not be taken back: ${reason}. Your later edits were not touched.`, undone: [], kept: 0 };
    }
    return { ok: true, later: 0, undone: fromCallId === undefined ? [id] : [], kept };
  }

  /** The changes a restore to before `id` would also take back: each later group, oldest first, in the words the log gives it. */
  laterChangesAfter(id: string): readonly string[] {
    const groups = this.host.undo.groups();
    const at = groups.findIndex((group) => group.id === id);
    return at === -1 ? [] : groups.slice(at + 1).map((group) => this.summaryOf(group));
  }

  undoNow(id: string): SessionUndoOutcome {
    return this.settle(this.host.undo.undo(id));
  }

  /** What follows an undo of any kind: the host forgets its own writes and saves, and the outcome is read as the session reports it. */
  private settle(outcome: Result<UndoOutcome, CommandError>): SessionUndoOutcome {
    this.host.afterUndo();
    if (!outcome.ok) return { kind: 'failed', message: outcome.error.message };
    const failed = outcome.value.failures[0];
    return failed === undefined ? { kind: 'done' } : { kind: 'failed', message: failed.message };
  }
}
