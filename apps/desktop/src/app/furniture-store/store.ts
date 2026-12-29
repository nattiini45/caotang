/**
 * The `FurnitureStore` class: one open project's saved binder filters and goals, the view state the filter bar and sprint
 * timer hold, and the one-time move of stored furniture from the app database into the manifest through the bus
 * (binder-filters §5, goals-progress §4). Part of the furniture store (furniture-store.ts); the shapes live in model.ts and
 * the per-session helpers in session.ts.
 */
import { t } from '@lingui/core/macro';
import { isolate } from '@caotang/i18n';
import {
  createSprint,
  parseProjectGoals,
  parseSavedFilters,
  prepareProjectGoal,
  prepareSavedFilter,
  sprintView,
  transitionSprint,
  type ProjectGoal,
  type SavedFilter,
  type SaveOutcome,
  type SprintEvent,
  type SprintView,
} from '@caotang/furniture';
import type { CommandError, ExecutionOutcome, ProjectGoalParams, Result, SavedFilterParams } from '@caotang/bus';
import { messageOf } from '@caotang/ids';
import type { SessionRecord } from '@caotang/store';
import type { AppDb } from '../app-db.js';
import type { ProjectSession } from '../session.js';
import { EMPTY_DRAFT, criteriaOf, draftOf, furnitureId, furnitureKey, isEmptyDraft, type FilterDraft, type FurnitureSnapshot, type GoalInput, type StoredFurniture } from './model.js';

/* lingui-set comment="Interpolated values: error, name, reason, refused" */

export class FurnitureStore {
  private readonly session: ProjectSession;
  private readonly db: AppDb | null;
  private readonly listeners = new Set<() => void>();
  private current: FurnitureSnapshot;
  /** The last derived lists, as text: a session change that leaves them as they were does not re-render the furniture. */
  private derivedKey = '';
  private loading: Promise<void> = Promise.resolve();

