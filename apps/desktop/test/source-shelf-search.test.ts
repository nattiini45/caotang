/** Shelf-wide passage search: the pure matching every projection shares (sources-and-evidence.md §2.7). */

import { describe, expect, it } from 'vitest';

import { searchProjectionBlocks, searchProjectionPages } from '../src/components/source-shelf-model.js';

const pages = [
  { lines: ['Shared passage on every page.', 'A second line.'] },
  { lines: ['Shared passage on every page.', 'Something else entirely.'] },
  { lines: ['Nothing here.'] },
];

describe('searchProjectionPages', () => {
  it('returns one hit per matching page with the matching line as its snippet', () => {
    const hits = searchProjectionPages('s_XXXXXXXXXX', pages, 'shared passage');
    expect(hits).toEqual([
      { sourceId: 's_XXXXXXXXXX', address: { page: 0 }, snippet: 'Shared passage on every page.' },
      { sourceId: 's_XXXXXXXXXX', address: { page: 1 }, snippet: 'Shared passage on every page.' },
    ]);
  });

  it('matches without regard to case and across a hyphenated line break', () => {
    expect(searchProjectionPages('s_XXXXXXXXXX', [{ lines: ['a hy-', 'phenated break.'] }], 'HYPHENATED')).toHaveLength(1);
  });

  it('returns no hits for a blank query or no match', () => {
    expect(searchProjectionPages('s_XXXXXXXXXX', pages, '')).toEqual([]);
    expect(searchProjectionPages('s_XXXXXXXXXX', pages, 'nowhere')).toEqual([]);
  });
});

describe('searchProjectionBlocks', () => {
  const blocks = [
    { id: 'b_1', lines: ['The first paragraph of the study.'] },
    { id: 'b_2', lines: ['The second paragraph, with more to say.'] },
  ];

  it('returns one hit per matching block addressed by the block id', () => {
    expect(searchProjectionBlocks('s_XXXXXXXXXX', blocks, 'paragraph')).toEqual([
      { sourceId: 's_XXXXXXXXXX', address: { block: 'b_1' }, snippet: 'The first paragraph of the study.' },
      { sourceId: 's_XXXXXXXXXX', address: { block: 'b_2' }, snippet: 'The second paragraph, with more to say.' },
    ]);
  });

  it('returns no hits for a blank query or no match', () => {
    expect(searchProjectionBlocks('s_XXXXXXXXXX', blocks, '')).toEqual([]);
    expect(searchProjectionBlocks('s_XXXXXXXXXX', blocks, 'nowhere')).toEqual([]);
  });

  it('matches the normalized block text the reader displays, with the query normalized the same way', () => {
    const spaced = [{ id: 'b_3', lines: ['red   tide'] }];
    const expected = [{ sourceId: 's_XXXXXXXXXX', address: { block: 'b_3' }, snippet: 'red tide' }];
    expect(searchProjectionBlocks('s_XXXXXXXXXX', spaced, 'red tide')).toEqual(expected);
    expect(searchProjectionBlocks('s_XXXXXXXXXX', spaced, '  red   tide  ')).toEqual(expected);
  });
});
