/**
 * The character-code tests the PDF text engines of the exporter share: what a grapheme cluster is checked with before any
 * font is asked for — a C0/C1 control, VS15, a variation selector or the zero-width joiner. `pdf-text.ts` (the contact
 * sheet and the timeline PDF) and `comic-text.ts` (the comic PDF) both read them, and this module imports nothing so
 * neither engine's chunk pulls in the other.
 */

/** VS15, the text presentation selector: dropped from a cluster when the font has no glyph for it. */
export const VS15 = 0xfe0e;

/** Variation selectors and the zero-width joiner: dropped from a cluster when the fallback font has no glyph for them. */
export function isJoinerOrSelector(code: number): boolean {
  return code === 0x200d || (code >= 0xfe00 && code <= 0xfe0f) || (code >= 0xe0100 && code <= 0xe01ef);
}

/** C0 controls and DEL through the C1 range: drawn as a space, never looked up in a font. */
export function isControl(code: number): boolean {
  return code < 0x20 || (code >= 0x7f && code < 0xa0);
}
