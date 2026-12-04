/** Formatting, affixes, quotes and text case (csl.md §7): what a style's attributes do to the text it read. */

import type { Attrs } from './style.js';
import { NO_MARKS, type Marks, type Piece } from './run.js';

export function setMark(marks: Marks, name: keyof Marks, on: boolean): Marks {
  return { ...marks, [name]: on };
}

/** The marks a node's attributes turn on or off, applied to pieces that already carry their own. */
export function markPieces(pieces: readonly Piece[], attrs: Attrs): Piece[] {
  const em = attrs['font-style'] === 'italic' || attrs['font-style'] === 'oblique' ? true : attrs['font-style'] === 'normal' ? false : undefined;
  const strong = attrs['font-weight'] === 'bold' ? true : attrs['font-weight'] === 'normal' || attrs['font-weight'] === 'light' ? false : undefined;
  const smallCaps = attrs['font-variant'] === 'small-caps' ? true : attrs['font-variant'] === 'normal' ? false : undefined;
  const underline = attrs['text-decoration'] === 'underline' ? true : attrs['text-decoration'] === 'none' ? false : undefined;
  if (em === undefined && strong === undefined && smallCaps === undefined && underline === undefined) return [...pieces];
  return pieces.map((piece) => {
    const base = piece.marks ?? NO_MARKS;
    const marks: Marks = {
      em: em ?? base.em,
      strong: strong ?? base.strong,
      smallCaps: smallCaps ?? base.smallCaps,
      underline: underline ?? base.underline,
    };
    return { text: piece.text, marks };
  });
}

const STOP_WORDS = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'from', 'in', 'into', 'nor', 'of', 'on', 'or', 'the', 'to', 'up', 'via', 'with', 'yet']);

/** `text` in the case `text-case` asks for. `title` capitalises every word but the English stop words, except a first or last word. */
export function applyCase(text: string, textCase: string | undefined): string {
  switch (textCase) {
    case 'lowercase': return text.toLocaleLowerCase('en');
    case 'uppercase': return text.toLocaleUpperCase('en');
    case 'capitalize-first': return text === '' ? text : text.charAt(0).toLocaleUpperCase('en') + text.slice(1);
    case 'capitalize-all': return text.replace(/(^|[\s-])(\p{L})/gu, (_m, lead: string, letter: string) => lead + letter.toLocaleUpperCase('en'));
    case 'sentence': {
      const lower = text.toLocaleLowerCase('en');
      return lower === '' ? lower : lower.charAt(0).toLocaleUpperCase('en') + lower.slice(1);
    }
    case 'title': {
      const words = text.split(/(\s+)/);
      const letters = words.filter((w) => /\p{L}/u.test(w));
      let seen = 0;
      return words.map((word) => {
        if (!/\p{L}/u.test(word)) return word;
        seen += 1;
        const lower = word.toLocaleLowerCase('en');
        const first = seen === 1 || seen === letters.length;
        if (!first && STOP_WORDS.has(lower)) return lower;
        return lower.charAt(0).toLocaleUpperCase('en') + lower.slice(1);
      }).join('');
    }
    default: return text;
  }
}

const PUNCTUATION = '.,;:!?';

/** Whether `a` ends and `b` starts with the same punctuation mark, which CSL writes once (\`2nd ed.\` + \`. \` is \`2nd ed. \`). */
const CLOSING_QUOTES = '\u201d\u2019"\'';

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
  let out = [...pieces];
  if (out.length === 0) return out;
  out = casePieces(out, attrs['text-case']);
  if (attrs['strip-periods'] === 'true') out = out.map((piece) => ({ text: piece.text.replace(/\./g, ''), marks: piece.marks }));
  out = markPieces(out, attrs);
  if (attrs['quotes'] === 'true' && quotes !== undefined) {
    const first = out[0];
    if (first !== undefined) out[0] = { text: quotes.open + first.text, marks: first.marks ?? NO_MARKS };
    const last = out[out.length - 1];
    if (last !== undefined) out[out.length - 1] = { text: last.text + quotes.close, marks: last.marks ?? NO_MARKS };
  }
  const prefix = attrs['prefix'] ?? '';
  const suffix = attrs['suffix'] ?? '';
  if (prefix !== '') {
    const first = out[0];
    if (first !== undefined) out[0] = { text: prefix + first.text, marks: first.marks };
  }
  if (suffix !== '') {
    // The locale's punctuation-in-quote: a comma or a full stop the suffix adds goes inside the closing quote the node wrote.
    let rest = suffix;
    const last = out[out.length - 1];
    const moveable = quotes?.punctuationInQuote === true && attrs['quotes'] === 'true' && last !== undefined && last.text.endsWith(quotes.close);
    if (moveable && last !== undefined && quotes !== undefined) {
      const match = /^([,.])(.*)$/s.exec(suffix);
      const quote = quotes.close;
      const content = last.text.slice(0, -quote.length);
      // The content may already end in that punctuation (`A title.` + `.`), and then it is written once.
      if (match !== null && !content.endsWith(match[1] ?? '')) {
        out[out.length - 1] = { text: `${content}${match[1] ?? ''}${quote}`, marks: last.marks };
        rest = match[2] ?? '';
      } else if (match !== null) {
        rest = match[2] ?? '';
      }
    }
    if (rest !== '') {
      const tail = out[out.length - 1];
      if (tail !== undefined) {
        const joined = repeats(tail.text, rest) ? tail.text + rest.slice(1) : tail.text + rest;
        out[out.length - 1] = { text: joined, marks: tail.marks };
      }
    }
  }
  return out;
}

/**
 * `pieces` appended to `out` with CSL's duplicate-punctuation rule: where the accumulated text ends with a mark and the next
 * piece starts with the same mark (\`title.\` then \`. In:\`), the mark is written once.
 */
export function appendPieces(out: Piece[], pieces: readonly Piece[]): void {
  for (const piece of pieces) {
    const last = out[out.length - 1];
    if (last !== undefined && piece.text !== '' && repeats(last.text, piece.text)) {
      out[out.length - 1] = { text: last.text, marks: last.marks };
      out.push({ text: piece.text.slice(1), marks: piece.marks });
      continue;
    }
    out.push(piece);
  }
}

/** Pieces joined by `delimiter`, an empty list staying empty. */
export function joinPieces(groups: readonly (readonly Piece[])[], delimiter: string, marks: Marks = NO_MARKS): Piece[] {
  const out: Piece[] = [];
  for (const group of groups) {
    if (group.length === 0) continue;
    const previous = out[out.length - 1];
    if (previous !== undefined && delimiter !== '') {
      // A delimiter never doubles a space or a punctuation mark the text already ends with (DIN's `2. ` + ` `).
      const doubled = repeats(previous.text, delimiter);
      const spaced = /\s$/.test(previous.text) && /^\s/.test(delimiter);
      if (!spaced) out.push({ text: doubled ? delimiter.slice(1) : delimiter, marks });
      else if (doubled) out.push({ text: delimiter.slice(1), marks });
    }
    out.push(...group);
  }
  return out;
}
