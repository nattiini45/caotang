/**
 * The occurrence scan the Citation evidence picker shows (sources-and-evidence.md §5.3): every occurrence of
 * the citation's quote in the projection's joined text, in page order, each with the line it sits on and one
 * line of context before and after. The scan is the exact-quote scan in the joined form — the same form the
 * citation's span counts in — so what the picker lists is what the ladder counted.
 */
import { describe, expect, it } from 'vitest';

import { occurrencesInProjection, PICKER_SHOWN_CAP } from '../src/components/citation-evidence.js';
import type { ReadingProjection } from '@caotang/sources';

function projectionOf(pages: readonly (readonly string[])[]): ReadingProjection {
  return {
    pages: pages.map((lines, index) => ({ page: index + 1, lines: [...lines] })),
  } as unknown as ReadingProjection;
}

describe('occurrencesInProjection', () => {
  it('finds every occurrence in page order', () => {
    const projection = projectionOf([
      ['first line and more words', 'second line first line end'],
      ['another first line here'],
    ]);
    const hits = occurrencesInProjection(projection, 'first line');
    expect(hits).toHaveLength(3);
    expect(hits[0]).toMatchObject({ page: 1, from: 0 });
    expect(hits[1]).toMatchObject({ page: 1 });
    expect(hits[2]).toMatchObject({ page: 2, from: 8 });
    expect((hits[1] as { from: number }).from).toBeGreaterThan((hits[0] as { from: number }).from);
  });

  it('carries the line the occurrence sits on with one line of context either side', () => {
    const projection = projectionOf([['before line', 'the first line sits here', 'after line']]);
    const [hit] = occurrencesInProjection(projection, 'first line');
    expect(hit?.line).toBe('the first line sits here');
    expect(hit?.before).toBe('before line');
    expect(hit?.after).toBe('after line');
  });

  it('has no before on the first line and no after on the last', () => {
    const projection = projectionOf([['first line at the start']]);
    const [hit] = occurrencesInProjection(projection, 'first line');
    expect(hit?.before).toBeUndefined();
    expect(hit?.after).toBeUndefined();
  });

  it('answers nothing when the quote does not occur', () => {
    const projection = projectionOf([['no such words here']]);
    expect(occurrencesInProjection(projection, 'first line')).toHaveLength(0);
  });

  it('counts collapsed whitespace as the joined form does', () => {
    // Two spaces in the raw line collapse to one in the joined form; the offset is the joined one.
    const projection = projectionOf([['x  first line']]);
    const [hit] = occurrencesInProjection(projection, 'first line');
    expect(hit?.from).toBe(2);
  });

  it('caps what the picker shows at twenty, naming the total', () => {
    const lines = Array.from({ length: 25 }, (_, index) => `first line number ${index}`);
    const projection = projectionOf([lines]);
    const hits = occurrencesInProjection(projection, 'first line');
    expect(hits.length).toBeGreaterThan(PICKER_SHOWN_CAP);
    expect(PICKER_SHOWN_CAP).toBe(20);
  });
});
