/**
 * Section limits (goals-progress §11): what a limited goal counts, with each exclusion, and the estimated-pages metric.
 */
import { describe, expect, it } from 'vitest';

import {
  LIMIT_WORDS_PER_PAGE,
  addDocument,
  addFolder,
  countBody,
  createEmptyManifest,
  createProjectState,
  limitBodyText,
  sectionLimitCount,
  type ProjectState,
} from '../src/index.js';

const T = new Date('2026-10-08T09:00:00.000Z');
const CHAPTER = 'n_CHAPTR0001';
const BODY = 'n_BODY000001';
const REFFOLDER = 'n_RFOLD00001';
const APNDX = 'n_APNDX00001';
const REFSDOC = 'n_REFDOC0001';

/** A chapter with one body under it, a references folder and an appendix document, all inside the chapter. */
function state(): ProjectState {
  const s = createProjectState(createEmptyManifest('Limits', T));
  addFolder(s, { parentId: 'manuscript', title: 'Chapter 1', now: T, id: CHAPTER });
  addDocument(s, { parentId: CHAPTER, title: 'Body', body: 'one two three', now: T, id: BODY });
  addFolder(s, { parentId: CHAPTER, title: 'References', now: T, id: REFFOLDER });
  const refs = s.manifest.tree.find((node) => node.id === REFFOLDER);
  if (refs !== undefined) refs.keywords = ['references'];
  addDocument(s, { parentId: REFFOLDER, title: 'Bibliography', body: 'four five six seven', now: T, id: REFSDOC });
  addDocument(s, { parentId: CHAPTER, title: 'Appendix A', body: 'eight nine ten', now: T, id: APNDX, keywords: ['appendix'] });
  return s;
}

