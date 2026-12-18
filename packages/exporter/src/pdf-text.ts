/**
 * The text engine the exporter's PDFs share ([storyboard.md](../../../docs/architecture/storyboard.md) §6, timeline.md §8):
 * the document metadata every renderer writes, and the fallback-font chain both the contact sheet and the timeline PDF set
 * a line in. The glyph embedding itself lives in `cid-embedding.ts`, `cjk-font.ts`, `emoji-font.ts`,
 * `colour-emoji-font.ts`, `rtl-font.ts` and `indic-font.ts`; this module owns what a character cluster is set in, when
 * each font file is read (only when a run needs it, from its common file when every character is in it), and how a run is
 * measured and drawn. `render-contact-sheet.ts` and `render-timeline-pdf.ts` keep their own layout and compile-log notes.
 *
 * `pdf-lib` and the font helpers are type imports or dynamic imports here too, so the eager exporter modules never pull
 * the renderers' lazy chunks in.
 */

import {
  clustersOf,
  countMarks,
  emojiStyleOf,
  emboldenedExtra,
  fallbackCovers,
  indicFontPrints,
  isBidiControl,
  isRtlMark,
  loadFont,
  rtlFontPrints,
  rtlScriptOf,
  scriptRuns,
  type FontLoader,
  type IndicScript,
  type RtlScript,
} from '@caotang/pdf-fonts';
import type * as Bidi from '@caotang/pdf-fonts/bidi';
import type * as ColourModule from '@caotang/pdf-fonts/colour';
import type { Shape } from '@caotang/pdf-fonts/shaper';
import type * as PdfLib from 'pdf-lib';

import type { FontkitFont } from './cid-embedding.js';
import { CjkEmbedding, CjkFace } from './cjk-font.js';
import { IndicEmbedding, IndicFace, INDIC_FONT_INFO, type IndicFontLoaders } from './indic-font.js';
import { ColourEmbedding } from './colour-emoji-font.js';
import { EmojiEmbedding, EmojiFace, type EmojiGlyph } from './emoji-font.js';
import { RtlEmbedding, RtlFace, type PlacedGlyph } from './rtl-font.js';

