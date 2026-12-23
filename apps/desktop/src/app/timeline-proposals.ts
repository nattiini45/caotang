/**
 * The proposal model of the timeline ([timeline.md §4.1 to §4.5](docs/architecture/timeline.md)): what a gesture, an Agenda cell or a
 * finding's quick action adds to the tray, how rows coalesce against the original base, and how the selected rows become the ops of
 * one `timeline.apply`.
 *
 * Pure functions over `ProjectState`, no React: the few refusal words a row can carry are messages (`t`), every other word is
 * supplied by the caller. Nothing here writes to
 * the project. A row keeps the value it read (`base`) and the value it asks for (`to`); the ops are built from the rows only when
 * the writer applies, and then **from the selected rows alone, in tray order, each validated against the rows before it that were
 * selected too** (a row validated only in the context of an unchecked predecessor is never applied).
 *
 * The parts live in `timeline-proposals/`: `rows` (row shapes, set constants and wording rules), `reading` (what the project
 * holds), `propose` (coalescing, staleness and re-basing), `build` (rows to one batch) and `suggestions` (dependent rows).
 * This module re-exports them as one model.
 */

export type { AfterChange, BatchWords, Change, MetaField, MetaIntent, MetaRow, MoveRow, MoveTarget, PinRow, PinWhen, Place, ProposalPart, ProposalSet, Row, RowOrigin, ShiftRow, Suggestion } from './timeline-proposals/rows.js';
export { EMPTY_PROPOSALS, META_FIELDS, ROWS_MAX, SHIFT_ABOVE, SUGGESTIONS_KEPT, SUGGESTIONS_VISIBLE, batchWords, datedInsideMain, isProposableDay, normalPin, pinWithDay, samePin } from './timeline-proposals/rows.js';
export type { Declared } from './timeline-proposals/reading.js';
export { childrenIn, datedAmong, declaredFrom, declaredOf, pinNow, placeOf, treeWithMoves } from './timeline-proposals/reading.js';
export { proposeMeta, proposeMove, proposePin, proposeShift, rebaseRow, removeRow, setShiftDelta, staleFields } from './timeline-proposals/propose.js';
export type { Built, RowState, RowStatus } from './timeline-proposals/build.js';
export { buildBatch } from './timeline-proposals/build.js';
export { deriveSuggestions, syncSuggestions } from './timeline-proposals/suggestions.js';
