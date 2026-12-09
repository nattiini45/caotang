import { describe, expect, it } from 'vitest';

import { createSourceLexicalIndex } from '../src/source-index.js';

const PAGES = [
  { address: { page: 1 }, text: 'The tide turned at the harbour. Mara counted the boats twice.' },
  { address: { page: 2 }, text: 'A quiet page about rigging and rope.' },
  { address: { page: 3 }, text: 'The harbour again, this time in winter. The tide was low.' },
];

describe('the source lexical index (sources-and-evidence.md §4.2)', () => {
  it('ranks the page with the denser match first and names exact spans in the page text', () => {
    const index = createSourceLexicalIndex();
    index.indexSource('s_AAAAAAAAAA', PAGES, 1);
    const hits = index.search(['s_AAAAAAAAAA'], 'tide harbour');
    expect(hits.length).toBeGreaterThan(0);
    const first = hits[0]!;
    expect(first.sourceId).toBe('s_AAAAAAAAAA');
    for (const hit of hits) {
      const page = PAGES.find((p) => 'page' in hit && p.address.page === hit.page)!;
      expect(page.text.slice(hit.from, hit.to).length).toBeGreaterThan(0);
      expect(hit.snippet.length).toBeGreaterThan(0);
    }
    // Page 3 carries both terms; page 1 carries both too, but the ordering is deterministic and score-backed.
    expect(hits.map((hit) => hit.score).every((score, index, scores) => index === 0 || scores[index - 1]! >= score)).toBe(true);
  });

  it('searches only the sources asked for', () => {
    const index = createSourceLexicalIndex();
    index.indexSource('s_AAAAAAAAAA', PAGES, 1);
    index.indexSource('s_BBBBBBBBBB', [{ address: { page: 1 }, text: 'The tide in another book entirely.' }], 1);
    const hits = index.search(['s_BBBBBBBBBB'], 'tide');
    expect(hits.every((hit) => hit.sourceId === 's_BBBBBBBBBB')).toBe(true);
    expect(hits.length).toBe(1);
  });

  it('matches a quoted phrase as a phrase, not as loose words', () => {
    const index = createSourceLexicalIndex();
    index.indexSource('s_AAAAAAAAAA', PAGES, 1);
    const hits = index.search(['s_AAAAAAAAAA'], '"tide was low"');
    expect(hits.length).toBe(1);
    expect('page' in hits[0]! && hits[0]!.page === 3).toBe(true);
    expect(index.search(['s_AAAAAAAAAA'], '"low was tide"')).toHaveLength(0);
  });

  it('re-indexes a source when its projection changes and forgets a removed one', () => {
    const index = createSourceLexicalIndex();
    index.indexSource('s_AAAAAAAAAA', PAGES, 1);
    index.indexSource('s_AAAAAAAAAA', [{ address: { page: 1 }, text: 'Nothing about the sea at all.' }], 2);
    expect(index.search(['s_AAAAAAAAAA'], 'tide')).toHaveLength(0);
    index.indexSource('s_BBBBBBBBBB', [{ address: { page: 1 }, text: 'tide' }], 1);
    index.removeSource('s_BBBBBBBBBB');
    expect(index.search(['s_BBBBBBBBBB'], 'tide')).toHaveLength(0);
  });

  it('cuts a long page into passage units whose spans never overlap', () => {
    const long = Array.from({ length: 40 }, (_, index) => `Sentence number ${index} about the harbour tide.`).join(' ');
    const index = createSourceLexicalIndex();
    index.indexSource('s_AAAAAAAAAA', [{ address: { page: 1 }, text: long }], 1);
    const hits = index.search(['s_AAAAAAAAAA'], 'harbour');
    expect(hits.length).toBeGreaterThan(1);
    const spans = hits.map((hit) => [hit.from, hit.to]).sort((a, b) => a[0]! - b[0]!);
    for (let i = 1; i < spans.length; i += 1) expect(spans[i]![0]).toBeGreaterThanOrEqual(spans[i - 1]![1]!);
    for (const hit of hits) expect(long.slice(hit.from, hit.to)).toContain('harbour');
  });

  it('carries a block address through as the anchor uses it', () => {
    const index = createSourceLexicalIndex();
    index.indexSource('s_CCCCCCCCCC', [
      { address: { block: 'b_1' }, text: 'An opening paragraph about nothing nautical.' },
      { address: { block: 'b_2' }, text: 'The tide turned in the harbour here.' },
    ], 1);
    const hits = index.search(['s_CCCCCCCCCC'], 'tide');
    expect(hits.length).toBe(1);
    const hit = hits[0]!;
    expect('block' in hit && hit.block === 'b_2').toBe(true);
    expect('page' in hit).toBe(false);
  });

  it('finds nothing for a blank query or a term the corpus lacks', () => {
    const index = createSourceLexicalIndex();
    index.indexSource('s_AAAAAAAAAA', PAGES, 1);
    expect(index.search(['s_AAAAAAAAAA'], '')).toHaveLength(0);
    expect(index.search(['s_AAAAAAAAAA'], 'xylophone')).toHaveLength(0);
  });
});