/** A colour as red, green and blue from 0 to 1. */
export interface Shade {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

/** The paper's white, the ink of a number chip: a colour emoji there gets a light backing so it stays legible. */
export const PAPER: Shade = { r: 1, g: 1, b: 1 };

/** The fonts a piece of text can be set in: Helvetica (or Helvetica-Bold), Noto Sans Mono CJK (or its Bold), Noto Emoji, Noto Color Emoji, Noto Sans Arabic, Noto Sans Hebrew, and the Indic fonts. */
export type Face = 'base' | 'cjk' | 'cjk-bold' | 'emoji' | 'colour' | IndicScript | RtlScript;

/**
 * One grapheme cluster of a line, resolved to the font that draws it. An emoji carries the glyphs its layout gave. A letter of
 * Arabic or Hebrew is a cluster until the line is put in visual order; then each run of them is one piece that holds the glyphs
 * the shaper placed (`placed`), its width at the size drawn, and the run's logical text.
 */
export interface Piece {
  readonly text: string;
  readonly face: Face;
  readonly glyphs?: readonly EmojiGlyph[];
  readonly placed?: readonly PlacedGlyph[];
  readonly width?: number;
}

export const VS15 = 0xfe0e;

/** Variation selectors and the zero-width joiner: dropped from a cluster when the fallback font has no glyph for them. */
export function isJoinerOrSelector(code: number): boolean {
  return code === 0x200d || (code >= 0xfe00 && code <= 0xfe0f) || (code >= 0xe0100 && code <= 0xe01ef);
}

export function isControl(code: number): boolean {
  return code < 0x20 || (code >= 0x7f && code < 0xa0);
}

/** The font loaders a PDF input carries; each is called at most once, and only when a run needs its font. */
export interface PdfFallbackLoaders {
  readonly loadFallbackFont?: FontLoader;
  readonly loadEmojiFont?: FontLoader;
  readonly loadColourEmoji?: FontLoader;
  readonly loadArabicFont?: FontLoader;
  readonly loadHebrewFont?: FontLoader;
  /** The Indic fonts (`./indic-font.ts`), by script. */
  readonly loadIndicFonts?: IndicFontLoaders;
  /** The project's language (a BCP 47 tag): Han characters take its forms. */
  readonly language?: string;
}

/**
 * What a sheet or a timeline sets in the CJK font and in the emoji font, as `piecesOf` routes it: the characters of every
 * cluster that is neither WinAnsi, nor a right-to-left or Devanagari letter, nor an emoji in emoji presentation, and the
 * emoji clusters. It decides which file of each font is read (`@caotang/pdf-fonts/common`), so it errs toward more: a text
 * pictograph is counted for the emoji font when the CJK font lacks any of it.
 */
export function fallbackNeeds(texts: Iterable<string>, builtIn: ReadonlySet<number>): { readonly cjk: Set<string>; readonly emoji: Set<string> } {
  const cjk = new Set<string>();
  const emoji = new Set<string>();
  for (const text of texts) {
    for (const cluster of clustersOf(text.normalize('NFC'))) {
      const codes = [...cluster].map((char) => char.codePointAt(0) ?? 0);
      if ((codes.length === 1 && isControl(codes[0] ?? 0)) || isBidiControl(cluster)) continue;
      const style = emojiStyleOf(cluster);
      if (style === 'emoji') {
        emoji.add(cluster);
        continue;
      }
      const textCodes = codes.filter((code) => code !== VS15);
      if (textCodes.length > 0 && textCodes.every((code) => builtIn.has(code))) continue;
      const first = String.fromCodePoint(codes[0] ?? 0);
      if (rtlFontPrints(first) !== undefined || indicFontPrints(first) !== undefined) continue;
      for (const code of textCodes) cjk.add(String.fromCodePoint(code));
      if (style === 'text' && !textCodes.every((code) => fallbackCovers(String.fromCodePoint(code)))) emoji.add(String.fromCodePoint(...textCodes));
    }
  }
  return { cjk, emoji };
}

/** The metadata both PDF renderers write: one title, author, producer and date for a single compile. */
export function writePdfMetadata(
  pdf: PdfLib.PDFDocument,
  meta: { readonly title: string; readonly author?: string; readonly at: Date },
): void {
  pdf.setTitle(meta.title);
  if (meta.author !== undefined && meta.author.trim() !== '') pdf.setAuthor(meta.author.trim());
  pdf.setCreator('Caotang');
  pdf.setProducer('Caotang (pdf-lib)');
  pdf.setCreationDate(meta.at);
  pdf.setModificationDate(meta.at);
}

/** What a PDF's fallback text engine is built with. */
export interface PdfTextOptions {
  readonly lib: typeof PdfLib;
  readonly pdf: PdfLib.PDFDocument;
  readonly regular: PdfLib.PDFFont;
  readonly bold: PdfLib.PDFFont;
  /** What WinAnsi encodes: the same set for Helvetica and Helvetica-Bold. */
  readonly builtIn: ReadonlySet<number>;
  readonly loaders: PdfFallbackLoaders;
  /** The characters of the file's text that decide which file of the CJK and emoji fonts is read; called once. */
  readonly needs: () => { readonly cjk: ReadonlySet<string>; readonly emoji: ReadonlySet<string> };
  /** Colour emoji on: a cluster Noto Color Emoji has is a Type 3 picture. Absent is off. */
  readonly colourEmoji?: boolean;
  /** Reads the Bold CJK font on first ask (the contact sheet's bold places); absent leaves bold CJK in the regular face. */
  readonly boldCjk?: () => Promise<CjkEmbedding | null>;
  /** Whether a bold base font strokes and spaces the regular CJK and emoji runs (the contact sheet does; the timeline PDF does not). */
  readonly syntheticBold?: boolean;
  /** Whether an Indic run the shaper cannot shape at draw time is counted as a missing character (the contact sheet does). */
  readonly countUnshapedIndic?: boolean;
}

/**
 * One PDF's fallback-font chain and text layout: the fonts are read on first use, through the host's loaders, and each is
 * embedded once. `piecesOf` resolves a text to clusters and their fonts; `visualPieces` puts a line in reading order;
 * `runWidth` and `widthOf` measure; `drawPieces` draws. `finish` writes the font objects after the last page is drawn.
 */
export class PdfText {
  readonly missing = new Map<string, number>();
  readonly neededUnavailable = new Set<'cjk' | 'emoji' | IndicScript | RtlScript>();
  readonly marksLeftOut: Record<RtlScript, number> = { arabic: 0, hebrew: 0 };
  readonly rtl = new Map<RtlScript, RtlEmbedding | null>();
  readonly rtlErrors = new Map<RtlScript, string>();
  readonly indic = new Map<IndicScript, IndicEmbedding | null>();
  readonly indicErrors = new Map<IndicScript, string>();
  readonly colourLeftOut = new Set<string>();
  fallbackError = '';
  emojiError = '';
  colourError = '';
  /** Undefined until asked for, null once known unavailable. */
  fallback: CjkEmbedding | null | undefined;
  boldFallback: CjkEmbedding | null | undefined;
  emoji: EmojiEmbedding | null | undefined;
  colour: ColourEmbedding | null | undefined;
  /** The bidirectional module and shaper, loaded with the first right-to-left script. */
  tools: { readonly bidi: typeof Bidi; readonly shape: Shape } | undefined;
  private colourModule: typeof ColourModule | undefined;

