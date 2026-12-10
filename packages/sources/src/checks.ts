/**
 * The predicates the shelf's readers build their shape checks from — sources-and-evidence.md §2.2: project files are untrusted
 * input, so every record is checked field by field before anything reads it. Internal: not exported from the package.
 */

export type Check = (value: unknown) => boolean;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const isString = (value: unknown): value is string => typeof value === 'string';

export const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A whole number of at least `min`. */
export const wholeFrom = (min: number): Check => (value) => typeof value === 'number' && Number.isInteger(value) && value >= min;

export const optional = (check: Check): Check => (value) => value === undefined || check(value);

export const listOf = (check: Check): Check => (value) => Array.isArray(value) && value.every(check);

export const oneOf = (values: ReadonlySet<string>): Check => (value) => typeof value === 'string' && values.has(value);

export const matching = (pattern: RegExp): Check => (value) => typeof value === 'string' && pattern.test(value);

export const stringList = listOf(isString);

/** A record whose named fields each pass their check. Fields the check does not name are not looked at: the shelf keeps them. */
export const shape =
  <T>(fields: Readonly<Record<string, Check>>) =>
  (value: unknown): value is T =>
    isRecord(value) && Object.entries(fields).every(([key, check]) => check(value[key]));
