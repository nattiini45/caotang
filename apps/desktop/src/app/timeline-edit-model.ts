/**
 * What a gesture on the timeline means ([timeline.md §4.2](docs/architecture/timeline.md)): how a pointer position becomes a day, a
 * part, a lane or a binder place, which keys are the keyboard's alternatives, and where a proposal's ghost is drawn.
 *
 * Pure functions over `@caotang/timeline`'s model and its projected boxes, so every mapping is testable without a page. The axis
 * geometry is laid out left to right and mirrored once for a right-to-left book (`projectTimeline`); the frames below are in the
 * unmirrored space and the helpers mirror at the edge, so a day maps to the same place the drawn chip sits.
 *
 * The parts live in `timeline-edit-model/`: `axis` (day frames, the day-to-x mapping and the mirror), `drops` (story drops and
 * lane gestures), `narrative` (narrative drops and the binder place they ask for), `keyboard` (Alt chords and day moves),
 * `ghosts` (where a proposal's ghost is drawn) and `text` (the day a form reads). This module re-exports them as one model.
 */

export { BREAK_PX, FOLD_PX, dayFrames, daysOutside, xOfDay, dayAtX, unmirroredLeft, mirroredX } from './timeline-edit-model/axis.js';
export type { DayFrame } from './timeline-edit-model/axis.js';
export { DRAG_THRESHOLD_PX, storyDrop, daysDragged, laneIntent, adjacentLane } from './timeline-edit-model/drops.js';
export type { DropArea, StoryDrop, StoryDropInput } from './timeline-edit-model/drops.js';
export { narrativeDrop, targetOfPlan, planNarrativeMove } from './timeline-edit-model/narrative.js';
export type { NarrativeDrop } from './timeline-edit-model/narrative.js';
export { altChordOf, daysOfMove } from './timeline-edit-model/keyboard.js';
export type { AltChord, ChordFacts } from './timeline-edit-model/keyboard.js';
export { ghostOfScene, ghostOfMove, ghostOfShift } from './timeline-edit-model/ghosts.js';
export type { GhostContext } from './timeline-edit-model/ghosts.js';
export { parseDayText } from './timeline-edit-model/text.js';
