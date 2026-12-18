/**
 * What every `pdf-lib` renderer of the exporter writes alike: the document metadata one compile sets once (title,
 * author, creator, producer, dates) and the RGB shade type and paper white the contact-sheet, timeline and comic PDFs
 * draw with. No font or `pdf-lib` value is imported at run time, so a renderer takes this module without pulling in
 * another renderer's text engine (`pdf-text.ts` imports it too).
 */

import type * as PdfLib from 'pdf-lib';

/** A colour as red, green and blue from 0 to 1. */
export interface Shade {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

/** The paper's white, the ink of a number chip: a colour emoji there gets a light backing so it stays legible. */
export const PAPER: Shade = { r: 1, g: 1, b: 1 };

/** The metadata every PDF renderer writes: one title, author, producer and date for a single compile. */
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
