/**
 * Small value guards that many packages wrote out for themselves. Each one behaves exactly like the most common of the
 * copies it replaces; a copy whose behaviour differs (named in each doc comment) is a different helper and keeps its own.
 */

/** A non-null object that is not an array: the shape a JSON object parses to. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The keys of `value` that `allowed` does not list, in `value`'s own key order: the check behind every closed key set.
 * Empty when the object holds only allowed keys.
 */
export function unknownKeys(value: object, allowed: readonly string[] | ReadonlySet<string>): string[] {
  return Object.keys(value).filter((key) => !('has' in allowed ? allowed.has(key) : allowed.includes(key)));
}

/** The message of a thrown value: an `Error`'s own message, anything else as `String` writes it. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * `value` held to `[min, max]`. With `min > max` the answer is `max`, and a `NaN` stays `NaN`, as `Math.min(max,
 * Math.max(min, value))` gives them (the editor's seam.ts compares instead, and answers `min` for an inverted range).
 */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Text escaped for XML character data and attribute values: the five predefined entities and nothing else. A character XML
 * cannot hold passes through; the exporters that drop those (EPUB, ComicInfo) keep their own escapers.
 */
export function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
