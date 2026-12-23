/**
 * Small text helpers the FDX modules share: one line of text, and a counted phrase for the notices. They live here
 * rather than in the reader or the writer so `fdx-report.ts` can use the count helper without pulling either the
 * reader or the renderer into a bundle.
 */

/** Collapses every white-space run to one space and trims the ends. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** `count` with its singular or plural noun: "1 scene", "2 scenes". */
export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}
