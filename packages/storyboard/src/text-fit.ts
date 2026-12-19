/**
 * How the contact sheet measures and wraps text — [storyboard.md](../../../docs/architecture/storyboard.md) §6.
 *
 * Text width is estimated, not measured. Helvetica averages about half an em per character, and the
 * layout uses {@link SHEET_LAYOUT}`.charWidthEm` of 0.55 so a wrapped line stays inside its card. A wide
 * character (Chinese, Japanese kana, Korean Hangul, full-width forms) counts one em
 * ({@link SHEET_LAYOUT}`.wideCharWidthEm`), the width the PDF's CJK font gives it. An estimate that errs wide
 * is the safe error here: it wraps early rather than overflow, and the emitter cuts with the real font.
 *
 * An Arabic letter counts 0.5 em and a Hebrew letter 0.55 em (`arabicCharWidthEm`, `hebrewCharWidthEm`: the averages of Noto Sans Arabic
 * and Noto Sans Hebrew), and a mark of either none, since the PDF leaves marks out. Text wraps in logical order, which is right for
 * both directions; the emitter puts each line in visual order.
 *
 * A Devanagari letter counts 0.63 em (`devanagariCharWidthEm`: the average advance of the consonants of Noto Sans Devanagari), and a
 * combining mark of any Brahmic script none: a vowel sign, a nukta, a virama or an anusvara is drawn on or beside its consonant and a
 * conjunct is narrower than its parts, so the estimate stays at the wide side and the emitter cuts with the real font, on a cluster.
 *
 * An emoji is measured, wrapped and cut as one unit however many code points it has (a ZWJ family, a flag, a keycap, a
 * skin tone: `./emoji.ts`), and counts {@link SHEET_LAYOUT}`.emojiWidthEm`, the advance the PDF's emoji font gives it. A line
 * may break between two emoji, as between two Chinese characters, and never inside one.
 *
 * Lines break at spaces, and between two Chinese or Japanese characters, since those scripts put no spaces
 * between words. Korean is written with spaces, so a Hangul word breaks at its spaces, as Latin does. A closing
 * mark (。、，」 and the like) stays on the line before it, and an opening mark (「（ and the like) on the line
 * after it.
 */

import { clustersOf, inRanges, isBrahmic, isEmojiPicture, isRtlMark, rtlScriptOf, type RtlScript } from '@caotang/pdf-fonts';

import { SHEET_LAYOUT } from './sheet-layout.js';

export const ELLIPSIS = '…';

/**
 * The Wide and Fullwidth code points of Unicode 15.1's East Asian Width property that are not emoji (an emoji is measured on its own,
 * wider still), by block: Hangul Jamo, the angle brackets 〈 and 〉 (U+2329, U+232A), the CJK radicals to Yi (with kana, bopomofo and
 * the unified ideographs, but not U+303F), Hangul syllables, the compatibility ideographs, the vertical and small forms, the full-width
 * forms, the ideographic symbols, Tangut, Khitan, the kana supplements and Nüshu, the enclosed ideographic supplement, and the
 * supplementary ideographic planes. Taken by block, the ranges also hold a few unassigned or narrow code points; those count wide too,
 * which is the safe error (see the header).
 */
const WIDE_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x2329, 0x232a],
  [0x2e80, 0x303e],
  [0x3040, 0xa4cf],
  [0xa960, 0xa97f],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x16fe0, 0x18d7f],
  [0x1aff0, 0x1b2ff],
  [0x1f200, 0x1f2ff],
  [0x20000, 0x3fffd],
];

/** Hangul: wide, but a Korean word breaks at its spaces, not between its syllables. */
const HANGUL_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x11ff],
  [0x3130, 0x318f],
  [0xa960, 0xa97f],
  [0xac00, 0xd7af],
];

/** Whether a character is wide: drawn one em across, as East Asian scripts are. */
export function isWide(char: string): boolean {
  return inRanges(char.codePointAt(0) ?? 0, WIDE_RANGES);
}

function isHangul(char: string): boolean {
  return inRanges(char.codePointAt(0) ?? 0, HANGUL_RANGES);
}

/** Marks that must not start a line: closing brackets and quotes, and the comma, full stop and other marks after a word. */
const NO_LINE_START = new Set([...'、。，．：；！？）」』】〕〉》〗〙〛｝］〟’”・ー々ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ…‥']);
/** Narrow marks that must not start a line when they follow a wide character: `走进茶馆, orders` keeps the comma with 馆. */
const NARROW_NO_LINE_START = new Set([...',.;:!?)]}%']);
/** Marks that must not end a line: opening brackets and quotes. */
const NO_LINE_END = new Set([...'（「『【〔〈《〖〘〚｛［〝‘“']);

const RTL_LETTER_EMS: Readonly<Record<RtlScript, number>> = {
  arabic: SHEET_LAYOUT.arabicCharWidthEm,
  hebrew: SHEET_LAYOUT.hebrewCharWidthEm,
};

