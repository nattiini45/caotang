/**
 * What JSON can hold, checked all the way down. The loader keeps what the writer can write back and the writer refuses what it
 * cannot, so both read this rule: a finite number (JSON writes NaN as `null` and parses `1e400` as Infinity), no BigInt, no
 * `undefined`, and only plain objects (a Map or a Set is written as `{}`). The loader's per-field rules add to this one.
 */

/** The first value inside another that JSON cannot hold, and why. */
export interface JsonValueProblem {
  /** Where the offending value sits inside the one that was checked: `.key`, `[0]`. */
  readonly path: string;
  /** Why JSON cannot hold it. */
  readonly reason: string;
}

/**
 * The first value inside `value` that JSON cannot hold, or `undefined`. The path names the offending part (empty for the value
 * itself). A value that refers to itself is refused too: JSON cannot write it, and the walk would not end.
 */
export function jsonValueProblem(value: unknown, path = ''): JsonValueProblem | undefined {
  return problemIn(value, path, new Set());
}

/** A number JSON can hold: a finite one. */
export function isJsonNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** The walk, with the values on the path above it — a value that refers to itself is caught there. */
function problemIn(value: unknown, path: string, above: ReadonlySet<object>): JsonValueProblem | undefined {
  if (value === undefined) {
    return { path, reason: 'the value is not there, and a field that is not there cannot be written as JSON' };
  }
  if (typeof value === 'bigint') {
    return { path, reason: 'a BigInt is not JSON' };
  }
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return undefined;
    return { path, reason: `${String(value)} is not a JSON number` };
  }
  if (typeof value === 'function' || typeof value === 'symbol') {
    return { path, reason: `a ${typeof value} is not JSON` };
  }
  if (Array.isArray(value)) {
    if (above.has(value)) return { path, reason: 'the value refers to itself, and JSON cannot write that' };
    const inside = new Set(above).add(value);
    for (const [index, item] of value.entries()) {
      const problem = problemIn(item, `${path}[${index}]`, inside);
      if (problem !== undefined) return problem;
    }
    return undefined;
  }
  if (typeof value === 'object' && value !== null) {
    if (above.has(value)) return { path, reason: 'the value refers to itself, and JSON cannot write that' };
    if (!isPlainObject(value)) return { path, reason: notPlainReason(value) };
    const inside = new Set(above).add(value);
    for (const [key, item] of Object.entries(value)) {
      const problem = problemIn(item, `${path}.${key}`, inside);
      if (problem !== undefined) return problem;
    }
  }
  return undefined;
}

/** A plain object, `Object.create(null)` included: one JSON writes as the object it is. */
function isPlainObject(value: object): boolean {
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

/** Why JSON cannot write this object as the object it is. */
function notPlainReason(value: object): string {
  const name = value.constructor?.name ?? 'object';
  if (value instanceof Map || value instanceof Set) {
    return `a ${name} is written as {} by JSON, and its contents are dropped`;
  }
  if (value instanceof Date) {
    return 'a Date is written as a string by JSON, which changes its value';
  }
  return `a ${name} is not a plain object, and JSON writes only the fields it has`;
}
