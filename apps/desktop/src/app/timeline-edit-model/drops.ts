/**
 * What a drag on the story axis means (timeline.md §3.5, §4.2): the drop area a pointer is over, the day the bar's left edge
 * lands on, the days a drag moves it, and the lane a vertical drag lands in. Part of the timeline edit model
 * (timeline-edit-model.ts); the axis geometry is in axis.ts.
 */
import type { StoryPart, TimelineItem, TimelineModel } from '@caotang/timeline';
import { nearestBy, type Rect } from '../timeline-model.js';
import type { MetaIntent } from '../timeline-proposals.js';
import { dayAtX, gapTo, unmirroredLeft, type DayFrame } from './axis.js';


/** The pixels a drag must travel before a bar moves (timeline.md §4.2). */
export const DRAG_THRESHOLD_PX = 4;

/* ------------------------------------------------------------------ *
 * Drops
 * ------------------------------------------------------------------ */

export interface DropArea {
  readonly part: StoryPart;
  readonly box: Rect;
}

export interface StoryDrop {
  /** The day the bar's left edge lands on. Absent when the drop is on a fold's label, which sets the part only. */
  readonly day?: number;
  readonly part: StoryPart;
  readonly region: 'zone' | 'fold' | 'none';
  readonly laneId?: string;
}

export interface StoryDropInput {
  readonly frames: readonly DayFrame[];
  readonly ppd: number;
  /** The drawn width of the story strip, for the mirror. */
  readonly width: number;
  readonly direction: 'ltr' | 'rtl';
  readonly zones: readonly DropArea[];
  /** A fold, with the part it is named for. */
  readonly folds: readonly DropArea[];
  readonly lanes: readonly { readonly id: string; readonly box: Rect }[];
  /** The bar being dragged, in geometry coordinates; `undefined` for a scene dragged from the shelf. */
  readonly origin: Pick<Rect, 'x' | 'w'> | undefined;
  /** How far the pointer moved, in drawn coordinates. */
  readonly dx: number;
  /** The pointer in geometry coordinates. */
  readonly pointer: { readonly x: number; readonly y: number };
  /** The part the scene is in now. */
  readonly part: StoryPart;
}

const within = (box: Rect, x: number): boolean => x >= box.x && x < box.x + box.w;

/**
 * Where a dropped bar lands. The pointer chooses the region: over a fold's label the part alone, over a zone the day in that zone's own
 * runs, over neither (an empty story axis) the day in the runs there are. The bar keeps its grab point, so a small drag moves it by
 * the pixels dragged and never jumps to the pointer.
 */
export function storyDrop(input: StoryDropInput): StoryDrop {
  const { pointer } = input;
  const laneId = input.lanes.find((lane) => pointer.y >= lane.box.y && pointer.y < lane.box.y + lane.box.h)?.id;
  const lane = laneId === undefined ? {} : { laneId };
  const fold = input.folds.find((entry) => within(entry.box, pointer.x));
  if (fold !== undefined) return { part: fold.part, region: 'fold', ...lane };
  const zone = input.zones.find((entry) => within(entry.box, pointer.x)) ?? nearestBy(input.zones, (entry) => gapTo(entry.box.x, entry.box.x + entry.box.w, pointer.x));
  const part = zone?.part ?? input.part;
  const gx = input.origin === undefined ? pointer.x : input.origin.x + input.dx;
  const w = input.origin?.w ?? 0;
  const left = unmirroredLeft({ x: gx, w }, input.width, input.direction);
  const day = dayAtX(input.frames, left, input.ppd, zone?.part);
  return { part, region: zone === undefined ? 'none' : 'zone', ...(day === undefined ? {} : { day }), ...lane };
}

/** Whole days a bar moved by `dx` drawn pixels along the reading direction of the story axis: right is later in a left-to-right book, earlier in the other. */
export function daysDragged(dx: number, ppd: number, direction: 'ltr' | 'rtl'): number {
  const days = Math.round((direction === 'ltr' ? dx : -dx) / ppd);
  return days === 0 ? 0 : days;
}

/** The lane a vertical drag lands in becomes the scene's POV or mode (timeline.md §3.5); other groupings have no lane edit. */
export function laneIntent(model: TimelineModel, laneId: string, item: Pick<TimelineItem, 'mode' | 'pov'>): MetaIntent | undefined {
  const lane = model.lanes.find((candidate) => candidate.id === laneId);
  if (lane === undefined) return undefined;
  if (lane.key === 'pov') {
    const pov = lane.value ?? null;
    return pov === (item.pov === undefined || item.pov === '' ? null : item.pov) ? undefined : { pov };
  }
  if (lane.key === 'mode') {
    const mode = MODE_OF_LANE[lane.value ?? ''];
    if (mode === undefined || LANE_OF_MODE[item.mode] === lane.value) return undefined;
    return { mode };
  }
  return undefined;
}

const MODE_OF_LANE: Readonly<Record<string, string>> = { main: 'linear', parallel: 'parallel', frame: 'frame', dream: 'dream', backstory: 'backstory' };
export const LANE_OF_MODE: Readonly<Record<string, string>> = {
  linear: 'main',
  flashback: 'main',
  'flash-forward': 'main',
  simultaneous: 'main',
  circular: 'main',
  'time-skip': 'main',
  parallel: 'parallel',
  frame: 'frame',
  dream: 'dream',
  mythic: 'dream',
  backstory: 'backstory',
};

/** The adjacent lane for Alt+Up and Alt+Down, in the order the lanes are drawn. `undefined` at the first or last lane. */
export function adjacentLane(model: TimelineModel, laneId: string, step: -1 | 1): string | undefined {
  const at = model.lanes.findIndex((lane) => lane.id === laneId);
  if (at === -1) return undefined;
  return model.lanes[at + step]?.id;
}
