/**
 * What every step-3 check in `validate.ts` and its `validate-*.ts` sections shares: the two report channels and the
 * drop-with-a-warning move ([project-format.md §2](docs/architecture/project-format.md)).
 */

/** Reports one violation at a field path, e.g. `tree[4].order`. */
export type Report = (path: string, message: string) => void;

/** A fatal violation stops the load; a warning never does. */
export interface Sink {
  readonly fatal: Report;
  readonly warn: Report;
}

export function isIsoDate(v: unknown): v is string {
  return typeof v === 'string' && !Number.isNaN(Date.parse(v));
}

export function isString(v: unknown): v is string {
  return typeof v === 'string';
}

export function isBoolean(v: unknown): v is boolean {
  return typeof v === 'boolean';
}

export function isStringList(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(isString);
}

/** A check that `v` is one of `values`. */
export function oneOf(values: readonly unknown[]): (v: unknown) => boolean {
  return (v) => values.includes(v);
}

/** A check that `v` is a safe integer from `min` to `max`. */
export function wholeIn(min: number, max: number): (v: unknown) => v is number {
  return (v): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
}

/**
 * Deletes `record[key]` with a warning when it is present and fails `ok`, and says whether it did. The load keeps
 * what it can and drops a value the writer could not write back, so the next save does not carry it.
 */
export function dropInvalid(
  record: Record<string, unknown>,
  key: string,
  ok: (value: unknown) => boolean,
  path: string,
  message: string,
  warn: Report,
): boolean {
  const value = record[key];
  if (value === undefined || ok(value)) return false;
  warn(path, message);
  delete record[key];
  return true;
}
