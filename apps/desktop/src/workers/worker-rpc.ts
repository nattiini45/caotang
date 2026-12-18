/**
 * One lazily started module Worker and the calls waiting on it. Each call posts its message under a fresh id and settles with the
 * reply that carries that id; the Worker starts on the first call, and again after a failure terminated the last one. The source
 * PDF host, the harness worker and the unlock's key derivation share it, each with its own errors and its own cancel policy.
 */

import { isRecord } from '@caotang/ids';

export interface WorkerRpcOptions {
  /** Starts the Worker. */
  readonly start: () => Worker;
  /** What every waiting call fails with when the Worker reports an error or, under `strict`, sends a message it should not. */
  readonly broken: (event?: ErrorEvent) => Error;
  /**
   * A message no call could be waiting for, or one that cannot be read, breaks the Worker. Without it such a message is ignored:
   * the PDF Worker's own pdf.js traffic arrives on the same channel.
   */
  readonly strict?: boolean;
  /** What a call fails with when its signal aborts. */
  readonly cancelled: () => Error;
  /** What a call fails with when the Worker cannot start or the message cannot be posted. Default: the thrown value itself. */
  readonly unsendable?: (error: unknown) => unknown;
  /** A per-call backstop, and what a call past it fails with. */
  readonly timeout?: { readonly ms: number; readonly error: () => Error };
  /**
   * What a cancel or a timeout does to the others: `'fail-all'` (the default) fails every waiting call with the same error and
   * terminates the Worker, so a hung or cancelled job keeps nothing alive; `'drop'` fails that call alone and terminates the Worker
   * once nothing is waiting.
   */
  readonly abandon?: 'fail-all' | 'drop';
  /** Checks a reply before it settles its call; a refused reply breaks the Worker. A pending check is dropped if the call or the Worker went meanwhile. */
  readonly accept?: (reply: Record<string, unknown>) => boolean | Promise<boolean>;
  /** Called when the Worker goes, so a host can forget what the Worker held (its cached input, its index). */
  readonly terminated?: () => void;
}

interface Waiting {
  readonly resolve: (reply: unknown) => void;
  readonly reject: (error: unknown) => void;
  readonly cleanup: () => void;
}

export class WorkerRpc<Request, Reply> {
  private worker: Worker | undefined;
  private lastId = 0;
  private readonly waiting = new Map<number, Waiting>();

  constructor(private readonly options: WorkerRpcOptions) {}

  /** Posts the message `build` makes for a fresh id and resolves with the reply that carries that id. */
  call(build: (id: number) => Request, transfer: Transferable[] = [], signal?: AbortSignal): Promise<Reply> {
    if (signal?.aborted === true) {
      const error = this.options.cancelled();
      if (this.options.abandon !== 'drop') this.failAll(error);
      return Promise.reject(error);
    }
    let worker: Worker;
    try {
      worker = this.open();
    } catch (error) {
      return Promise.reject(this.unsendable(error));
    }
    const id = ++this.lastId;
    return new Promise<Reply>((resolve, reject) => {
      const timeout = this.options.timeout;
      const timer = timeout === undefined ? undefined : setTimeout(() => this.abandon(id, timeout.error()), timeout.ms);
      const onAbort = (): void => this.abandon(id, this.options.cancelled());
      const cleanup = (): void => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      this.waiting.set(id, { resolve: resolve as (reply: unknown) => void, reject, cleanup });
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        worker.postMessage(build(id), transfer);
      } catch (error) {
        this.settle(id, { error: this.unsendable(error) });
      }
    });
  }

  /** Fails every waiting call with `error` and terminates the Worker; the next call starts a fresh one. */
  failAll(error: Error): void {
    this.terminate();
    const waiting = [...this.waiting.values()];
    this.waiting.clear();
    for (const call of waiting) {
      call.cleanup();
      call.reject(error);
    }
  }

  private open(): Worker {
    if (this.worker !== undefined) return this.worker;
    const worker = this.options.start();
    worker.onmessage = ({ data }: MessageEvent<unknown>) => this.receive(worker, data);
    worker.onerror = (event: ErrorEvent) => this.failAll(this.options.broken(event));
    if (this.options.strict === true) worker.onmessageerror = () => this.failAll(this.options.broken());
    this.worker = worker;
    return worker;
  }

  private terminate(): void {
    const worker = this.worker;
    if (worker === undefined) return;
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    worker.terminate();
    this.worker = undefined;
    this.options.terminated?.();
  }

  private receive(worker: Worker, data: unknown): void {
    const id = isRecord(data) ? data['id'] : undefined;
    if (!isRecord(data) || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || id > this.lastId) {
      if (this.options.strict === true) this.failAll(this.options.broken());
      return;
    }
    const call = this.waiting.get(id);
    if (call === undefined) return;
    const verdict = this.options.accept?.(data) ?? true;
    const decide = (accepted: boolean): void => {
      if (accepted) this.settle(id, { reply: data });
      else this.failAll(this.options.broken());
    };
    if (typeof verdict === 'boolean') {
      decide(verdict);
      return;
    }
    const current = (): boolean => this.worker === worker && this.waiting.get(id) === call;
    verdict.then(
      (accepted) => {
        if (current()) decide(accepted);
      },
      () => {
        if (this.worker === worker) this.failAll(this.options.broken());
      },
    );
  }

  private settle(id: number, outcome: { readonly reply: unknown } | { readonly error: unknown }): void {
    const call = this.waiting.get(id);
    if (call === undefined) return;
    this.waiting.delete(id);
    call.cleanup();
    if ('reply' in outcome) call.resolve(outcome.reply);
    else call.reject(outcome.error);
  }

  private abandon(id: number, error: Error): void {
    if (!this.waiting.has(id)) return;
    if (this.options.abandon !== 'drop') {
      this.failAll(error);
      return;
    }
    this.settle(id, { error });
    if (this.waiting.size === 0) this.terminate();
  }

  private unsendable(error: unknown): unknown {
    return this.options.unsendable === undefined ? error : this.options.unsendable(error);
  }
}
