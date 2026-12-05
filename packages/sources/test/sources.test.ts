import { describe, expect, it } from 'vitest';
import {
  dehyphenated,
  joined,
  parseSourcesFile,
  verifyAnchor,
  type ReadingProjection,
  type SourceAnchor,
} from '@caotang/sources';

const PROJECTION: ReadingProjection = {
  version: 1,
  extractor: 'test',
  pages: [
    { width: 612, height: 792, lines: ['A plain sentence.', 'Another line.'] },
    { width: 612, height: 792, lines: ['The first line of the page.', 'The second, with a hy-', 'phenated break.'] },
  ],
};

function anchor(exact: string, from = 0, page = 0): SourceAnchor {
  return {
    address: { page },
    from,
    to: from + exact.length,
    exact,
    prefix: '',
    suffix: '',
    sourceSha: 'ABC',
    textSha: 'DEF',
  };
}

describe('the reading projection', () => {
  it('joins lines with one collapsed whitespace run without folding characters', () => {
    expect(joined(['ß stays', '  and   spacing   collapses', '“curly” ≠ "straight"'])).toBe('ß stays and spacing collapses “curly” ≠ "straight"');
  });

  it('removes only a lowercase hyphenated line break in the fallback projection', () => {
    expect(dehyphenated(['a hy-', 'phenated word'])).toBe('a hyphenated word');
    expect(dehyphenated(['a hy-', 'Phenated word'])).toBe('a hy- Phenated word');
    expect(dehyphenated(['em—dash', 'continues'])).toBe('em—dash continues');
  });
});

describe('verifyAnchor', () => {
  it('verifies an exact quote at its stored range', () => {
    const exact = 'A plain sentence.';
    expect(verifyAnchor(anchor(exact), PROJECTION, 'ABC')).toMatchObject({ status: 'verified' });
  });

  it('moves a quote found once near its old offset', () => {
    const exact = 'Another line.';
    const moved = verifyAnchor({ ...anchor(exact, 2), exact }, PROJECTION, 'ABC');
    expect(moved.status).toBe('moved');
    expect(moved.anchor).toMatchObject({ from: 18, to: 31 });
  });

  it('rewrites a unique dehyphenated match in joined-projection coordinates', () => {
    const exact = 'with a hyphenated break.';
    const result = verifyAnchor({ ...anchor(exact, 0, 1), exact }, PROJECTION, 'ABC');
    expect(result.status).toBe('moved');
    expect(result.anchor).toMatchObject({ from: 40, to: 66, exact: 'with a hy- phenated break.' });
  });

  it('returns every candidate for a repeated quote, never the first one', () => {
    const repeated: ReadingProjection = {
      version: 1,
      extractor: 'test',
      pages: [{ width: 1, height: 1, lines: ['same words. middle same words. end'] }],
    };
    const result = verifyAnchor(anchor('same words.', 5), repeated, 'ABC');
    expect(result.status).toBe('ambiguous');
    expect(result.candidates).toEqual([
      { address: { page: 0 }, from: 0, to: 11 },
      { address: { page: 0 }, from: 19, to: 30 },
    ]);
  });

  it('never verifies against changed source bytes', () => {
    expect(verifyAnchor(anchor('A plain sentence.'), PROJECTION, 'OTHER')).toMatchObject({ status: 'missing' });
  });

  it('reports a missing address as missing', () => {
    expect(verifyAnchor(anchor('anything', 0, 99), PROJECTION, 'ABC')).toMatchObject({ status: 'missing' });
  });

  it('verifies a block-addressed projection by the same rules', () => {
    const blocks: ReadingProjection = { version: 1, extractor: 'test', blocks: [{ id: 'b_3', lines: ['block text here'] }] };
    const blockAnchor = { ...anchor('block text'), address: { block: 'b_3' } };
    expect(verifyAnchor(blockAnchor, blocks, 'ABC')).toMatchObject({ status: 'verified' });
  });
});

describe('sources.json reading', () => {
  it('keeps unknown root, source and annotation fields through serialization', () => {
    const text = JSON.stringify({
      version: 1,
      futureRoot: { keep: true },
      sources: [{ id: 's_0123456789', kind: 'pdf', title: 'Paper', origin: { importedAt: '2026-01-01T00:00:00.000Z', via: 'file' }, addedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', futureField: 3 }],
      annotations: [],
    });
    const parsed = parseSourcesFile(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.sources).toHaveLength(1);
    expect(parsed.serialize()).toBe(text);
  });

  it('reports an unreadable entry without dropping it', () => {
    const parsed = parseSourcesFile(JSON.stringify({ version: 1, sources: [{ unexpected: true }], annotations: [] }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.sources).toEqual([]);
    expect(parsed.unreadableSources).toHaveLength(1);
    expect(parsed.serialize()).toContain('unexpected');
  });

  it('declines a file that is not JSON without rewriting it', () => {
    const parsed = parseSourcesFile('{not json');
    expect(parsed).toMatchObject({ ok: false, declined: true });
  });
});