  constructor(session: ProjectSession, db: AppDb | null) {
    this.session = session;
    this.db = db;
    this.current = {
      ready: false,
      filters: [],
      goals: [],
      sessions: [],
      notices: [],
      failure: null,
      draft: EMPTY_DRAFT,
      applied: null,
      sprint: createSprint(),
    };
    this.session.subscribe(() => this.refresh());
    this.refresh();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  snapshot = (): FurnitureSnapshot => this.current;

  private set(patch: Partial<FurnitureSnapshot>): void {
    this.current = { ...this.current, ...patch };
    for (const listener of this.listeners) listener();
  }

  /**
   * Re-reads the two lists from the manifest through the furniture loaders. Called on every session change, so it stays
   * cheap: the lists are small, and the snapshot changes only when what the furniture shows does.
   */
  private refresh(): void {
    const manifest = this.session.state.manifest;
    const filters = parseSavedFilters(manifest.filters ?? []);
    const goals = parseProjectGoals(manifest.goals ?? [], manifest.tree);
    const notices = [...filters.notices.map((notice) => notice.message), ...goals.notices.map((notice) => notice.message)];
    const key = JSON.stringify([filters.filters, goals.goals, notices]);
    if (key === this.derivedKey) return;
    this.derivedKey = key;
    this.set({ filters: filters.filters, goals: goals.goals, notices });
  }

  /** Keeps the session lines the weekly and monthly goals count over (goals-progress §9.3). The footer calls it after each read. */
  setSessions(records: readonly SessionRecord[]): void {
    this.set({ sessions: records });
  }

  /**
   * The one-time move from the app database (see the file's header). Never throws. The move runs once per project open,
   * and a record it has moved is marked, so the next open skips it.
   */
  load(): Promise<void> {
    this.loading = this.move();
    return this.loading;
  }

  /** Whether the project's pending changes have reached the store: settles its saves, then reads the save state. */
  private async saved(): Promise<boolean> {
    try {
      await this.session.settle();
    } catch {
      return false;
    }
    return this.session.saveState() === 'saved';
  }

  /**
   * Takes a moved entry's undo group off the stack, so no undo can take the entry out (see the file's header). A dispatch that
   * registered no group has nothing to forget.
   */
  private keepMoved(groupId: string | undefined): void {
    if (groupId !== undefined) this.session.undo.forget(groupId);
  }

  private async move(): Promise<void> {
    if (this.db === null) {
      this.set({ ready: true });
      return;
    }
    let stored: StoredFurniture | undefined;
    try {
      stored = await this.db.get<StoredFurniture>(furnitureKey(this.session.projectId));
    } catch (error) {
      const reason = messageOf(error);
      this.set({
        ready: true,
        failure: t`The saved filters and goals could not be read from this browser, so none were moved into the project: ${{ error: reason }}`,
      });
      return;
    }
    const hasStored = (stored?.filters?.length ?? 0) + (stored?.goals?.length ?? 0) > 0;
    if (stored === undefined || stored.moved === true || !hasStored) {
      this.set({ ready: true });
      return;
    }
    this.set({ ready: true, failure: await this.moveStored(this.db, stored) });
    this.refresh();
  }

  /** Saves the stored entries the manifest does not hold through their commands, and marks the record once they are saved. The failure, in words, or `null`. */
  private async moveStored(db: AppDb, stored: StoredFurniture): Promise<string | null> {
    const manifest = this.session.state.manifest;
    const held = new Set(manifest.filters?.map((filter) => filter.id) ?? []);
    const heldGoals = new Set(manifest.goals?.map((goal) => goal.id) ?? []);
    const filters = parseSavedFilters(stored.filters ?? []).filters;
    const goals = parseProjectGoals(stored.goals ?? [], manifest.tree).goals;
    const refused: string[] = [];
    for (const filter of filters) {
      if (held.has(filter.id)) continue;
      const result = this.session.dispatch('binder.saveFilter', { filter: filterParamsOf(filter) });
      if (!result.ok) refused.push(t`“${{ name: isolate(filter.name) }}”: ${{ reason: result.error.message }}`);
      else this.keepMoved(result.value.undoGroupId);
    }
    for (const goal of goals) {
      if (heldGoals.has(goal.id)) continue;
      const result = this.session.dispatch('project.saveGoal', { goal: goalParamsOf(goal) });
      if (!result.ok) refused.push(t`a goal: ${{ reason: result.error.message }}`);
      else this.keepMoved(result.value.undoGroupId);
    }

    if (refused.length > 0) {
      return t`Some saved filters or goals could not be moved into the project, so they are kept in this browser and will be tried again on the next open. ${{ refused: refused.join(' ') }}`;
    }
    // The moved entries must be saved in the project before the copy is marked. A save that did not land leaves the copy
    // unmarked, so the next open tries again; the entries already in the manifest are skipped then.
    if (!(await this.saved())) {
      return t`The saved filters and goals were added to the project, but the project has not saved them yet. They are kept in this browser and will be tried again on the next open.`;
    }
    try {
      await db.put(furnitureKey(this.session.projectId), { ...stored, moved: true });
    } catch (error) {
      const reason = messageOf(error);
      return t`The saved filters and goals moved into the project, but the stored copy could not be marked: ${{ error: reason }}`;
    }
    return null;
  }

  /**
   * Takes in one change to the saved furniture made through the bus. A refusal is the store's failure, in the bus's words, and is
   * returned; a change that lands clears the failure, shows `landed` and reads the lists again, and returns `null`.
   */
  private change(result: Result<ExecutionOutcome, CommandError>, landed: Partial<FurnitureSnapshot> = {}): string | null {
    if (!result.ok) {
      this.set({ failure: result.error.message });
      return result.error.message;
    }
    this.set({ failure: null, ...landed });
    this.refresh();
    return null;
  }

  /* ---------------------------------------------------------------- *
   * The filter bar and the applied filter (view state)
   * ---------------------------------------------------------------- */

  /**
   * A change to the bar, as typed or chosen. The binder shows what the draft matches at once (the text is debounced by the
   * bar itself, binder-filters §5); an empty draft is the reset state and shows the whole binder.
   */
  setDraft(patch: Partial<FilterDraft>): void {
    const draft = { ...this.current.draft, ...patch };
    // A saved filter being edited stays the one being edited: its criteria change in the bar, and saving the bar updates it.
    const editing = this.current.applied;
    this.set({
      draft,
      applied: isEmptyDraft(draft) ? null : { criteria: criteriaOf(draft), savedId: editing?.savedId ?? null, name: editing?.name ?? '' },
    });
  }

  /** Applies a saved filter: the bar is filled with its criteria, and the binder shows its matches. */
  applySaved(filter: SavedFilter): void {
    this.set({ draft: draftOf(filter.criteria), applied: { criteria: filter.criteria, savedId: filter.id, name: filter.name } });
  }

  /** Clears the bar and shows the whole binder again. */
  clearFilter(): void {
    this.set({ draft: EMPTY_DRAFT, applied: null });
  }

  /* ---------------------------------------------------------------- *
   * Saved filters (binder.saveFilter, binder.deleteFilter)
   * ---------------------------------------------------------------- */

  /** Saves the current draft under a name, or updates the filter `id` with it. The furniture rules check it first; the bus checks it again. */
  saveFilter(name: string, id?: string): SaveOutcome<SavedFilter> {
    const manifest = this.session.state.manifest;
    const existing = id === undefined ? undefined : this.current.filters.find((filter) => filter.id === id);
    const outcome = prepareSavedFilter(
      {
        ...(id === undefined ? {} : { id }),
        name,
        ...(existing?.root !== undefined ? { root: existing.root } : {}),
        criteria: criteriaOf(this.current.draft),
      },
      {
        vocabulary: manifest.vocabulary,
        existing: this.current.filters,
        now: new Date(),
        newId: () => furnitureId('q'),
      },
    );
    if (!outcome.ok) {
      this.set({ failure: outcome.errors.join(' ') });
      return outcome;
    }
    const saved = outcome.value;
    const refusal = this.change(this.session.dispatch('binder.saveFilter', { filter: filterParamsOf(saved) }), {
      applied: { criteria: saved.criteria, savedId: saved.id, name: saved.name },
    });
    return refusal === null ? outcome : { ok: false, errors: [refusal] };
  }

  /**
   * Deletes a saved filter. When it is the one the binder shows, the bar is cleared with it: the bar and the tree must agree
   * (binder-filters §5), so a deleted filter never leaves its criteria in the bar over a binder showing everything.
   */
  deleteFilter(id: string): void {
    const showing = this.current.applied?.savedId === id;
    this.change(this.session.dispatch('binder.deleteFilter', { filterId: id }), showing ? { applied: null, draft: EMPTY_DRAFT } : {});
  }

  /* ---------------------------------------------------------------- *
   * Project goals (project.saveGoal, project.deleteGoal)
   * ---------------------------------------------------------------- */

  saveGoal(draft: GoalInput): SaveOutcome<ProjectGoal> {
    const outcome = prepareProjectGoal(draft, {
      tree: this.session.state.manifest.tree,
      existing: this.current.goals,
      now: new Date(),
      newId: () => furnitureId('g'),
    });
    if (!outcome.ok) {
      this.set({ failure: outcome.errors.join(' ') });
      return outcome;
    }
    const refusal = this.change(this.session.dispatch('project.saveGoal', { goal: goalParamsOf(outcome.value) }));
    return refusal === null ? outcome : { ok: false, errors: [refusal] };
  }

  deleteGoal(id: string): void {
    this.change(this.session.dispatch('project.deleteGoal', { goalId: id }));
  }

  /* ---------------------------------------------------------------- *
   * The sprint timer (view state)
   * ---------------------------------------------------------------- */

  sprintEvent(event: SprintEvent): void {
    this.set({ sprint: transitionSprint(this.current.sprint, event) });
  }

  /** The timer's reading, at `now`: the time left, the words gained, and the pace. */
  sprintReading(now: number): SprintView {
    return sprintView(this.current.sprint, now);
  }

  /** Words typed in the open sitting, the sprint's word sample. */
  sittingWords(): number {
    return this.session.sittingWords();
  }

  /** Resolves when the one-time move has settled. A test reads the store after this. */
  settled(): Promise<void> {
    return this.loading;
  }
}

/** A filter as the bus takes one (`binder.saveFilter`): its root only when it has one, and its criteria copied. */
function filterParamsOf(filter: SavedFilter): SavedFilterParams {
  return {
    id: filter.id,
    name: filter.name,
    ...(filter.root !== undefined ? { root: filter.root } : {}),
    criteria: { ...filter.criteria },
  };
}

/**
 * A goal as the bus takes one (`project.saveGoal`): the id the furniture rules gave it, and the fields the goal carries. The metric and
 * the kind are sent only when they are not the defaults, which is the shape the bus returns too.
 */
function goalParamsOf(goal: ProjectGoal): ProjectGoalParams {
  return {
    id: goal.id,
    nodeId: goal.nodeId,
    ...(goal.metric !== 'words' ? { metric: goal.metric } : {}),
    ...(goal.kind === 'weekly' || goal.kind === 'monthly' ? { kind: goal.kind } : {}),
    ...(goal.resetDay !== undefined ? { resetDay: goal.resetDay } : {}),
    ...(goal.exclude !== undefined && goal.exclude.length > 0 ? { exclude: [...goal.exclude] } : {}),
    comparator: goal.comparator,
    target: goal.target,
    ...(goal.deadline !== undefined ? { deadline: goal.deadline } : {}),
    ...(goal.archived === true ? { archived: true } : {}),
  };
}