  constructor(private readonly options: PdfTextOptions) {}

  private get lib(): typeof PdfLib {
    return this.options.lib;
  }

  private get pdf(): PdfLib.PDFDocument {
    return this.options.pdf;
  }

  private get bold(): PdfLib.PDFFont {
    return this.options.bold;
  }

  private get builtIn(): ReadonlySet<number> {
    return this.options.builtIn;
  }

  private get loaders(): PdfFallbackLoaders {
    return this.options.loaders;
  }

  // The fallback font, embedded the first time a run needs it. `null` once it is known to be unavailable, with the reason.
  private async fallbackFont(): Promise<CjkEmbedding | null> {
    if (this.fallback !== undefined) return this.fallback;
    this.fallback = null;
    if (this.loaders.loadFallbackFont === undefined) {
      this.fallbackError = 'this compile has no fallback font';
      return this.fallback;
    }
    try {
      const { cjkLoaderFor } = await import('@caotang/pdf-fonts/common');
      const load = cjkLoaderFor(this.loaders.loadFallbackFont, this.options.needs().cjk);
      this.fallback = new CjkEmbedding(this.lib, this.pdf, new CjkFace((await loadFont(load, 'the fallback font')) as unknown as FontkitFont, this.loaders.language));
    } catch (error) {
      this.fallbackError = `the fallback font could not be read (${error instanceof Error ? error.message : String(error)})`;
    }
    return this.fallback;
  }

  // The Bold of the fallback font, loaded the first time a bold run of CJK needs it; `null` once it is known unavailable.
  private async boldFallbackFont(): Promise<CjkEmbedding | null> {
    if (this.boldFallback !== undefined) return this.boldFallback;
    this.boldFallback = null;
    if (this.options.boldCjk === undefined) return this.boldFallback;
    this.boldFallback = await this.options.boldCjk();
    return this.boldFallback;
  }

