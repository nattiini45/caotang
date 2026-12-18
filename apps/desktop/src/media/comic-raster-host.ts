/**
 * The browser behind the comic raster (`comic-raster.ts`): a canvas to draw on, `createImageBitmap` to decode a picture, and the lettering
 * `FontFace`s registered on the document under the families the page view and the PDF use. Everything the raster decides is in that file and
 * is tested without a browser; this file only reaches for the browser's objects, so a real canvas is the one thing here that is not unit tested.
 */

import type { ComicLetteringFace } from '@caotang/pdf-fonts';

import { loadComicLetteringFontOverHttp } from '../app/fallback-fonts.js';
import { LETTERING_FACES, type ComicRasterHost, type RasterImage, type RasterSurface } from './comic-raster.js';

let registered: Promise<void> | undefined;

async function registerFaces(): Promise<void> {
  // Registered under the descriptors `fontFor` writes, so a canvas font string finds each face.
  await Promise.all(
    (Object.keys(LETTERING_FACES) as ComicLetteringFace[]).map(async (face) => {
      const { family, weight, style } = LETTERING_FACES[face];
      const bytes = await loadComicLetteringFontOverHttp(face);
      const font = new FontFace(family, bytes as BufferSource, { weight, style });
      await font.load();
      document.fonts.add(font);
    }),
  );
}

function loadFaces(signal: AbortSignal): Promise<void> {
  // One registration per page load; a failed one is tried again by the next export.
  registered ??= registerFaces().catch((error: unknown) => {
    registered = undefined;
    throw error;
  });
  return new Promise((resolve, reject) => {
    const abort = (): void => reject(signal.reason instanceof Error ? signal.reason : new Error('the comic export was cancelled'));
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    registered!.then(
      () => {
        signal.removeEventListener('abort', abort);
        resolve();
      },
      (error: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function createSurface(width: number, height: number): RasterSurface {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('this browser gave no canvas to draw the comic on');
  return {
    context,
    encode: (type, quality) =>
      new Promise<Uint8Array>((resolve, reject) => {
        canvas.toBlob(
          (blob) => {
            if (blob === null) {
              reject(new Error('the browser could not encode the page as a JPEG'));
              return;
            }
            blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject);
          },
          type,
          quality,
        );
      }).finally(() => {
        // Releases the pixel store at once rather than when the canvas is collected: the next page draws on a new one.
        canvas.width = 0;
        canvas.height = 0;
      }),
  };
}

/** A decode the browser refuses rejects with its reason, so the raster's note names why (corrupt bytes, an unknown format, memory). */
async function decodePicture(bytes: Uint8Array): Promise<RasterImage | null> {
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]), { imageOrientation: 'from-image' });
  return { width: bitmap.width, height: bitmap.height, source: bitmap, close: () => bitmap.close() };
}

/** The raster's host over this window's canvas, fonts and image decoder. */
export const browserRasterHost: ComicRasterHost = { loadFaces, createSurface, decodePicture };
