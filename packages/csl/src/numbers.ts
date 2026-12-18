/** Numbers and ranges (csl.md §9): number forms, ordinals, Roman numerals and range formatting. */

import type { Term } from './locale.js';

const ROMAN: readonly (readonly [number, string])[] = [
  [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'],
  [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
];

export function roman(value: number): string {
  if (!Number.isInteger(value) || value < 1 || value > 3999) return String(value);
  let rest = value;
  let out = '';
  for (const [n, letters] of ROMAN) {
    while (rest >= n) {
      out += letters;
      rest -= n;
    }
  }
  return out;
}

/**
 * Whether a value is numeric in CSL's sense: a number, or a range of numbers, optionally followed by a single letter
 * suffix (`12`, `12-14`, `2a`, `2a-3b`). Anything else is written out as the item holds it.
 */
export function isNumeric(value: string | undefined): boolean {
  if (value === undefined) return false;
  return /^\d+[a-zA-Z]?([–-]\d+[a-zA-Z]?)?$/.test(value.trim());
}

/**
 * The ordinal suffix for `value`: the locale's own 11th-to-13th term, then the term for its last digit, then the generic
 * `ordinal`. A number form reads only `ordinal-01` to `ordinal-03`; a date's day reads every last digit (`everyDigit`).
 */
export function ordinalSuffix(term: (name: string) => Term | undefined, value: number, everyDigit = false): string {
  const generic = (): string => term('ordinal')?.single ?? 'th';
  if (value % 100 >= 11 && value % 100 <= 13) return term(`ordinal-${String(value % 100)}`)?.single ?? generic();
  const last = value % 10;
  const specific = everyDigit || (last >= 1 && last <= 3) ? term(`ordinal-${String(last).padStart(2, '0')}`)?.single : undefined;
  return specific ?? generic();
}

const LONG_ORDINALS: readonly string[] = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

/** One number in the form asked for. */
export function formatNumberValue(value: string, form: string, termOf: (name: string, form?: string) => Term | undefined): string {
  const trimmed = value.trim();
  if (!isNumeric(trimmed)) return trimmed;
  const numerals = trimmed.split(/[–-]/).map((p) => {
    const match = /^(\d+)([a-zA-Z]?)$/.exec(p);
    return match === null ? { n: Number.NaN, suffix: '' } : { n: Number(match[1]), suffix: match[2] ?? '' };
  });
  if (numerals.some((x) => Number.isNaN(x.n))) return trimmed;
  const one = ({ n, suffix }: { n: number; suffix: string }): string => {
    switch (form) {
      case 'ordinal': return `${n}${ordinalSuffix(termOf, n)}${suffix}`;
      case 'long-ordinal': {
        const words = n >= 1 && n <= 10 ? (termOf(`long-ordinal-${String(n).padStart(2, '0')}`)?.single ?? LONG_ORDINALS[n - 1] ?? String(n)) : undefined;
        return `${words ?? `${n}${ordinalSuffix(termOf, n)}`}${suffix}`;
      }
      case 'roman': return `${roman(n)}${suffix}`;
      default: return `${n}${suffix}`;
    }
  };
  return numerals.map(one).join('–');
}

/** How many leading digits `a` and `b` share, stopping `keep` digits before `b`'s end. */
function sharedDigits(a: string, b: string, keep: number): number {
  let i = 0;
  while (i < b.length - keep && i < a.length && a[i] === b[i]) i += 1;
  return i;
}

/**
 * A page or year range in `page-range-format`: `expanded` writes both ends whole, `minimal` drops every leading digit the
 * two share, `minimal-two` keeps at least two, and `chicago` (and its 16th-edition spelling) follow Chicago's rules.
 */
export function formatRange(value: string, format: string | undefined): string {
  const match = /^\s*(\d+)\s*[–-]\s*(\d+)\s*$/.exec(value);
  if (match === null || format === undefined) return value;
  const a = match[1] ?? '';
  const b = match[2] ?? '';
  if (format === 'expanded') return `${a}–${b}`;
  if (format === 'minimal') {
    const kept = b.slice(Math.min(sharedDigits(a, b, 0), Math.max(0, b.length - 1)));
    return `${a}–${kept === '' ? b : kept}`;
  }
  if (format === 'minimal-two') return `${a}–${b.slice(sharedDigits(a, b, 2))}`;
  // Chicago's rules (16th edition, 9.61): the end is written in full when the widths differ or the first number is a whole
  // hundred, and otherwise keeps every digit from the first one that differs, two at the least (321–28, 1087–89, 11564–615).
  const whole = !Number.isInteger(Number(a)) || !Number.isInteger(Number(b)) || a.length !== b.length || Number(a) % 100 === 0;
  return whole ? `${a}–${b}` : `${a}–${b.slice(sharedDigits(a, b, 2))}`;
}
