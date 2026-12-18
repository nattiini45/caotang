/**
 * The picture embedding the contact-sheet and comic PDFs share (storyboard.md §6, comics.md §5): a picture is read once
 * through the renderer's `readPicture`, sniffed from its bytes (PNG, JPEG or WebP), a WebP is decoded to PNG through the
 * host's `transcodePicture` at 300 dots per inch of the box it fills, and the picture is embedded once per asset however
 * many boxes point at it. A picture that cannot be read or drawn is named once in the compile log, with the renderer's
 * own consequence (the card shows its caption, or the panel is a grey frame). `pdf-lib` is a type import and a value
 * the caller passes, so this module adds no dependency of its own.
 */

import type * as PdfLib from 'pdf-lib';
import { sniffImage } from '@caotang/storyboard';

import { isAnimatedWebp } from './image-size.js';

/** The resolution a picture is kept to: the box it fills at this many dots per inch. */
const PICTURE_DPI = 300;

/**
 * Decodes a picture the PDF cannot embed (a WebP) into PNG bytes, scaled down, never up, to `maxPixels` on its longer side when
 * one is given. A rejection is a picture that cannot be drawn: the card shows its caption and the log gives the reason.
 */
export type PictureTranscoder = (bytes: Uint8Array, format: 'webp', maxPixels?: number) => Promise<Uint8Array>;

/** What one renderer's picture embedder needs: the document, the bytes reader, and the words its notes use. */
export interface PdfPictureOptions {
  readonly lib: typeof PdfLib;
  readonly pdf: PdfLib.PDFDocument;
  readonly readPicture: (assetId: string) => Promise<Uint8Array | null>;
  readonly transcodePicture?: PictureTranscoder;
  /** The prefix of every picture note this renderer writes: `contact sheet` or `comic PDF`. */
  readonly note: string;
  /** What the log says happens where the picture cannot be drawn (the cards show the caption, the panels are grey frames). */
  readonly consequence: string;
  /** What bytes that are neither PNG nor JPEG are called in the log, before {@link consequence}. */
  readonly unsupported: string;
  readonly notes: string[];
}

/**
 * One picture's embedding: the returned function gives the embedded picture for an asset id and the longer side of the
 * box it fills, in points, reading the asset at most once. `null` is a picture that cannot be drawn.
 */
export function pdfPictures(options: PdfPictureOptions): (assetId: string, longSidePt: number) => Promise<PdfLib.PDFImage | null> {
  const { pdf, readPicture, transcodePicture, note, consequence, unsupported, notes } = options;
  // Each picture is embedded once, however many boxes point at it, and a picture that cannot be drawn is named once.
  const embedded = new Map<string, PdfLib.PDFImage | null>();
  return async (assetId, longSidePt) => {
    const known = embedded.get(assetId);
    if (known !== undefined) return known;
    let image: PdfLib.PDFImage | null = null;
    // A read that fails is a picture that cannot be drawn, like one whose bytes are gone.
    let bytes: Uint8Array | null = null;
    let readError = '';
    try {
      bytes = await readPicture(assetId);
    } catch (error) {
      readError = ` (${error instanceof Error ? error.message : String(error)})`;
    }
    if (bytes === null) {
      notes.push(`${note}: image ${assetId} could not be read${readError}, ${consequence}`);
    } else {
      const format = sniffImage(bytes);
      try {
        if (format === 'png') image = await pdf.embedPng(bytes);
        else if (format === 'jpeg') image = await pdf.embedJpg(bytes);
        else if (format === 'webp') {
          if (transcodePicture === undefined) {
            notes.push(`${note}: image ${assetId} is a WebP file, which the PDF cannot embed, ${consequence}`);
          } else {
            const maxPixels = Math.ceil((longSidePt / 72) * PICTURE_DPI);
            image = await pdf.embedPng(await transcodePicture(bytes, 'webp', maxPixels));
            if (isAnimatedWebp(bytes)) notes.push(`${note}: image ${assetId} is an animated WebP; its first frame is drawn`);
          }
        } else notes.push(`${note}: image ${assetId} ${unsupported}, ${consequence}`);
      } catch (error) {
        image = null;
        notes.push(`${note}: image ${assetId} could not be embedded (${error instanceof Error ? error.message : String(error)}), ${consequence}`);
      }
    }
    embedded.set(assetId, image);
    return image;
  };
}
