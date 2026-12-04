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

function ordinalTerm(termOf: (name: string) => Term | undefined, value: number): string {
  // A locale may spell 11th to 13th itself (`ordinal-11` …); only then does the generic term apply.
  const teens = value % 100 >= 11 && value % 100 <= 13 ? termOf(`ordinal-${String(value % 100)}`)?.single : undefined;
  if (teens !== undefined) return teens;
  if (value % 100 >= 11 && value % 100 <= 13) return termOf('ordinal')?.single ?? 'th';
  const byLast: Record<string, string> = { '1': 'ordinal-01', '2': 'ordinal-02', '3': 'ordinal-03' };
  const key = byLast[String(value % 10)];
  return (key === undefined ? undefined : termOf(key)?.single) ?? termOf('ordinal')?.single ?? 'th';
}

const LONG_ORDINALS: readonly string[] = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

/** One number in the form asked for. */
export function formatNumberValue(value: string, form: string, termOf: (name: string, form?: string) => Term | undefined): string {
  const trimmed = value.trim();
  if (!isNumeric(trimmed)) return trimmed;
  const parts = trimmed.split(/[–-]/);
  const numerals = parts.map((p) => {
    const match = /^(\d+)([a-zA-Z]?)$/.exec(p);
    return match === null ? { n: Number.NaN, suffix: '' } : { n: Number(match[1]), suffix: match[2] ?? '' };
  });
  if (numerals.some((x) => Number.isNaN(x.n))) return trimmed;
  const one = (n: number, suffix: string): string => {
    switch (form) {
      case 'ordinal': return `${n}${ordinalTerm(termOf, n)}${suffix}`;
      case 'long-ordinal': {
        const words = n >= 1 && n <= 10 ? (termOf(`long-ordinal-${String(n).padStart(2, '0')}`)?.single ?? LONG_ORDINALS[n - 1] ?? String(n)) : undefined;
        return `${words ?? `${n}${ordinalTerm(termOf, n)}`}${suffix}`;
      }
      case 'roman': return `${roman(n)}${suffix}`;
      default: return `${n}${suffix}`;
    }
  };
  if (numerals.length === 1) {
    const only = numerals[0];
    return only === undefined ? trimmed : one(only.n, only.suffix);
  }
  return numerals.map((x) => one(x.n, x.suffix)).join('–');
}

/**
 * A page or year range in `page-range-format`: `expanded` writes both ends whole, `minimal` drops every leading digit the
 * two share, `minimal-two` keeps at least two, and `chicago` (and its 16th-edition spelling) follow Chicago's rules.
 */
export function formatRange(value: string, format: string | undefined): string {
  const match = /^\s*(\d+)\s*[–-]\s*(\d+)\s*$/.exec(value);
  if (match === null || format === undefined) return value;
  const start = match[1] ?? '';
  const end = match[2] ?? '';
  if (start === undefined || end === undefined) return value;
  const a = start;
  const b = end;
  if (format === 'expanded') return `${a}–${b}`;
  const width = b.length;
  if (format === 'minimal') {
    let i = 0;
    while (i < width && i < a.length && a[i] === b[i]) i += 1;
    const kept = b.slice(Math.min(i, Math.max(0, width - 1)));
    return `${a}–${kept === '' ? b : kept}`;
  }
  if (format === 'minimal-two') {
    let i = 0;
    while (i < width - 2 && i < a.length && a[i] === b[i]) i += 1;
    return `${a}–${b.slice(i)}`;
  }
  // Chicago's rules (16th edition, 9.61): the end keeps only the digits that changed, but never fewer than two, and it is
  // written in full when the first number is under 100, a whole hundred, 1100 or more, or a different width from the end.
  const aNum = Number(a);
  const bNum = Number(b);
  if (!Number.isInteger(aNum) || !Number.isInteger(bNum)) return `${a}–${b}`;
  // Chicago writes the end in full when the widths differ, when the first number is a whole hundred, and otherwise keeps
  // every digit from the first one that differs, two at the least (321–28, 1087–89, 11564–615).
  if (a.length !== b.length || aNum % 100 === 0) return `${a}–${b}`;
  let i = 0;
  while (i < b.length - 2 && a[i] === b[i]) i += 1;
  return `${a}–${b.slice(i)}`;
}
