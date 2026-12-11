/**
 * The comic page editor's gestures, pure (comics.md §3.3): what a drag holds from press to release, the rectangle it shows while
 * the pointer moves, the page it writes on release, and the arrow-key steps that stand in for it. A panel and a balloon move,
 * resize, reorder and leave the page the same way, so each gesture is written once over a {@link ShapeRef}.
 */

import type { ComicPage, Point, Rect, ResizeEdges } from '@caotang/comic';

import {
  movedPanelRect,
  resizedPanelRect,
  withBalloonMoved,
  withBalloonPatch,
  withBalloonRemoved,
  withPanelMoved,
  withPanelRect,
  withPanelRemoved,
} from './comic-model.js';

/** A panel, or one balloon on a panel: what the writer selects, drags and edits. */
export type ShapeRef = { readonly kind: 'panel'; readonly panelId: string } | { readonly kind: 'balloon'; readonly panelId: string; readonly balloonId: string };

/** A drag in flight: a shape moved (`edges: null`) or resized by its edges, or a balloon's tail being aimed. */
export type Drag =
  | { readonly kind: 'shape'; readonly target: ShapeRef; readonly edges: ResizeEdges | null; readonly start: Point; readonly orig: Rect; readonly current: Rect }
  | { readonly kind: 'tail'; readonly panelId: string; readonly balloonId: string; readonly current: Point };

export function sameShape(a: ShapeRef | null, b: ShapeRef): boolean {
  if (a === null || a.kind !== b.kind || a.panelId !== b.panelId) return false;
  return a.kind === 'panel' || (b.kind === 'balloon' && a.balloonId === b.balloonId);
}

export const offsetRect = (rect: Rect, dx: number, dy: number): Rect => [rect[0] + dx, rect[1] + dy, rect[2], rect[3]];

/** The rectangle with only the named edges moved by the offset; the opposite edges stay where they were. */
export function edgeRect(rect: Rect, edges: ResizeEdges, dx: number, dy: number): Rect {
  const left = edges.left === true ? dx : 0;
  const top = edges.top === true ? dy : 0;
  return [rect[0] + left, rect[1] + top, rect[2] + (edges.right === true ? dx : 0) - left, rect[3] + (edges.bottom === true ? dy : 0) - top];
}

/** A shape's rectangle offset as one piece, or by its edges, snapped against the other panels. `fine` is a keyboard nudge. */
export function shapeRect(page: ComicPage, panelId: string, rect: Rect, edges: ResizeEdges | null, dx: number, dy: number, fine = false): Rect {
  return edges === null ? movedPanelRect(page, panelId, offsetRect(rect, dx, dy), fine) : resizedPanelRect(page, panelId, edges, edgeRect(rect, edges, dx, dy), fine);
}

export const shapeDrag = (target: ShapeRef, rect: Rect, edges: ResizeEdges | null, at: Point): Drag => ({ kind: 'shape', target, edges, start: at, orig: rect, current: rect });

/** The drag with the pointer at a new live-area point. */
export function draggedTo(page: ComicPage, drag: Drag, at: Point): Drag {
  if (drag.kind === 'tail') return { ...drag, current: at };
  return { ...drag, current: shapeRect(page, drag.target.panelId, drag.orig, drag.edges, at[0] - drag.start[0], at[1] - drag.start[1]) };
}

/** The rectangle a shape is drawn at while it is being dragged, or `undefined` when the drag holds another shape. */
export function draggedRectOf(drag: Drag | null, target: ShapeRef): Rect | undefined {
  return drag?.kind === 'shape' && sameShape(drag.target, target) ? drag.current : undefined;
}

/**
 * The page a released drag writes, or `null` for a press that did not move the shape or snapped it back to where it was: that is a
 * selection and not a change, which the bus would refuse as "already holds this".
 */
export function droppedPage(page: ComicPage, drag: Drag): ComicPage | null {
  if (drag.kind === 'tail') return withTailAt(page, drag.panelId, drag.balloonId, drag.current);
  if (drag.current.every((value, index) => value === drag.orig[index])) return null;
  return withShapeRect(page, drag.target, drag.current);
}

export function withShapeRect(page: ComicPage, target: ShapeRef, rect: Rect): ComicPage {
  return target.kind === 'panel' ? withPanelRect(page, target.panelId, rect) : withBalloonPatch(page, target.panelId, target.balloonId, { rect });
}

/** The shape moved `offset` places in its reading order: the page's for a panel, its panel's for a balloon. */
export function withShapeMoved(page: ComicPage, target: ShapeRef, offset: number): ComicPage {
  return target.kind === 'panel' ? withPanelMoved(page, target.panelId, offset) : withBalloonMoved(page, target.panelId, target.balloonId, offset);
}

export function withShapeRemoved(page: ComicPage, target: ShapeRef): ComicPage {
  return target.kind === 'panel' ? withPanelRemoved(page, target.panelId) : withBalloonRemoved(page, target.panelId, target.balloonId);
}

/** The balloon's tail aimed at a point, marked off-panel when the point is outside the balloon's panel. */
export function withTailAt(page: ComicPage, panelId: string, balloonId: string, tip: Point): ComicPage {
  const rect = page.panels.find((candidate) => candidate.id === panelId)?.rect;
  const inside = rect !== undefined && tip[0] >= rect[0] && tip[0] <= rect[0] + rect[2] && tip[1] >= rect[1] && tip[1] <= rect[1] + rect[3];
  return withBalloonPatch(page, panelId, balloonId, { tail: tip, offPanel: inside ? undefined : true });
}

/** One arrow key: the unit direction it nudges in, the edge Shift resizes, and the reading-order step Alt takes. */
export interface ArrowStep {
  readonly dx: number;
  readonly dy: number;
  readonly edges: ResizeEdges;
  readonly offset: -1 | 1;
}

const ARROW_STEPS: Readonly<Record<string, ArrowStep>> = {
  ArrowLeft: { dx: -1, dy: 0, edges: { left: true }, offset: -1 },
  ArrowRight: { dx: 1, dy: 0, edges: { right: true }, offset: 1 },
  ArrowUp: { dx: 0, dy: -1, edges: { top: true }, offset: -1 },
  ArrowDown: { dx: 0, dy: 1, edges: { bottom: true }, offset: 1 },
};

export function arrowStepOf(key: string): ArrowStep | undefined {
  return Object.hasOwn(ARROW_STEPS, key) ? ARROW_STEPS[key] : undefined;
}
