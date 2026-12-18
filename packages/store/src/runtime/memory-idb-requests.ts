/**
 * `MemoryIndexedDb`'s requests — [project-format.md §4](docs/architecture/project-format.md).
 *
 * The request classes and their event delivery against an object store or index, including the active-window check that makes
 * a request issued after an `await` throw `TransactionInactiveError` as a browser's transaction does.
 */


import { domError } from './memory-idb-keys.js';
import type { FakeTransaction } from './memory-idb-connection.js';

/**
 * What every request kind shares. The event-handler properties are declared on the concrete classes with DOM's own indexed
 * types (`IDBRequest<T>['onsuccess']`), so they cannot drift from the interface they implement.
 */
// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------
export abstract class FakeRequestBase extends EventTarget {
  error: DOMException | null = null;
  readonly readyState: IDBRequestReadyState = 'pending';

  protected setDone(): void {
    Object.defineProperty(this, 'readyState', { value: 'done', configurable: true });
  }

  protected fire(type: 'success' | 'error'): Event {
    const event = new Event(type);
    this.dispatchEvent(event);
    return event;
  }
}

export class StoreRequest<T> extends FakeRequestBase implements IDBRequest<T> {
  result!: T;
  onsuccess: IDBRequest<T>['onsuccess'] = null;
  onerror: IDBRequest<T>['onerror'] = null;
  aborted = false;

  constructor(
    private readonly tx: FakeTransaction,
    readonly source: IDBObjectStore | IDBIndex,
    private readonly run: () => T,
  ) {
    super();
    this.tx.enqueue(this);
  }

  get transaction(): IDBTransaction {
    return this.tx;
  }

  deliver(): void {
    if (this.tx.finished) {
      this.failAborted();
      return;
    }
    this.tx.runActive(() => {
      // Two kinds of throw are told apart. An error out of `run` is the request's own failure, as the spec has it. An error out of the
      // success callback is a bug in that callback: a browser reports it as an uncaught exception, and this binding records it, so a
      // test can see it (`MemoryIndexedDb.handlerErrors`). Both abort the transaction, as they do in a browser.
      let ran = false;
      try {
        this.result = this.run();
        ran = true;
        this.setDone();
        this.onsuccess?.call(this, this.fire('success'));
      } catch (error) {
        if (ran) this.tx.recordHandlerError(error);
        // An unhandled request error aborts its transaction, as in the spec.
        this.setDone();
        this.error = error as DOMException;
        if (this.onerror?.call(this, this.fire('error')) !== true) {
          this.tx.abortWith(error as Error);
        }
      }
    });
  }

  /**
   * The failure of a request whose transaction ended before it ran: IndexedDB's AbortError, fired as an error event on the request. The
   * browser fires these before the transaction's own abort event, and `FakeTransaction.abortWith` queues them in that order.
   */
  failAborted(): void {
    this.aborted = true;
    this.setDone();
    this.error = domError('AbortError', 'the transaction was aborted') as DOMException;
    this.onerror?.call(this, this.fire('error'));
  }
}
