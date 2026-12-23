/** The small helpers the timeline modules share. */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Appends `value` to the list kept under `key`, starting the list when there is none. */
export function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

/** The distinct values in first-seen order; none for an absent list. */
export function uniq(values: readonly string[] | undefined): string[] {
  return values === undefined ? [] : [...new Set(values)];
}

/** A remainder with the divisor's sign, so negative days and years land in the right period. */
export function floorMod(value: number, step: number): number {
  return ((value % step) + step) % step;
}

/** Orders two strings by code point, the same in every locale. */
export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
