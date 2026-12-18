/**
 * Timeline geometry: the pixel constants, rectangles and viewports, the draw window, the DOM visibility budgets, and the small
 * SVG, CSS and style primitives the view draws with. Part of the timeline model (timeline-model.ts); pure and DOM-free.
 */
import type { TimelineModel, Zoom } from '@caotang/timeline';

/* ------------------------------------------------------------------ *
 * Geometry
 * ------------------------------------------------------------------ */

export const ROW_PX = 30;
export const HEADER_PX = 28;
export const GUTTER_PX = 148;

const NARRATIVE_SLOT_PX: Readonly<Record<string, number>> = { scene: 120, chapter: 8, act: 1.5 };

export function slotPxOf(zoom: Zoom, pxPerDay: number): number {
  return NARRATIVE_SLOT_PX[zoom] ?? Math.max(1, pxPerDay);
}

/** The options `projectTimeline` takes for a zoom. */
export function projectionOptionsOf(model: TimelineModel): { slotPx: number; rowPx: number } {
  return { slotPx: slotPxOf(model.options.zoom, model.axis.pxPerDay), rowPx: ROW_PX };
}

/** Where x starts: the gutter sits on the reading-start side, which is the left for a left-to-right book and the right for the other. */
export function originX(direction: 'ltr' | 'rtl'): number {
  return direction === 'ltr' ? GUTTER_PX : 0;
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** The scroll position and size of the scroller, in canvas pixels. */
export interface Viewport {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * The area to draw for a viewport: grown by a margin on every side and snapped outward to multiples of `step`, so a scroll of
 * a few pixels is the same window and does not draw anything again.
 */
export function drawWindow(viewport: Viewport, step = 320, overscan = 480): Rect {
  const x0 = Math.floor((viewport.x - overscan) / step) * step;
  const y0 = Math.floor((viewport.y - overscan) / step) * step;
  const x1 = Math.ceil((viewport.x + viewport.w + overscan) / step) * step;
  const y1 = Math.ceil((viewport.y + viewport.h + overscan) / step) * step;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * The DOM budget (timeline.md §7: at most 1,500 live nodes). A chip is a cell, a glyph, a label and a badge: about four elements and
 * two text runs, so the chip budget leaves room for the rows, ticks, breaks, folds, bands and connectors beside it.
 */
export const DOM_BUDGET = 1500;
export const MAX_CHIPS = 180;
export const MAX_TICKS = 70;
export const MAX_BANDS = 60;
export const MAX_CONNECTORS = 50;
export const MAX_ROWS = 60;

export interface Placed {
  readonly key: string;
  readonly box: Rect;
}

/**
 * The keys to draw: the ones that meet the window, plus the pinned ones (the focused chip must stay in the DOM wherever it is
 * scrolled). Over the budget, the ones nearest the window's centre are kept, so a dense window shows its middle and never the
 * whole 2,000.
 */
export function visibleKeys(entries: readonly Placed[], window: Rect, budget: number, pinned: ReadonlySet<string> = new Set()): string[] {
  const inside: Placed[] = [];
  const keep: string[] = [];
  for (const entry of entries) {
    if (pinned.has(entry.key)) keep.push(entry.key);
    else if (intersects(entry.box, window)) inside.push(entry);
  }
  const room = Math.max(0, budget - keep.length);
  if (inside.length > room) {
    const cx = window.x + window.w / 2;
    const cy = window.y + window.h / 2;
    const distance = (box: Rect): number => Math.abs(box.x + box.w / 2 - cx) + Math.abs(box.y + box.h / 2 - cy) * 4;
    inside.sort((a, b) => distance(a.box) - distance(b.box) || (a.key < b.key ? -1 : 1));
    inside.length = room;
  }
  for (const entry of inside) keep.push(entry.key);
  return keep;
}

/** The lanes to draw: the ones that meet the window, plus the pinned one. */
export function visibleLanes<T extends { readonly id: string; readonly box: Rect }>(lanes: readonly T[], window: Rect, pinned: string | undefined, budget = MAX_ROWS): T[] {
  const chosen = lanes.filter((lane) => lane.id === pinned || (lane.box.y < window.y + window.h && lane.box.y + lane.box.h > window.y));
  return chosen.length > budget ? chosen.slice(0, budget) : chosen;
}

/** The scroll offset that brings `box` fully into view with a margin, or `undefined` when it already is. */
export function scrollToReveal(box: Rect, viewport: Viewport, margin: { readonly x: number; readonly y: number } = { x: 24, y: 24 }): { x?: number; y?: number } | undefined {
  const out: { x?: number; y?: number } = {};
  if (box.x < viewport.x + margin.x) out.x = Math.max(0, box.x - margin.x);
  else if (box.x + box.w > viewport.x + viewport.w - margin.x) out.x = Math.max(0, box.x + Math.min(box.w, viewport.w - 2 * margin.x) - viewport.w + margin.x);
  if (box.y < viewport.y + margin.y) out.y = Math.max(0, box.y - margin.y);
  else if (box.y + box.h > viewport.y + viewport.h - margin.y) out.y = Math.max(0, box.y + box.h - viewport.h + margin.y);
  return out.x === undefined && out.y === undefined ? undefined : out;
}

/** A curve between two boxes, leaving the edge that faces the other: left to right, or right to left once the book is mirrored. */
export function curveBetween(from: Rect, to: Rect): { d: string; mid: { x: number; y: number } } {
  const forward = from.x + from.w / 2 <= to.x + to.w / 2;
  const x1 = forward ? from.x + from.w : from.x;
  const x2 = forward ? to.x : to.x + to.w;
  const y1 = from.y + from.h / 2;
  const y2 = to.y + to.h / 2;
  const dx = (x2 - x1) / 2;
  return { d: pathOf(['M', x1, y1], ['C', x1 + dx, y1, x2 - dx, y2, x2, y2]), mid: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 } };
}

type PathCommand = readonly [letter: string, ...numbers: number[]];

/** An SVG path from its commands, so no path string is written out as a template. */
export function pathOf(...commands: readonly PathCommand[]): string {
  return commands.map(([letter, ...numbers]) => letter.concat(numbers.join(' '))).join('');
}

/** CSS class names joined, skipping the ones that are off. */
export function classes(...names: readonly (string | false | undefined)[]): string {
  return names.filter((name): name is string => typeof name === 'string' && name !== '').join(' ');
}

/** A media query for one feature, as `matchMedia` takes it. */
export function mediaQuery(...features: readonly (readonly [feature: string, value: string])[]): string {
  return features.map(([feature, value]) => '('.concat(feature, ': ', value, ')')).join(', ');
}

/** The inline style of a box laid out in the canvas: a translation, then the logical size. */
export function boxStyle(x: number, y: number, inlineSize: number, blockSize: number): { transform: string; inlineSize: number; blockSize: number } {
  const px = (value: number): string => `${value}px`;
  return { transform: ['translate(', px(x), ', ', px(y), ')'].join(''), inlineSize, blockSize };
}
