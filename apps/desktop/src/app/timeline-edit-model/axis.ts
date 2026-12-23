/**
 * The timeline editor's day axis: where a run of days of a part starts in the unmirrored layout, the day at an x and the x of a
 * day, and the mirror that maps between that layout and the drawn boxes for a right-to-left book. Part of the timeline edit
 * model (timeline-edit-model.ts); the drops live in drops.ts, the narrative gestures in narrative.ts and the ghosts in ghosts.ts.
 */
import { DAY_OFFSET_LIMIT } from '@caotang/bus';
import { clamp } from '@caotang/ids';
import type { StoryPart, TimelineModel } from '@caotang/timeline';
import { nearestBy, type Rect } from '../timeline-model.js';

/** `projectTimeline`'s own defaults for the fixed-width separators; `projectTimeline` is given no other. A test pins them against the drawn boxes. */
export const BREAK_PX = 28;
export const FOLD_PX = 44;

/* ------------------------------------------------------------------ *
 * Days and x
 * ------------------------------------------------------------------ */

/** One run of days of one part, where it starts in the unmirrored layout. */
export interface DayFrame {
  readonly part: StoryPart;
  readonly from: number;
  /** Exclusive. */
  readonly to: number;
  /** The unmirrored x of `from`. */
  readonly x: number;
}

export function dayFrames(model: TimelineModel): DayFrame[] {
  const ppd = model.axis.pxPerDay;
  return model.axis.segments.map((segment) => ({
    part: segment.part,
    from: segment.from,
    to: segment.to,
    x: segment.daysBefore * ppd + segment.breaksBefore * BREAK_PX + segment.foldsBefore * FOLD_PX,
  }));
}

const clampDay = (day: number): number => clamp(Math.round(day), -DAY_OFFSET_LIMIT, DAY_OFFSET_LIMIT);

/** How many days `day` lies outside the run `[from, to)`: zero inside it. */
export const daysOutside = (from: number, to: number, day: number): number => (day < from ? from - day : day >= to ? day - to + 1 : 0);

/** How far `x` is from the span `[low, high]`: zero inside it. */
export const gapTo = (low: number, high: number, x: number): number => (x < low ? low - x : x > high ? x - high : 0);

/**
 * The unmirrored x of a day in a part. A day inside a run is where the run puts it; a day outside every run of the part is placed by
 * extending the nearest run, so a proposal's ghost lands past the last scene or before the first. A part with no run at all is placed
 * after the last run (an epilogue) or before the first (a prologue), and the main story with the nearest run of any part.
 */
export function xOfDay(frames: readonly DayFrame[], part: StoryPart, day: number, ppd: number): number | undefined {
  if (frames.length === 0) return undefined;
  const mine = frames.filter((frame) => frame.part === part);
  const pool = mine.length > 0 ? mine : part === 'prologue' ? [frames[0] as DayFrame] : part === 'epilogue' ? [frames[frames.length - 1] as DayFrame] : frames;
  // The first run stands when no distance is finite (a day of ±Infinity or NaN).
  const best = nearestBy(pool, (frame) => daysOutside(frame.from, frame.to, day)) ?? (pool[0] as DayFrame);
  return best.x + (day - best.from) * ppd;
}

/**
 * The day under an unmirrored x, within the runs of `part` (or any run when none is named). Between two runs of the part the nearest
 * edge is taken; before the first and after the last the run is extended.
 */
export function dayAtX(frames: readonly DayFrame[], x: number, ppd: number, part?: StoryPart): number | undefined {
  const pool = part === undefined ? frames : frames.filter((frame) => frame.part === part);
  const use = pool.length > 0 ? pool : frames;
  if (use.length === 0) return undefined;
  const best = nearestBy(use, (frame) => gapTo(frame.x, frame.x + (frame.to - frame.from) * ppd, x)) ?? (use[0] as DayFrame);
  const index = use.indexOf(best);
  const raw = best.from + (x - best.x) / ppd;
  if (raw < best.from && index > 0) return clampDay(best.from);
  if (raw > best.to && index < use.length - 1) return clampDay(best.to);
  return clampDay(raw);
}

/** A box's left edge in the unmirrored layout, from its drawn box (geometry coordinates, so without the gutter offset). */
export function unmirroredLeft(box: Pick<Rect, 'x' | 'w'>, width: number, direction: 'ltr' | 'rtl'): number {
  return direction === 'ltr' ? box.x : width - box.x - box.w;
}

/** The drawn x (geometry coordinates) of a box of width `w` whose unmirrored left edge is `left`. */
export function mirroredX(left: number, w: number, width: number, direction: 'ltr' | 'rtl'): number {
  return direction === 'ltr' ? left : width - left - w;
}
