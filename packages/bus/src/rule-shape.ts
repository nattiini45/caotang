/**
 * The strict JSON-shape guards the writer-authored rule files share — [command-bus.md §9](../../../docs/architecture/command-bus.md),
 * [project-format.md §2](../../../docs/architecture/project-format.md). Hooks (`hook-rules.ts`) and macros (`macro-rules.ts`) both read
 * data from a project folder anyone may have written, so both refuse a non-plain object, a key outside a closed set, a key that
 * would reach an object's prototype, and an id outside the Crockford base32 alphabet. The checks live once here; each rule file
 * binds the noun its refusals name (`hook`, `macro`) and its one known-but-unsupported key, so each keeps its own wording.
 */

import { invalid } from './params.js';
import type { CommandError, Result } from './result.js';

/** The alphabet of the ids the store mints for writer-authored records (hooks, macros, saved filters, goals). */
export const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A key that would reach an object's prototype if it were ever copied by assignment. Refused wherever a key can appear. */
export const FORBIDDEN_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];

/** Whether `value` is a JSON object with a plain prototype (`Object.prototype` or `null`): a writer-authored record, never an array or a class instance. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/** Whether `value` is `prefix` followed by ten Crockford base32 characters. Scanned, not matched by a pattern. */
export function isCrockfordId(value: unknown, prefix: string): value is string {
  if (typeof value !== 'string' || value.length !== 12 || !value.startsWith(prefix)) return false;
  for (let i = 2; i < value.length; i += 1) if (!CROCKFORD.includes(value.charAt(i))) return false;
  return true;
}

/**
 * A closed key set over a writer-authored record: the first key outside `allowed` is the refusal. `noun` is the record's name in
 * the message (`hook`, `macro`) and `specialHint` supplies a known-but-unsupported key's own corrective path when it has one.
 */
export function unknownKeyOf(
  value: Record<string, unknown>,
  allowed: readonly string[],
  at: string,
  noun: 'hook' | 'macro',
  specialHint?: (key: string) => string | undefined,
): Result<never, CommandError> | undefined {
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.includes(key)) return invalid(`${at} has a "${key}" key, which a ${noun} never holds`, `remove the "${key}" key`, `${at}.${key}`);
    if (!allowed.includes(key)) {
      const hint = specialHint?.(key) ?? `${at} carries only: ${allowed.join(', ')}`;
      return invalid(`${at}.${key} is not a ${noun} field`, hint, `${at}.${key}`);
    }
  }
  return undefined;
}