  // The emoji font, read and laid out the first time a cluster needs it, and embedded by hand (./emoji-font.ts).
  private async emojiFont(): Promise<EmojiEmbedding | null> {
    if (this.emoji !== undefined) return this.emoji;
    this.emoji = null;
    if (this.loaders.loadEmojiFont === undefined) {
      this.emojiError = 'this compile has no emoji font';
      return this.emoji;
    }
    try {
      const { emojiLoaderFor } = await import('@caotang/pdf-fonts/common');
      const load = emojiLoaderFor(this.loaders.loadEmojiFont, this.options.needs().emoji);
      this.emoji = new EmojiEmbedding(this.lib, this.pdf, new EmojiFace((await loadFont(load, 'the emoji font')) as unknown as FontkitFont));
    } catch (error) {
      this.emojiError = `the emoji font could not be read (${error instanceof Error ? error.message : String(error)})`;
    }
    return this.emoji;
  }

  // The colour emoji, opened the first time an emoji the colour set has is met (./colour-emoji-font.ts). `null` once
  // they are known to be unavailable, with the reason; the file is then set in the emoji font. The emoji the set lacks are named once.
  private async colourFont(cluster: string): Promise<ColourEmbedding | null> {
    if (this.options.colourEmoji !== true || this.colour === null) return null;
    this.colourModule ??= await import('@caotang/pdf-fonts/colour');
    if (!this.colourModule.colourEmojiCovers(cluster)) {
      this.colourLeftOut.add(cluster);
      return null;
    }
    if (this.colour !== undefined) return this.colour;
    this.colour = null;
    if (this.loaders.loadColourEmoji === undefined) {
      this.colourError = 'this compile has no colour emoji file';
      return this.colour;
    }
    try {
      this.colour = new ColourEmbedding(this.lib, this.pdf, await this.colourModule.openColourEmoji(this.loaders.loadColourEmoji));
    } catch (error) {
      this.colourError = `the colour emoji could not be read (${error instanceof Error ? error.message : String(error)})`;
    }
    return this.colour;
  }

  /** The glyphs that draw a cluster in the emoji font, or `null` when it cannot. */
  private async emojiGlyphs(cluster: string): Promise<readonly EmojiGlyph[] | null> {
    const loaded = await this.emojiFont();
    return loaded === null ? null : loaded.face.glyphsOf(cluster);
  }

  // The Arabic and Hebrew fonts, read and embedded the first time a cluster of their script needs them, with the bidi module and
  // the shaper they share. `null` once a font is known to be unavailable, with the reason.
  private async rtlFont(script: RtlScript): Promise<RtlEmbedding | null> {
    const known = this.rtl.get(script);
    if (known !== undefined) return known;
    this.rtl.set(script, null);
    const load = script === 'arabic' ? this.loaders.loadArabicFont : this.loaders.loadHebrewFont;
    const name = script === 'arabic' ? 'Arabic' : 'Hebrew';
    if (load === undefined) {
      this.rtlErrors.set(script, `this compile has no ${name} font`);
      return null;
    }
    try {
      if (this.tools === undefined) {
        const shaper = await import('@caotang/pdf-fonts/shaper');
        this.tools = { bidi: await import('@caotang/pdf-fonts/bidi'), shape: shaper.shapeKeepingMarks(shaper.fontkitShape) };
      }
      const face = new RtlFace(script, (await loadFont(load, `the ${name} font`)) as unknown as FontkitFont, this.tools.shape);
      const embedding = new RtlEmbedding(this.lib, this.pdf, face);
      this.rtl.set(script, embedding);
      return embedding;
    } catch (error) {
      this.rtlErrors.set(script, `the ${name} font could not be read (${error instanceof Error ? error.message : String(error)})`);
      return null;
    }
  }

  // The Indic fonts, each read and embedded the first time a cluster of its script needs it. `null` once a font is known to be
  // unavailable, with the reason beside it.
  private async indicFont(script: IndicScript): Promise<IndicEmbedding | null> {
    const known = this.indic.get(script);
    if (known !== undefined) return known;
    this.indic.set(script, null);
    const name = INDIC_FONT_INFO[script].name;
    const load = this.loaders.loadIndicFonts?.[script];
    if (load === undefined) {
      this.indicErrors.set(script, `this compile has no ${name} font`);
      return null;
    }
    try {
      const embedding = new IndicEmbedding(this.lib, this.pdf, await IndicFace.load(load, script, this.loaders.language));
      this.indic.set(script, embedding);
      return embedding;
    } catch (error) {
      this.indicErrors.set(script, `the ${name} font could not be read (${error instanceof Error ? error.message : String(error)})`);
      return null;
    }
  }

