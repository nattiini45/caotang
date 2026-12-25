/**
 * The writing furniture's state for one open project: the saved binder filters and project goals, the filter the binder is
 * showing, the sprint timer, and the draft the filter bar holds (binder-filters §5, goals-progress §4, sprint timer).
 *
 * **Where the saved filters and goals live.** In the manifest, as `filters[]` and `goals[]` (binder-filters §4, goals-progress
 * §3). Every save and delete is a bus command (`binder.saveFilter`, `binder.deleteFilter`, `project.saveGoal`,
 * `project.deleteGoal`), so it is undoable, logged and saved with the project. This store reads the two lists from the
 * manifest through the furniture loaders, so a bad entry is dropped by name and never blocks the rest.
 *
 * **The app database's copy, moved once.** Earlier builds kept both lists in the app database, keyed by project. On open,
 * any stored entry the manifest does not hold yet is saved through its command. Each such save is a bus command, so it is
 * logged and saved with the project, but its undo group is then forgotten (`UndoStore.forget`): an undo cannot take a moved
 * entry out of the binder, because the writer did not make the move and the stored copy is the only other record of it. Once
 * the project has saved those changes, the stored record is marked as moved and keeps its lists. A record whose entries the
 * bus refused, or whose save did not land, is left unmarked, so the next open tries again.
 *
 * The applied filter, the draft, and the sprint are view state: they are kept in memory and start again on a reload, as the
 * spec's view commands do (ui-modules §0.2).
 *
 * The parts live in `furniture-store/`: `model` (the draft, criteria and goal shapes, their ids and the stored record),
 * `store` (the `FurnitureStore` class) and `session` (the filter result, the goal probe and the per-session store). This
 * module re-exports them as one furniture store.
 */

export { EMPTY_DRAFT, criteriaOf, draftOf, furnitureId, furnitureKey, isEmptyDraft, tagsOf, unknownTermsOf } from './furniture-store/model.js';
export type { AppliedFilter, FilterDraft, FurnitureSnapshot, GoalInput } from './furniture-store/model.js';
export { FurnitureStore } from './furniture-store/store.js';
export { filterResultFor, furnitureFor, goalProbeFor, goalProbeOf } from './furniture-store/session.js';
