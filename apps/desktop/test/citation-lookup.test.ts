/**
 * The manuscript citation lookup (sources-and-evidence.md §5.6): `[@key, S. 42]` in a scene resolves the key to the
 * shelf source and the locator to the annotations on that page — one opens the reader at it, several open the picker,
 * none opens the page with its note. A lookup, not a check: nothing here verifies anything.
 */
import { describe, expect, it, vi } from 'vitest';

import type { Source, SourceAnnotation } from '@caotang/sources';

import {
  citationMarkAt,
  lookupManuscriptCitation,
  pageNumberOfLocator,
  resolveManuscriptCitation,
} from '../src/components/citation-lookup.js';

function source(overrides: Partial<Source> & { readonly id: string }): Source {
  return {
    title: 'A source',
    kind: 'book',
    addedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as Source;
}

function annotation(id: string, sourceId: string, page: number, from = 0): SourceAnnotation {
  return {
    id,
    sourceId,
    kind: 'citation',
    anchor: {
      address: { page },
      from,
      to: from + 10,
      exact: 'the quote',
      prefix: '',
      suffix: '',
      sourceSha: 'sha',
      textSha: 'text',
    },
    origin: 'writer',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('pageNumberOfLocator', () => {
  it('reads a bare number, a page label and the German Seite label as the 1-based page', () => {
    expect(pageNumberOfLocator('42')).toBe(42);
    expect(pageNumberOfLocator('p. 42')).toBe(42);
    expect(pageNumberOfLocator('S. 42')).toBe(42);
    expect(pageNumberOfLocator('pp. 42–45')).toBe(42);
  });

  it('reads nothing when the locator has no number', () => {
    expect(pageNumberOfLocator(undefined)).toBeUndefined();
    expect(pageNumberOfLocator('')).toBeUndefined();
    expect(pageNumberOfLocator('introduction')).toBeUndefined();
  });
});

describe('citationMarkAt', () => {
  const body = 'A claim [@doe2020, S. 42] and more [@roe1999] here.';

  it('finds the mark a collapsed caret sits inside, brackets included', () => {
    const mark = citationMarkAt(body, { from: 12, to: 12 });
    expect(mark?.key).toBe('doe2020');
    expect(mark?.locator).toBe('S. 42');
  });

  it('finds none for a selection across two citations, which names no single one', () => {
    expect(citationMarkAt(body, { from: 8, to: body.indexOf('roe1999') + 3 })).toBeUndefined();
  });

  it('finds the mark a selection overlaps, and nothing outside one', () => {
    expect(citationMarkAt(body, { from: 8, to: 11 })?.key).toBe('doe2020');
    expect(citationMarkAt(body, { from: 0, to: 5 })).toBeUndefined();
    expect(citationMarkAt(body, { from: 36, to: 44 })?.key).toBe('roe1999');
  });

  it('skips citations inside code', () => {
    const coded = '`[@doe2020]` in a span';
    expect(citationMarkAt(coded, { from: 3, to: 5 })).toBeUndefined();
  });
});

describe('lookupManuscriptCitation', () => {
  const shelf = [
    source({ id: 's_doe', bibliographyKey: 'doe2020', text: { artifact: 'sources/s_doe.text.json', sha256: 'x', pages: 100 } as never }),
    source({ id: 's_scan', bibliographyKey: 'scan2021' }),
  ];
  const notes = [
    annotation('h_aaaaaaaaaa', 's_doe', 41, 10),
    annotation('h_bbbbbbbbbb', 's_doe', 41, 30),
    annotation('h_cccccccccc', 's_doe', 42, 5),
  ];

  it('answers unknown-key when no source carries the key', () => {
    expect(lookupManuscriptCitation({ key: 'nobody', locator: 'S. 42' }, shelf, notes)).toEqual({ kind: 'unknown-key' });
  });

  it('answers no-projection when the source has no reading projection', () => {
    expect(lookupManuscriptCitation({ key: 'scan2021', locator: 'S. 42' }, shelf, notes)).toEqual({ kind: 'no-projection', sourceId: 's_scan' });
  });

  it('answers no-locator for a bare key or a locator without a number', () => {
    expect(lookupManuscriptCitation({ key: 'doe2020' }, shelf, notes)).toEqual({ kind: 'no-locator', sourceId: 's_doe' });
    expect(lookupManuscriptCitation({ key: 'doe2020', locator: 'introduction' }, shelf, notes)).toEqual({ kind: 'no-locator', sourceId: 's_doe' });
  });

  it('answers pick in reading order when several annotations sit on the page', () => {
    const outcome = lookupManuscriptCitation({ key: 'doe2020', locator: 'S. 42' }, shelf, notes);
    // The locator's 42 is the 1-based page; the anchors address the 0-based page 41.
    expect(outcome.kind).toBe('pick');
    if (outcome.kind !== 'pick') return;
    expect(outcome.sourceId).toBe('s_doe');
    expect(outcome.page).toBe(42);
    expect(outcome.annotations.map((entry) => entry.id)).toEqual(['h_aaaaaaaaaa', 'h_bbbbbbbbbb']);
  });

  it('answers open when exactly one annotation sits on the page', () => {
    const outcome = lookupManuscriptCitation({ key: 'doe2020', locator: 'S. 43' }, shelf, notes);
    expect(outcome).toEqual({ kind: 'open', sourceId: 's_doe', page: 43, annotationId: 'h_cccccccccc' });
  });

  it('answers none when the page carries no annotation', () => {
    expect(lookupManuscriptCitation({ key: 'doe2020', locator: 'S. 7' }, shelf, notes)).toEqual({ kind: 'none', sourceId: 's_doe', page: 7 });
  });

  it('counts highlights beside citations, because the page note speaks of what is highlighted', () => {
    const highlight = { ...annotation('h_dddddddddd', 's_doe', 6, 3), kind: 'highlight' as const };
    const outcome = lookupManuscriptCitation({ key: 'doe2020', locator: 'S. 7' }, shelf, [...notes, highlight]);
    expect(outcome).toEqual({ kind: 'open', sourceId: 's_doe', page: 7, annotationId: 'h_dddddddddd' });
  });

  it('answers out-of-range when the locator is past the source\'s page count', () => {
    expect(lookupManuscriptCitation({ key: 'doe2020', locator: 'S. 101' }, shelf, notes)).toEqual({ kind: 'out-of-range', sourceId: 's_doe' });
    expect(lookupManuscriptCitation({ key: 'doe2020', locator: 'p. 42' }, [source({ id: 's_one', bibliographyKey: 'doe2020', text: { pages: 1 } as never })], notes)).toEqual({ kind: 'out-of-range', sourceId: 's_one' });
  });

  it('answers out-of-range for a page number that is not a safe integer', () => {
    expect(lookupManuscriptCitation({ key: 'doe2020', locator: 'S. 9007199254740993' }, shelf, notes)).toEqual({ kind: 'out-of-range', sourceId: 's_doe' });
  });

  it('accepts the last page the source has', () => {
    expect(lookupManuscriptCitation({ key: 'doe2020', locator: 'S. 100' }, shelf, notes)).toEqual({ kind: 'none', sourceId: 's_doe', page: 100 });
  });

  it('answers ambiguous-key when two sources share the bibliography key, in either shelf order', () => {
    const first = source({ id: 's_first', bibliographyKey: 'doe2020', text: { pages: 100 } as never });
    const second = source({ id: 's_second', bibliographyKey: 'doe2020', text: { pages: 100 } as never });
    expect(lookupManuscriptCitation({ key: 'doe2020', locator: 'S. 42' }, [first, second], notes)).toEqual({ kind: 'ambiguous-key' });
    expect(lookupManuscriptCitation({ key: 'doe2020', locator: 'S. 42' }, [second, first], notes)).toEqual({ kind: 'ambiguous-key' });
  });

  it('answers ambiguous-key before checking a projection when two sources share the key', () => {
    const withText = source({ id: 's_a', bibliographyKey: 'dup', text: { pages: 100 } as never });
    const noText = source({ id: 's_b', bibliographyKey: 'dup' });
    expect(lookupManuscriptCitation({ key: 'dup', locator: 'S. 1' }, [withText, noText], notes)).toEqual({ kind: 'ambiguous-key' });
    expect(lookupManuscriptCitation({ key: 'dup', locator: 'S. 1' }, [noText, withText], notes)).toEqual({ kind: 'ambiguous-key' });
  });
});

describe('resolveManuscriptCitation', () => {
  const uncounted = source({ id: 's_one', bibliographyKey: 'doe2020', text: { extractor: 'pdf', sha256: 'sha', extractedAt: '2026-01-01T00:00:00.000Z' } });
  const onePage = () => Promise.resolve(1);

  it('takes a missing page count from the projection, so a page past the end is refused', async () => {
    await expect(resolveManuscriptCitation({ key: 'doe2020', locator: 'S. 42' }, [uncounted], [], onePage)).resolves.toEqual({ kind: 'out-of-range', sourceId: 's_one' });
    await expect(resolveManuscriptCitation({ key: 'doe2020', locator: 'S. 1' }, [uncounted], [], onePage)).resolves.toEqual({ kind: 'none', sourceId: 's_one', page: 1 });
  });

  it('opens nothing when the count cannot be read', async () => {
    await expect(resolveManuscriptCitation({ key: 'doe2020', locator: 'S. 1' }, [uncounted], [], () => Promise.resolve(undefined))).resolves.toEqual({ kind: 'no-projection', sourceId: 's_one' });
  });
});

describe('a source read in blocks', () => {
  const web = source({ id: 's_CCCCCCCCCC', kind: 'html', bibliographyKey: 'doe2020', text: { extractor: 'html', sha256: 'sha', extractedAt: '2026-01-01T00:00:00.000Z', blocks: 3 } });
  const refused = { kind: 'no-pages', sourceId: web.id };

  it('opens nothing from a page locator or a bare key, because nothing in the citation names a block', () => {
    expect(lookupManuscriptCitation({ key: 'doe2020', locator: 'S. 1' }, [web], [])).toEqual(refused);
    expect(lookupManuscriptCitation({ key: 'doe2020' }, [web], [])).toEqual(refused);
  });

  it('reads no projection to count pages it cannot have', async () => {
    const readPageCount = vi.fn(async () => undefined);
    await expect(resolveManuscriptCitation({ key: 'doe2020', locator: 'S. 1' }, [web], [], readPageCount)).resolves.toEqual(refused);
    expect(readPageCount).not.toHaveBeenCalled();
  });
});
