/**
 * The timeline layout the view lays out and the keyboard walks: the chapter and act block boxes, the grid of chips by lane, the
 * focus moves of the arrow and Home/End keys, and the part folds a move crosses. Part of the timeline model
 * (timeline-model.ts); pure over `@caotang/timeline`'s `TimelineModel`.
 */
import type { AggregateBlock, AxisFold, Box, StoryPart, TimelineGeometry, TimelineItem, TimelineModel } from '@caotang/timeline';
import { ROW_PX } from './geometry.js';
import { pushTo } from './maps.js';

/* ------------------------------------------------------------------ *
 * Blocks: what chapter and act zoom draw instead of scenes
 * ------------------------------------------------------------------ */

export interface BlockBox {
  readonly block: AggregateBlock;
  readonly box: Box;
}

/**
 * One box per chapter or act block: the union of the boxes of its scenes, packed into rows so overlapping blocks stack. A block
 * none of whose scenes has a place on the axis (all undated on the story axis) has no box and is left to the shelf.
 */
export function blockBoxes(model: TimelineModel, geometry: TimelineGeometry, rowPx: number = ROW_PX): { blocks: BlockBox[]; rows: number; top: number } {
  const top = geometry.lanes[0]?.box.y ?? 0;
  const byReading = new Map<number, Box>();
  const partOf = new Map<number, StoryPart>();
  const boxOf = new Map<string, Box>();
  for (const placed of geometry.items) boxOf.set(placed.key, placed.box);
  for (const item of model.items) {
    const box = boxOf.get(item.key);
    if (box === undefined || byReading.has(item.readingIndex)) continue;
    byReading.set(item.readingIndex, box);
    partOf.set(item.readingIndex, item.part);
  }
  const found: { block: AggregateBlock; x: number; w: number }[] = [];
  for (const block of model.blocks) {
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (let at = block.firstReading; at <= block.lastReading; at += 1) {
      if (partOf.get(at) !== block.part) continue;
      const box = byReading.get(at) as Box;
      if (box.x < lo) lo = box.x;
      if (box.x + box.w > hi) hi = box.x + box.w;
    }
    if (hi >= lo) found.push({ block, x: lo, w: Math.max(hi - lo, 2) });
  }
  found.sort((a, b) => a.x - b.x || a.w - b.w);
  const ends: number[] = [];
  const blocks: BlockBox[] = [];
  for (const entry of found) {
    let row = ends.findIndex((end) => end <= entry.x);
    if (row === -1) row = ends.length;
    ends[row] = entry.x + entry.w + 2;
    blocks.push({ block: entry.block, box: { x: entry.x, y: top + row * rowPx, w: entry.w, h: rowPx } });
  }
  return { blocks, rows: Math.max(1, ends.length), top };
}

/* ------------------------------------------------------------------ *
 * The grid the keyboard walks (timeline.md §6)
 * ------------------------------------------------------------------ */

export interface GridRow {
  readonly id: string;
  readonly label: string;
  /** Cell keys in logical order: part, then day, then reading index; reading order on the narrative axis. */
  readonly keys: readonly string[];
}

export interface Grid {
  readonly rows: readonly GridRow[];
  /** Position of a key in the grid, for moving by lane and for the roving tabindex. */
  readonly where: ReadonlyMap<string, { readonly row: number; readonly col: number }>;
  /** A key's place in the logical order, to land on the nearest cell when changing lane. */
  readonly at: ReadonlyMap<string, number>;
}

/** The grid of a model: the placed chips by lane, or the blocks of a chapter or act zoom in one row. */
export function gridOf(model: TimelineModel, blocks: readonly BlockBox[] | undefined, allLabel: string): Grid {
  const rows: GridRow[] = [];
  const where = new Map<string, { row: number; col: number }>();
  const at = new Map<string, number>();
  if (blocks !== undefined) {
    const ordered = [...blocks].sort((a, b) => a.block.firstReading - b.block.firstReading || (a.block.part < b.block.part ? -1 : 1));
    rows.push({ id: 'blocks', label: allLabel, keys: ordered.map((entry) => entry.block.id) });
    ordered.forEach((entry, i) => at.set(entry.block.id, i));
  } else {
    const narrative = model.axis.kind === 'narrative';
    const byLane = new Map<string, TimelineItem[]>();
    model.items.forEach((item, i) => {
      if (!narrative && item.start === undefined) return;
      at.set(item.key, narrative ? item.readingIndex : i);
      pushTo(byLane, item.lane, item);
    });
    for (const lane of model.lanes) {
      const items = byLane.get(lane.id);
      if (items === undefined) continue;
      const sorted = narrative ? [...items].sort((a, b) => a.readingIndex - b.readingIndex) : items;
      rows.push({ id: lane.id, label: lane.label, keys: sorted.map((item) => item.key) });
    }
  }
  rows.forEach((row, r) => row.keys.forEach((key, c) => where.set(key, { row: r, col: c })));
  return { rows, where, at };
}

