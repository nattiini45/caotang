/** The fallback fonts both PDFs set text in: where they live, and what the compile log calls them. */

import type { ShapedScript } from './brahmic.js';

/** The CJK font's file name in `@caotang/font-noto-cjk` (vendor/noto-sans-cjk). */
export const CJK_FONT_FILE = 'NotoSansMonoCJKsc-Regular.woff';

/**
 * The common CJK file's name, beside the full one: the same font cut to the characters of everyday use (vendor/noto-sans-cjk,
 * common-charset.txt). A document whose characters are all in it reads this file, any other reads the full one.
 */
export const CJK_COMMON_FONT_FILE = 'NotoSansMonoCJKsc-Regular-common.woff';

/** The CJK font's name, as the compile log names it. */
export const CJK_FONT_NAME = 'Noto Sans Mono CJK SC';

/**
 * The Bold weight of the CJK font, beside the Regular in `@caotang/font-noto-cjk`: built the same way and mapping the same
 * characters, so the Regular's coverage tables choose its file too. A PDF reads it only for CJK text in a bold place.
 */
export const CJK_BOLD_FONT_FILE = 'NotoSansMonoCJKsc-Bold.woff';

/** The Bold's common file, cut to the same characters as the Regular's ({@link CJK_COMMON_FONT_FILE}). */
export const CJK_BOLD_COMMON_FONT_FILE = 'NotoSansMonoCJKsc-Bold-common.woff';

/** The Bold CJK font's name, as the compile log names it. */
export const CJK_BOLD_FONT_NAME = 'Noto Sans Mono CJK SC Bold';

/** The emoji font's file name in `@caotang/font-noto-emoji` (vendor/noto-emoji). */
export const EMOJI_FONT_FILE = 'NotoEmoji-Regular.woff';

/** The common emoji file's name, beside the full one: the single-code-point emoji and the keycaps (vendor/noto-emoji, common-emoji.txt). */
export const EMOJI_COMMON_FONT_FILE = 'NotoEmoji-Regular-common.woff';

/** The emoji font's name, as the compile log names it. */
export const EMOJI_FONT_NAME = 'Noto Emoji';

/** The colour emoji file's name in `@caotang/font-noto-color-emoji` (vendor/noto-color-emoji): the vector pictures both PDFs draw as Type 3 glyphs. */
export const COLOUR_EMOJI_FILE = 'NotoColorEmoji.bin';

/** The colour emoji's name, as the compile log names it. */
export const COLOUR_EMOJI_NAME = 'Noto Color Emoji';

/** A script's font: one static TrueType file of a `@caotang/font-noto-*` package (vendor/noto-sans-*). */
export interface ShapedScriptFont {
  /** The file name in its package. */
  readonly file: string;
  readonly pkg: string;
  /** The font's name, as the compile log names it. */
  readonly name: string;
  /** The PostScript name the font's `name` table gives. */
  readonly postscriptName: string;
  /** The font's resource name in a PDF page, and the six-letter tag of its subset. */
  readonly resource: string;
  readonly tag: string;
  /** The script's name, as the compile log names it. */
  readonly label: string;
}

/** Every script font is Noto Sans <Script>, named after its key: only the subset tag and the script's label differ. */
function scriptFont(script: ShapedScript, tag: string, label: string): ShapedScriptFont {
  const title = `${script.charAt(0).toUpperCase()}${script.slice(1)}`;
  const postscriptName = `NotoSans${title}-Regular`;
  return {
    file: `${postscriptName}.ttf`,
    pkg: `@caotang/font-noto-${script}`,
    name: `Noto Sans ${title}`,
    postscriptName,
    resource: `Noto${title}`,
    tag,
    label,
  };
}

/** The fonts of the shaped scripts: Arabic and Hebrew, and the Indic scripts in the order their fonts are embedded. */
export const SHAPED_SCRIPT_FONTS: Readonly<Record<ShapedScript, ShapedScriptFont>> = {
  arabic: scriptFont('arabic', 'CAOTAR', 'Arabic'),
  hebrew: scriptFont('hebrew', 'CAOTHE', 'Hebrew'),
  devanagari: scriptFont('devanagari', 'CAOTDV', 'Devanagari'),
  bengali: scriptFont('bengali', 'CAOTBN', 'Bengali'),
  gurmukhi: scriptFont('gurmukhi', 'CAOTGM', 'Gurmukhi'),
  gujarati: scriptFont('gujarati', 'CAOTGJ', 'Gujarati'),
  oriya: scriptFont('oriya', 'CAOTOR', 'Odia'),
  tamil: scriptFont('tamil', 'CAOTTM', 'Tamil'),
  telugu: scriptFont('telugu', 'CAOTTL', 'Telugu'),
  kannada: scriptFont('kannada', 'CAOTKN', 'Kannada'),
  malayalam: scriptFont('malayalam', 'CAOTML', 'Malayalam'),
  sinhala: scriptFont('sinhala', 'CAOTSN', 'Sinhala'),
};

export const ARABIC_FONT_FILE = SHAPED_SCRIPT_FONTS.arabic.file;
export const ARABIC_FONT_NAME = SHAPED_SCRIPT_FONTS.arabic.name;
export const HEBREW_FONT_FILE = SHAPED_SCRIPT_FONTS.hebrew.file;
export const HEBREW_FONT_NAME = SHAPED_SCRIPT_FONTS.hebrew.name;
export const DEVANAGARI_FONT_FILE = SHAPED_SCRIPT_FONTS.devanagari.file;

/**
 * The comic lettering faces in `@caotang/font-comic-lettering` (vendor/comic-lettering): Comic Neue for balloon and caption text with
 * its oblique and bold for thoughts, radio and emphasis, and Bangers for sound effects. The lettering model and the PDF name a face by
 * the key; the loaders map it to the file.
 */
export const COMIC_LETTERING_FACES = ['regular', 'italic', 'bold', 'bold-italic', 'sfx'] as const;

export type ComicLetteringFace = (typeof COMIC_LETTERING_FACES)[number];

export const COMIC_LETTERING_FONT_FILES: Readonly<Record<ComicLetteringFace, string>> = {
  regular: 'ComicNeue-Regular.woff',
  italic: 'ComicNeue-Italic.woff',
  bold: 'ComicNeue-Bold.woff',
  'bold-italic': 'ComicNeue-BoldItalic.woff',
  sfx: 'Bangers-Regular.woff',
};

/** The faces' family names, as the compile log names them. */
export const COMIC_NEUE_FONT_NAME = 'Comic Neue';
export const BANGERS_FONT_NAME = 'Bangers';
