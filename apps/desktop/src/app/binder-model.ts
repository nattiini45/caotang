/**
 * The binder's view model — pure functions over the project state and the view
 * state, with no React and no DOM, so the rules are checkable headless.
 *
 * ui-modules §2 is the contract. Three rules live here and nowhere else:
 *
 *   - which rows are visible, and at what depth (§2.1);
 *   - the pre-dispatch drop check (§2.3) — a *subset* of `binder.move`'s own
 *     validation, never a second copy of it: anything this module refuses is also
 *     refused by the command, and anything the command refuses is still refused
 *     there if the UI lets it through;
 *   - the index a drop lands at, which is the sibling position **excluding the
 *     moving node** — the same meaning `binder.move`'s `index` carries.
 *
 * The parts live in `binder-model/`: `rows` (row shapes and the tree readers), `drops` (drop zones, plans and keyboard moves)
 * and `refusals` (new-item parents and refusal words). This module re-exports them as one model.
 */

export { SECTION_IDS, SYNOPSIS_PREVIEW_CHARS, childrenOf, defaultExpanded, enclosingFolders, isContainer, isMovable, isPart, isSectionId, nodeById, subtreeIds, summarizeSubtree, synopsisPreview, visibleRows, wordCountOf } from './binder-model/rows.js';
export type { BinderRow, NodeRow, SectionId, SectionRow, SubtreeSummary } from './binder-model/rows.js';
export { planDrop, planKeyboardMove, resolveZone } from './binder-model/drops.js';
export type { DropPlan, DropRefusal, DropZone, KeyboardStep } from './binder-model/drops.js';
export { dropRefusalText, newDocumentRefusalText, newFolderParent, newItemParent } from './binder-model/refusals.js';
