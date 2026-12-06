import { describe, expect, it } from 'vitest';
import type { ProjectionPage } from '../src/projection.js';
import {
  dehyphenated,
  joined,
  parseSourcesFile,
  verifyAnchor,
  type ReadingProjection,
  type SourceAnchor,
} from '../src/index.js';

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

  it('types the item boxes a PDF page projection carries', () => {
    const page: ProjectionPage = {
      width: 612,
      height: 792,
      lines: ['The first line.'],
      items: [{ line: 0, text: 'The first line.', x: 0.1, y: 0.2, w: 0.3, h: 0.02 }],
    };
    expect(page.items?.[0]).toMatchObject({ line: 0, x: 0.1, y: 0.2, w: 0.3, h: 0.02 });
  });

  it('removes only a lowercase hyphenated line break in the fallback projection', () => {
    expect(dehyphenated(['a hy-', 'phenated word'])).toBe('a hyphenated word');
    expect(dehyphenated(['a hy-', 'Phenated word'])).toBe('a hy- Phenated word');
    expect(dehyphenated(['em—dash', 'continues'])).toBe('em—dash continues');
    expect(dehyphenated(['a soft\u00adhyphen', 'continues'])).toBe('a soft\u00adhyphen continues');
    expect(dehyphenated(['a hy-', '\u00a0phenated word'])).toBe('a hy- phenated word');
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

  it('maps a dehyphenated match faithfully when whitespace collapsing moved the offsets', () => {
    const lines = ['noise  with   spaces ', 'start hy-', 'phenated finish'];
    const projection: ReadingProjection = { version: 1, extractor: 'test', pages: [{ width: 1, height: 1, lines }] };
    const exact = 'start hyphenated finish';
    const result = verifyAnchor({ ...anchor(exact, 0, 0), exact }, projection, 'ABC');
    expect(result.status).toBe('moved');
    const text = joined(lines);
    expect(result.anchor?.exact).toBe(text.slice(result.anchor?.from ?? 0, result.anchor?.to ?? 0));
  });

  it('moves a quote exactly 1,900 characters from its old offset', () => {
    const exact = 'move me';
    const projection: ReadingProjection = { version: 1, extractor: 'test', pages: [{ width: 1, height: 1, lines: [`${'x'.repeat(1_900)}${exact}`] }] };
    expect(verifyAnchor(anchor(exact, 0, 0), projection, 'ABC')).toMatchObject({ status: 'moved', anchor: { from: 1_900 } });
  });

  it('recomputes prefix and suffix when a quote moves', () => {
    const exact = 'Another line.';
    const result = verifyAnchor({ ...anchor(exact, 2), exact }, PROJECTION, 'ABC');
    expect(result.anchor).toMatchObject({ prefix: 'A plain sentence. ', suffix: '' });
  });

  it('returns up to three similarity candidates when a quote has drifted', () => {
    const projection: ReadingProjection = {
      version: 1,
      extractor: 'test',
      pages: [{ width: 1, height: 1, lines: ['The cohort was measured on a different denominator in 2021.'] }],
    };
    const exact = 'The cohort was measured on the same denominator in 2021.';
    const result = verifyAnchor(anchor(exact, 0, 0), projection, 'ABC');
    expect(result.status).toBe('drifted');
    expect(result.candidates?.length).toBeGreaterThan(0);
    expect(result.candidates?.[0]).toMatchObject({ address: { page: 0 }, from: 0 });
  });

  it('returns exactly three exhaustion candidates when three passages are nearest', () => {
    const exact = 'The cohort was measured on the same denominator in 2021.';
    const projection: ReadingProjection = {
      version: 1,
      extractor: 'test',
      pages: [1, 2, 3].map((page) => ({ width: 1, height: 1, lines: [`The cohort was measured on a different denominator in 202${page}.`] })),
    };
    const result = verifyAnchor(anchor(exact, 0, 0), projection, 'ABC');
    expect(result.status).toBe('drifted');
    expect(result.candidates).toHaveLength(3);
  });

  it('writes the current projection hash onto a moved anchor', () => {
    const exact = 'Another line.';
    const result = verifyAnchor({ ...anchor(exact, 2), exact }, PROJECTION, 'ABC', 'NEW-TEXT-SHA');
    expect(result.anchor?.textSha).toBe('NEW-TEXT-SHA');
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
    expect(parsed.serialize()).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
  });

  it('reports an unreadable entry without dropping it', () => {
    const parsed = parseSourcesFile(JSON.stringify({ version: 1, sources: [{ unexpected: true }], annotations: [] }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.sources).toEqual([]);
    expect(parsed.unreadableSources).toHaveLength(1);
    expect(parsed.serialize()).toContain('unexpected');
  });


  it('reports unknown source and annotation shapes as unreadable', () => {
    const source = { id: 's_0123456789', kind: 'future-kind', title: 'Paper', origin: { importedAt: '2026-01-01T00:00:00.000Z', via: 'file' }, addedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const annotation = { id: 'h_0123456789', sourceId: 's_0123456789', kind: 'highlight', anchor: {}, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    const parsed = parseSourcesFile(JSON.stringify({ version: 1, sources: [source], annotations: [annotation] }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.sources).toEqual([]);
    expect(parsed.unreadableSources).toHaveLength(1);
    expect(parsed.annotations).toEqual([]);
    expect(parsed.unreadableAnnotations).toHaveLength(1);
  });

  it('reports a non-array entries field instead of reading it as empty', () => {
    const parsed = parseSourcesFile(JSON.stringify({ version: 1, sources: { unexpected: true }, annotations: [] }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.unreadableSources).toHaveLength(1);
    expect(parsed.unreadableSources[0]).toMatchObject({ index: -1 });
  });

  it('declines a file that is not JSON without rewriting it', () => {
    const parsed = parseSourcesFile('{not json');
    expect(parsed).toMatchObject({ ok: false, declined: true });
  });
});