/** The estimated advance of one character, in em: Arabic, Hebrew and Devanagari letters at their fonts' averages, their marks at none. */
function charEms(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  const script = rtlScriptOf(code);
  if (script !== undefined) return isRtlMark(char) ? 0 : RTL_LETTER_EMS[script];
  if (isBrahmic(code)) return /^\p{M}/u.test(char) ? 0 : SHEET_LAYOUT.devanagariCharWidthEm;
  return isWide(char) ? SHEET_LAYOUT.wideCharWidthEm : SHEET_LAYOUT.charWidthEm;
}

/** Estimated width of a run of text at a font size. See the header on why this is an estimate. */
export function measureText(text: string, fontSize: number): number {
  let ems = 0;
  for (const cluster of clustersOf(text)) {
    if (isEmojiPicture(cluster)) ems += SHEET_LAYOUT.emojiWidthEm;
    else for (const char of cluster) ems += charEms(char);
  }
  return ems * fontSize;
}

/** A wrapped line may be this much wider than its box, for floating-point error, and still fit. */
const FIT_EPSILON = 1e-6;

function fits(text: string, maxWidth: number, fontSize: number): boolean {
  return measureText(text, fontSize) <= maxWidth + FIT_EPSILON;
}

/**
 * The pieces a word may break between. A run of other characters is one piece; each Chinese or Japanese character, and each
 * emoji, is a piece of its own, so a line may break between any two of them. A mark that must not start a line joins the
 * piece before it, and one that must not end a line joins the piece after it. The word is read by grapheme cluster, so an
 * emoji sequence or a letter with its marks is never split.
 */
function piecesOf(word: string): string[] {
  const raw: string[] = [];
  let narrow = '';
  for (const char of clustersOf(word)) {
    if ((isWide(char) && !isHangul(char)) || isEmojiPicture(char) || NO_LINE_START.has(char) || NO_LINE_END.has(char)) {
      if (narrow !== '') raw.push(narrow);
      narrow = '';
      raw.push(char);
    } else {
      narrow += char;
    }
  }
  if (narrow !== '') raw.push(narrow);

  const pieces: string[] = [];
  let carry = '';
  for (const piece of raw) {
    if (NO_LINE_END.has(piece)) {
      carry += piece;
    } else if ((NO_LINE_START.has(piece) || NARROW_NO_LINE_START.has([...piece][0] ?? '')) && pieces.length > 0 && carry === '') {
      appendToLast(pieces, piece);
    } else {
      pieces.push(carry + piece);
      carry = '';
    }
  }
  if (carry !== '') appendToLast(pieces, carry);
  return pieces;
}

/** Joins text onto the last piece, or starts the first piece with it when there is none yet. */
function appendToLast(pieces: string[], text: string): void {
  const last = pieces.pop();
  pieces.push(last === undefined ? text : last + text);
}

/** The longest start of `text` that fits the width, at least one grapheme cluster, so a line always moves on. */
function longestFit(text: string, maxWidth: number, fontSize: number): string {
  const chars = clustersOf(text);
  let keep = 1;
  while (keep < chars.length && fits(chars.slice(0, keep + 1).join(''), maxWidth, fontSize)) keep += 1;
  return chars.slice(0, keep).join('');
}

/**
 * Wraps text to a width in at most `maxLines` lines. Words wrap on spaces and between wide characters (see the header), a
 * piece longer than a line is broken, and text past the last line is cut with an ellipsis on that line, so a reader sees
 * that more follows. Deterministic: the same text, width and size always give the same lines.
 */
export function wrapText(text: string, maxWidth: number, fontSize: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = '';
  const flush = (): void => {
    if (line !== '') lines.push(line);
    line = '';
  };

  for (const word of text.split(/\s+/).filter((part) => part !== '')) {
    let joiner = line === '' ? '' : ' ';
    for (const piece of piecesOf(word)) {
      let rest = piece;
      if (fits(`${line}${joiner}${rest}`, maxWidth, fontSize)) {
        line = `${line}${joiner}${rest}`;
      } else {
        flush();
        while (!fits(rest, maxWidth, fontSize)) {
          const head = longestFit(rest, maxWidth, fontSize);
          lines.push(head);
          rest = rest.slice(head.length);
        }
        line = rest;
      }
      joiner = '';
    }
  }
  flush();

  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  const chars = clustersOf(kept[maxLines - 1] ?? '');
  while (chars.length > 0 && !fits(`${chars.join('')}${ELLIPSIS}`, maxWidth, fontSize)) chars.pop();
  kept[maxLines - 1] = `${chars.join('')}${ELLIPSIS}`;
  return kept;
}

/** The first line of a wrapped text: what a one-line box shows. */
export function firstWrappedLine(text: string, maxWidth: number, fontSize: number): string {
  return wrapText(text, maxWidth, fontSize, 1)[0] ?? '';
}
