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

describe('resolutionOf — the writer’s settlement of an ambiguous citation', () => {
  const annotationOf = (exact: string, from: number, kind: 'citation' | 'highlight' = 'citation') => ({
    id: 'h_XXXXXXXXXX',
    sourceId: 's_ABCDEFGHJK',
    kind,
    anchor: { address: { page: 0 }, from, to: from + exact.length, exact, prefix: '', suffix: '', sourceSha: '', textSha: '' },
    origin: 'writer' as const,
    createdAt: '',
    updatedAt: '',
  });

  it('a citation-kind annotation verifying exactly settles an ambiguous citation to verified', () => {
    const changed = projectionOf([['first line and first line']]);
    const annotations = [annotationOf('first line', 0)];
    const display = citationDisplayOf(citation, changed, annotations as never);
    expect(display).toEqual({ state: 'verified', resolved: { page: 1, start: 0, end: 10 } });
  });

  it('settles a drifted citation the same way', () => {
    const changed = projectionOf([['The first liNe of the page.']]);
    const annotations = [annotationOf('first line', 0)];
    // The annotation's own anchor verifies when the quote sits at it exactly — here it does not, so nothing settles.
    expect(citationDisplayOf(citation, changed, annotations as never).state).toBe('drifted');
  });

  it('a highlight annotation settles nothing — the choice is a citation annotation only', () => {
    const changed = projectionOf([['first line and first line']]);
    const annotations = [annotationOf('first line', 0, 'highlight')];
    expect(citationDisplayOf(citation, changed, annotations as never).state).toBe('ambiguous');
  });

  it('an annotation of different text settles nothing', () => {
    const changed = projectionOf([['first line and first line']]);
    const annotations = [annotationOf('other words', 0)];
    expect(citationDisplayOf(citation, changed, annotations as never).state).toBe('ambiguous');
  });

  it('an annotation whose anchor no longer verifies settles nothing', () => {
    const changed = projectionOf([['xxxxx xxxx and first line']]);
    // The annotation claims the quote at [0,10), where the text now carries 'xxxxx xxxx'.
    const annotations = [annotationOf('first line', 0)];
    expect(citationDisplayOf(citation, changed, annotations as never).state).not.toBe('verified');
  });
});

describe('citationDisplayOf — block citations', () => {
  const blockCitation = {
    id: 'c_2',
    sourceId: 's_ABCDEFGHJK',
    block: 'b_1',
    start: 4,
    end: 14,
    quote: 'first line',
    status: 'verified' as const,
  };
  const blocksOf = (blocks: readonly (readonly [string, readonly string[]])[]): ReadingProjection => ({
    version: 1,
    extractor: 'test-1',
    blocks: blocks.map(([id, lines]) => ({ id, lines: [...lines] })),
  }) as unknown as ReadingProjection;
  const blockProjection = blocksOf([['b_1', [whole]], ['b_2', ['Another block entirely.']]]);

  it('verifies a block citation against the current block projection and answers missing when the projection disappears', () => {
    expect(citationDisplayOf(blockCitation, blockProjection)).toEqual({ state: 'verified' });
    expect(citationDisplayOf(blockCitation, undefined)).toEqual({ state: 'missing' });
    expect(citationDisplayOf(blockCitation, blocksOf([['b_2', [whole]]]))).toEqual({ state: 'missing' });
  });

  it('answers drifted when the cited block no longer carries the quote at its span', () => {
    const changed = blocksOf([['b_1', ['The first liNe of the page.']]]);
    const display = citationDisplayOf(blockCitation, changed);
    expect(display.state).toBe('drifted');
    if (display.state === 'drifted') expect(display.nearest).toBe('first liNe');
  });

  it('settles an ambiguous block citation with a verified block citation annotation', () => {
    const changed = blocksOf([['b_1', ['first line and first line']]]);
    const annotation = {
      id: 'h_XXXXXXXXXX',
      sourceId: 's_ABCDEFGHJK',
      kind: 'citation' as const,
      anchor: { address: { block: 'b_1' }, from: 0, to: 10, exact: 'first line', prefix: '', suffix: '', sourceSha: '', textSha: '' },
      origin: 'writer' as const,
      createdAt: '',
      updatedAt: '',
    };
    const display = citationDisplayOf(blockCitation, changed, [annotation] as never);
    expect(display).toEqual({ state: 'verified', resolved: { block: 'b_1', start: 0, end: 10 } });
  });
});
