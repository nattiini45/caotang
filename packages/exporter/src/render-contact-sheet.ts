/**
 * The contact-sheet PDF emitter — [storyboard.md](../../../docs/architecture/storyboard.md) §6, `drawContactSheet` over
 * `ContactSheetPdfInput`. The fallback-font chain and text routing described below are shared with the timeline PDF in `pdf-text.ts`.
 *
 * `@caotang/storyboard` lays the sheet out (`planContactSheet`, `paginate`): the page size, the card grid, the number chips,
 * the spec rows, the action lines and the header, in points from the top left. This file draws that plan and nothing else.
 * It makes no layout decision of its own, except two that need the real font: a line the plan's width estimate let through
 * is cut with an ellipsis where the font says it overflows, and a picture is scaled to fit its box without being stretched.
 *
 * ## The library
 *
 * `pdf-lib` (exact pin, MIT), loaded with a dynamic `import()` inside {@link drawContactSheet} and nowhere else, so the editor
 * bundle never pays for it (the DOCX and EPUB pattern, exporter.md §3). It runs in the browser and in Node, with no network:
 * Latin text is set in the PDF's built-in Helvetica, which every PDF reader has, so a Latin-only sheet embeds no font.
 *
 * ## The fallback font
 *
 * Helvetica's built-in encoding is WinAnsi: Latin letters with their accents, and common punctuation. Text outside it is set
 * in Noto Sans Mono CJK SC (`@caotang/font-noto-cjk`), embedded through `@pdf-lib/fontkit` (exact pin, MIT) as a subset that carries only
 * the glyphs the file draws. Each run of text switches font per character cluster: Helvetica for what WinAnsi encodes, the
 * fallback for the rest. The font is read through the input's `loadFallbackFont`, and only when a run needs it, so a
 * Latin-only sheet never reads it and its bytes do not change. The font comes as two files (`@caotang/pdf-fonts/common`): a
 * sheet whose characters are all in the small common file reads only that, and one character outside it reads the full font
 * ({@link fallbackNeeds} reads the sheet's text before the first font is loaded), so the PDF holds the same glyphs either way.
 *
 * Emoji are set in Noto Emoji (`./emoji-font.ts`), monochrome, the last fallback: a cluster in emoji presentation (🎬, ❤️,
 * 👨‍👩‍👧, 🇩🇪, 1️⃣, 👍🏽) goes to it directly; a pictograph whose default is text (☺, ✌) tries Helvetica and Noto Sans Mono CJK first.
 * Each emoji is laid out through the font's ligatures as one grapheme cluster, so a sequence is measured, cut and drawn as one
 * unit, and the ToUnicode map gives the exact sequence back when it is copied. The emoji font is read only when a sheet holds
 * an emoji, through the input's `loadEmojiFont`; it too has a common file, which a sheet whose emoji are all in it reads alone.
 *
 * With `colourEmoji` on, an emoji that Noto Color Emoji has is drawn in colour instead (`./colour-emoji-font.ts`): a Type 3 glyph of the vector
 * picture in `@caotang/font-noto-color-emoji`, read through `loadColourEmoji` only when the sheet holds such an emoji. It ignores the ink the
 * text is set in, and on the dark number chip it has a light backing. An emoji the colour set lacks is set in the emoji font in the same
 * space, and named in the log; when the colour file cannot be read, the whole sheet falls back to the emoji font, and the log says so.
 *
 * Arabic, Persian, Urdu and Hebrew are set in Noto Sans Arabic and Noto Sans Hebrew (`./rtl-font.ts`), after Helvetica and before
 * the CJK font. A text line holding either script is resolved by the bidirectional algorithm of UAX #9 (`@caotang/pdf-fonts/bidi`)
 * after it is cut to its box, so the cut falls between whole grapheme clusters in logical order; a word is shaped and drawn glyph
 * by glyph (cid-embedding.ts `drawPlaced`) in visual order with each glyph's letter in ToUnicode and no `/ActualText`, and a line
 * whose paragraph runs right to left ends at the right edge of its box. The
 * fonts are read through the input's `loadArabicFont` and `loadHebrewFont`, and only when a sheet holds their script.
 *
 * The Indic scripts (Devanagari, Bengali, Gurmukhi, Gujarati, Odia, Tamil, Telugu, Kannada, Malayalam, Sinhala) are each set in
 * their own Noto Sans font (`./indic-font.ts`), in the same place in the order: a word is shaped by upstream fontkit in the
 * project's language and drawn glyph by glyph with its typed text as `/ActualText`. A line is cut to its box between grapheme
 * clusters, a conjunct whole, and the ellipsis follows a cluster. Each font is read through the input's `loadIndicFonts`, and
 * only when a sheet holds its script.
 *
 * A bold run (the title, the page label, the chip) of CJK is set in Noto Sans Mono CJK SC Bold (`@caotang/font-noto-cjk`), read through
 * the input's `loadBoldFallbackFont` only when a bold place holds CJK, from its common file when every CJK character of the bold places
 * is in it. A sheet with no CJK in a bold place never reads the Bold, and its bytes do not change. Without the loader, or when the Bold
 * cannot be read, the bold CJK run is the Regular drawn with a synthetic stroke (`@caotang/pdf-fonts`, embolden.ts), as a monochrome
 * emoji in a bold place always is (Noto Emoji has no Bold): `runWidth` adds the stroke's character spacing, so `fitPieces` cuts to the
 * width that is drawn. A colour emoji takes none.
 *
 * A character no font has (another Indic script, a reserved pictograph) is drawn as `?`, and the compile log names each
 * one. So is every character a font would have drawn when that font cannot be read, and the log says why.
 *
 * ## Pictures
 *
 * PNG and JPEG are embedded as they are stored. A WebP is decoded to PNG first, by the input's `transcodePicture` (the app draws it
 * on a canvas; Node decodes it with `@jsquash/webp`, ./picture-transcoder-node.ts), scaled down to 300 dpi of its card, and
 * embedded as that PNG; the format is read from the bytes, never the file name. A picture the engine cannot draw (a WebP with no
 * transcoder, bytes that are gone, a file that does not parse) gets the card's caption in its box instead, and the log names the
 * picture once.
 *
 * ## The paper sheet
 *
 * A plan made with `paperFrames` has paper cards (`PlacedCard.paper`): the emitter draws each as an empty box with a darker 0.75 pt line,
 * no picture and no placeholder text, and its caption beside the chip. It reads no picture file.
 */