export type FocusMove = 'earlier' | 'later' | 'lane-up' | 'lane-down' | 'first' | 'last' | 'grid-first' | 'grid-last';

/**
 * The key a keyboard key asks for, in the interface's direction (timeline.md §3.2, §6): the arrow that points toward the
 * interface's start goes to the earlier cell, whichever way the book is read. Up and Down change lane.
 */
export function moveOfKey(key: string, ctrl: boolean, rtlUi: boolean): FocusMove | null {
  return MOVE_OF_KEY.get(key)?.(ctrl, rtlUi) ?? null;
}

const MOVE_OF_KEY = new Map<string, (ctrl: boolean, rtlUi: boolean) => FocusMove>([
  ['ArrowLeft', (_ctrl, rtlUi) => (rtlUi ? 'later' : 'earlier')],
  ['ArrowRight', (_ctrl, rtlUi) => (rtlUi ? 'earlier' : 'later')],
  ['ArrowUp', () => 'lane-up'],
  ['ArrowDown', () => 'lane-down'],
  ['Home', (ctrl) => (ctrl ? 'grid-first' : 'first')],
  ['End', (ctrl) => (ctrl ? 'grid-last' : 'last')],
]);

/** The cell a move lands on from `from`, or `undefined` when the grid is empty. A move past an end stays where it is. */
export function moveFocus(grid: Grid, from: string | undefined, move: FocusMove): string | undefined {
  const first = grid.rows.find((row) => row.keys.length > 0);
  if (first === undefined) return undefined;
  const place = from === undefined ? undefined : grid.where.get(from);
  if (place === undefined) return first.keys[0];
  const row = grid.rows[place.row] as GridRow;
  switch (move) {
    case 'earlier':
      return row.keys[Math.max(0, place.col - 1)];
    case 'later':
      return row.keys[Math.min(row.keys.length - 1, place.col + 1)];
    case 'first':
      return row.keys[0];
    case 'last':
      return row.keys[row.keys.length - 1];
    case 'grid-first':
      return first.keys[0];
    case 'grid-last': {
      const last = [...grid.rows].reverse().find((candidate) => candidate.keys.length > 0) as GridRow;
      return last.keys[last.keys.length - 1];
    }
    case 'lane-up':
    case 'lane-down': {
      const step = move === 'lane-up' ? -1 : 1;
      let r = place.row + step;
      while (r >= 0 && r < grid.rows.length && (grid.rows[r] as GridRow).keys.length === 0) r += step;
      const target = grid.rows[r];
      if (target === undefined) return from;
      const here = grid.at.get(from as string) ?? 0;
      return nearestBy(target.keys, (key) => Math.abs((grid.at.get(key) ?? 0) - here));
    }
  }
}

/** The candidate `distance` puts nearest; the first of equals wins, and none for an empty list. */
export function nearestBy<T>(candidates: readonly T[], distance: (candidate: T) => number): T | undefined {
  let best: T | undefined;
  let gap = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const d = distance(candidate);
    if (d < gap) {
      gap = d;
      best = candidate;
    }
  }
  return best;
}

export const PART_RANK: Readonly<Record<StoryPart, number>> = { prologue: 0, main: 1, epilogue: 2 };

/**
 * The folds a move crosses from one scene to another, in the order they are crossed. A fold lies between two parts, so moving
 * between scenes of the same part crosses none; the narrative axis has no folds and announces none.
 */
export function foldsBetween(model: TimelineModel, from: TimelineItem | undefined, to: TimelineItem | undefined): AxisFold[] {
  if (from === undefined || to === undefined || from.part === to.part) return [];
  const low = Math.min(PART_RANK[from.part], PART_RANK[to.part]);
  const high = Math.max(PART_RANK[from.part], PART_RANK[to.part]);
  const crossed = model.axis.folds.filter((fold) => PART_RANK[fold.fromPart] >= low && PART_RANK[fold.toPart] <= high);
  return PART_RANK[from.part] <= PART_RANK[to.part] ? crossed : [...crossed].reverse();
}
