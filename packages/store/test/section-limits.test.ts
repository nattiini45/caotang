/**
 * Section limits (goals-progress §11): what a limited goal counts, with each exclusion, and the estimated-pages metric.
 */
import { describe, expect, it } from 'vitest';

import {
  LIMIT_WORDS_PER_PAGE,
  addDocument,
  addFolder,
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
