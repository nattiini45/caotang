/** The members of `fields` that are set, so an absent optional member stays absent rather than present as `undefined`. */
export function defined<T extends object>(fields: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

/**
 * At most `max` UTF-16 units, cut on a code-point boundary, with an ellipsis when it was
 * cut. The result's `.length` is `<= max` even when the text holds astral characters, so a
 * caller that reads "200 chars" as `.length` is not surprised.
 */
export function clipChars(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = '';
  for (const point of text) {
    if (out.length + point.length > max - 1) break;
    out += point;
  }
  return `${out}…`;
}
