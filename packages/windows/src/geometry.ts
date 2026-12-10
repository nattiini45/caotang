import { minSize, REACHABLE, TITLE_BAR, type Rect, type Size, type SnapZone, type SurfaceKind } from './model.js';

export type Direction = 'ltr' | 'rtl';

type ColumnEdge = 'start' | 'half' | 'third' | 'twoThirds' | 'main' | 'end';
type RowEdge = 'top' | 'middle' | 'bottom';

/** The edges each zone runs between, as [from, to] across and [from, to] down. */
const ZONE_EDGES: Readonly<Record<SnapZone, readonly [ColumnEdge, ColumnEdge, RowEdge, RowEdge]>> = {
  'start-half': ['start', 'half', 'top', 'bottom'],
  'end-half': ['half', 'end', 'top', 'bottom'],
  'start-third': ['start', 'third', 'top', 'bottom'],
  'middle-third': ['third', 'twoThirds', 'top', 'bottom'],
  'end-third': ['twoThirds', 'end', 'top', 'bottom'],
  'top-start': ['start', 'half', 'top', 'middle'],
  'top-end': ['half', 'end', 'top', 'middle'],
  'bottom-start': ['start', 'half', 'middle', 'bottom'],
  'bottom-end': ['half', 'end', 'middle', 'bottom'],
  'start-main': ['start', 'main', 'top', 'bottom'],
  'end-side': ['main', 'end', 'top', 'bottom'],
};

/** The logical rectangle a snap zone fills on a desktop of `desktop` size. Whole pixels; columns share their edges exactly. */
export function zoneRect(zone: SnapZone, desktop: Size): Rect {
  const { w, h } = desktop;
  const across: Record<ColumnEdge, number> = { start: 0, half: Math.round(w / 2), third: Math.round(w / 3), twoThirds: Math.round((2 * w) / 3), main: Math.round(w * 0.65), end: w };
  const down: Record<RowEdge, number> = { top: 0, middle: Math.round(h / 2), bottom: h };
  const [from, to, top, bottom] = ZONE_EDGES[zone];
  return { x: across[from], y: down[top], w: across[to] - across[from], h: down[bottom] - down[top] };
}

/** The physical (left-based) rectangle to paint for a logical one. */
export function toPhysical(rect: Rect, desktop: Size, dir: Direction): Rect {
  return dir === 'ltr' ? rect : { ...rect, x: desktop.w - rect.x - rect.w };
}

/** The logical rectangle for a physical one; its own inverse. */
export function toLogical(rect: Rect, desktop: Size, dir: Direction): Rect {
  return toPhysical(rect, desktop, dir);
}

/** How close the pointer must be to a desktop edge to offer a zone, and a corner's reach along the edge. */
export const EDGE = 8;
export const CORNER = 96;

/**
 * The zone a drag offers when the pointer is at the physical point `(px, py)` (§5.2): left or right edge → a half, top edge →
 * maximise, corners → quarters. `null` means no zone. Zones are logical, so the left edge of a right-to-left desktop is `end`.
 */
export function zoneAt(px: number, py: number, desktop: Size, dir: Direction): SnapZone | 'maximise' | null {
  const atLeft = px <= EDGE;
  const atRight = px >= desktop.w - EDGE;
  const atTop = py <= EDGE;
  const atBottom = py >= desktop.h - EDGE;
  const nearLeft = px <= CORNER;
  const nearRight = px >= desktop.w - CORNER;
  const nearTop = py <= CORNER;
  const nearBottom = py >= desktop.h - CORNER;
  let side: 'left' | 'right' | null = null;
  let vertical: 'top' | 'bottom' | null = null;
  if (atLeft || atRight) {
    side = atLeft ? 'left' : 'right';
    vertical = nearTop ? 'top' : nearBottom ? 'bottom' : null;
  } else if (atTop || atBottom) {
    if (nearLeft || nearRight) {
      side = nearLeft ? 'left' : 'right';
      vertical = atTop ? 'top' : 'bottom';
    } else if (atTop) {
      return 'maximise';
    } else {
      return null;
    }
  } else {
    return null;
  }
  const start = (side === 'left') === (dir === 'ltr');
  if (vertical === null) return start ? 'start-half' : 'end-half';
  if (vertical === 'top') return start ? 'top-start' : 'top-end';
  return start ? 'bottom-start' : 'bottom-end';
}

/** Snap threshold for edges while dragging (§5.2). */
export const SNAP_DISTANCE = 12;

/**
 * Snaps a dragged logical rect to the desktop edges and to the other windows' edges within {@link SNAP_DISTANCE}. Each axis snaps
 * to the nearest candidate independently; `others` are the rects of the visible windows other than the dragged one.
 */
export function snapToEdges(rect: Rect, desktop: Size, others: readonly Rect[]): Rect {
  const xs = [0, desktop.w];
  const ys = [0, desktop.h];
  for (const o of others) {
    xs.push(o.x, o.x + o.w);
    ys.push(o.y, o.y + o.h);
  }
  const best = (edges: number[], a: number, size: number): number => {
    let shift = 0;
    let distance = SNAP_DISTANCE + 1;
    for (const e of edges) {
      for (const d of [e - a, e - (a + size)]) {
        if (Math.abs(d) < distance) {
          distance = Math.abs(d);
          shift = d;
        }
      }
    }
    return distance <= SNAP_DISTANCE ? shift : 0;
  };
  return { ...rect, x: rect.x + best(xs, rect.x, rect.w), y: rect.y + best(ys, rect.y, rect.h) };
}

/**
 * Keeps a window usable on the desktop (§3.3 rule 2): at least its kind's minimum size, no larger than the desktop, its title
 * bar on the desktop vertically and at least {@link REACHABLE} px of it on the desktop horizontally. Whole pixels.
 */
export function clampRect(rect: Rect, kind: SurfaceKind, desktop: Size): Rect {
  const min = minSize(kind);
  const w = Math.round(Math.min(Math.max(rect.w, min.w), Math.max(desktop.w, min.w)));
  const h = Math.round(Math.min(Math.max(rect.h, min.h), Math.max(desktop.h, min.h)));
  const x = Math.round(Math.min(Math.max(rect.x, REACHABLE - w), desktop.w - REACHABLE));
  const y = Math.round(Math.min(Math.max(rect.y, 0), Math.max(desktop.h - TITLE_BAR, 0)));
  return { x, y, w, h };
}

/** Scales a rect from one desktop size to another (restoring a layout on a smaller or larger window, §8), then clamps it. */
export function scaleRect(rect: Rect, kind: SurfaceKind, from: Size, to: Size): Rect {
  const sx = from.w > 0 ? to.w / from.w : 1;
  const sy = from.h > 0 ? to.h / from.h : 1;
  return clampRect({ x: rect.x * sx, y: rect.y * sy, w: rect.w * sx, h: rect.h * sy }, kind, to);
}
