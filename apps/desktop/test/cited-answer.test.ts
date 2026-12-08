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

  it('leaves an invented id as plain text, since no record wrote it', () => {
    const segments = splitCitedAnswer('As shown on page 4 (c_9), the claim holds.', citations);
    expect(segments).toEqual([{ kind: 'text', text: 'As shown on page 4 (c_9), the claim holds.' }]);
  });

  it('leaves prose without markers as one text segment', () => {
    expect(splitCitedAnswer('No citations here.', citations)).toEqual([{ kind: 'text', text: 'No citations here.' }]);
  });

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
  it('numbers chips in the order the answer first uses them, not the id order', () => {
    const numbering = citationNumbering('Later c_2 and earlier c_1.', citations);
    expect(numbering.get('c_2')).toBe(1);
    expect(numbering.get('c_1')).toBe(2);
  });

  it('numbers a citation the answer never referenced after the referenced ones, in record order', () => {
    const numbering = citationNumbering('Only the second. c_2', citations);
    expect(numbering.get('c_2')).toBe(1);
    expect(numbering.get('c_1')).toBe(2);
  });

  it('gives every record a number even when the answer cites nothing', () => {
    const numbering = citationNumbering('No markers at all.', citations);
    expect(numbering.get('c_1')).toBe(1);
    expect(numbering.get('c_2')).toBe(2);
  });
});

describe('firstLineOf', () => {
  it('takes the first line with whitespace collapsed', () => {
    expect(firstLineOf('  the first   line\nand the second')).toBe('the first line');
    expect(firstLineOf('\n')).toBe('');
  });
});
