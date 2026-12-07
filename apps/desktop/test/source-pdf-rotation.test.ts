import { describe, expect, it } from 'vitest';

import { rotateRect, unrotateRect } from '../src/source-pdf/rotation.js';

describe('source PDF rotation', () => {
  it('rotates page-fraction rectangles into the painted page orientation', () => {
    const rect = { x: 0.2, y: 0.1, w: 0.3, h: 0.2 };
    expect(rotateRect(rect, 0)).toEqual(rect);
    expect(rotateRect(rect, 90)).toEqual({ x: 0.7, y: 0.2, w: 0.2, h: 0.3 });
    expect(rotateRect(rect, 180)).toEqual({ x: 0.5, y: 0.7, w: 0.3, h: 0.2 });
    expect(rotateRect(rect, 270)).toEqual({ x: 0.1, y: 0.5, w: 0.2, h: 0.3 });
  });

  it('unrotates a painted selection back into the page’s own fractions', () => {
    const rect = { x: 0.17, y: 0.23, w: 0.31, h: 0.11 };
    for (const rotation of [0, 90, 180, 270]) {
      const roundTrip = unrotateRect(rotateRect(rect, rotation), rotation);
      for (const key of ['x', 'y', 'w', 'h'] as const) expect(roundTrip[key]).toBeCloseTo(rect[key], 6);
    }
  });
});
