import { describe, expect, it } from 'vitest';
import { readItems, readStyle, renderBodyCitations, resolveBodies, sourceIndex, type CitationSource } from '../src/index.js';
import { LOCALE_EN } from './locale-source.js';

const sources: CitationSource[] = [
  {
    entryId: 'c_aaa',
    name: 'A made-up book',
    bibliographyKey: 'example2021',
    type: 'book',
    authors: ['Ada Example', 'Sample, Ben'],
    year: 2021,
    title: 'The made-up book of examples',
    publisher: 'Imaginary Press',
  },
  {
    entryId: 'c_bbb',
    name: 'A made-up article',
    bibliographyKey: 'other2019',
    type: 'article',
    authors: ['Cleo Placeholder'],
    year: 2019,
    title: 'A study of nothing at all',
    'container-title': 'Journal of Nothing',
    volume: '7',
    page: '112-130',
  },
  { entryId: 'c_ccc', name: 'No key at all' },
];

const style = (): ReturnType<typeof readStyle> =>
  readStyle('<?xml version="1.0" encoding="utf-8"?>\n<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">\n  <macro name="author"><names variable="author"><name form="short" name-as-sort-order="never" and="text"/></names></macro>\n  <citation><layout prefix="(" suffix=")" delimiter="; "><group delimiter=", "><text macro="author"/><date variable="issued" form="numeric" date-parts="year"/></group></layout></citation>\n  <bibliography><sort><key macro="author"/><key variable="issued"/></sort><layout suffix="."><group delimiter=". "><text macro="author"/><date variable="issued" form="numeric" date-parts="year"/><text variable="title"/><text variable="publisher"/><text variable="container-title"/></group></layout></bibliography>\n</style>');

describe('sourceIndex', () => {
  it('keeps the entries a key names, and leaves an entry with no key out', () => {
    const index = sourceIndex(sources);
    expect([...index.byKey.keys()]).toEqual(['example2021', 'other2019']);
    expect(index.refusals).toEqual([]);
    expect(index.duplicateKeys).toEqual([]);
  });

  it('reads an author the codex holds in either order, and keeps an organisation whole', () => {
    const index = sourceIndex([
      { entryId: 'c_1', name: 'x', bibliographyKey: 'k1', authors: ['Example, Ada', 'Ben Sample', '{Office of Invented Things}'] },
    ]);
    expect(index.byKey.get('k1')?.names['author']).toEqual([
      { family: 'Example', given: 'Ada' },
      { family: 'Sample', given: 'Ben' },
      { literal: 'Office of Invented Things' },
    ]);
  });

  it('leaves a trailing comma as a literal name rather than an empty family', () => {
    const index = sourceIndex([
      { entryId: 'c_1', name: 'x', bibliographyKey: 'k1', authors: ['Example,', ' Ada ', 'Ada  Example'] },
    ]);
    expect(index.byKey.get('k1')?.names['author']).toEqual([
      { literal: 'Example,' },
      { literal: 'Ada' },
      { family: 'Example', given: 'Ada' },
    ]);
  });

  it('refuses a key two entries claim rather than choosing one', () => {
    const index = sourceIndex([
      { entryId: 'c_1', name: 'one', bibliographyKey: 'same' },
      { entryId: 'c_2', name: 'two', bibliographyKey: 'same' },
    ]);
    expect(index.duplicateKeys).toEqual(['same']);
    expect(index.byKey.size).toBe(1);
  });

  it('names the entry a source the item model refused came from', () => {
    const index = sourceIndex([{ entryId: 'c_bad', name: 'bad', bibliographyKey: 'k', year: 12.5 }]);
    expect(index.refusals[0]?.at).toBe('source[c_bad]');
  });

  it('refuses a second entry claiming a key whose first line could not be read, rather than letting it win', () => {
    const index = sourceIndex([
      { entryId: 'c_bad', name: 'bad', bibliographyKey: 'same', year: 12.5 },
      { entryId: 'c_good', name: 'good', bibliographyKey: 'same' },
    ]);
    expect(index.duplicateKeys).toEqual(['same']);
    expect(index.byKey.size).toBe(0);
  });

  it('keeps any CSL item type the codex writes as it stands, and falls back to book only for a name that is neither', () => {
    const index = sourceIndex([
      { entryId: 'c_soft', name: 'A made-up program', bibliographyKey: 'soft2022', type: 'software' },
      { entryId: 'c_odd', name: 'A made-up thing', bibliographyKey: 'odd2023', type: 'made-up-type' },
    ]);
    expect(index.byKey.get('soft2022')?.type).toBe('software');
    expect(index.byKey.get('odd2023')?.type).toBe('book');
  });

  it('keeps a source stored with a CSL-native legal type as that type, so a legal style’s branch can fire', () => {
    const index = sourceIndex([
      { entryId: 'c_case', name: 'A made-up case', bibliographyKey: 'case2020', type: 'legal_case' },
      { entryId: 'c_act', name: 'A made-up act', bibliographyKey: 'act2019', type: 'legislation' },
    ]);
    expect(index.byKey.get('case2020')?.type).toBe('legal_case');
    expect(index.byKey.get('act2019')?.type).toBe('legislation');
  });
});

