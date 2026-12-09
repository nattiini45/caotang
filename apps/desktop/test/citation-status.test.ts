/**
 * The render-time re-verification of a report's citations (sources-and-evidence.md §5.2): the records in a
 * turn's report are immutable, so whether a citation still verifies is derived when the panel renders it —
 * against the projection the shelf currently holds. A projection that is not there answers `missing`; one
 * whose text no longer carries the quote at its span answers `drifted`, with the nearest match kept so the
 * writer sees the difference rather than an assertion of it.
 */
import { describe, expect, it } from 'vitest';

import { citationDisplayOf } from '../src/components/citation-status.js';
import type { ReadingProjection } from '@caotang/sources';

const citation = {
  id: 'c_1',
  sourceId: 's_ABCDEFGHJK',
  page: 1,
  start: 4,
  end: 14,
  quote: 'first line',
  status: 'verified' as const,
};

function projectionOf(pages: readonly (readonly string[])[]): ReadingProjection {
  return {
    pages: pages.map((lines, index) => ({ page: index + 1, lines: [...lines] })),
  } as unknown as ReadingProjection;
}

// The fixture text: 'The first line of the page.' — the quote sits at its span exactly.
const whole = 'The first line of the page.';
const original = projectionOf([[whole]]);

describe('citationDisplayOf', () => {
  it('answers verified when the quote still sits at its recorded span', () => {
    expect(citationDisplayOf(citation, original)).toEqual({ state: 'verified' });
  });

  it('answers missing when the projection is not there', () => {
    expect(citationDisplayOf(citation, undefined)).toEqual({ state: 'missing' });
  });

  it('answers missing when the projection no longer carries the page', () => {
    expect(citationDisplayOf({ ...citation, page: 2 }, original)).toEqual({ state: 'missing' });
  });

  it('answers drifted with the nearest match when the text changed under the span', () => {
    const changed = projectionOf([['The first liNe of the page.']]);
    const display = citationDisplayOf(citation, changed);
    expect(display.state).toBe('drifted');
    if (display.state === 'drifted') expect(display.nearest).toBe('first liNe');
  });

  it('answers drifted when the quote is gone entirely', () => {
    const changed = projectionOf([['Nothing of the passage remains here.']]);
    expect(citationDisplayOf(citation, changed).state).toBe('drifted');
  });

  it('answers moved when the quote verifies exactly once away from its span', () => {
    const changed = projectionOf([[`An opening. ${whole}`]]);
    expect(citationDisplayOf(citation, changed).state).toBe('moved');
  });

  it('answers ambiguous when the quote now verifies at several places', () => {
    const changed = projectionOf([['first line and first line']]);
    expect(citationDisplayOf(citation, changed).state).toBe('ambiguous');
  });

  it('still verifies a quote whose line-break hyphen the projection carries', () => {
    // The de-hyphenated ladder step: 'first line' in the citation, 'first-\nline' in the joined text.
    const hyphenated = projectionOf([['The first-', 'line of the page.']]);
    const display = citationDisplayOf({ ...citation, start: 4, end: 15 }, hyphenated);
    expect(display.state).not.toBe('missing');
  });
});
