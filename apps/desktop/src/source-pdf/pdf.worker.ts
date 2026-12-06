/**
 * The source shelf's PDF extraction Worker (sources-and-evidence.md §7). It is a same-origin module Worker; pdf.js keeps its own
 * parsing in its emitted `pdf.worker` child, so a large PDF's parse and text walk stay off the page's thread. The reader never calls
 * pdf.js's document-JavaScript surface and no font or CMap URL is configured, so an imported PDF cannot make the reader evaluate its
 * JavaScript or fetch a resource.
 */

import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/build/pdf.min.mjs';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

import { extractPdfProjection } from './extract.js';
import type { SourcePdfExtractReply, SourcePdfExtractRequest, SourcePdfFailure } from './protocol.js';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const scope = self as unknown as {
  location: { origin: string };
  onmessage: ((event: MessageEvent<SourcePdfExtractRequest>) => void) | null;
  postMessage(message: SourcePdfExtractReply): void;
};

function failureOf(error: unknown): SourcePdfFailure {
  if (error instanceof Error) {
    const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
    return { message: error.message, name: error.name, ...(code === undefined ? {} : { code }) };
  }
  return { message: String(error) };
}

scope.onmessage = (event) => {
  if (event.origin !== '' && event.origin !== scope.location.origin) return;
  const req = event.data;
  void (async () => {
    const task = getDocument({ data: req.bytes, verbosity: 0, useSystemFonts: true });
    try {
      const document = await task.promise;
      const extraction = await extractPdfProjection(document);
      scope.postMessage({ id: req.id, ok: true, extraction });
    } catch (error) {
      scope.postMessage({ id: req.id, ok: false, failure: failureOf(error) });
    } finally {
      await task.destroy();
    }
  })();
};
