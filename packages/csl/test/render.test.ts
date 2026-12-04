import { describe, expect, it } from 'vitest';
import { NO_MARKS, applyCase, formatNumberValue, formatRange, isNumeric, roman, toRuns } from '../src/index.js';

describe('roman', () => {
  it('writes the numerals CSL uses for a volume', () => {
    expect(roman(4)).toBe('iv');
    expect(roman(1999)).toBe('mcmxcix');
    expect(roman(0)).toBe('0');
    expect(roman(4000)).toBe('4000');
  });
});

describe('isNumeric', () => {
  it('accepts digits, ranges and a two-letter suffix, and nothing else', () => {
    expect(isNumeric('12')).toBe(true);
    expect(isNumeric('12-14')).toBe(true);
    expect(isNumeric('12–14')).toBe(true);
    expect(isNumeric('12a')).toBe(true);
    expect(isNumeric('12th')).toBe(false);
    expect(isNumeric('twelve')).toBe(false);
    expect(isNumeric(undefined)).toBe(false);
  });
});

describe('formatNumberValue', () => {
  const term = (name: string): { single: string; multiple: string } | undefined => {
    const table: Record<string, string> = { ordinal: 'th', 'ordinal-01': 'st', 'ordinal-02': 'nd', 'ordinal-03': 'rd', 'long-ordinal-02': 'second' };
    const value = table[name];
    return value === undefined ? undefined : { single: value, multiple: value };
  };

  it('writes each form CSL defines', () => {
    expect(formatNumberValue('2', 'ordinal', term)).toBe('2nd');
    expect(formatNumberValue('11', 'ordinal', term)).toBe('11th');
    expect(formatNumberValue('2', 'long-ordinal', term)).toBe('second');
    expect(formatNumberValue('2', 'roman', term)).toBe('ii');
    expect(formatNumberValue('2', 'numeric', term)).toBe('2');
  });

  it('leaves a value that is not numeric exactly as the item wrote it', () => {
    expect(formatNumberValue('second edition', 'ordinal', term)).toBe('second edition');
  });
});

describe('formatRange', () => {
  it('writes a range in each page-range-format', () => {
    expect(formatRange('112-130', 'expanded')).toBe('112–130');
    expect(formatRange('112-130', 'minimal')).toBe('112–30');
    expect(formatRange('112-130', 'minimal-two')).toBe('112–30');
    expect(formatRange('1103-1104', 'minimal-two')).toBe('1103–04');
    expect(formatRange('112-130', 'chicago')).toBe('112–30');
    expect(formatRange('112-130', undefined)).toBe('112-130');
    expect(formatRange('n.d.', 'expanded')).toBe('n.d.');
  });
});

describe('applyCase', () => {
  it('writes the six text-case values', () => {
    expect(applyCase('a TITLE of note', 'lowercase')).toBe('a title of note');
    expect(applyCase('a title', 'uppercase')).toBe('A TITLE');
    expect(applyCase('a title', 'capitalize-first')).toBe('A title');
    expect(applyCase('a title of note', 'capitalize-all')).toBe('A Title Of Note');
    expect(applyCase('A TITLE of NOTE', 'sentence')).toBe('A title of note');
    expect(applyCase('a title of note', 'title')).toBe('A Title of Note');
    expect(applyCase('the end of the line', 'title')).toBe('The End of the Line');
  });
});

describe('toRuns', () => {
  it('maps small caps to upper case and underline to em, and merges neighbours with the same marks', () => {
    const runs = toRuns([
      { text: 'Example', marks: { ...NO_MARKS, smallCaps: true } },
      { text: ', ', marks: NO_MARKS },
      { text: 'a', marks: NO_MARKS },
      { text: ' title', marks: { ...NO_MARKS, underline: true } },
    ]);
    expect(runs).toEqual([{ text: 'EXAMPLE' }, { text: ', a' }, { text: ' title', em: true }]);
  });

  it('drops an empty piece rather than emitting an empty run', () => {
    expect(toRuns([{ text: '', marks: NO_MARKS }, { text: 'kept', marks: NO_MARKS }])).toEqual([{ text: 'kept' }]);
  });
});