  /**
   * The text as pieces, one per grapheme cluster, each resolved to the font that draws it (see the header). A cluster in emoji
   * presentation is set in the emoji font (or the colour emoji set, when it has it and colour is on). Any other cluster WinAnsi
   * encodes is set in the base font; then in the CJK font when it has every character of the cluster; then, for a pictograph, in
   * the emoji font; and is `?` otherwise, counted in {@link missing}. Control characters become spaces. Each fallback font is
   * loaded here, the first time a cluster needs it. In a bold place (`base` is Helvetica-Bold), a cluster the CJK font has is set
   * in its Bold when the Bold is there and has every character of it.
   */
  async piecesOf(text: string, base: PdfLib.PDFFont): Promise<Piece[]> {
    const strong = base === this.bold;
    const pieces: Piece[] = [];
    for (const cluster of clustersOf(text.normalize('NFC'))) {
      const codes = [...cluster].map((char) => char.codePointAt(0) ?? 0);
      if (codes.length === 1 && isControl(codes[0] ?? 0)) {
        pieces.push({ text: ' ', face: 'base' });
        continue;
      }
      // A bidirectional control character (a mark, an embedding, an isolate) prints nothing and is not drawn.
      if (isBidiControl(cluster)) continue;
      const style = emojiStyleOf(cluster);
      if (style === 'emoji') {
        if ((await this.colourFont(cluster))?.has(cluster) === true) {
          pieces.push({ text: cluster, face: 'colour' });
          continue;
        }
        const glyphs = await this.emojiGlyphs(cluster);
        if (glyphs !== null) pieces.push({ text: cluster, face: 'emoji', glyphs });
        else {
          if (this.emoji === null) this.neededUnavailable.add('emoji');
          this.missing.set(cluster, (this.missing.get(cluster) ?? 0) + 1);
          pieces.push({ text: '?', face: 'base' });
        }
        continue;
      }
      // A text presentation selector (VS15) is never drawn: a pictograph asked for in text presentation is drawn in a text font
      // when one has it, and a letter or digit followed by VS15 (`e\uFE0E`, which is no emoji) stays the letter, in Helvetica.
      const textCodes = codes.filter((code) => code !== VS15);
      if (textCodes.length > 0 && textCodes.every((code) => this.builtIn.has(code))) {
        pieces.push({ text: String.fromCodePoint(...textCodes), face: 'base' });
        continue;
      }
      // Arabic and Hebrew: Noto Sans Arabic and Noto Sans Hebrew, before the CJK font.
      const script = rtlFontPrints(String.fromCodePoint(codes[0] ?? 0));
      if (script !== undefined) {
        if ((await this.rtlFont(script)) !== null) {
          pieces.push({ text: cluster, face: script });
          continue;
        }
        this.neededUnavailable.add(script);
        this.missing.set(cluster, (this.missing.get(cluster) ?? 0) + 1);
        pieces.push({ text: '?', face: 'base' });
        continue;
      }
      // The Indic scripts: each in its own Noto font, after the two right-to-left fonts and before the CJK font.
      const indicScript = indicFontPrints(String.fromCodePoint(codes[0] ?? 0));
      if (indicScript !== undefined) {
        if ((await this.indicFont(indicScript)) !== null) {
          pieces.push({ text: cluster, face: indicScript });
          continue;
        }
        this.neededUnavailable.add(indicScript);
        this.missing.set(cluster, (this.missing.get(cluster) ?? 0) + 1);
        pieces.push({ text: '?', face: 'base' });
        continue;
      }
      // The Bold is tried only for a cluster the CJK font has (the Bold maps the same characters), so a bold title in a script no
      // font has never fetches it.
      if (this.options.boldCjk !== undefined && strong && textCodes.every((code) => fallbackCovers(String.fromCodePoint(code)) || isJoinerOrSelector(code))) {
        const boldLoaded = await this.boldFallbackFont();
        const piece = boldLoaded === null ? null : this.cjkPiece(boldLoaded, textCodes, 'cjk-bold');
        if (piece !== null) {
          pieces.push(piece);
          continue;
        }
      }
      const loaded = await this.fallbackFont();
      if (loaded !== null) {
        const piece = this.cjkPiece(loaded, textCodes, 'cjk');
        if (piece !== null) {
          pieces.push(piece);
          continue;
        }
      } else {
        this.neededUnavailable.add('cjk');
      }
      if (style === 'text') {
        const glyphs = await this.emojiGlyphs(String.fromCodePoint(...textCodes));
        if (glyphs !== null) {
          pieces.push({ text: cluster, face: 'emoji', glyphs });
          continue;
        }
        if (this.emoji === null) this.neededUnavailable.add('emoji');
      }
      this.missing.set(cluster, (this.missing.get(cluster) ?? 0) + 1);
      pieces.push({ text: '?', face: 'base' });
    }
    return pieces;
  }

