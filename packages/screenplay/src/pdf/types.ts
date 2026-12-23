/**
 * The PDF writer's public shapes: the text, font and document types `writePdf` takes, and `rtlLineKey`, which names
 * a line's plan in `PdfRtlFonts.lines`. `pdf.ts` re-exports every name here; the other writer modules import their
 * types from this file.
 */

import type { CidSubset, IndicScript, ShapedScript, Type3Fonts } from '@caotang/pdf-fonts';

import type { LineTag, PageSize } from '../paginate.js';

/** A standard structure role a tagged line takes (PDF 32000-1 §14.8.4), when the file is marked. */
export type PdfTag = LineTag;

export interface PdfText {
  readonly text: string;
  /** The line belongs to a right-to-left paragraph (paginate.ts `LayoutLine.rtl`); with its text it finds the line's plan. */
  readonly rtl?: true;
  /** The role the line's marked content takes, when `PdfInfo.profile` marks the file. Absent: an artifact, outside the structure. */
  readonly tag?: PdfTag;
  /** Points from the left page edge. */
  readonly x: number;
  /** Baseline in points from the top page edge. */
  readonly y: number;
}

export interface PdfInfo {
  readonly title?: string;
  readonly author?: string;
  readonly producer?: string;
  /** The page's paper (default Letter). It is not in the info dictionary: it sets each page's `MediaBox` and the flip of the y axis. */
  readonly pageSize?: PageSize;
  /**
   * `pdfa-2u` writes the file as PDF/A-2u (screenplay.md §5.3): PDF 1.7, an XMP packet declaring the conformance, an sRGB
   * output intent, a ToUnicode map on the WinAnsi font, a structure tree over the tagged lines, and a trailer ID.
   */
  readonly profile?: 'pdfa-2u';
  /** The document language as a BCP 47 tag, for `/Lang` when `profile` marks the file. */
  readonly lang?: string;
}

/** What a font descriptor states (PDF 1.7 §9.8), in glyph space of 1000 units to the em. `COURIER_PRIME_METRICS` is one. */
export interface PdfFontMetrics {
  readonly postScriptName: string;
  /** The advance of every glyph, which the font program has and the PDF states. */
  readonly width: number;
  readonly bbox: readonly number[];
  readonly ascent: number;
  readonly descent: number;
  readonly capHeight: number;
  readonly xHeight: number;
  readonly italicAngle: number;
  readonly stemV: number;
  readonly flags: number;
}

/** A TrueType font program to embed: Courier Prime (A3) unless `metrics` says it is another monospaced font. */
export interface PdfFont {
  readonly bytes: Uint8Array;
  /** The figures of the font's descriptor. Absent: `COURIER_PRIME_METRICS`. */
  readonly metrics?: PdfFontMetrics;
}

/** One glyph of the fallback subset. */
export interface PdfCidGlyph {
  /** The glyph's CID in the subset, which is also its code in the content stream (Identity-H). */
  readonly cid: number;
  /** The advance the PDF states, in glyph space: the character's grid cell, 600 a column. */
  readonly width: number;
}

/** A TrueType subset to print the characters WinAnsi cannot encode (cjk-font.ts cuts it), written as `@caotang/pdf-fonts` writes any CID font. */
export interface PdfCidFont extends CidSubset {
  /** The glyph each character the subset prints is drawn with. */
  readonly glyphs: ReadonlyMap<string, PdfCidGlyph>;
}

/** One glyph of the emoji subset. */
export interface PdfEmojiGlyph {
  /** The unit's CID in the subset, which is also its code in the content stream (Identity-H). */
  readonly cid: number;
  /** The advance the PDF states, in glyph space at the emoji size: the unit's grid cell. */
  readonly width: number;
  /** Points from the cell's left edge to the glyph's, which centres the glyph in its cell. */
  readonly dx: number;
}

/**
 * A TrueType subset to print emoji (emoji-font.ts cuts it). Each unit it prints (an emoji cluster, or a character only it
 * has) has its own CID; several CIDs can share one glyph.
 */
export interface PdfEmojiFont extends CidSubset {
  /** The size it is set in, in points. */
  readonly size: number;
  /** The glyph each unit prints with, by the unit's text. */
  readonly glyphs: ReadonlyMap<string, PdfEmojiGlyph>;
}

/** One colour emoji: its code in one of the Type 3 fonts, and its cell like {@link PdfEmojiGlyph}'s. */
export interface PdfColourGlyph {
  /** The font in {@link PdfColourEmojiFont.fonts}, counting from 0 (resource `CE1`, `CE2`, …). */
  readonly font: number;
  /** The one-byte code in that font (1 to 255), which is what the content stream shows. */
  readonly code: number;
  readonly width: number;
  readonly dx: number;
}

/** The colour emoji a file prints: Type 3 fonts (`@caotang/pdf-fonts` writes them), and the font and code of each emoji. */
export interface PdfColourEmojiFont {
  /** The size it is set in, in points. */
  readonly size: number;
  readonly fonts: Type3Fonts;
  readonly glyphs: ReadonlyMap<string, PdfColourGlyph>;
  /** Compresses a stream (zlib), when the host can: the glyph procedures are text and shrink to a fifth. */
  readonly deflate?: (data: Uint8Array) => Uint8Array;
}

/** One glyph of a shaped Arabic or Hebrew run: its CID in the font's subset, and its place in points from the run's left edge, right and up. */
export interface PdfShapedGlyph {
  readonly cid: number;
  readonly x: number;
  readonly y: number;
  /**
   * A mark or joiner after the last letter of a right-to-left word: drawn at the word's left end, so first among its glyphs, and
   * written after the others in marked content of its own (see the header).
   */
  readonly final?: true;
}

/** A word of a shaped script, set in the font of its script glyph by glyph (see the header). */
export interface PdfShapedRun {
  readonly kind: 'shaped';
  readonly font: ShapedScript;
  /** The column of the run's left edge, from the line's start. */
  readonly column: number;
  /** The glyphs left to right as drawn, each at its own position, the order the shaper gives them. */
  readonly glyphs: readonly PdfShapedGlyph[];
  /** The run's text in logical order: its `/ActualText` for Devanagari; Arabic and Hebrew carry none (see the header). */
  readonly source: string;
  /** The run's place among the line's runs in logical order. */
  readonly order: number;
}

/** Text of the other fonts, in the order it is drawn, left to right, from a column. */
export interface PdfPlainRun {
  readonly kind: 'plain';
  readonly column: number;
  readonly text: string;
  /** The text in logical order. When it differs from `text` the run gets an `/ActualText` of it. */
  readonly source: string;
  readonly order: number;
}

export type PdfRtlItem = PdfShapedRun | PdfPlainRun;

/** The shaped-script subsets, by script, and the plan of each line that holds one of the scripts or belongs to a right-to-left paragraph. */
export interface PdfRtlFonts {
  readonly arabic?: CidSubset;
  readonly hebrew?: CidSubset;
  /** The Indic fonts' subsets, by script. */
  readonly indic?: Partial<Record<IndicScript, CidSubset>>;
  /** A line's plan, by {@link rtlLineKey}. */
  readonly lines: ReadonlyMap<string, readonly PdfRtlItem[]>;
}

/** What finds a line's plan: its text, and whether its paragraph is right to left. */
export function rtlLineKey(text: string, rtl: boolean): string {
  return `${rtl ? 'r' : 'l'}${text}`;
}

/** The marked lines of a page, in draw order: each one's structure role, at the index that is its MCID. */
export interface PageMarks {
  readonly roles: PdfTag[];
}