import {
  ARABIC_FONT_NAME,
  CJK_BOLD_FONT_NAME,
  CJK_FONT_NAME,
  COLOUR_EMOJI_NAME,
  EMOJI_FONT_NAME,
  HEBREW_FONT_NAME,
  INDIC_SCRIPT_NAMES,
  clustersOf,
  loadFont,
  type FontLoader,
} from '@caotang/pdf-fonts';
import type * as PdfLib from 'pdf-lib';
import { sniffImage, type PlacedCard, type PlacedText, type SheetPlan } from '@caotang/storyboard';

import type { FontkitFont } from './cid-embedding.js';
import { CjkEmbedding, CjkFace } from './cjk-font.js';
import { INDIC_FONT_INFO, type IndicFontLoaders } from './indic-font.js';
import { isAnimatedWebp } from './image-size.js';
import { PAPER, writePdfMetadata, type Shade } from './pdf-meta.js';
import { PdfText, fallbackNeeds, type Piece } from './pdf-text.js';

export { fallbackNeeds };

export const PDF_MIME = 'application/pdf';

/** The resolution a picture is kept to on the sheet: its card's box at this many dots per inch. */
const PICTURE_DPI = 300;

/**
 * Decodes a picture the PDF cannot embed (a WebP) into PNG bytes, scaled down, never up, to `maxPixels` on its longer side when
 * one is given. A rejection is a picture that cannot be drawn: the card shows its caption and the log gives the reason.
 */
export type PictureTranscoder = (bytes: Uint8Array, format: 'webp', maxPixels?: number) => Promise<Uint8Array>;

