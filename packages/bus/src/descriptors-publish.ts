/**
 * `binder.setPublish`'s field rules (web-publishing.md §2), shared with the store's loader.
 *
 * The descriptor validates the publish patch with these predicates, and the store's load drops a named
 * field whose stored value fails `publishFieldValueOk` — a value the command could never write must
 * not survive in the manifest, because an undo inverse built from it would be refused on re-apply.
 * Nothing here mutates anything: the rules are pure predicates over a value.
 */

import type { PUBLISH_FIELD_NAMES } from './command.js';

/**
 * web-publishing.md §2's limits for `binder.setPublish`, local like the notes caps. A load keeps an
 * unknown key it finds, but drops a named field whose value the command could never write — see
 * `publishFieldValueOk`, which the store's loader shares so an undo inverse can never hold one.
 */
export const PUBLISH_TEXT_MAX = 2000;
export const PUBLISH_TAGS_MAX = 64;
/** The RFC 3339 shape §2 pins `publishedAt` to — a full instant, not a date. `t`/`z` may be lowercase. */
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?([Zz]|[+-](\d{2}):(\d{2}))$/;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
/**
 * The IERS leap seconds through the latest Bulletin C — each the `23:59:60` ending a UTC day. RFC 3339
 * allows `60` in the second field for one of these instants and for nothing else; every other `:60` is
 * an instant that never was.
 */
const LEAP_SECOND_MS = new Set(
  [
    [1972, 6, 30], [1972, 12, 31], [1973, 12, 31], [1974, 12, 31], [1975, 12, 31], [1976, 12, 31],
    [1977, 12, 31], [1978, 12, 31], [1979, 12, 31], [1981, 6, 30], [1982, 6, 30], [1983, 6, 30],
    [1985, 6, 30], [1987, 12, 31], [1989, 12, 31], [1990, 12, 31], [1992, 6, 30], [1993, 6, 30],
    [1994, 6, 30], [1995, 12, 31], [1997, 6, 30], [1998, 12, 31], [2005, 12, 31], [2008, 12, 31],
    [2012, 6, 30], [2015, 6, 30], [2016, 12, 31],
  ].map(([y, m, d]) => Date.UTC(y!, m! - 1, d!, 23, 59, 60)),
);

/**
 * A `publishedAt` the command will write and re-apply: the RFC 3339 shape **and** a real instant.
 * The shape alone lets `2026-02-30` and `T24:00` through, and `Date.parse` only deepens the trap —
 * it normalizes `24:00` into the next day, so the stored string is not what a reader parses it as.
 * Every field's range is checked outright, day-of-month against the year's leap rule.
 */
export function isPublishInstant(value: string): boolean {
  const m = RFC3339.exec(value);
  // `$` matches before a trailing line terminator, so `'…Z\n'` would pass the shape and store a string
  // no instant was written as — a match that does not cover the whole string is not the shape.
  if (!m || m[0] !== value) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 60) return false;
  if (!/^[Zz]$/.test(m[7] ?? '') && (Number(m[8]) > 23 || Number(m[9]) > 59)) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = (DAYS_IN_MONTH[month - 1] ?? 0) + (month === 2 && leap ? 1 : 0);
  if (day < 1 || day > days) return false;
  // A leap second is real only at the IERS instant it names, shifted by its own numeric offset.
  if (second === 60) {
    const offsetMs = /^[+-]/.test(m[7] ?? '')
      ? (Number(m[8]) * 60 + Number(m[9])) * 60_000 * (m[7]?.startsWith('-') ? -1 : 1)
      : 0;
    // `Date.UTC` reads years 0–99 as 1900–1999 — a `0072-…` stamp would land on 1972's leap second.
    // `setUTCFullYear` takes the year as written.
    const instant = new Date(0);
    instant.setUTCFullYear(year, month - 1, day);
    instant.setUTCHours(hour, minute, 0, 0);
    return LEAP_SECOND_MS.has(instant.getTime() + 60_000 - offsetMs);
  }
  return true;
}

/**
 * A `slug` the command will write: one address segment (web-publishing.md §2) the export also names
 * its file for, so it must be a file name unchanged — no path separator, no character a file name
 * forbids, no leading or trailing space, no trailing dot, no run of spaces, at most 120 characters,
 * and no Windows device name before a first dot (`CON.txt` writes `_CON.txt`). Keep in step with
 * `fileStem` in the exporter: a slug it would rewrite makes the file name disagree with the
 * front-matter permalink.
 */
const PUBLISH_SLUG_FORBIDDEN = '<>:"/\\|?*';
const PUBLISH_SLUG_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
export function isPublishSlug(value: string): boolean {
  if (value.length === 0 || value.length > 120) return false;
  if (value !== value.trim() || value.endsWith('.') || value.includes('  ')) return false;
  for (const ch of value) {
    if (ch.charCodeAt(0) < 32 || PUBLISH_SLUG_FORBIDDEN.includes(ch)) return false;
    if (ch !== ' ' && /\s/.test(ch)) return false;
  }
  return !PUBLISH_SLUG_DEVICE.test(value.split('.')[0] ?? value);
}

/**
 * A `canonical` the command will write: an absolute `https` address carrying no credentials — a
 * `user:pass@` inside the address would land in the manifest and every export that reads it.
 */
export function isPublishCanonical(value: string): boolean {
  // WHATWG's parser silently strips ASCII tabs and newlines — the stored string must be the URL
  // that was validated, so a control character or space inside it is refused outright.
  if ([...value].some((ch) => ch <= ' ')) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

/** The text fields with a shape of their own beyond the length limit. */
const PUBLISH_TEXT_SHAPES: Partial<Record<(typeof PUBLISH_FIELD_NAMES)[number], (value: string) => boolean>> = {
  slug: isPublishSlug,
  publishedAt: isPublishInstant,
  canonical: isPublishCanonical,
};

/**
 * Whether `value` is one a `binder.setPublish` patch can write to `field` — the predicate half of
 * the descriptor's per-field checks, shared with the store's load. A stored field the command could
 * never produce lands in an undo inverse it then refuses to re-apply, so the load drops it.
 */
export function publishFieldValueOk(field: (typeof PUBLISH_FIELD_NAMES)[number], value: unknown): boolean {
  if (field === 'tags') {
    return Array.isArray(value) && value.length <= PUBLISH_TAGS_MAX && value.every((tag) => typeof tag === 'string' && tag.trim().length > 0);
  }
  // `requireString` counts code points, not UTF-16 units — a value the command accepts (1001 emoji)
  // must survive the load too, so the check counts the same way.
  if (typeof value !== 'string' || [...value].length > PUBLISH_TEXT_MAX) return false;
  return PUBLISH_TEXT_SHAPES[field]?.(value) ?? true;
}