describe('the text a limited goal counts (goals-progress §11)', () => {
  it('leaves footnote definitions and markers out when footnotes are excluded', () => {
    const body = 'The claim stands.[^1]\n\n[^1]: The source for it.\n    A continuation line.';
    expect(limitBodyText(body, ['footnotes']).trim()).toBe('The claim stands.');
    expect(limitBodyText(body, []).trim()).toContain('The source for it.');
  });

  it('leaves an image caption out when captions are excluded, keeping alt text and destination', () => {
    const body = 'A view ![the harbour](../assets/a_1.png "The harbour at dawn") here.';
    expect(limitBodyText(body, ['captions'])).toContain('![the harbour](../assets/a_1.png)');
    expect(limitBodyText(body, ['captions'])).not.toContain('dawn');
    expect(limitBodyText(body, [])).toContain('The harbour at dawn');
  });

  it('removes a footnote marker with no word boundary, so a word before a full stop stays one word', () => {
    const body = 'word[^1].';
    expect(limitBodyText(body, ['footnotes'])).toBe('word.');
    expect(countBody(limitBodyText(body, ['footnotes'])).words).toBe(1);
    const state = createProjectState(createEmptyManifest('Limits', T));
    addFolder(state, { parentId: 'manuscript', title: 'Pages', now: T, id: CHAPTER });
    addDocument(state, { parentId: CHAPTER, title: 'Body', body: Array.from({ length: LIMIT_WORDS_PER_PAGE }, () => 'word[^1].').join(' '), now: T, id: BODY });
    expect(sectionLimitCount(state, CHAPTER, 'words', ['footnotes'])).toBe(LIMIT_WORDS_PER_PAGE);
    expect(sectionLimitCount(state, CHAPTER, 'pages', ['footnotes'])).toBe(1);
  });

  it('keeps literal footnote syntax in code and escaped text', () => {
    const escaped = 'An escaped \\[^1] marker.';
    expect(limitBodyText(escaped, ['footnotes'])).toBe(escaped);
    const fenced = ['Before.', '', '```', '[^example]: several ordinary words', '```', '', 'After.'].join('\n');
    expect(limitBodyText(fenced, ['footnotes'])).toBe(fenced);
    const inline = 'The token `[^1]` and ``[^note]: words`` stay literal.';
    expect(limitBodyText(inline, ['footnotes'])).toBe(inline);
  });

  it('leaves out the caption of a reference-style image, keeping alt text, destination and unrelated link definitions', () => {
    const body = 'See ![Map][map] and [the guide][guide].\n\n[map]: map.png "A long caption"\n[guide]: guide.html "Guide title"';
    const counted = limitBodyText(body, ['captions']);
    expect(counted).toContain('![Map][map]');
    expect(counted).toContain('[map]: map.png');
    expect(counted).not.toContain('A long caption');
    expect(counted).toContain('[guide]: guide.html "Guide title"');
    const collapsed = '![Map][]\n\n[map]: map.png \'Short caption\'';
    expect(limitBodyText(collapsed, ['captions'])).not.toContain('Short caption');
    expect(limitBodyText(collapsed, ['captions'])).toContain('[map]: map.png');
  });

  it('keeps an escaped image opener literal and counts a real image after an escaped backslash', () => {
    const escaped = 'Not an image \\![map](map.png "three ordinary words") here.';
    expect(limitBodyText(escaped, ['captions'])).toBe(escaped);
    const even = 'A real image \\\\![map](map.png "hidden caption") here.';
    expect(limitBodyText(even, ['captions'])).toContain('![map](map.png)');
    expect(limitBodyText(even, ['captions'])).not.toContain('hidden caption');
  });

  it('handles balanced parentheses in an inline image destination before its caption', () => {
    const body = 'A map ![Map](map(1).png "A long caption") here.';
    const counted = limitBodyText(body, ['captions']);
    expect(counted).toContain('![Map](map(1).png)');
    expect(counted).not.toContain('A long caption');
  });

  it('reads a shortcut image before a separate link as its own label', () => {
    const body = '![Map] [guide]\n\n[map]: map.png "Map caption"\n[guide]: guide.html "Guide title"';
    const counted = limitBodyText(body, ['captions']);
    expect(counted).not.toContain('Map caption');
    expect(counted).toContain('[map]: map.png');
    expect(counted).toContain('[guide]: guide.html "Guide title"');
  });

  it('protects an inline code span across a soft line break', () => {
    const body = 'Example \u0060[^1] is literal\nand so is [^2]\u0060 end.';
    expect(limitBodyText(body, ['footnotes'])).toBe(body);
  });

  it('recognizes an image whose alt text contains an inline code span', () => {
    const body = 'See ![the \u0060map\u0060](map.png "A long caption") here.';
    const counted = limitBodyText(body, ['captions']);
    expect(counted).not.toContain('A long caption');
    expect(counted).toContain('![the \u0060map\u0060](map.png)');
  });

  it('leaves out a reference caption on a continuation line', () => {
    const body = '![Map][map]\n\n[map]: map.png\n  "A continuation caption"';
    const counted = limitBodyText(body, ['captions']);
    expect(counted).not.toContain('continuation caption');
    expect(counted).toContain('[map]: map.png');
    const spanning = '![Map][map]\n\n[map]: map.png "A long\n  caption over lines"';
    const countedSpanning = limitBodyText(spanning, ['captions']);
    expect(countedSpanning).not.toContain('caption over lines');
    expect(countedSpanning).toContain('[map]: map.png');
  });

  it('strips only the first matching reference definition title', () => {
    const duplicate = '![Map][map]\n\n[map]: first.png "First caption"\n[map]: second.png "Second caption"';
    const counted = limitBodyText(duplicate, ['captions']);
    expect(counted).not.toContain('First caption');
    expect(counted).toContain('second.png "Second caption"');
    const titleless = '![Map][map]\n\n[map]: first.png\n[map]: second.png "Second caption"';
    expect(limitBodyText(titleless, ['captions'])).toContain('second.png "Second caption"');
  });

  it('reads malformed unmatched image openers in one pass', () => {
    const body = '!['.repeat(40_000);
    const started = performance.now();
    expect(limitBodyText(body, ['captions'])).toBe(body);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('reports the count of completed documents when a section passes the read cap', () => {
    const state = createProjectState(createEmptyManifest('Limits', T));
    addFolder(state, { parentId: 'manuscript', title: 'Capped', now: T, id: CHAPTER });
    addDocument(state, { parentId: CHAPTER, title: 'First', body: 'one two three', now: T, id: BODY });
    addDocument(state, { parentId: CHAPTER, title: 'Huge', body: 'x'.repeat(120), now: T, id: 'n_HUGE000001' });
    let caught: unknown;
    try {
      sectionLimitCount(state, CHAPTER, 'words', [], { cap: 100 });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ name: 'SectionLimitCapError', count: 3 });
  });

  it('keeps code-span offsets aligned in a CRLF body', () => {
    const body = 'Intro\r\n\u0060[^1]\u0060';
    expect(limitBodyText(body, ['footnotes'])).toContain('\u0060[^1]\u0060');
  });

  it('leaves out an inline image title across a soft line break', () => {
    const body = 'See ![Map](map.png\n  "A long caption") here.';
    const counted = limitBodyText(body, ['captions']);
    expect(counted).not.toContain('A long caption');
    expect(counted).toContain('![Map](map.png)');
  });

  it('keeps a titleless definition when the next line is quoted prose', () => {
    const body = '![Map][map]\n\n[map]: first.png\n"A quotation" follows.\n\n[map]: second.png "Unused caption"';
    const counted = limitBodyText(body, ['captions']);
    expect(counted).toContain('second.png "Unused caption"');
    expect(counted).toContain('[map]: first.png');
  });

  it('reads paired alt brackets with unclosed image destinations in one pass', () => {
    const bare = '![a]('.repeat(25_000);
    const started = performance.now();
    expect(limitBodyText(bare, ['captions'])).toBe(bare);
    expect(performance.now() - started).toBeLessThan(1000);
    const angle = '![a](<'.repeat(20_000);
    const angleStarted = performance.now();
    expect(limitBodyText(angle, ['captions'])).toBe(angle);
    expect(performance.now() - angleStarted).toBeLessThan(1000);
  });

  it('reads unclosed footnote openers in one pass', () => {
    const body = '[^'.repeat(500_000);
    const started = performance.now();
    expect(limitBodyText(body, ['footnotes'])).toBe(body);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('advances through code spans once across many paragraphs', () => {
    const body = 'A \u0060code\u0060 span.\n\n'.repeat(60_000).trimEnd();
    const started = performance.now();
    expect(limitBodyText(body, ['captions'])).toBe(body);
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('bounds repeated unclosed parenthesized reference titles', () => {
    const body = ['![X][x]', '', ...Array.from({ length: 25_000 }, (_, index) => '[r' + index + ']: x (')].join('\n');
    const started = performance.now();
    expect(limitBodyText(body, ['captions'])).toBe(body);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('keeps an invalid nested parenthesized reference title in the count', () => {
    const continuation = '![Map][map]\n\n[map]: map.png\n(See the map (detail)';
    expect(limitBodyText(continuation, ['captions'])).toBe(continuation);
    const inline = '![Map][map]\n\n[map]: map.png (See the map (detail)';
    expect(limitBodyText(inline, ['captions'])).toBe(inline);
  });

  it('counts an inline image’s nested parenthesized title as words and leaves an escaped parenthesis title out', () => {
    const nested = '![Map](map.png (See the map (detail))';
    expect(limitBodyText(nested, ['captions'])).toBe(nested);
    expect(limitBodyText('![Map](map.png (See the map \\(detail\\)))', ['captions'])).toBe('![Map](map.png)');
  });

  it('reads image syntax inside a reference definition as literal text', () => {
    const unused = '[map]: map.png (Ordinary words here)';
    const after = `[guide]: guide.html "Example ![Map][map]"\n${unused}`;
    expect(limitBodyText(after, ['captions'])).toBe(after);
    const continued = `[guide]: guide.html\n"Example\n![Map][map]"\n\n${unused}`;
    expect(limitBodyText(continued, ['captions'])).toBe(continued);
    const headed = `# Sources\n[guide]: guide.html "Example ![Map](map.png 'kept')"`;
    expect(limitBodyText(headed, ['captions'])).toBe(headed);
    const prose = `See ![Map][map]\n\n[guide]: guide.html\n${unused}`;
    expect(limitBodyText(prose, ['captions'])).not.toContain('Ordinary words here');
    const lazy = `A line of prose\n[note]: see ![Plan](plan.png "A caption")`;
    expect(limitBodyText(lazy, ['captions'])).toBe('A line of prose\n[note]: see ![Plan](plan.png)');
  });

  it('reads a line whose label holds an unescaped opening bracket as prose, and one whose bracket is escaped as a definition', () => {
    const prose = `[bad[label]: url "Example ![Map](map.png 'caption words')"`;
    expect(limitBodyText(prose, ['captions'])).toBe(`[bad[label]: url "Example ![Map](map.png)"`);
    const escaped = `[good\\[label]: url "Example ![Map](map.png 'kept')"`;
    expect(limitBodyText(escaped, ['captions'])).toBe(escaped);
  });

  it('rejects earlier parenthesized openers before scanning a shared invalid tail', () => {
    const lines = ['![X][x]', '', ...Array.from({ length: 15_000 }, (_, index) => '[r' + index + ']: x (')];
    const body = lines.join('\n') + ')' + ' '.repeat(120_000) + 'x';
    const started = performance.now();
    expect(limitBodyText(body, ['captions'])).toBe(body);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('a section count with exclusions', () => {
  it('counts the chapter subtree in words', () => {
    // Body 3 words, References 4, Appendix 3.
    expect(sectionLimitCount(state(), CHAPTER, 'words')).toBe(10);
  });

  it('leaves out the references and appendix nodes and their subtrees when named', () => {
    expect(sectionLimitCount(state(), CHAPTER, 'words', ['references'])).toBe(6);
    expect(sectionLimitCount(state(), CHAPTER, 'words', ['appendix'])).toBe(7);
    expect(sectionLimitCount(state(), CHAPTER, 'words', ['references', 'appendix'])).toBe(3);
  });

  it('counts characters as non-whitespace code points when asked', () => {
    // 'one two three' has 11 non-whitespace characters.
    const s = state();
    addDocument(s, { parentId: CHAPTER, title: 'Empty', body: '', now: T, id: 'n_EMPTY00001' });
    expect(sectionLimitCount(s, CHAPTER, 'chars', ['references', 'appendix'])).toBe(11);
  });

  it('estimates pages at one page per 250 counted words, and nothing for an empty section', () => {
    const s = state();
    const empty = 'n_EMPTYFOL01';
    addFolder(s, { parentId: 'manuscript', title: 'Empty', now: T, id: empty });
    expect(sectionLimitCount(s, empty, 'pages')).toBe(0);
    expect(sectionLimitCount(s, empty, 'words')).toBe(0);
    const words = (count: number): string => Array.from({ length: count }, () => 'w').join(' ');
    addDocument(s, { parentId: empty, title: 'Long', body: words(LIMIT_WORDS_PER_PAGE), now: T, id: 'n_LONG000001' });
    expect(sectionLimitCount(s, empty, 'pages')).toBe(1);
    addDocument(s, { parentId: empty, title: 'One more', body: 'w', now: T, id: 'n_MORE000001' });
    expect(sectionLimitCount(s, empty, 'pages')).toBe(2);
  });

  it('counts a call\'s prose in place of a document\'s body, skips withheld documents, and counts 0 for a non-folder', () => {
    const s = state();
    const replace = new Map([[BODY, 'one two three four five']]);
    expect(sectionLimitCount(s, CHAPTER, 'words', ['references', 'appendix'], { replace })).toBe(5);
    expect(sectionLimitCount(s, CHAPTER, 'words', ['references', 'appendix'], { skip: new Set([BODY]) })).toBe(0);
    expect(sectionLimitCount(s, BODY, 'words')).toBe(0);
  });
});