export interface ContactSheetPdfInput {
  readonly plan: SheetPlan;
  /** Shot id to the asset id of the picture its card draws (`planContactSheet`'s `pictures`). */
  readonly pictures: ReadonlyMap<string, string>;
  /**
   * The bytes of one picture by asset id, or `null` when they cannot be read. A rejection is read as `null` too: the card shows
   * its caption and the log names the picture with the reason, and the rest of the sheet is drawn.
   */
  readonly readPicture: (assetId: string) => Promise<Uint8Array | null>;
  /** The document's title, in its metadata. */
  readonly title: string;
  readonly author?: string;
  /** The moment the compile ran: the document's creation and modification dates, so one compile writes one file. */
  readonly at: Date;
  /**
   * Reads the fallback font for text outside WinAnsi (`@caotang/font-noto-cjk`). Called at most once, and only when the sheet holds such
   * text. A loader with a `common` file (`withCommon`, `@caotang/pdf-fonts`) is read through it when the sheet's characters are all in it.
   * Without it, that text is drawn as `?` and the log says so.
   */
  readonly loadFallbackFont?: FontLoader;
  /**
   * Reads the Bold of the fallback font (Noto Sans Mono CJK SC Bold, `@caotang/font-noto-cjk`) for text the CJK font sets (Han, kana,
   * Hangul, Greek, Cyrillic) in a bold place: the header title, the page label and the number chip; Arabic, Hebrew, Devanagari and
   * emoji there keep their own fonts. Called at most once, and only when such a place holds such text. A loader with a `common` file
   * reads it when every such character of the bold places is in it or in neither file (it prints as `?` either way, `cjkLoaderFor` in
   * `@caotang/pdf-fonts`); a loader without one reads the full file. The font must be a bold
   * face (weight 600 or more). When the loader is absent, cannot be read or is not bold, that text is the Regular with a synthetic stroke
   * (`@caotang/pdf-fonts` embolden.ts), drawn as before the Bold existed, and the log says why.
   */
  readonly loadBoldFallbackFont?: FontLoader;
  /**
   * Reads the emoji font (Noto Emoji, `./emoji-font.ts`). Called at most once, and only when the sheet holds an emoji; a `common`
   * file is read when all its emoji are in it. Without it, emoji are drawn as `?` and the log says so.
   */
  readonly loadEmojiFont?: FontLoader;
  /**
   * Colour emoji (storyboard.md §6): an emoji that Noto Color Emoji has is drawn as its vector picture, in its own colours, whatever ink the
   * text is set in; the rest keep the emoji font. Absent is off, and the sheet is the one it was before colour emoji existed.
   */
  readonly colourEmoji?: boolean;
  /**
   * Reads the colour emoji file (`@caotang/font-noto-color-emoji`; `./colour-emoji-font.ts`). Called at most once, and only with
   * {@link colourEmoji} on and an emoji the file has on the sheet. When it is missing or cannot be read, the sheet is set in the emoji font
   * and the log says so.
   */
  readonly loadColourEmoji?: FontLoader;
  /** Reads Noto Sans Arabic (`./rtl-font.ts`). Called at most once, and only when the sheet holds Arabic-script text. Without it, that text is drawn as `?` and the log says so. */
  readonly loadArabicFont?: FontLoader;
  /** Reads Noto Sans Hebrew (`./rtl-font.ts`). Called at most once, and only when the sheet holds Hebrew. Without it, Hebrew is drawn as `?` and the log says so. */
  readonly loadHebrewFont?: FontLoader;
  /** The Indic fonts (`./indic-font.ts`), by script. Each is called at most once, and only when the sheet holds its script. Without it, that script is drawn as `?` and the log says so. */
  readonly loadIndicFonts?: IndicFontLoaders;
  /** Decodes a WebP picture to PNG (see {@link PictureTranscoder}). Called once per picture, and only for a WebP. Without it, a WebP's cards show the caption and the log says so. */
  readonly transcodePicture?: PictureTranscoder;
  /** The project's language (a BCP 47 tag): Devanagari is shaped in it, and Marathi and Nepali use other forms of some letters than Hindi does. Han characters take its forms. */
  readonly language?: string;
}

