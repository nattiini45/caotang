import { describe, expect, it } from 'vitest';
import { citationNumbering, firstLineOf, splitCitedAnswer, type ReportCitation } from '../src/components/cited-answer.js';

const citations: readonly ReportCitation[] = [
  { id: 'c_1', sourceId: 's_AAAAAAAAAA', page: 1, start: 0, end: 28, quote: 'The first line of the page.', status: 'verified' },
  { id: 'c_2', sourceId: 's_BBBBBBBBBB', page: 3, start: 4, end: 30, quote: 'a second passage cited here', status: 'verified' },
];

describe('splitCitedAnswer (sources-and-evidence.md §5.2)', () => {
  it('splits the answer at the citation ids its records carry', () => {
    const segments = splitCitedAnswer('The light is out c_1, and the keeper left. c_2', citations);
    expect(segments).toEqual([
      { kind: 'text', text: 'The light is out ' },
      { kind: 'citation', citation: citations[0] },
      { kind: 'text', text: ', and the keeper left. ' },
      { kind: 'citation', citation: citations[1] },
    ]);
  });

  for (const { name, answer } of [
    { name: 'leaves an invented id as plain text, since no record wrote it', answer: 'As shown on page 4 (c_9), the claim holds.' },
    { name: 'leaves prose without markers as one text segment', answer: 'No citations here.' },
  ]) {
    it(name, () => {
      expect(splitCitedAnswer(answer, citations)).toEqual([{ kind: 'text', text: answer }]);
    });
  }

  it('does not split inside a longer word carrying the letters', () => {
    const segments = splitCitedAnswer('The c_1x and xc_1 tokens are prose, but c_1 is not.', citations);
    expect(segments).toEqual([
      { kind: 'text', text: 'The c_1x and xc_1 tokens are prose, but ' },
      { kind: 'citation', citation: citations[0] },
      { kind: 'text', text: ' is not.' },
    ]);
  });

  it('cites one record twice as two chips of one citation', () => {
    const segments = splitCitedAnswer('Once c_1 and twice c_1.', citations);
    expect(segments.filter((segment) => segment.kind === 'citation')).toHaveLength(2);
  });
});

describe('citationNumbering', () => {
  for (const { name, answer, numbers } of [
    { name: 'numbers chips in the order the answer first uses them, not the id order', answer: 'Later c_2 and earlier c_1.', numbers: [['c_2', 1], ['c_1', 2]] },
    { name: 'numbers a citation the answer never referenced after the referenced ones, in record order', answer: 'Only the second. c_2', numbers: [['c_2', 1], ['c_1', 2]] },
    { name: 'gives every record a number even when the answer cites nothing', answer: 'No markers at all.', numbers: [['c_1', 1], ['c_2', 2]] },
  ] satisfies { name: string; answer: string; numbers: readonly (readonly [string, number])[] }[]) {
    it(name, () => {
      const numbering = citationNumbering(answer, citations);
      for (const [id, number] of numbers) expect(numbering.get(id)).toBe(number);
    });
  }
});

describe('firstLineOf', () => {
  it('takes the first line with whitespace collapsed', () => {
    expect(firstLineOf('  the first   line\nand the second')).toBe('the first line');
    expect(firstLineOf('\n')).toBe('');
  });
});