  /**
   * A cluster as one piece of a CJK font (the Regular or the Bold), when the font has every character of it: a joiner or a variation
   * selector the font lacks is dropped first. `null` when it lacks any other character.
   */
  private cjkPiece(loaded: CjkEmbedding, textCodes: readonly number[], face: 'cjk' | 'cjk-bold'): Piece | null {
    const kept = textCodes.filter((code) => loaded.face.covers(code) || !isJoinerOrSelector(code));
    const glyphs = kept.length > 0 && kept.every((code) => loaded.face.covers(code)) ? loaded.face.glyphsOf(String.fromCodePoint(...kept)) : null;
    return glyphs === null ? null : { text: String.fromCodePoint(...kept), face, glyphs };
  }

  /** Pieces grouped into runs of one font each, in order: what one `Tj` draws. */
  runsOf(pieces: readonly Piece[]): Piece[][] {
    const runs: Piece[][] = [];
    for (const piece of pieces) {
      const last = runs[runs.length - 1];
      if (last !== undefined && last[0]?.face === piece.face) last.push(piece);
      else runs.push([piece]);
    }
    return runs;
  }

  /**
   * The width of a run of Arabic or Hebrew at a size: the width of each piece that is shaped already, and, for the clusters of a
   * line not put in visual order yet, of each word and each single character the text is cut into (rtl-script.ts), shaped.
   */
  private rtlWidth(script: RtlScript, run: readonly Piece[], size: number): number {
    const embedding = this.rtl.get(script);
    if (embedding === null || embedding === undefined) return 0;
    let width = 0;
    let loose: string[] = [];
    const settle = (): void => {
      for (const part of scriptRuns(loose)) {
        const word = embedding.face.shapeRun(part.text, 'rtl');
        if (word !== null) width += embedding.face.widthOf(word, size);
      }
      loose = [];
    };
    for (const piece of run) {
      if (piece.width === undefined) loose.push(piece.text);
      else {
        settle();
        width += piece.width;
      }
    }
    settle();
    return width;
  }

  /**
   * The width of a run of an Indic script at a size: the run is one shaped word, however many clusters it holds, so a prefix of it
   * (the clusters kept before an ellipsis) is measured as the word it is. A word the engine cannot shape is drawn as "?", a
   * Helvetica one for each cluster.
   */
  private indicWidth(run: readonly Piece[], base: PdfLib.PDFFont, size: number, script: IndicScript): number {
    const embedding = this.indic.get(script);
    if (embedding === null || embedding === undefined) return 0;
    const word = embedding.face.shapeRun(run.map((piece) => piece.text).join(''));
    return word === null ? base.widthOfTextAtSize('?'.repeat(run.length), size) : embedding.face.widthOf(word, size);
  }

