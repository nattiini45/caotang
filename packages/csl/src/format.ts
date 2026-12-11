/** Formatting, affixes, quotes and text case (csl.md §7): what a style's attributes do to the text it read. */

import type { Attrs } from './style.js';
import { NO_MARKS, type Marks, type Piece } from './run.js';

/** The mark each formatting attribute sets, by value; a value not listed leaves the piece's own mark alone. */
const MARK_ATTRS: readonly (readonly [keyof Marks, string, ReadonlyMap<string, boolean>])[] = [
  ['em', 'font-style', new Map([['italic', true], ['oblique', true], ['normal', false]])],
  ['strong', 'font-weight', new Map([['bold', true], ['normal', false], ['light', false]])],
  ['smallCaps', 'font-variant', new Map([['small-caps', true], ['normal', false]])],
  ['underline', 'text-decoration', new Map([['underline', true], ['none', false]])],
];

/** The marks a node's attributes turn on or off, applied to pieces that already carry their own. */
export function markPieces(pieces: readonly Piece[], attrs: Attrs): Piece[] {
  const changes: Partial<Record<keyof Marks, boolean>> = {};
  for (const [mark, attr, values] of MARK_ATTRS) {
    const on = values.get(attrs[attr] ?? '');
    if (on !== undefined) changes[mark] = on;
  }
  if (Object.keys(changes).length === 0) return [...pieces];
  return pieces.map((piece) => ({ text: piece.text, marks: { ...(piece.marks ?? NO_MARKS), ...changes } }));
}

const STOP_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'from', 'in', 'into', 'nor', 'of', 'on', 'or', 'the', 'to', 'up', 'via', 'with', 'yet']);

const capitalizeFirst = (text: string): string => text.charAt(0).toLocaleUpperCase('en') + text.slice(1);

/** Every word capitalised but the English stop words, except a first or last word. */
function titleCase(text: string): string {
  const words = text.split(/(\s+)/);
  const letters = words.filter((w) => /\p{L}/u.test(w));
  let seen = 0;
  return words.map((word) => {
    if (!/\p{L}/u.test(word)) return word;
    seen += 1;
    const lower = word.toLocaleLowerCase('en');
    const first = seen === 1 || seen === letters.length;
    return !first && STOP_WORDS.has(lower) ? lower : capitalizeFirst(lower);
  }).join('');
}

const TEXT_CASES: ReadonlyMap<string, (text: string) => string> = new Map([
  ['lowercase', (text) => text.toLocaleLowerCase('en')],
  ['uppercase', (text) => text.toLocaleUpperCase('en')],
  ['capitalize-first', capitalizeFirst],
  ['capitalize-all', (text) => text.replace(/(^|[\s-])(\p{L})/gu, (_m, lead: string, letter: string) => lead + letter.toLocaleUpperCase('en'))],
  ['sentence', (text) => capitalizeFirst(text.toLocaleLowerCase('en'))],
  ['title', titleCase],
]);

/** `text` in the case `text-case` asks for; an unknown or absent case leaves it alone. */
export function applyCase(text: string, textCase: string | undefined): string {
  return TEXT_CASES.get(textCase ?? '')?.(text) ?? text;
}

const PUNCTUATION = '.,;:!?';

const CLOSING_QUOTES = '\u201d\u2019"\'';

/** Whether `a` ends and `b` starts with the same punctuation mark, which CSL writes once (\`2nd ed.\` + \`. \` is \`2nd ed. \`). */
function repeats(a: string, b: string): boolean {
  let trimmed = a;
  while (trimmed !== '' && CLOSING_QUOTES.includes(trimmed.charAt(trimmed.length - 1))) trimmed = trimmed.slice(0, -1);
  const last = trimmed.charAt(trimmed.length - 1);
  return last !== '' && last === b.charAt(0) && PUNCTUATION.includes(last);
}

export interface QuoteSettings {
  readonly open: string;
  readonly close: string;
  /** The locale's `punctuation-in-quote`: punctuation the suffix adds moves inside the closing quote. */
  readonly punctuationInQuote?: boolean;
}

/**
 * `text-case` for a node the renderer has already built, applied to the whole of it: `capitalize-first` and `sentence` are
 * about a passage's first word, so applying them piece by piece would capitalise (or lower) every child of a group.
 */
