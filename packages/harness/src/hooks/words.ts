/**
 * The literal whole-word matching a `pattern` hook uses (hooks.md §3): fold text, then find every occurrence that sits on a word
 * boundary, or inside a script written without spaces. Literal only: there is no pattern syntax to run.
 */

const WORD_CHAR = /^[\p{L}\p{N}\p{M}_]$/u;
/** Scripts written without spaces: a word in them has no boundary to look for. */
const UNSEGMENTED = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]$/u;

const isWordChar = (point: number): boolean => WORD_CHAR.test(String.fromCodePoint(point));
const isUnsegmented = (point: number): boolean => UNSEGMENTED.test(String.fromCodePoint(point));

/** NFC and case-folded, so "É" typed as one code point or two, and in either case, is one word. */
export function foldText(text: string): string {
  return text.normalize('NFC').toLowerCase().normalize('NFC');
}

const isLow = (unit: number): boolean => unit >= 0xdc00 && unit <= 0xdfff;
const isHigh = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff;

/** The code point that ends just before `at`, or undefined at the start. */
function pointBefore(text: string, at: number): number | undefined {
  if (at <= 0) return undefined;
  const unit = text.charCodeAt(at - 1);
  if (isLow(unit) && at >= 2 && isHigh(text.charCodeAt(at - 2))) return text.codePointAt(at - 2);
  return unit;
}

/** Whether a match of `needle` at `at` is a whole word: its edges sit on a boundary, or in a script written without spaces. */
function wholeWord(text: string, at: number, needle: string): boolean {
  // A match must start and end on a code point, never inside a surrogate pair.
  if (isLow(text.charCodeAt(at)) && at > 0 && isHigh(text.charCodeAt(at - 1))) return false;
  const end = at + needle.length;
  if (end < text.length && isLow(text.charCodeAt(end)) && isHigh(text.charCodeAt(end - 1))) return false;
  const first = needle.codePointAt(0) as number;
  const last = pointBefore(needle, needle.length) as number;
  const before = pointBefore(text, at);
  const after = end < text.length ? (text.codePointAt(end) as number) : undefined;
  // A word edge is open when nothing word-like sits beside it, or when either side is a script written without spaces (Latin beside Han is two words).
  const open = (inside: number, outside: number | undefined): boolean =>
    outside === undefined || !isWordChar(outside) || !isWordChar(inside) || isUnsegmented(outside) || isUnsegmented(inside);
  return open(first, before) && open(last, after);
}

/** How many times `needle` occurs in `text` as a whole word. Both are folded here. Literal: there is no pattern syntax to run. */
export function countWholeWord(text: string, needle: string): number {
  const haystack = foldText(text);
  const target = foldText(needle);
  if (target === '') return 0;
  let count = 0;
  for (let at = haystack.indexOf(target); at !== -1; at = haystack.indexOf(target, at + target.length)) {
    if (wholeWord(haystack, at, target)) count += 1;
  }
  return count;
}
