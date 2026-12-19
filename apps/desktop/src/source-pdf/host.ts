/**
 * The main-thread owner of the source PDF extraction Worker. Extraction is lazy, serialized and abortable; there is deliberately
 * no main-thread fallback. If the browser cannot start the Worker, extraction fails explicitly and the caller can offer Try again.
 */

import { t } from '@lingui/core/macro';

import { WorkerRpc } from '../workers/worker-rpc.js';
import { PdfExtractionError, type PdfExtractionErrorCode, type SourcePdfExtraction } from './extract.js';
import type { SourcePdfExtractReply, SourcePdfExtractRequest } from './protocol.js';
import { sourcePdfWorkerUrl } from './worker-url.js';

export type SourcePdfHostErrorCode = 'timeout' | 'cancelled' | 'worker-error' | 'extraction-failed';

export class SourcePdfHostError extends Error {
  override readonly name = 'SourcePdfHostError';
  constructor(
    readonly code: SourcePdfHostErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const DEFAULT_TIMEOUT_MS = 120_000;

/** The extraction refusals the shelf words itself; any other failure is `extraction-failed` with the Worker's own message. */
const EXTRACTION_FAILURES: Readonly<Record<PdfExtractionErrorCode, () => string>> = {
  'too-many-pages': () => t`This PDF has too many pages to read.`,
  'projection-too-large': () => t`The text of this source is too large to keep.`,
};

const cancelled = (): SourcePdfHostError => new SourcePdfHostError('cancelled', t`Reading the PDF was cancelled.`);

function extractionOf(reply: SourcePdfExtractReply): SourcePdfExtraction {
  if (reply.ok && reply.extraction !== undefined) return reply.extraction;
  const code = reply.failure?.code;
  if (code !== undefined && Object.hasOwn(EXTRACTION_FAILURES, code)) {
    const refusal = code as PdfExtractionErrorCode;
    throw new PdfExtractionError(refusal, EXTRACTION_FAILURES[refusal]());
  }
  throw new SourcePdfHostError('extraction-failed', reply.failure?.message ?? t`The PDF text could not be read.`);
}

export class SourcePdfHost {
  private readonly rpc: WorkerRpc<SourcePdfExtractRequest, SourcePdfExtractReply>;
  private tail: Promise<void> = Promise.resolve();

  constructor(timeoutMs: number = DEFAULT_TIMEOUT_MS) {
    this.rpc = new WorkerRpc({
      start: () => new Worker(sourcePdfWorkerUrl, { type: 'module' }),
      broken: (event) => new SourcePdfHostError('worker-error', event?.message || t`The PDF reader failed to start.`),
      cancelled,
      timeout: { ms: timeoutMs, error: () => new SourcePdfHostError('timeout', t`Reading the PDF took too long.`) },
    });
  }

  /** Extracts one PDF after any extraction already running; huge PDFs are processed one at a time to bound memory. */
  extract(bytes: Uint8Array, signal?: AbortSignal): Promise<SourcePdfExtraction> {
    const run = this.tail.then(() => {
      // Transfer a copy: the caller keeps its immutable original bytes while the worker's copy can be detached.
      const copy = bytes.slice();
      return this.rpc.call((id) => ({ id, bytes: copy }), [copy.buffer], signal).then(extractionOf);
    });
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  dispose(): void {
    this.rpc.failAll(cancelled());
  }
}
