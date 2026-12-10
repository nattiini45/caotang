/**
 * The fallback fonts, read in Node: the MCP server, and the tests. The app has its own loaders, over `fetch`
 * (apps/desktop/src/app/fallback-fonts.ts), so this file is a subpath of its own (`@caotang/pdf-fonts/node-loader`) and the
 * package's index never imports it: the browser bundle never sees `node:fs`.
 *
 * Each loader is a {@link FontLoader}: Noto Sans Mono CJK SC (`@caotang/font-noto-cjk`), with its Bold for CJK text in a bold place,
 * Noto Emoji (`@caotang/font-noto-emoji`), the colour emoji file, a script font of {@link SHAPED_SCRIPT_FONTS} each, and the comic lettering
 * faces of `@caotang/font-comic-lettering` (Comic Neue and Bangers), one file each, behind a loader that takes the face.
 * The CJK (Regular and Bold) and emoji loaders are for the full font and carry the loader of the font's common file as `common` ({@link withCommon});
 * the PDF writers read that one when a document's characters are all in it (common.ts).
 * Where each loader looks, in order:
 *
 * 1. `fonts/<file>` beside the running module. The MCPB bundle stages the files there, beside `caotang-mcp.mjs`, so the
 *    installed server needs no `node_modules`.
 * 2. The font's package, resolved from the running module: a checkout, and the built bundle run in place.
 */

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ShapedScript } from './brahmic.js';
import { withCommon, type CommonFontLoader, type ComicLetteringFontLoader, type FontLoader } from './font-bytes.js';
import {
  CJK_BOLD_COMMON_FONT_FILE,
  CJK_BOLD_FONT_FILE,
  CJK_COMMON_FONT_FILE,
  CJK_FONT_FILE,
  COLOUR_EMOJI_FILE,
  COMIC_LETTERING_FONT_FILES,
  EMOJI_COMMON_FONT_FILE,
  EMOJI_FONT_FILE,
  SHAPED_SCRIPT_FONTS,
} from './font-files.js';

const COMIC_LETTERING_PACKAGE = '@caotang/font-comic-lettering';
const CJK_PACKAGE = '@caotang/font-noto-cjk';
const EMOJI_PACKAGE = '@caotang/font-noto-emoji';
const COLOUR_EMOJI_PACKAGE = '@caotang/font-noto-color-emoji';

/** The places a font file is read from, in the order they are tried. */
function fontCandidates(file: string, pkg: string, moduleUrl: string): string[] {
  const candidates = [join(dirname(fileURLToPath(moduleUrl)), 'fonts', file)];
  try {
    candidates.push(createRequire(moduleUrl).resolve(`${pkg}/${file}`));
  } catch {
    // Not resolvable from here: the bundled copy, if any, is the only place.
  }
  return candidates;
}

/** Reads a font from the first place that holds it, and says every place it looked when none does. Exported so the
 * failure path can be tested: under vitest the workspace package resolves from any module location, so a loader cannot be
 * made to miss through its URL. */
export async function readFirst(file: string, candidates: readonly string[]): Promise<Uint8Array> {
  for (const path of candidates) {
    try {
      return new Uint8Array(await readFile(path));
    } catch {
      // Try the next place.
    }
  }
  throw new Error(`${file} is not at ${candidates.join(' or ')}`);
}

/** The places one file of a package is read from, by default beside this module: what each loader below reads. */
const candidatesOf =
  (file: string, pkg: string) =>
  (moduleUrl: string = import.meta.url): string[] =>
    fontCandidates(file, pkg, moduleUrl);

/** A loader that reads one file of a package from the first of its {@link candidatesOf} places that holds it. */
function fileLoader(file: string, pkg: string): FontLoader {
  const candidates = candidatesOf(file, pkg);
  return async () => readFirst(file, candidates());
}

/** The places a script's font ({@link SHAPED_SCRIPT_FONTS}) is read from. */
const scriptCandidates = (script: ShapedScript) => candidatesOf(SHAPED_SCRIPT_FONTS[script].file, SHAPED_SCRIPT_FONTS[script].pkg);