export function casePieces(pieces: readonly Piece[], textCase: string | undefined): Piece[] {
  if (textCase === undefined) return [...pieces];
  if (textCase !== 'capitalize-first' && textCase !== 'sentence') {
    return pieces.map((piece) => ({ text: applyCase(piece.text, textCase), marks: piece.marks }));
  }
  const whole = pieces.map((piece) => piece.text).join('');
  const changed = applyCase(whole, textCase);
  let offset = 0;
  return pieces.map((piece) => {
    const segment = changed.slice(offset, offset + piece.text.length);
    offset += piece.text.length;
    return { text: segment, marks: piece.marks };
  });
}

/** A style's formatting attributes made real, then its affixes: `prefix + quotes + content + quotes + suffix`, and empty in, empty out. */
export function decorate(pieces: readonly Piece[], attrs: Attrs, quotes?: QuoteSettings): Piece[] {
  if (pieces.length === 0) return [];
  let out = casePieces(pieces, attrs['text-case']);
  if (attrs['strip-periods'] === 'true') out = out.map((piece) => ({ text: piece.text.replace(/\./g, ''), marks: piece.marks }));
  out = markPieces(out, attrs);
  const last = out.length - 1;
  const quoted = attrs['quotes'] === 'true' ? quotes : undefined;
  if (quoted !== undefined) {
    editPiece(out, 0, (text) => quoted.open + text);
    editPiece(out, last, (text) => text + quoted.close);
  }
  const prefix = attrs['prefix'] ?? '';
  if (prefix !== '') editPiece(out, 0, (text) => prefix + text);
  let rest = attrs['suffix'] ?? '';
  // The locale's punctuation-in-quote: a comma or a full stop the suffix adds goes inside the closing quote the node wrote.
  const moved = /^([,.])(.*)$/s.exec(rest);
  const tail = out[last]?.text ?? '';
  if (moved !== null && quoted?.punctuationInQuote === true && tail.endsWith(quoted.close)) {
    const [, mark = '', after = ''] = moved;
    const content = tail.slice(0, -quoted.close.length);
    // The content may already end in that punctuation (`A title.` + `.`), and then it is written once.
    if (!content.endsWith(mark)) editPiece(out, last, () => `${content}${mark}${quoted.close}`);
    rest = after;
  }
  if (rest !== '') editPiece(out, last, (text) => (repeats(text, rest) ? text + rest.slice(1) : text + rest));
  return out;
}

/** Rewrites the text of `out[index]` in place, keeping its marks. */
function editPiece(out: Piece[], index: number, edit: (text: string) => string): void {
  const piece = out[index];
  if (piece !== undefined) out[index] = { text: edit(piece.text), marks: piece.marks };
}

/**
 * `pieces` appended to `out` with CSL's duplicate-punctuation rule: where the accumulated text ends with a mark and the next
 * piece starts with the same mark (\`title.\` then \`. In:\`), the mark is written once.
 */
export function appendPieces(out: Piece[], pieces: readonly Piece[]): void {
  for (const piece of pieces) {
    const last = out[out.length - 1];
    const repeated = last !== undefined && piece.text !== '' && repeats(last.text, piece.text);
    out.push(repeated ? { text: piece.text.slice(1), marks: piece.marks } : piece);
  }
}

/** Pieces joined by `delimiter`, an empty list staying empty. */
export function joinPieces(groups: readonly (readonly Piece[])[], delimiter: string): Piece[] {
  const out: Piece[] = [];
  for (const group of groups) {
    if (group.length === 0) continue;
    const previous = out[out.length - 1];
    if (previous !== undefined && delimiter !== '') {
      // A delimiter never doubles a space or a punctuation mark the text already ends with (DIN's `2. ` + ` `).
      const doubled = repeats(previous.text, delimiter);
      const spaced = /\s$/.test(previous.text) && /^\s/.test(delimiter);
      if (doubled) out.push({ text: delimiter.slice(1), marks: NO_MARKS });
      else if (!spaced) out.push({ text: delimiter, marks: NO_MARKS });
    }
    out.push(...group);
  }
  return out;
}
