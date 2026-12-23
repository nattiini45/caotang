/**
 * Synthetic bold for the fallback fonts of both PDFs ([storyboard.md](../../../docs/architecture/storyboard.md) §6, which says how
 * the ratio was chosen). The contact sheet uses it (`packages/exporter/src/cid-embedding.ts`, `render-contact-sheet.ts`) for a
 * monochrome emoji, which has no Bold, and for CJK when the vendored Bold is not passed or cannot be read.
 *
 * A bold run is drawn in the regular glyphs with text rendering mode 2 (`2 Tr`: fill and stroke), the stroke in the ink of the fill,
 * with round joins (`1 j`), inside `q` … `Q`. Mode 2 changes no advance, so each glyph also takes a character spacing (`Tc`) of one
 * line width, and a writer that fits text to a box adds {@link emboldenedExtra} to the run's regular width. Glyphs, CIDs and
 * ToUnicode entries are the regular run's, so copying the text gives it back unchanged.
 */

/** The stroke's line width as a fraction of the font size. */
export const EMBOLDEN_RATIO = 0.025;

/** The line width and the character spacing of a bold run at a size, in points. */
export function emboldenOf(size: number): { readonly lineWidth: number; readonly spacing: number } {
  const lineWidth = size * EMBOLDEN_RATIO;
  return { lineWidth, spacing: lineWidth };
}

/** The width a bold run of `glyphs` glyphs adds to its regular width at a size: one character spacing after each. */
export function emboldenedExtra(glyphs: number, size: number): number {
  return glyphs * emboldenOf(size).spacing;
}