export interface ContactSheetPdf {
  readonly contents: Uint8Array;
  readonly notes: readonly string[];
}

const INK: Shade = { r: 0.1, g: 0.1, b: 0.1 };
const MUTED: Shade = { r: 0.4, g: 0.4, b: 0.4 };
const FRAME_FILL: Shade = { r: 0.93, g: 0.93, b: 0.93 };
const FRAME_LINE: Shade = { r: 0.7, g: 0.7, b: 0.7 };
/** The ruled line of a paper sheet's frame: darker than the picture sheet's, since a pencil drawing is to sit inside it. */
const FRAME_RULE: Shade = { r: 0.3, g: 0.3, b: 0.3 };
const CHIP_FILL: Shade = { r: 0.15, g: 0.15, b: 0.15 };

/** Every run the plan places, in order. The one walk of the plan's text: `planTexts` and `boldTexts` read it, so they
 * cannot list different places. */
function* placedTexts(plan: SheetPlan): Generator<PlacedText, void, undefined> {
  for (const sheet of plan.pages) {
    yield* [sheet.title, sheet.pageLabel];
    if (sheet.summary !== undefined) yield sheet.summary;
    if (sheet.emptyNote !== undefined) yield sheet.emptyNote;
    for (const card of sheet.cards) {
      yield* [card.chipText, card.fallback];
      if (card.placeholder !== undefined) yield card.placeholder;
      if (card.caption !== undefined) yield card.caption;
      yield* [...card.spec, ...card.action];
    }
  }
}

/**
 * The text a plan draws in bold (Helvetica-Bold is its base font): the runs the plan marks `bold`, today the header title,
 * the page label and the number chip. The emitter picks its base font from the same mark, so the places it draws bold and
 * the texts counted here can never drift apart. The list decides which file of the Bold is read; a bold place left out of
 * it reads the common file for a character only the full file has.
 */
function boldTexts(plan: SheetPlan): string[] {
  const texts: string[] = [];
  for (const placed of placedTexts(plan)) if (placed.bold === true) texts.push(placed.text);
  return texts;
}

/** The text a plan draws. It takes every string the emitter may set, the caption of a card whose picture is drawn included. */
function planTexts(plan: SheetPlan): string[] {
  return [...placedTexts(plan)].map((placed) => placed.text);
}

/** The text cut, with an ellipsis, to the width the font measures. Text that fits is returned as it is. */
export function fitToWidth(text: string, maxWidth: number, measure: (text: string) => number): string {
  if (measure(text) <= maxWidth) return text;
  const clusters = clustersOf(text);
  let keep = clusters.length;
  while (keep > 0 && measure(`${clusters.slice(0, keep).join('').trimEnd()}…`) > maxWidth) keep -= 1;
  return keep === 0 ? '' : `${clusters.slice(0, keep).join('').trimEnd()}…`;
}

/** The box a picture of `width` × `height` is drawn in: as large as fits inside `box`, centred, never stretched. */
export function containIn(
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  width: number,
  height: number,
): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
  if (width <= 0 || height <= 0) return { ...box };
  const scale = Math.min(box.width / width, box.height / height);
  const drawnWidth = width * scale;
  const drawnHeight = height * scale;
  return { x: box.x + (box.width - drawnWidth) / 2, y: box.y + (box.height - drawnHeight) / 2, width: drawnWidth, height: drawnHeight };
}

/**
 * Draws a contact-sheet plan as a PDF. Every page of the plan is one page of the file, in order, so the page count the plan
 * states is the page count the file has.
 */
