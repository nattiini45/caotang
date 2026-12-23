import { describe, expect, it } from 'vitest';
import { NO_MARKS, applyCase, formatNumberValue, formatRange, isNumeric, roman, toRuns } from '../src/index.js';

describe('roman: writes the numerals CSL uses for a volume', () => {
  it.each([
    [4, 'iv'],
    [1999, 'mcmxcix'],
    [0, '0'],
    [4000, '4000'],
  ])('%i → %s', (value, numeral) => {
    expect(roman(value)).toBe(numeral);
  });
});

describe('isNumeric: accepts digits, ranges and a two-letter suffix, and nothing else', () => {
  it.each([
    ['12', true],
    ['12-14', true],
    ['12–14', true],
    ['12a', true],
    ['12th', false],
    ['twelve', false],
    [undefined, false],
  ])('%j → %s', (value, numeric) => {
    expect(isNumeric(value)).toBe(numeric);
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

describe('formatRange: writes a range in each page-range-format', () => {
  it.each([
    ['112-130', 'expanded', '112–130'],
    ['112-130', 'minimal', '112–30'],
    ['112-130', 'minimal-two', '112–30'],
    ['1103-1104', 'minimal-two', '1103–04'],
    ['112-130', 'chicago', '112–30'],
    ['112-130', undefined, '112-130'],
    ['n.d.', 'expanded', 'n.d.'],
  ])('%s as %s → %s', (value, format, written) => {
    expect(formatRange(value, format)).toBe(written);
  });
});

describe('applyCase: writes the six text-case values', () => {
  it.each([
    ['a TITLE of note', 'lowercase', 'a title of note'],
    ['a title', 'uppercase', 'A TITLE'],
    ['a title', 'capitalize-first', 'A title'],
    ['a title of note', 'capitalize-all', 'A Title Of Note'],
    ['A TITLE of NOTE', 'sentence', 'A title of note'],
    ['a title of note', 'title', 'A Title of Note'],
    ['the end of the line', 'title', 'The End of the Line'],
  ])('%s as %s → %s', (text, textCase, written) => {
    expect(applyCase(text, textCase)).toBe(written);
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
