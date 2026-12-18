/**
 * Date rendering (csl.md §10): a `cs:date`'s own parts, or the locale's localized `text` and `numeric` forms, with ranges,
 * `circa` and literal dates. Year, month and day only: a season or an era is refused when the style or the item is read.
 */

import type { Term } from './locale.js';
import type { DateNode, DatePart } from './style.js';
import type { CslDate } from './item.js';
import { decorate, type QuoteSettings } from './format.js';
import { ordinalSuffix } from './numbers.js';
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

/** Where each part sits in `date-parts`. */
const PART_INDEX: Readonly<Record<DatePart['name'], number>> = { year: 0, month: 1, day: 2 };

/** The parts a `date-parts` attribute limits a localized date to (`year`, `year-month`, `year-month-day`); any other value keeps all three. */
const LIMITS: ReadonlyMap<string, readonly string[]> = new Map([['year', ['year']], ['year-month', ['year', 'month']]]);

function partValue(part: DatePart['name'], date: ReadDate, which: 'start' | 'end'): number | undefined {
  return date[which]?.[PART_INDEX[part]];
}

function formatPart(part: DatePart, value: number, locale: DateLocale): string {
  const form = part.attrs['form'];
  if (part.name === 'year') return form === 'short' ? String(value).slice(-2) : String(value);
  if (form === 'numeric-leading-zeros') return String(value).padStart(2, '0');
  if (part.name === 'month' && form !== 'numeric') {
    return locale.term(`month-${String(value).padStart(2, '0')}`, form === 'short' ? 'short' : 'long')?.single ?? String(value);
  }
  // The day's own ordinal term first (`1st`, `2nd`, `3rd`), the 11th-to-13th exception next, then the generic term.
  if (part.name === 'day' && form === 'ordinal') return `${value}${ordinalSuffix(locale.term, value, true)}`;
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

/**
 * Render a date. `node` may be a `cs:date` with its own parts, or one with `form` and no parts (the locale's form is used).
 * A range is written once when every shown part agrees and as `start–end` when it does not, split at the finest part that
 * differs, as CSL 1.0.2 asks.
 */
export function renderDate(node: DateNode, date: ReadDate, locale: DateLocale, quotes?: QuoteSettings): Piece[] {
  if (date.literal !== undefined) {
    return decorate([{ text: date.literal, marks: NO_MARKS }], node.attrs, quotes);
  }
  const limitAttr = node.attrs['date-parts'];
  const limit = limitAttr === undefined || limitAttr === '' ? undefined : (LIMITS.get(limitAttr) ?? ['year', 'month', 'day']);
  const localizedParts = node.form === undefined ? undefined : locale.dates[node.form];
  const parts = (node.parts.length > 0 ? node.parts : localizedParts) ?? [];
  const kept = limit === undefined ? parts : parts.filter((p) => limit.includes(p.name));
  if (kept.length === 0 || date.start.length === 0) return [];
  const body = collapseRange(kept, date)
    ? renderParts(kept, date, 'start', locale)
    : [...renderParts(kept, date, 'start', locale), { text: '–', marks: NO_MARKS }, ...renderParts(kept, date, 'end', locale)];
  if (body.length === 0) return [];
  return decorate(body, node.attrs, quotes);
}
