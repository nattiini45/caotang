/**
 * The main-thread owner of the source PDF extraction Worker. Extraction is lazy, serialized and abortable; there is deliberately
 * no main-thread fallback. If the browser cannot start the Worker, extraction fails explicitly and the caller can offer Try again.
 */

import { t } from '@lingui/core/macro';

import { PdfExtractionError, type SourcePdfExtraction } from './extract.js';
import type { SourcePdfExtractReply } from './protocol.js';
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

interface Pending {
  readonly resolve: (extraction: SourcePdfExtraction) => void;
  readonly reject: (error: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT_MS = 120_000;

export class SourcePdfHost {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS) {}

  private ensure(): Worker {
    if (this.worker !== null) return this.worker;
    const worker = new Worker(sourcePdfWorkerUrl, { type: 'module' });
    worker.onmessage = (event: MessageEvent<SourcePdfExtractReply>) => {
      const reply = event.data;
      const entry = this.pending.get(reply.id);
      if (entry === undefined) return;
      this.pending.delete(reply.id);
      clearTimeout(entry.timer);
      if (reply.ok && reply.extraction !== undefined) {
        entry.resolve(reply.extraction);
      } else if (reply.failure?.code === 'too-many-pages') {
        entry.reject(new PdfExtractionError(reply.failure.code, t`This PDF has too many pages to read.`));
      } else if (reply.failure?.code === 'projection-too-large') {
        entry.reject(new PdfExtractionError(reply.failure.code, t`The text of this source is too large to keep.`));
      } else {
        entry.reject(new SourcePdfHostError('extraction-failed', reply.failure?.message ?? t`The PDF text could not be read.`));
      }
    };
    worker.onerror = (event: ErrorEvent) => {
      this.failAll(new SourcePdfHostError('worker-error', event.message || t`The PDF reader failed to start.`));
    };
    this.worker = worker;
    return worker;
  }

  private failAll(error: SourcePdfHostError): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
  }

  private request(bytes: Uint8Array, signal?: AbortSignal): Promise<SourcePdfExtraction> {
    const worker = this.ensure();
    const id = this.nextId++;
    return new Promise<SourcePdfExtraction>((resolve, reject) => {
      const timer = setTimeout(() => settle(new SourcePdfHostError('timeout', t`Reading the PDF took too long.`)), this.timeoutMs);
      const settle = (error: SourcePdfHostError): void => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
        this.failAll(error);
      };
      this.pending.set(id, { resolve, reject, timer });
      if (signal !== undefined) {
        if (signal.aborted) {
          settle(new SourcePdfHostError('cancelled', t`Reading the PDF was cancelled.`));
          return;
        }
        signal.addEventListener('abort', () => settle(new SourcePdfHostError('cancelled', t`Reading the PDF was cancelled.`)), { once: true });
      }
      // Transfer a copy: the caller keeps its immutable original bytes while the worker's copy can be detached.
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      worker.postMessage({ id, bytes: copy }, [copy.buffer]);
    });
  }

  /** Extracts one PDF after any extraction already running; huge PDFs are processed one at a time to bound memory. */
  extract(bytes: Uint8Array, signal?: AbortSignal): Promise<SourcePdfExtraction> {
    const run = this.tail.then(() => this.request(bytes, signal));
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  dispose(): void {
    this.failAll(new SourcePdfHostError('cancelled', t`Reading the PDF was cancelled.`));
  }
}
