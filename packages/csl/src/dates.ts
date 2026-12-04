/**
 * Date rendering (csl.md §10): a `cs:date`'s own parts, or the locale's localized `text` and `numeric` forms, with ranges,
 * `circa` and literal dates. Year, month and day only: a season or an era is refused when the style or the item is read.
 */

import type { Term } from './locale.js';
import type { Attrs, DateNode, DatePart } from './style.js';
import type { CslDate } from './item.js';
import { decorate, type QuoteSettings } from './format.js';
import { NO_MARKS, type Piece } from './run.js';

export interface DateLocale {
  readonly dates: { readonly text?: readonly DatePart[]; readonly numeric?: readonly DatePart[] };
  readonly term: (name: string, form?: string) => Term | undefined;
}

/** The parts a date has: `[[year, month, day]]`, or a range of two. */
export interface ReadDate {
  readonly start: readonly number[];
  readonly end?: readonly number[];
  readonly literal?: string;
  readonly circa: boolean;
}

export function dateOf(date: CslDate): ReadDate {
  const parts = date['date-parts'] ?? [];
  const start = parts[0] ?? [];
  const end = parts[1];
  return {
    start,
    ...(end !== undefined ? { end } : {}),
    ...(date.literal !== undefined ? { literal: date.literal } : {}),
    circa: date.circa === true,
  };
}

/** Which parts a `date-parts` attribute limits a localized date to (`year`, `year-month`, `year-month-day`). */
function limitedBy(attrs: Attrs): readonly string[] | undefined {
  const value = attrs['date-parts'];
  if (value === undefined || value === '') return undefined;
  return value === 'year' ? ['year'] : value === 'year-month' ? ['year', 'month'] : ['year', 'month', 'day'];
}

function partValue(part: string, date: ReadDate, which: 'start' | 'end'): number | undefined {
  const parts = which === 'start' ? date.start : date.end;
  if (parts === undefined) return undefined;
  return part === 'year' ? parts[0] : part === 'month' ? parts[1] : parts[2];
}

function formatPart(part: DatePart, value: number, locale: DateLocale): string {
  const form = part.attrs['form'];
  if (part.name === 'year') {
    if (form === 'short') return String(value).slice(-2);
    return String(value);
  }
  if (part.name === 'month') {
    if (form === 'numeric') return String(value);
    if (form === 'numeric-leading-zeros') return String(value).padStart(2, '0');
    const form2 = form === 'short' ? 'short' : 'long';
    const term = locale.term(`month-${String(value).padStart(2, '0')}`, form2);
    return term?.single ?? String(value);
  }
  if (form === 'ordinal') {
    // The day's own ordinal term first (`1st`, `2nd`, `3rd`), the 11th-to-13th exception next, then the generic term.
    const teens = value % 100 >= 11 && value % 100 <= 13 ? locale.term(`ordinal-${String(value % 100)}`)?.single : undefined;
    const specific = teens ?? (value % 100 >= 11 && value % 100 <= 13 ? undefined : locale.term(`ordinal-${String(value % 10).padStart(2, '0')}`)?.single);
    return `${value}${specific ?? locale.term('ordinal')?.single ?? 'th'}`;
  }
  if (form === 'numeric-leading-zeros') return String(value).padStart(2, '0');
  return String(value);
}

function renderParts(parts: readonly DatePart[], date: ReadDate, which: 'start' | 'end', locale: DateLocale): Piece[] {
  const out: Piece[] = [];
  for (const part of parts) {
    const value = partValue(part.name, date, which);
    if (value === undefined) continue;
    out.push(...decorate([{ text: formatPart(part, value, locale), marks: NO_MARKS }], part.attrs));
  }
  return out;
}

/** Whether a range can be written as one date for the parts asked for (they differ only where they are shown). */
function collapseRange(parts: readonly DatePart[], date: ReadDate): boolean {
  if (date.end === undefined) return true;
  return parts.every((part) => partValue(part.name, date, 'start') === partValue(part.name, date, 'end'));
}

function joinPieces(a: readonly Piece[], b: readonly Piece[], delimiter: string): Piece[] {
  return [...a, { text: delimiter, marks: NO_MARKS }, ...b];
}

/**
 * Render a date. `node` may be a `cs:date` with its own parts, or one with `form` and no parts (the locale's form is used).
 * A range is written once when every shown part agrees and as `start–end` when it does not, split at the finest part that
 * differs, as CSL 1.0.2 asks.
 */
export function renderDate(node: DateNode, date: ReadDate, locale: DateLocale, quotes?: QuoteSettings): Piece[] {
  if (date.literal !== undefined) {
    return decorate([{ text: date.literal, marks: NO_MARKS }], node.attrs, quotes);
  }
  const limit = limitedBy(node.attrs);
  const own = node.parts.length > 0 ? node.parts : undefined;
  const localizedParts = node.form === undefined ? undefined : node.form === 'numeric' ? locale.dates.numeric : locale.dates.text;
  const parts = own ?? localizedParts ?? [];
  const kept = limit === undefined ? parts : parts.filter((p) => limit.includes(p.name));
  if (kept.length === 0) return [];
  if (date.start.length === 0) return [];
  const body = collapseRange(kept, date)
    ? renderParts(kept, date, 'start', locale)
    : joinPieces(renderParts(kept, date, 'start', locale), renderParts(kept, date, 'end', locale), '–');
  if (body.length === 0) return [];
  return decorate(body, node.attrs, quotes);
}
