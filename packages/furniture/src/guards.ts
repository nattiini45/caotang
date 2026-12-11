/** Shape guards and load-notice helpers shared by the load-time and save-time readers. */
import { isRecord } from '@caotang/ids';
import type { LoadNotice } from '@caotang/store';

/** A value a draft or manifest actually gives: neither absent nor null. */
export function isGiven<T>(value: T): value is NonNullable<T> {
  return value !== undefined && value !== null;
}

export function isWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

/** An ISO-8601 stamp as the manifest stores it: a string that parses as a date. */
export function isStamp(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value));
}

/** The first `max` code points of a string (a "character" in the spec's sense). */
export function clampCodePoints(text: string, max: number): { text: string; clamped: boolean } {
  const points = Array.from(text);
  if (points.length <= max) return { text, clamped: false };
  return { text: points.slice(0, max).join(''), clamped: true };
}

/** How many characters of a manifest value a load notice may carry. */
const NOTICE_CHARACTERS = 40;

/**
 * A manifest value as it appears inside a load notice. Notices are plain text, and the app
 * must render them as text, never as markup (a cross-scope request for apps/desktop). A value
 * a crafted manifest controls is flattened here: control, format and line-separator characters
 * become spaces, and the value is cut to {@link NOTICE_CHARACTERS}. A string is taken as
 * written; anything else as its JSON text.
 */
export function noticeText(value: unknown): string {
  const raw = typeof value === 'string' ? value : describeJson(value);
  const plain = raw.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');
  const fitted = clampCodePoints(plain, NOTICE_CHARACTERS);
  return fitted.clamped ? `${fitted.text}…` : fitted.text;
}

/** The values of keys a reader does not know, kept as written. Undefined when there are none. */
export function keptValues(source: Record<string, unknown>, keys: readonly string[]): Readonly<Record<string, unknown>> | undefined {
  if (keys.length === 0) return undefined;
  return Object.fromEntries(keys.map((key) => [key, source[key]]));
}

/** The notice for a field the reader does not know (project-format §6). */
export function unknownFieldNotice(path: string, key: string): LoadNotice {
  return { path: `${path}.${noticeText(key)}`, message: `unknown field "${noticeText(key)}" is kept in memory and dropped on next save` };
}

/**
 * The load-time walk of a manifest list (project-format §6): absent is an empty list, a value that is not a list is one notice, and an
 * entry that is not an object is dropped with a notice. `read` takes each object entry with its path and returns the notices it raises.
 * Never throws, so a broken list never blocks a project load.
 */
export function readManifestList(
  raw: unknown,
  list: { readonly field: string; readonly noun: string; readonly plural: string },
  read: (entry: Record<string, unknown>, path: string) => readonly LoadNotice[],
): LoadNotice[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return [{ path: list.field, message: `${list.field} is not a list; no ${list.plural} were loaded` }];
  return raw.flatMap((entry, position) => {
    const path = `${list.field}[${position}]`;
    if (!isRecord(entry)) return [{ path, message: `${list.noun} is not an object; dropped on load and not written back` }];
    return read(entry, path);
  });
}

function describeJson(value: unknown): string {
  try {
    const json = JSON.stringify(value);
    return typeof json === 'string' ? json : String(value);
  } catch {
    return '(not printable)';
  }
}
