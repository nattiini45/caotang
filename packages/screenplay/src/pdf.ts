/**
 * A minimal PDF writer for the paginated screenplay ([screenplay.md §5.3](../../../docs/architecture/screenplay.md)).
 *
 * One uncompressed content stream per page, one font in WinAnsi encoding, and, for a script with
 * other characters, one fallback font. Caotang owns it for the same reason it owns the EPUB
 * emitter (exporter.md §3a): a dormant dependency costs more than a few hundred lines of
 * frozen-format output. The one library the writer leans on, @pdf-lib/fontkit, cuts the fallback
 * subset, and is loaded only when a script needs it.
 *
 * The font is Courier Prime (A3) or Cousine, embedded whole as a TrueType font program (`FontFile2`),
 * when the caller passes its bytes. The exporter does unless the recipe asks for Courier. Without them the page names the
 * base-14 Courier, which every viewer has; both fonts have Courier's 600-unit advance, so the layout
 * is the same either way. The page is US Letter or A4 (`PdfInfo.pageSize`); the text sits at the same place on both.
 *
 * Characters WinAnsi cannot encode are printed in a second font when the caller passes one: the CJK fallback, a
 * subset of Noto Sans Mono CJK SC cut for the document (cjk-font.ts), embedded as a Type 0 font with a CIDFontType2
 * descendant (`FontFile2`, TrueType outlines), `Identity-H`, a `CIDToGIDMap` and a `ToUnicode` map, so the text can be copied
 * and searched.
 * Each fallback glyph starts at its grid cell and advances the cell's width: two columns for a CJK character
 * (width.ts). The glyph is drawn from the cell's left edge, so the text extracts with no gaps between characters. A line with no such
 * character is written exactly as it was before the fallback existed, and a document with none has no second font.
 *
 * Emoji print in a third font when the caller passes one: a subset of Noto Emoji (emoji-font.ts), embedded the same way
 * (`@caotang/pdf-fonts` writes both). An emoji is one grapheme cluster, however many code points it has (👨‍👩‍👧, 🇩🇪, 1️⃣): one CID, one glyph, two
 * columns, set at 10 points and centred in its cell so it fits the 12-point line. Its ToUnicode entry is the whole
 * cluster, so a reader copies the sequence the writer typed. A line with no emoji is written as it was without this font.
 *
 * With Colour emoji on (the recipe option), an emoji that Noto Color Emoji has prints in colour instead (colour-emoji.ts): a Type 3
 * font whose glyphs are the vector pictures of `@caotang/font-noto-color-emoji`, written by `@caotang/pdf-fonts` (type3.ts). Each
 * emoji is again one code, one cell and one `Tj`, set at the same size and centred in the same two columns, and its ToUnicode entry is
 * the whole cluster. An emoji the colour set lacks prints in the emoji font above, in the same cell. A file without colour emoji
 * is written as it was before they existed.
 *
 * Arabic and Hebrew print in two more fonts when the caller passes them (rtl-font.ts cuts them): subsets of Noto Sans Arabic and
 * Noto Sans Hebrew, written like the others. A line that holds either script, or belongs to a right-to-left paragraph, is not
 * placed by its text but by a plan the caller made for it (`PdfRtlFonts.lines`): the line's runs in the order the algorithm
 * of UAX #9 puts them, each at its column. A word of one of the scripts is a shaped run, set glyph by glyph at the positions the
 * shaper gave, because a text operator would drop the marks' offsets. The glyphs are written left to right in their visual order,
 * with no marked content: each has the letter it draws in its ToUnicode entry (a mark or a joiner that is not drawn is a glyph
 * of its own that draws nothing), and a reader puts the word back in logical order by the bidirectional rules, as it does for the
 * right-to-left text of any producer. `/ActualText` would be reversed again by Poppler, which spreads it over the word from left
 * to right. The one marked content they have is plain `/Span BMC … EMC` (no text) around the marks after a word's last letter: they
 * are drawn first, at the word's left end, but pdf.js appends a mark to the text item that is open, so they are written after the
 * word, and the marked content ends the item the word is in, which leaves the word whole and its marks in an item that follows it. The runs are written in logical order, each at an absolute position. A line without a plan is written as it always was.
 *
 * Devanagari prints in a fourth such font (rtl-font.ts cuts it): a subset of Noto Sans Devanagari, written like the others. A line
 * that holds it is planned the same way (`PdfRtlFonts.lines`): each Devanagari word is a shaped run, set glyph by glyph, because
 * the reordered vowel signs, reph and the stacked marks are placed by offsets a text operator would drop, with the word's typed
 * text as its `/ActualText`.
 *
 * Every byte is ASCII. Strings are escaped on the way in and the font program is written in
 * hexadecimal (`ASCIIHexDecode`), so the object offsets the xref table records are string
 * offsets, and the tests can check them exactly.
 *
 * The implementation is split under `pdf/`: `types.ts` (the public shapes and the line-plan key), `strings.ts`
 * (WinAnsi encoding, string and hex escaping), `fonts.ts` (the embedded font's objects and the font resource names),
 * `objects.ts` (the `@caotang/pdf-fonts` objects as file text), `pdfa.ts` (the PDF/A packet, ToUnicode map and file
 * ID), `content.ts` (the page content stream and its runs) and `writer.ts` (the object table, xref and trailer).
 * This module re-exports the public names and `writePdf`.
 */

export { isPrintable } from './winansi.js';
export { pdfString } from './pdf/strings.js';
export { writePdf } from './pdf/writer.js';
export { rtlLineKey } from './pdf/types.js';
export type {
  PageMarks,
  PdfCidFont,
  PdfCidGlyph,
  PdfColourEmojiFont,
  PdfColourGlyph,
  PdfEmojiFont,
  PdfEmojiGlyph,
  PdfFont,
  PdfFontMetrics,
  PdfInfo,
  PdfPlainRun,
  PdfRtlFonts,
  PdfRtlItem,
  PdfShapedGlyph,
  PdfShapedRun,
  PdfTag,
  PdfText,
} from './pdf/types.js';
