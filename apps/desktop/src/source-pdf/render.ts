/** Main-thread page painting for the source reader. Parsing still runs in pdf.js's worker; only `page.render` needs this thread's canvas. */

import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/build/pdf.min.mjs';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface SourcePdfViewport {
  readonly width: number;
  readonly height: number;
  /** The page rotation pdf.js applies to the painted viewport, in clockwise degrees. */
  readonly rotation?: number;
}

interface RenderedPage {
  readonly rotate?: number;
  getViewport(options: { readonly scale: number }): SourcePdfViewport;
  render(options: { readonly canvasContext: CanvasRenderingContext2D; readonly viewport: SourcePdfViewport; readonly transform?: readonly number[] }): { readonly promise: Promise<void> };
}

export interface SourcePdfDocument {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<RenderedPage>;
  destroy(): Promise<void>;
}

interface LoadingTask {
  readonly promise: Promise<SourcePdfDocument>;
  destroy(): Promise<void>;
}

/** Open saved bytes for painting. The copy keeps pdf.js's transfer/detach behaviour from touching the shelf's byte array. */
export async function openSourcePdf(bytes: Uint8Array): Promise<SourcePdfDocument> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const task = getDocument({ data: copy, verbosity: 0, useSystemFonts: true }) as unknown as LoadingTask;
  try {
    const document = await task.promise;
    return {
      numPages: document.numPages,
      getPage: (pageNumber) => document.getPage(pageNumber),
      destroy: () => task.destroy(),
    };
  } catch (error) {
    await task.destroy().catch(() => undefined);
    throw error;
  }
}

/** Paint one page at `zoom`, returning the CSS-pixel box the text layer uses. High-density pixels stay inside the canvas. */
export async function renderSourcePdfPage(
  document: SourcePdfDocument,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  zoom: number,
): Promise<SourcePdfViewport> {
  const page = await document.getPage(pageNumber);
  const css = page.getViewport({ scale: zoom });
  const ratio = Math.max(1, window.devicePixelRatio || 1);
  const pixels = page.getViewport({ scale: zoom * ratio });
  canvas.width = Math.max(1, Math.ceil(pixels.width));
  canvas.height = Math.max(1, Math.ceil(pixels.height));
  canvas.style.width = `${css.width}px`;
  canvas.style.height = `${css.height}px`;
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('The page canvas is not available.');
  context.clearRect(0, 0, css.width, css.height);
  await page.render({ canvasContext: context, viewport: css, ...(ratio === 1 ? {} : { transform: [ratio, 0, 0, ratio, 0, 0] }) }).promise;
  return { ...css, rotation: page.rotate ?? 0 };
}
