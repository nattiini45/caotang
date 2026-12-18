/** Rectangles between a PDF page's own unrotated fractions and the orientation pdf.js paints. */

import type { SourceRect } from '@caotang/sources';

/** A rotation in degrees as a turn in [0, 360). */
function turn(rotation: number): number {
  return ((rotation % 360) + 360) % 360;
}

function point(x: number, y: number, rotation: number): readonly [number, number] {
  switch (turn(rotation)) {
    case 90: return [1 - y, x];
    case 180: return [1 - x, 1 - y];
    case 270: return [y, 1 - x];
    default: return [x, y];
  }
}

function rounded(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/** Rotate one unrotated page-fraction rectangle into the painted orientation. */
export function rotateRect(rect: SourceRect, rotation: number): SourceRect {
  const corners = [
    point(rect.x, rect.y, rotation),
    point(rect.x + rect.w, rect.y, rotation),
    point(rect.x, rect.y + rect.h, rotation),
    point(rect.x + rect.w, rect.y + rect.h, rotation),
  ];
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x: rounded(x), y: rounded(y), w: rounded(Math.max(...xs) - x), h: rounded(Math.max(...ys) - y) };
}

/** Rotate one painted selection rectangle back into the page's own unrotated fractions. */
export function unrotateRect(rect: SourceRect, rotation: number): SourceRect {
  return rotateRect(rect, turn(-rotation));
}
