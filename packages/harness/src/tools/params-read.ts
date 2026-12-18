/**
 * Small readers over the untrusted params a tool receives — the values the closed schema has
 * already shape-checked, read again without trusting their type. The picture, comic and primitive
 * tools each carried their own copy; they live here so a reader behaves the same wherever a tool
 * reads a caller's param or a prepared command's field.
 */

import { isRecord } from '../util.js';

/** The record a value is, or an empty one: an absent or non-object param reads as no fields. */
export function record(value: unknown): Readonly<Record<string, unknown>> {
  return isRecord(value) ? value : {};
}

/** A string field of a record, or the empty string when it is absent or another type. */
export function textIn(source: Readonly<Record<string, unknown>>, key: string): string {
  const value = source[key];
  return typeof value === 'string' ? value : '';
}

/** A list field of a value, or an empty list. */
export function listIn(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}
