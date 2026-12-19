/**
 * The import preview's reader host (issues #283 / #274 / #390): owns one `'self'` module Worker (reader.worker.ts) and runs the
 * readers in it, so a large file never blocks typing or scrolling on the main thread. The Worker is created on the first request
 * and bundled as its own lazy chunk, so the first load carries none of it. The lazy Worker, its per-request timeout, its Cancel and
 * its error replies are `WorkerRpc`'s (`workers/worker-rpc.ts`); this class adds the input the Worker caches between reads.
 *
 * Every request has a hard timeout: a reader that hangs is terminated, not left running, and the next request starts a fresh
 * Worker. The dialog's Cancel (an `AbortSignal`) terminates it too. The input bytes are transferred once on `open`; `read` re-reads
 * the Worker's cached copy, so an option toggle copies nothing. **A fresh Worker holds no input**, so after a timeout, a cancel or a
 * Worker failure the host sends its cached `open` again before the read (#597 F4): without that, every later option change would fail
 * with "the import reader was not opened" and the preview could never read again.
 *
 * The Worker is same-origin (`readerWorkerUrl`, `type: 'module'`), never a `blob:` URL: the app's CSP is
 * `worker-src 'self'` with no `blob:` (the pattern e2e/import-rtf-worker.spec.ts proves).
 */

import { t } from '@lingui/core/macro';

import { WorkerRpc } from '../workers/worker-rpc.js';
import type { ReaderOpen, ReaderRead, ReaderReply, ReaderResult } from './reader-protocol.js';
import { readerWorkerUrl } from './reader-worker-url.js';

export type ReaderHostErrorCode = 'timeout' | 'cancelled' | 'worker-error';

/** Why the host could not answer: a hung reader, the writer's Cancel, or a Worker that failed to start or run. */
export class ReaderHostError extends Error {
  override readonly name = 'ReaderHostError';
  constructor(
    readonly code: ReaderHostErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** A backstop beyond the readers' own deadlines (RTF reads under a 60 s limit of its own); a read past this is terminated. */
const DEFAULT_TIMEOUT_MS = 120_000;

const cancelled = (): ReaderHostError => new ReaderHostError('cancelled', t`The import was cancelled.`);

export class ReaderHost {
  private readonly rpc: WorkerRpc<ReaderOpen | ReaderRead, unknown>;
  /** The last `open`, kept so a Worker started after a failure can be given the same input again. The bytes were cloned, so they are still here. */
  private input: ReaderOpen | null = null;
  /** Whether the live Worker holds that input. False until an `open` lands, and false again whenever the Worker goes. */
  private held = false;
  /** One re-open shared by reads that arrive together, so a retry does not send the file twice. */
  private reopening: Promise<void> | null = null;

  /** `timeoutMs` is the hard per-request backstop; tests pass a short one. */
  constructor(timeoutMs: number = DEFAULT_TIMEOUT_MS) {
    this.rpc = new WorkerRpc({
      start: () => new Worker(readerWorkerUrl, { type: 'module' }),
      broken: (event) => new ReaderHostError('worker-error', event?.message || t`The import reader failed to start.`),
      cancelled,
      timeout: { ms: timeoutMs, error: () => new ReaderHostError('timeout', t`Reading the file took too long.`) },
      // A Worker terminated for any reason (a timeout, a cancel, a failure, a disposal) holds no input.
      terminated: () => {
        this.held = false;
      },
    });
  }

  /** Posts one request and answers with the Worker's result; a refusal reply is the reader's own message. */
  private send(req: ReaderOpen | ReaderRead, signal?: AbortSignal): Promise<ReaderResult> {
    return this.rpc.call((id) => ({ ...req, id }), [], signal).then((reply) => {
      const { ok, result, error } = reply as ReaderReply;
      if (ok && result !== undefined) return result;
      throw new ReaderHostError('worker-error', error ?? t`The import reader failed.`);
    });
  }

  /** Hands the input to the Worker once (cloned, so the source keeps its copy for a remount); the Worker caches it for every read. */
  open(req: ReaderOpen, signal?: AbortSignal): Promise<void> {
    this.input = req;
    this.held = false;
    return this.send(req, signal).then(() => {
      this.held = true;
    });
  }

  /**
   * Re-reads the Worker's cached input with these options. When the Worker was terminated since the input was handed over (a timeout,
   * a cancel, a Worker failure or a disposal), the cached `open` goes first, so the read reaches a Worker that holds the file (#597 F4).
   */
  async read(req: ReaderRead, signal?: AbortSignal): Promise<ReaderResult> {
    const input = this.input;
    if (input !== null && !this.held) {
      this.reopening ??= this.open(input, signal).finally(() => {
        this.reopening = null;
      });
      await this.reopening;
    }
    return this.send(req, signal);
  }

  /**
   * Terminates the Worker and rejects anything waiting. The preview calls this when it closes (and React's StrictMode calls it on a
   * dev remount); a later request starts a fresh Worker, so a remounted preview reads again rather than staying cancelled.
   */
  dispose(): void {
    this.rpc.failAll(cancelled());
  }
}
