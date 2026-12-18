/**
 * The timeline batch's activity row ([timeline.md §4.3](docs/architecture/timeline.md)): `timelineBatchSummary` turns a
 * `TimelineProjection` into the words of the activity row and its Undo button.
 *
 * It reads only the projection's counts, shifts, part changes and link changes from `timeline-projection.ts`; the store
 * calls it through `timeline.ts`'s re-export.
 */

import type { TimelineProjection } from './timeline-projection.js';

/* ------------------------------------------------------------------ *
 * The activity row
 * ------------------------------------------------------------------ */

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * The words for a batch's activity row and its Undo button (timeline.md §4.3): `Timeline: shifted 412 scenes by +14 days`, `Timeline: ‘Coda’ is now the
 * epilogue`, or `Timeline: 5 changes (3 days, 1 duration, 1 move)`. A label the caller gave wins over the counts.
 */
export function timelineBatchSummary(projection: TimelineProjection, titleOf: (nodeId: string) => string, label?: string): string {
  const { counts } = projection;
  if (label !== undefined && label.trim() !== '') return `Timeline: ${label.trim()}`;
  const only = projection.partChanges[0];
  if (counts.total === 1 && only !== undefined) {
    const title = `‘${titleOf(only.nodeId)}’`;
    if (only.part === null) return `Timeline: ${title} inherits its story part again`;
    return only.part === 'main' ? `Timeline: ${title} is now the main story` : `Timeline: ${title} is now the ${only.part}`;
  }
  const shift = projection.shifts[0];
  if (counts.total === 1 && shift !== undefined) {
    const signed = shift.delta > 0 ? `+${shift.delta}` : `${shift.delta}`;
    return `Timeline: shifted ${plural(shift.count, 'scene', 'scenes')} by ${signed} ${Math.abs(shift.delta) === 1 ? 'day' : 'days'}`;
  }
  if (counts.total === 1 && counts.pins === 1) {
    const pin = projection.linkChanges[0];
    if (pin !== undefined) {
      if (pin.after === null) return 'Timeline: the picture is no longer pinned to a day';
      if (pin.after.dayOffset !== undefined) return `Timeline: the picture is pinned to day ${pin.after.dayOffset}`;
      return 'Timeline: the picture’s day pin is cleared';
    }
  }
  const parts = [
    counts.days > 0 ? plural(counts.days, 'day', 'days') : '',
    counts.durations > 0 ? plural(counts.durations, 'duration', 'durations') : '',
    counts.modes > 0 ? plural(counts.modes, 'mode', 'modes') : '',
    counts.povs > 0 ? plural(counts.povs, 'POV', 'POVs') : '',
    counts.parts > 0 ? plural(counts.parts, 'part', 'parts') : '',
    counts.orderings > 0 ? plural(counts.orderings, 'ordering', 'orderings') : '',
    counts.moves > 0 ? plural(counts.moves, 'move', 'moves') : '',
    counts.shifts > 0 ? plural(counts.shifts, 'shift', 'shifts') : '',
    counts.pins > 0 ? plural(counts.pins, 'picture pin', 'picture pins') : '',
  ].filter((part) => part !== '');
  return `Timeline: ${plural(counts.total, 'change', 'changes')} (${parts.join(', ')})`;
}
