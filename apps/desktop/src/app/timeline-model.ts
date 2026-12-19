/**
 * The timeline view's own model ([timeline.md §3, §4.6, §6, §7](docs/architecture/timeline.md)): what the view remembers, how a
 * zoom maps to a level, which boxes are drawn for a scroll position, the grid the keyboard walks, and the findings drawn on it.
 * Pure functions over `@caotang/timeline`'s `TimelineModel` and its projection, so the rules are testable without a page. No
 * React and no message library: every word is supplied by the caller.
 *
 * The parts live in `timeline-model/`: `view-state` (remembered view state and zoom tables), `geometry` (pixels, rectangles,
 * draw window and visibility), `layout` (blocks, the keyboard grid and folds), `findings` (badges and pair overlays), `agenda`
 * (the Agenda table and scope choices) and `maps` (a shared collection helper). This module re-exports them as one model.
 */

export type { TimelineOverlays, TimelineViewState, ZoomLevel } from './timeline-model/view-state.js';
export { STORY_ZOOMS, NARRATIVE_ZOOMS, zoomsOf, levelOfZoom, zoomForAxis, defaultZoom, stepZoom, initialViewState, rememberedViewState, rememberViewState, withAxis } from './timeline-model/view-state.js';
export type { Rect, Viewport, Placed } from './timeline-model/geometry.js';
export { ROW_PX, HEADER_PX, GUTTER_PX, slotPxOf, projectionOptionsOf, originX, intersects, drawWindow, DOM_BUDGET, MAX_CHIPS, MAX_TICKS, MAX_BANDS, MAX_CONNECTORS, MAX_ROWS, visibleKeys, visibleLanes, scrollToReveal, curveBetween, pathOf, classes, mediaQuery, boxStyle } from './timeline-model/geometry.js';
export type { BlockBox, GridRow, Grid, FocusMove } from './timeline-model/layout.js';
export { blockBoxes, gridOf, moveOfKey, moveFocus, nearestBy, PART_RANK, foldsBetween } from './timeline-model/layout.js';
export type { Badge, PairOverlay } from './timeline-model/findings.js';
export { SEVERITY_GLYPH, badgeOf, groupOfFinding, PAIR_GLYPH, pairOverlays, targetForDocs } from './timeline-model/findings.js';
export type { AgendaColumn, AgendaSort, AgendaRow, AgendaGroup, ScopeOption, TimelineFocusRequest } from './timeline-model/agenda.js';
export { agendaOf, scopeOptions, SHELF_LIMIT } from './timeline-model/agenda.js';
