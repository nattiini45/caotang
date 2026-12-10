/**
 * What the fallback fonts print, known before either font loads, so a PDF can name the characters that print as "?" before it
 * reads a font ([screenplay.md §5.3](../../../docs/architecture/screenplay.md)). The tables are generated from the font files
 * (scripts/cjk-coverage.mjs, scripts/emoji-coverage.mjs, scripts/script-font-coverage.mjs: Arabic, Hebrew, Devanagari), and the tests check them against the files.
 */

import { NOTO_ARABIC_RANGES } from './coverage/noto-arabic-coverage.js';
import { NOTO_BENGALI_RANGES } from './coverage/noto-bengali-coverage.js';
import { NOTO_DEVANAGARI_RANGES } from './coverage/noto-devanagari-coverage.js';
import { NOTO_GURMUKHI_RANGES } from './coverage/noto-gurmukhi-coverage.js';
import { NOTO_GUJARATI_RANGES } from './coverage/noto-gujarati-coverage.js';
import { NOTO_KANNADA_RANGES } from './coverage/noto-kannada-coverage.js';
import { NOTO_MALAYALAM_RANGES } from './coverage/noto-malayalam-coverage.js';
import { NOTO_ORIYA_RANGES } from './coverage/noto-oriya-coverage.js';
import { NOTO_SINHALA_RANGES } from './coverage/noto-sinhala-coverage.js';
import { NOTO_TAMIL_RANGES } from './coverage/noto-tamil-coverage.js';
import { NOTO_TELUGU_RANGES } from './coverage/noto-telugu-coverage.js';
import { NOTO_CJK_RANGES } from './coverage/noto-cjk-coverage.js';
import { NOTO_EMOJI_LAYOUT, NOTO_EMOJI_RANGES, NOTO_EMOJI_SEQUENCES, NOTO_EMOJI_TONED } from './coverage/noto-emoji-coverage.js';
import { NOTO_HEBREW_RANGES } from './coverage/noto-hebrew-coverage.js';

export type Ranges = readonly (readonly [number, number])[];

/** A "gap.length" range table (base 36) decoded to inclusive ranges in code point order. */
export function decodeRanges(table: string): Ranges {
  const ranges: [number, number][] = [];
  let end = -1;
  for (const token of table.split(' ')) {
    const [gap, length] = token.split('.').map((part) => parseInt(part, 36)) as [number, number];
    const start = end + 1 + gap;
    end = start + length - 1;
    ranges.push([start, end]);
  }
  return ranges;
}

/** A sequence table (code points in base 36 joined by dots, space-separated) decoded to a set of strings. */
function decodeSequences(table: string): ReadonlySet<string> {
  return new Set(table.split(' ').map((seq) => String.fromCodePoint(...seq.split('.').map((part) => parseInt(part, 36)))));
}

export function inRanges(code: number, ranges: Ranges): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const range = ranges[mid] as readonly [number, number];
    if (code < range[0]) hi = mid - 1;
    else if (code > range[1]) lo = mid + 1;
    else return true;
  }
  return false;
}

/** A value built on first use and kept: a table is decoded only by a document that needs its font. */
function once<T>(build: () => T): () => T {
  let value: T | undefined;
  return () => (value ??= build());
}

/** Whether a range table, decoded on first use, holds a character (its first code point). */
export function rangesMap(table: string): (ch: string) => boolean {
  const ranges = once(() => decodeRanges(table));
  return (ch) => inRanges(ch.codePointAt(0) ?? 0, ranges());
}

/** Whether the CJK fallback font (Noto Sans Mono CJK SC) has a glyph for a character. */
export const fallbackCovers = rangesMap(NOTO_CJK_RANGES);

/** Whether Noto Sans Arabic maps a character. */
export const arabicFontMaps = rangesMap(NOTO_ARABIC_RANGES);

/** Whether Noto Sans Hebrew maps a character. */
export const hebrewFontMaps = rangesMap(NOTO_HEBREW_RANGES);

/** Whether each Noto script font maps a character, by Indic script. */
const INDIC_MAPS = {
  devanagari: rangesMap(NOTO_DEVANAGARI_RANGES),
  bengali: rangesMap(NOTO_BENGALI_RANGES),
  gurmukhi: rangesMap(NOTO_GURMUKHI_RANGES),
  gujarati: rangesMap(NOTO_GUJARATI_RANGES),
  oriya: rangesMap(NOTO_ORIYA_RANGES),
  tamil: rangesMap(NOTO_TAMIL_RANGES),
  telugu: rangesMap(NOTO_TELUGU_RANGES),
  kannada: rangesMap(NOTO_KANNADA_RANGES),
  malayalam: rangesMap(NOTO_MALAYALAM_RANGES),
  sinhala: rangesMap(NOTO_SINHALA_RANGES),
} as const;

/** The Indic scripts a font covers. */
export type IndicScriptName = keyof typeof INDIC_MAPS;

/** Whether the font of an Indic script maps a character. */
export function indicFontMaps(script: IndicScriptName, ch: string): boolean {
  return INDIC_MAPS[script](ch);
}

/** Whether the emoji fallback font (Noto Emoji) maps a code point to a glyph of its own. */
export const emojiFontMaps = rangesMap(NOTO_EMOJI_RANGES);

const sequences = once(() => decodeSequences(NOTO_EMOJI_SEQUENCES));
const toned = once(() => decodeSequences(NOTO_EMOJI_TONED));
const layout = once(
  () =>
    new Map(
      NOTO_EMOJI_LAYOUT.split(' ').map((entry): [string, number] => {
        const [seq = '', glyph = ''] = entry.split('=');
        return [String.fromCodePoint(...seq.split('.').map((part) => parseInt(part, 36))), parseInt(glyph, 36)];
      }),
    ),
);

/** Whether the emoji font lays out a sequence key (emoji.ts `emojiKey`) as one glyph. */
export function emojiFontHasSequence(key: string): boolean {
  return sequences().has(key);
}

/** Whether the emoji font lays out a key as one glyph only when its skin-tone modifiers are kept. */
export function emojiFontHasTonedSequence(key: string): boolean {
  return toned().has(key);
}

/** The glyph the emoji font draws for a sequence key (emoji.ts `emojiKey`) that fontkit lays out as more than one glyph, or undefined. */
export function emojiFontLayoutGlyph(key: string): number | undefined {
  return layout().get(key);
}