  /**
   * A line's pieces in the order they are drawn (UAX #9), when it holds Arabic or Hebrew: the clusters of the line, cut to its box
   * already and still in logical order, are resolved at the paragraph's direction, and each run of letters of a script becomes
   * one shaped piece. The marks of a run are left out of its glyphs and counted. A run the engine cannot shape is drawn as "?".
   * A line with neither script is returned as it is.
   */
  visualPieces(pieces: readonly Piece[], size: number, direction: 'ltr' | 'rtl'): Piece[] {
    if (this.tools === undefined || !pieces.some((piece) => piece.face === 'arabic' || piece.face === 'hebrew')) return [...pieces];
    const known = new Map<string, Piece>();
    for (const piece of pieces) if (!known.has(piece.text)) known.set(piece.text, piece);
    const unknown: Piece = { text: '?', face: 'base' };
    const out: Piece[] = [];
    for (const run of this.tools.bidi.visualRuns(pieces.map((piece) => piece.text).join(''), direction)) {
      const embedding = run.script === undefined ? undefined : this.rtl.get(run.script);
      if (run.kind === 'other' || run.script === undefined || embedding === null || embedding === undefined) {
        // The pieces keep their font: a bracket the algorithm turned is the mirror image in Helvetica, if WinAnsi has it.
        // Dropping a control character can join a character to a mark: the mark is left out and counted, as in a shaped run.
        for (const cluster of clustersOf(run.text)) {
          const kept = known.has(cluster) ? undefined : [...cluster].filter((ch) => !isRtlMark(ch));
          if (kept === undefined) out.push(known.get(cluster) as Piece);
          else if (kept.length > 0 && kept.every((ch) => this.builtIn.has(ch.codePointAt(0) ?? 0))) {
            for (const ch of cluster) if (isRtlMark(ch)) this.marksLeftOut[rtlScriptOf(ch.codePointAt(0) ?? 0) ?? 'arabic'] += 1;
            out.push({ text: kept.join(''), face: 'base' });
          } else out.push(unknown);
        }
        continue;
      }
      const word = embedding.face.shapeRun(run.source, run.level % 2 === 1 ? 'rtl' : 'ltr');
      if (word === null) {
        for (const cluster of clustersOf(run.source)) {
          this.missing.set(cluster, (this.missing.get(cluster) ?? 0) + 1);
          out.push(unknown);
        }
        continue;
      }
      this.marksLeftOut[run.script] += countMarks(run.source);
      out.push({ text: run.source, face: run.script, placed: word.glyphs, width: embedding.face.widthOf(word, size) });
    }
    return out;
  }

  /** The width of one run at a size, in its own font. */
  runWidth(run: readonly Piece[], base: PdfLib.PDFFont, size: number): number {
    const face = run[0]?.face ?? 'base';
    const glyphs = run.flatMap((piece) => piece.glyphs ?? []);
    // A bold run (Helvetica-Bold is the base) of the Regular CJK font or monochrome emoji is stroked and spaced (embolden.ts): the
    // spacing is in its width. A run in the Bold CJK font is drawn as it is.
    const extra = this.options.syntheticBold === true && base === this.bold ? emboldenedExtra(glyphs.length, size) : 0;
    if (face === 'cjk-bold') return this.boldFallback ? this.boldFallback.face.widthOf(glyphs, size) : 0;
    if (face === 'emoji') return this.emoji ? this.emoji.face.widthOf(glyphs, size) + extra : 0;
    if (face === 'colour') {
      const drawn = this.colour;
      return drawn ? run.reduce((sum, piece) => sum + drawn.widthOf(piece.text, size), 0) : 0;
    }
    if (face === 'cjk') return this.fallback ? this.fallback.face.widthOf(glyphs, size) + extra : 0;
    if (face === 'arabic' || face === 'hebrew') return this.rtlWidth(face, run, size);
    if (face !== 'base') return this.indicWidth(run, base, size, face);
    return base.widthOfTextAtSize(run.map((piece) => piece.text).join(''), size);
  }

