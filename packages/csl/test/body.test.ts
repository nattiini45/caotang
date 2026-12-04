import { describe, expect, it } from 'vitest';
import { NO_MARKS, bibliographyMarkdown, piecesToMarkdown, rewriteBody, toRuns, type Piece } from '../src/index.js';

const pieces = (...texts: [string, boolean?][]): Piece[] => texts.map(([text, em]) => ({ text, marks: { ...NO_MARKS, em: em === true } }));

describe('rewriteBody', () => {
  it('writes an in-text citation where its key was', () => {
    const body = 'A claim [@example2021] follows.';
    const rewritten = rewriteBody(body, [{ docId: 'n_1', start: 8, end: 22, pieces: pieces(['(Example, 2021)']) }], { noteMode: false, firstNote: 1 });
    expect(rewritten.body).toBe('A claim (Example, 2021) follows.');
    expect(rewritten.notes).toEqual([]);
  });

  it('numbers note citations through the compile, and defines them at the end of the body', () => {
    const body = 'One [@a] and two [@b].';
    const rewritten = rewriteBody(
      body,
      [
        { docId: 'n_1', start: 4, end: 8, pieces: pieces(['Ada Example, ', false], ['A Book', true]) },
        { docId: 'n_1', start: 17, end: 21, pieces: pieces(['Ben Sample, Another Book']) },
      ],
      { noteMode: true, firstNote: 7 },
    );
    expect(rewritten.notes).toEqual(['csl-7', 'csl-8']);
    expect(rewritten.body).toBe('One [^csl-7] and two [^csl-8].\n\n[^csl-7]: Ada Example, *A Book*\n\n[^csl-8]: Ben Sample, Another Book\n');
  });

  it('leaves a body with no citation exactly as it stands', () => {
    expect(rewriteBody('Nothing here.', [], { noteMode: true, firstNote: 1 }).body).toBe('Nothing here.');
  });

  it('skips a span an earlier one already covers rather than writing it twice', () => {
    const rewritten = rewriteBody('[@a][@b]', [
      { docId: 'n_1', start: 0, end: 4, pieces: pieces(['one']) },
      { docId: 'n_1', start: 2, end: 6, pieces: pieces(['two']) },
    ], { noteMode: false, firstNote: 1 });
    expect(rewritten.body).toBe('one[@b]');
  });
});

describe('bibliographyMarkdown', () => {
  it('writes one entry per paragraph', () => {
    expect(bibliographyMarkdown([
      { item: { id: 'a', type: 'book', names: {}, dates: {}, numbers: {}, fields: {} }, pieces: pieces(['Example, A. ', false], ['A Book', true]) },
      { item: { id: 'b', type: 'book', names: {}, dates: {}, numbers: {}, fields: {} }, pieces: pieces(['Sample, B. Another Book']) },
    ])).toBe('Example, A. *A Book*\n\nSample, B. Another Book');
  });

  it('writes an entry that carries a mark over several pieces as one span', () => {
    expect(piecesToMarkdown(toRuns(pieces(['An ', false], ['Edited', true], [' Volume', true], [' (p. 3)'])))).toBe('An *Edited Volume* (p. 3)');
  });
});
