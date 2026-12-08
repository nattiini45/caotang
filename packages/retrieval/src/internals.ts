/** The lexical internals the document index and the source index share — the machinery of retrieval.md, no DOM. */

import * as codexText from '@caotang/codex';

export interface Token { readonly term: string; readonly from: number; readonly to: number }
const { canonical, caseFold } = codexText;
export const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
export const fold = (text: string): string => caseFold(canonical(text));
export const boundary = (text: string, at: number): number => at > 0 && /[\uDC00-\uDFFF]/.test(text[at] ?? '') ? at - 1 : at;

export function passages(text: string): readonly [number, number][] {
  const paragraphs: [number, number][] = [];
  let from = 0;
  for (const separator of text.matchAll(/\r?\n[ \t]*\r?\n/g)) {
    if (separator.index > from) paragraphs.push([from, separator.index]);
    from = separator.index + separator[0].length;
  }
  if (from < text.length) paragraphs.push([from, text.length]);
  const result: [number, number][] = [];
  let pending: [number, number] | undefined;
  for (const [start, end] of paragraphs) {
    if (pending !== undefined && end - pending[0] > 800) { result.push(pending); pending = undefined; }
    if (end - start <= 1600) {
      pending = [pending?.[0] ?? start, end];
      continue;
    }
    for (let cursor = start; cursor < end;) {
      let next = Math.min(cursor + 800, end);
      if (next < end) {
        const space = cursor + text.slice(cursor, next).lastIndexOf(' ');
        if (space > cursor + 400) next = space;
      }
      next = boundary(text, next);
      result.push([cursor, next]);
      cursor = next;
    }
  }
  if (pending !== undefined) result.push(pending);
  return result;
}