  /** The width of pieces at a size, each run measured in its own font. */
  widthOf(pieces: readonly Piece[], base: PdfLib.PDFFont, size: number): number {
    return this.runsOf(pieces).reduce((sum, run) => sum + this.runWidth(run, base, size), 0);
  }

  /** Draws pieces from a baseline start, each run in its own font, one after the other. */
  drawPieces(page: PdfLib.PDFPage, pieces: readonly Piece[], x: number, y: number, size: number, base: PdfLib.PDFFont, ink: Shade): void {
    let at = x;
    for (const run of this.runsOf(pieces)) {
      const face = run[0]?.face ?? 'base';
      if (face === 'arabic' || face === 'hebrew') {
        // Each shaped run is drawn glyph by glyph at the positions the shaper gave, in visual order, with each glyph's text in ToUnicode.
        const embedding = this.rtl.get(face);
        let pen = at;
        for (const piece of run) {
          if (embedding && piece.placed !== undefined) embedding.drawPlaced(page, piece.placed, pen, y, size, ink);
          pen += piece.width ?? 0;
        }
        at = pen;
        continue;
      }
      if (face !== 'base' && face !== 'cjk' && face !== 'cjk-bold' && face !== 'emoji' && face !== 'colour') {
        // One shaped word, glyph by glyph at the positions the shaper gave, with the typed text for copying.
        const embedding = this.indic.get(face);
        const typed = run.map((piece) => piece.text).join('');
        const word = embedding?.face.shapeRun(typed) ?? null;
        if (embedding && word !== null) embedding.drawPlaced(page, word.glyphs, at, y, size, ink, typed);
        else {
          if (this.options.countUnshapedIndic === true) {
            for (const piece of run) this.missing.set(piece.text, (this.missing.get(piece.text) ?? 0) + 1);
          }
          page.drawText('?'.repeat(run.length), { x: at, y, size, font: base, color: this.lib.rgb(ink.r, ink.g, ink.b) });
        }
        at += this.indicWidth(run, base, size, face);
        continue;
      }
      const glyphs = run.flatMap((piece) => piece.glyphs ?? []);
      if (face === 'colour' && this.colour) {
        // A colour emoji draws its own colours. On the dark number chip it gets a light backing, so it stays legible.
        let pen = at;
        for (const piece of run) {
          const width = this.colour.widthOf(piece.text, size);
          if (ink === PAPER) page.drawRectangle({ x: pen - 0.5, y: y - 0.25 * size, width: width + 1, height: 1.2 * size, color: this.lib.rgb(PAPER.r, PAPER.g, PAPER.b) });
          this.colour.draw(page, piece.text, pen, y, size);
          pen += width;
        }
      } else if (face === 'emoji' && this.emoji) this.emoji.draw(page, glyphs, at, y, size, ink, this.options.syntheticBold === true && base === this.bold);
      else if (face === 'cjk' && this.fallback) this.fallback.draw(page, glyphs, at, y, size, ink, this.options.syntheticBold === true && base === this.bold);
      else if (face === 'cjk-bold' && this.boldFallback) this.boldFallback.draw(page, glyphs, at, y, size, ink);
      else page.drawText(run.map((piece) => piece.text).join(''), { x: at, y, size, font: base, color: this.lib.rgb(ink.r, ink.g, ink.b) });
      at += this.runWidth(run, base, size);
    }
  }

  /**
   * Writes the fonts that were used: the subset programs, their widths and their ToUnicode maps. Called once every page is
   * drawn, in the order the file met them; a font a page never drew in writes nothing.
   */
  async finish(): Promise<void> {
    if (this.emoji?.used === true) await this.emoji.finish();
    if (this.colour?.used === true) await this.colour.finish();
    if (this.fallback?.used === true) await this.fallback.finish();
    if (this.boldFallback?.used === true) await this.boldFallback.finish();
    for (const embedding of this.rtl.values()) if (embedding?.used === true) await embedding.finish();
    for (const embedding of this.indic.values()) if (embedding?.used === true) await embedding.finish();
  }
}
