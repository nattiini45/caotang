/**
 * `@caotang/timeline` — the pure timeline model and layout (timeline.md §3). No DOM, no React and no message library:
 * the desktop view, the exporter and the MCP server share one `buildTimeline`, and every word it writes comes in
 * through `TimelineLabels` and the `CalendarLens`.
 */

export * from './model.js';
export { buildTimeline, defaultAxisFor } from './build.js';
export { GAP_COMPRESSION_DAYS, projectTimeline, segmentIndexOf, semanticLevelOf } from './axis.js';
export type { Box, ProjectionOptions, TimelineGeometry } from './axis.js';
export { MinHeap, packRows } from './packing.js';
export { MODE_RENDER, glyphOf, knownMode, type ModeLaneGroup, type ModeRender } from './mode-render.js';
export { COMIC_GLYPH, DIALOGUE_GLYPH, STORYBOARD_GLYPH, adapterFor, type MediumAdapter } from './media.js';
export { mediaEntriesOf, unattachedStrips, type MediaEntry } from './navigate.js';
export { MAX_TICKS, type CalendarLens, type Tick } from './calendar.js';
export {
  CALENDAR_LIMITS,
  CALENDAR_VERSION,
  normalizeCalendarDefinition,
  type CalendarDefinition,
  type CalendarEpoch,
  type CalendarEra,
  type CalendarIntercalary,
  type CalendarLeapRule,
  type CalendarMonth,
  type CalendarProblem,
  type CalendarProblemCode,
  type CalendarValidation,
  type LeapEffect,
  type YearZeroPolicy,
} from './calendar-definition.js';
export {
  createCalendarCycle,
  type CalendarCycle,
  type CalendarDate,
  type CalendarDateRequest,
  type YearSlot,
} from './calendar-cycle.js';
export {
  createCalendarLens,
  projectLensOf,
  validateCalendarDefinition,
  type ProjectLens,
  type ProjectLensSettings,
} from './calendar-lens.js';
export { createDayLens, dayLens, type DayLensMessages, type DayLensOptions } from './day-lens.js';
export { ENGLISH_LABELS, type ItemNameParts, type TimelineLabels } from './labels.js';
export { findCycles } from './shelf.js';