/** The loader of a script's font ({@link SHAPED_SCRIPT_FONTS}). */
export function nodeLoaderFor(script: ShapedScript): FontLoader {
  return fileLoader(SHAPED_SCRIPT_FONTS[script].file, SHAPED_SCRIPT_FONTS[script].pkg);
}

export const cjkFontCandidates = candidatesOf(CJK_FONT_FILE, CJK_PACKAGE);
export const cjkCommonFontCandidates = candidatesOf(CJK_COMMON_FONT_FILE, CJK_PACKAGE);
export const cjkBoldFontCandidates = candidatesOf(CJK_BOLD_FONT_FILE, CJK_PACKAGE);
export const cjkBoldCommonFontCandidates = candidatesOf(CJK_BOLD_COMMON_FONT_FILE, CJK_PACKAGE);
export const emojiFontCandidates = candidatesOf(EMOJI_FONT_FILE, EMOJI_PACKAGE);
export const emojiCommonFontCandidates = candidatesOf(EMOJI_COMMON_FONT_FILE, EMOJI_PACKAGE);
export const arabicFontCandidates = scriptCandidates('arabic');
export const hebrewFontCandidates = scriptCandidates('hebrew');
export const devanagariFontCandidates = scriptCandidates('devanagari');

/** Reads Noto Sans Mono CJK SC, the fallback for text outside Latin script; its `common` reads the common file. */
export const loadCjkFontInNode: CommonFontLoader = withCommon(
  fileLoader(CJK_FONT_FILE, CJK_PACKAGE),
  fileLoader(CJK_COMMON_FONT_FILE, CJK_PACKAGE),
);

/** Reads Noto Sans Mono CJK SC Bold, for CJK text in a bold place; its `common` reads the Bold's common file. */
export const loadCjkBoldFontInNode: CommonFontLoader = withCommon(
  fileLoader(CJK_BOLD_FONT_FILE, CJK_PACKAGE),
  fileLoader(CJK_BOLD_COMMON_FONT_FILE, CJK_PACKAGE),
);

/** Reads Noto Emoji, the fallback for emoji; its `common` reads the common file. */
export const loadEmojiFontInNode: CommonFontLoader = withCommon(
  fileLoader(EMOJI_FONT_FILE, EMOJI_PACKAGE),
  fileLoader(EMOJI_COMMON_FONT_FILE, EMOJI_PACKAGE),
);

/** Reads the colour emoji file (`@caotang/pdf-fonts/colour` opens and checks it). */
export const loadColourEmojiInNode: FontLoader = fileLoader(COLOUR_EMOJI_FILE, COLOUR_EMOJI_PACKAGE);

/** Arabic, Persian and Urdu text. */
export const loadArabicFontInNode: FontLoader = nodeLoaderFor('arabic');
export const loadHebrewFontInNode: FontLoader = nodeLoaderFor('hebrew');
/** Hindi, Marathi, Nepali and Sanskrit text. */
export const loadDevanagariFontInNode: FontLoader = nodeLoaderFor('devanagari');
/** Bengali and Assamese text. */
export const loadBengaliFontInNode: FontLoader = nodeLoaderFor('bengali');
/** Punjabi text. */
export const loadGurmukhiFontInNode: FontLoader = nodeLoaderFor('gurmukhi');
export const loadGujaratiFontInNode: FontLoader = nodeLoaderFor('gujarati');
/** Odia text. */
export const loadOriyaFontInNode: FontLoader = nodeLoaderFor('oriya');
export const loadTamilFontInNode: FontLoader = nodeLoaderFor('tamil');
export const loadTeluguFontInNode: FontLoader = nodeLoaderFor('telugu');
export const loadKannadaFontInNode: FontLoader = nodeLoaderFor('kannada');
export const loadMalayalamFontInNode: FontLoader = nodeLoaderFor('malayalam');
export const loadSinhalaFontInNode: FontLoader = nodeLoaderFor('sinhala');

/** Reads one face of the comic lettering (Comic Neue, or Bangers for sound effects): a WOFF file of `@caotang/font-comic-lettering`. */
export const loadComicLetteringFontInNode: ComicLetteringFontLoader = async (face) =>
  fileLoader(COMIC_LETTERING_FONT_FILES[face], COMIC_LETTERING_PACKAGE)();