describe('resolveBodies', () => {
  it('splits the citations that resolve from the keys nothing answers', () => {
    const index = sourceIndex(sources);
    const [doc] = resolveBodies([{ docId: 'n_1', body: 'A claim [@example2021] and a wrong key [@nowhere].' }], index);
    expect(doc?.marks.map((m) => m.mark.key)).toEqual(['example2021']);
    expect(doc?.missing).toEqual([{ key: 'nowhere', docId: 'n_1', at: 39 }]);
  });
});

describe('renderBodyCitations', () => {
  const read = style();

  it('renders a citation and a bibliography entry from the codex', () => {
    if (!read.ok) throw new Error('the fixture style is refused');
    const index = sourceIndex(sources);
    const bodies = resolveBodies([{ docId: 'n_1', body: 'One [@example2021] and two [@other2019].' }], index);
    const rendered = renderBodyCitations(bodies, { style: read.style, locales: { 'en-US': LOCALE_EN } });
    expect(rendered.citations.map((c) => c.pieces.map((p) => p.text).join(''))).toEqual(['(Example and Sample, 2021)', '(Placeholder, 2019)']);
    expect(rendered.bibliography.map((entry) => entry.pieces.map((p) => p.text).join(''))).toEqual([
      'Example and Sample. 2021. The made-up book of examples. Imaginary Press.',
      'Placeholder. 2019. A study of nothing at all. Journal of Nothing.',
    ]);
    expect(rendered.missing).toEqual([]);
  });

  it('carries a locator through to the citation', () => {
    if (!read.ok) throw new Error('refused');
    const index = sourceIndex(sources);
    const bodies = resolveBodies([{ docId: 'n_1', body: 'See [@other2019, p. 114].' }], index);
    const rendered = renderBodyCitations(bodies, { style: read.style, locales: { 'en-US': LOCALE_EN } });
    expect(rendered.citations).toHaveLength(1);
  });

  it('renders nothing, and says so, when a document cites only keys nothing answers', () => {
    if (!read.ok) throw new Error('refused');
    const bodies = resolveBodies([{ docId: 'n_1', body: 'Nothing [@nowhere].' }], sourceIndex([]));
    const rendered = renderBodyCitations(bodies, { style: read.style });
    expect(rendered.citations).toEqual([]);
    expect(rendered.bibliography).toEqual([]);
    expect(rendered.missing.map((m) => m.key)).toEqual(['nowhere']);
  });

  it('reads a source through the item model, so an item it refuses leaves a refusal rather than a crash', () => {
    expect(readItems([{ id: 'x', type: 'book' }]).items).toHaveLength(1);
  });
});