export async function drawContactSheet(input: ContactSheetPdfInput): Promise<ContactSheetPdf> {
  const lib = await import('pdf-lib');
  const { PDFDocument, StandardFonts, rgb } = lib;
  const color = (c: Shade): PdfLib.RGB => rgb(c.r, c.g, c.b);

  const pdf = await PDFDocument.create({ updateMetadata: false });
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  /** The run's base font, from the plan's mark: a run the plan marks `bold` is set in Helvetica-Bold. The mark is the
   * single source `boldTexts` reads, so a run drawn bold is always counted bold. */
  const fontOf = (placed: PlacedText): PdfLib.PDFFont => (placed.bold === true ? bold : regular);
  const notes: string[] = [];
  /** What WinAnsi encodes: the same set for Helvetica and Helvetica-Bold. */
  const builtIn = new Set(regular.getCharacterSet());

  // What the sheet sets in the CJK and the emoji font, read from its text the first time either font is needed: it decides
  // which of a font's two files is read.
  let needs: ReturnType<typeof fallbackNeeds> | undefined;
  const fontNeeds = (): ReturnType<typeof fallbackNeeds> => (needs ??= fallbackNeeds(planTexts(input.plan), builtIn));
  // What the sheet sets in the CJK font in its bold places: it decides which file of the Bold is read.
  let boldNeeds: Set<string> | undefined;
  const boldFontNeeds = (): Set<string> => (boldNeeds ??= fallbackNeeds(boldTexts(input.plan), builtIn).cjk);

  // The Bold of the fallback font, embedded the first time a bold run of CJK needs it. `null` once it is known to be unavailable,
  // with the reason: the bold run is then the Regular with the synthetic stroke, as before the Bold existed.
  let boldFallback: CjkEmbedding | null | undefined;
  let boldFallbackError = '';
  const boldFallbackFont = async (): Promise<CjkEmbedding | null> => {
    if (boldFallback !== undefined) return boldFallback;
    boldFallback = null;
    if (input.loadBoldFallbackFont === undefined) {
      boldFallbackError = 'this compile has no bold fallback font';
      return boldFallback;
    }
    try {
      const { cjkLoaderFor } = await import('@caotang/pdf-fonts/common');
      // The Bold maps the characters the Regular maps, in both files (vendor/noto-sans-cjk), so the Regular's tables choose its file.
      const load = cjkLoaderFor(input.loadBoldFallbackFont, boldFontNeeds());
      const face = new CjkFace((await loadFont(load, 'the bold fallback font')) as unknown as FontkitFont, input.language);
      // A face that is not bold is refused (cjk-font.ts), and the run falls back to the stroke with the reason in the log.
      boldFallback = new CjkEmbedding(lib, pdf, face, 'bold');
    } catch (error) {
      boldFallbackError = `the bold fallback font could not be read (${error instanceof Error ? error.message : String(error)})`;
    }
    return boldFallback;
  };

  /**
   * The PDF's text engine (pdf-text.ts): the fallback-font chain, the per-cluster font routing, the widths and the drawing.
   * Colour emoji is on only when the format's default or the recipe asked for it; the Bold CJK font is the closure above.
   */
  const fonts = new PdfText({
    lib,
    pdf,
    regular,
    bold,
    builtIn,
    loaders: input,
    needs: fontNeeds,
    colourEmoji: input.colourEmoji === true,
    boldCjk: boldFallbackFont,
    syntheticBold: true,
    countUnshapedIndic: true,
  });

  /**
   * Pieces cut, with an ellipsis, to the width the fonts measure: `fitToWidth` over the clusters, each keeping the font it was
   * resolved to, so an emoji sequence is kept or dropped whole. Pieces that fit are returned as they are; an empty list when
   * not one cluster fits.
   */
  const fitPieces = (pieces: readonly Piece[], base: PdfLib.PDFFont, size: number, maxWidth: number): Piece[] => {
    if (fonts.widthOf(pieces, base, size) <= maxWidth) return [...pieces];
    const cut = (count: number): Piece[] => {
      let end = count;
      while (end > 0 && /^\s+$/.test(pieces[end - 1]?.text ?? '')) end -= 1;
      return [...pieces.slice(0, end), { text: '…', face: 'base' }];
    };
    let keep = pieces.length;
    while (keep > 0 && fonts.widthOf(cut(keep), base, size) > maxWidth) keep -= 1;
    return keep === 0 ? [] : cut(keep);
  };

  writePdfMetadata(pdf, { title: input.title, author: input.author, at: input.at });

  // Each picture is embedded once, however many cards point at it, and a picture that cannot be drawn is named once.
  const embedded = new Map<string, PdfLib.PDFImage | null>();
  const pictureOf = async (assetId: string, box: { readonly width: number; readonly height: number }): Promise<PdfLib.PDFImage | null> => {
    const known = embedded.get(assetId);
    if (known !== undefined) return known;
    let image: PdfLib.PDFImage | null = null;
    // A read that fails is a picture that cannot be drawn, like one whose bytes are gone: the card shows its caption.
    let bytes: Uint8Array | null = null;
    let readError = '';
    try {
      bytes = await input.readPicture(assetId);
    } catch (error) {
      readError = ` (${error instanceof Error ? error.message : String(error)})`;
    }
    if (bytes === null) {
      notes.push(`contact sheet: image ${assetId} could not be read${readError}, so its cards show the caption`);
    } else {
      const format = sniffImage(bytes);
      try {
        if (format === 'png') image = await pdf.embedPng(bytes);
        else if (format === 'jpeg') image = await pdf.embedJpg(bytes);
        else if (format === 'webp') {
          if (input.transcodePicture === undefined) {
            notes.push(`contact sheet: image ${assetId} is a WebP file, which the PDF cannot embed, so its cards show the caption`);
          } else {
            const maxPixels = Math.ceil((Math.max(box.width, box.height) / 72) * PICTURE_DPI);
            image = await pdf.embedPng(await input.transcodePicture(bytes, 'webp', maxPixels));
            if (isAnimatedWebp(bytes)) notes.push(`contact sheet: image ${assetId} is an animated WebP; its first frame is drawn`);
          }
        } else notes.push(`contact sheet: image ${assetId} is not a PNG or JPEG, so its cards show the caption`);
      } catch (error) {
        image = null;
        notes.push(
          `contact sheet: image ${assetId} could not be embedded (${error instanceof Error ? error.message : String(error)}), so its cards show the caption`,
        );
      }
    }
    embedded.set(assetId, image);
    return image;
  };

  const { width: pageWidth, height: pageHeight, margin, headerHeight } = input.plan.geometry;
  const contentWidth = pageWidth - 2 * margin;
  /** The plan's y runs down from the top; the PDF's runs up from the bottom. */
  const flip = (y: number): number => pageHeight - y;

  const drawText = async (page: PdfLib.PDFPage, placed: PlacedText, font: PdfLib.PDFFont, maxWidth: number, ink: Shade = INK): Promise<void> => {
    const fitted = fitPieces(await fonts.piecesOf(placed.text, font), font, placed.fontSize, maxWidth);
    if (fitted.length === 0) return;
    // A line with Arabic or Hebrew is put in visual order after it is cut. A paragraph that runs right to left ends at the right
    // edge of its box (its direction is that of its first strong character).
    const tools = fonts.tools;
    const direction = tools !== undefined && fitted.some((piece) => piece.face === 'arabic' || piece.face === 'hebrew') ? tools.bidi.paragraphDirection(placed.text) : 'ltr';
    const pieces = fonts.visualPieces(fitted, placed.fontSize, direction);
    const x = direction === 'rtl' ? placed.x + Math.max(0, maxWidth - fonts.widthOf(pieces, font, placed.fontSize)) : placed.x;
    fonts.drawPieces(page, pieces, x, flip(placed.y), placed.fontSize, font, ink);
  };

  const drawCard = async (page: PdfLib.PDFPage, card: PlacedCard): Promise<void> => {
    const box = card.image;
    // A paper card is a frame to draw on: an empty box with a darker line, and nothing in it. A picture card's box is shaded.
    page.drawRectangle({
      x: box.x,
      y: flip(box.y + box.height),
      width: box.width,
      height: box.height,
      ...(card.paper ? {} : { color: color(FRAME_FILL) }),
      borderColor: color(card.paper ? FRAME_RULE : FRAME_LINE),
      borderWidth: card.paper ? 0.75 : 0.5,
    });
    if (!card.paper) {
      const assetId = input.pictures.get(card.shotId);
      const image = card.hasImage && assetId !== undefined ? await pictureOf(assetId, box) : null;
      if (image !== null) {
        const fit = containIn(box, image.width, image.height);
        page.drawImage(image, { x: fit.x, y: flip(fit.y + fit.height), width: fit.width, height: fit.height });
      } else {
        await drawText(page, card.placeholder ?? card.fallback, fontOf(card.placeholder ?? card.fallback), box.width - 2 * (card.fallback.x - box.x), MUTED);
      }
    }

    // The number chip sits on the picture, in its top-left corner, and a paper card's caption on the line beside it.
    page.drawRectangle({
      x: card.chip.x,
      y: flip(card.chip.y + card.chip.height),
      width: card.chip.width,
      height: card.chip.height,
      color: color(CHIP_FILL),
    });
    await drawText(page, card.chipText, fontOf(card.chipText), card.chip.width, PAPER);
    if (card.caption !== undefined) await drawText(page, card.caption, fontOf(card.caption), card.frame.x + card.frame.width - card.caption.x - 4, INK);

    for (const line of card.spec) await drawText(page, line, fontOf(line), card.frame.width);
    for (const line of card.action) await drawText(page, line, fontOf(line), card.frame.width);
  };

  for (const sheet of input.plan.pages) {
    const page = pdf.addPage([pageWidth, pageHeight]);
    const labelFont = fontOf(sheet.pageLabel);
    const label = await fonts.piecesOf(sheet.pageLabel.text, labelFont);
    const labelWidth = fonts.widthOf(label, labelFont, sheet.pageLabel.fontSize);
    await drawText(page, sheet.title, fontOf(sheet.title), Math.max(0, contentWidth - labelWidth - 12));
    fonts.drawPieces(page, label, pageWidth - margin - labelWidth, flip(sheet.pageLabel.y), sheet.pageLabel.fontSize, labelFont, MUTED);
    if (sheet.summary !== undefined) await drawText(page, sheet.summary, fontOf(sheet.summary), contentWidth, MUTED);
    // A rule under the header, above the first row of cards.
    const ruleY = flip(margin + headerHeight - 6);
    page.drawLine({ start: { x: margin, y: ruleY }, end: { x: pageWidth - margin, y: ruleY }, thickness: 0.5, color: color(FRAME_LINE) });

    if (sheet.emptyNote !== undefined) await drawText(page, sheet.emptyNote, fontOf(sheet.emptyNote), contentWidth, MUTED);
    for (const card of sheet.cards) await drawCard(page, card);
  }

  // A sheet whose only emoji the font lacks loaded the font and drew nothing in it: no font is written then.
  await fonts.finish();

  if (fonts.fallback) notes.push(`contact sheet: text outside Latin script is set in ${CJK_FONT_NAME}, embedded with only the glyphs it uses`);
  if (boldFallback?.used === true) notes.push(`contact sheet: bold text outside Latin script is set in ${CJK_BOLD_FONT_NAME}, embedded with only the glyphs it uses`);
  if (boldFallbackError !== '') notes.push(`contact sheet: ${boldFallbackError}, so bold text outside Latin script is the regular weight thickened by a stroke`);
  if (fonts.emoji?.used === true) notes.push(`contact sheet: emoji are set in ${EMOJI_FONT_NAME}, in monochrome, embedded with only the glyphs they use`);
  if (fonts.colour?.used === true) notes.push(`contact sheet: emoji are set in ${COLOUR_EMOJI_NAME}, in colour, as vector pictures with only the emoji they use`);
  if (fonts.colourLeftOut.size > 0) {
    const left = [...fonts.colourLeftOut];
    notes.push(`contact sheet: ${COLOUR_EMOJI_NAME} has no picture for ${left.length === 1 ? 'this emoji' : `these ${left.length} emoji`}, so ${left.length === 1 ? 'it is' : 'they are'} set in black and white: ${left.slice(0, 10).join(' ')}${left.length > 10 ? ' …' : ''}`);
  }
  if (fonts.colourError !== '') notes.push(`contact sheet: ${fonts.colourError}, so the emoji are set in black and white`);
  if (fonts.rtl.get('arabic')?.used === true) notes.push(`contact sheet: Arabic, Persian and Urdu text is set in ${ARABIC_FONT_NAME}, embedded with only the glyphs it uses`);
  if (fonts.rtl.get('hebrew')?.used === true) notes.push(`contact sheet: Hebrew text is set in ${HEBREW_FONT_NAME}, embedded with only the glyphs it uses`);
  for (const [script, embedding] of fonts.indic) {
    if (embedding?.used === true) notes.push(`contact sheet: ${INDIC_FONT_INFO[script].name.split(' ').slice(2).join(' ')} text is set in ${INDIC_FONT_INFO[script].name}, embedded with only the glyphs it uses`);
  }
  if (fonts.marksLeftOut.hebrew > 0) {
    const n = fonts.marksLeftOut.hebrew;
    notes.push(`contact sheet: ${n} Hebrew ${n === 1 ? 'point or cantillation mark is' : 'points and cantillation marks are'} left out of the print, because the font's placement of marks cannot be checked; the text of the file still holds ${n === 1 ? 'it' : 'them'}`);
  }
  if (fonts.marksLeftOut.arabic > 0) {
    const n = fonts.marksLeftOut.arabic;
    notes.push(`contact sheet: ${n} Arabic ${n === 1 ? 'mark (a haraka, shadda or the like) is' : 'marks (harakat, shadda and the like) are'} left out of the print, because the font's placement of marks cannot be checked; the text of the file still holds ${n === 1 ? 'it' : 'them'}`);
  }
  if (fonts.missing.size > 0) {
    const count = [...fonts.missing.values()].reduce((sum, n) => sum + n, 0);
    const named = [...fonts.missing.keys()]
      .map((cluster) => `${cluster} (${[...cluster].map((char) => `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`).join(' ')})`)
      .join(', ');
    // The fonts that were read and still had no glyph, and why each font a "?" needed could not be read.
    const read = [
      ...(fonts.rtl.get('arabic') ? [ARABIC_FONT_NAME] : []),
      ...(fonts.rtl.get('hebrew') ? [HEBREW_FONT_NAME] : []),
      ...[...fonts.indic.entries()].filter(([, embedding]) => embedding !== null).map(([script]) => INDIC_FONT_INFO[script].name),
      ...(fonts.fallback ? [CJK_FONT_NAME] : []),
      ...(fonts.emoji ? [EMOJI_FONT_NAME] : []),
    ];
    const reasons = [
      ...(fonts.neededUnavailable.has('arabic') ? [fonts.rtlErrors.get('arabic') ?? ''] : []),
      ...(fonts.neededUnavailable.has('hebrew') ? [fonts.rtlErrors.get('hebrew') ?? ''] : []),
      ...INDIC_SCRIPT_NAMES.filter((script) => fonts.neededUnavailable.has(script)).map((script) => fonts.indicErrors.get(script) ?? ''),
      ...(fonts.neededUnavailable.has('cjk') ? [fonts.fallbackError] : []),
      ...(fonts.neededUnavailable.has('emoji') ? [fonts.emojiError] : []),
    ];
    const readable = read.length === 0 ? `the PDF's built-in font cannot show` : `neither the PDF's built-in font nor ${read.join(' nor ')} can show`;
    const why = reasons.length === 0 ? '' : `, and ${reasons.join(', and ')},`;
    notes.push(`contact sheet: ${count} ${count === 1 ? 'character' : 'characters'} ${readable}${why} ${count === 1 ? 'was' : 'were'} drawn as "?": ${named}`);
  }
  return { contents: await pdf.save({ useObjectStreams: false }), notes };
}
