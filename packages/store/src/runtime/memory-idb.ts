/**
 * In-memory IndexedDB — the headless binding for the runtime store.
 *
 * [project-format.md §4](docs/architecture/project-format.md) puts the working
 * store in IndexedDB, and §8 makes it the runtime truth: "all commands
 * read/write the runtime store". The store code is therefore browser code, and
 * the honest way to test browser code is to run it against a real
 * implementation of the browser API — not against a bag of arrays that agrees
 * with whatever the store happens to do.
 *
 * So this is a *binding*, in the same sense `MemoryArtifactFs` is the artifact
 * filesystem's binding: the browser's `indexedDB` and this class both satisfy
 * `IDBFactory`, and the store is written against that interface alone. Being
 * typed `implements IDBFactory` is the point — a store that misuses the API
 * fails typecheck here rather than quietly agreeing with a permissive fake.
 *
 * **What it models, and why each part matters.** IndexedDB's guarantees are all
 * consequences of two rules, and a fake that omits either one lets the store
 * pass tests a browser would fail:
 *
 *  1. **A transaction is atomic and isolated.** Writes land in a per-transaction
 *     overlay and reach the shared store only when the transaction commits; an
 *     abort anywhere in it discards *everything* it wrote and no other
 *     connection ever saw any of it. This is the whole of §4's "atomic by
 *     construction", so `abortAfterWrites` exists to make an abort observable
 *     part-way through a transaction.
 *  2. **A transaction is only usable while it is active.** Between tasks —
 *     after an `await`, after any `setTimeout` — it is closed to new requests
 *     and using one throws `TransactionInactiveError`. That is why real IDB code
 *     chains requests in callbacks instead of awaiting them, and this fake
 *     throws rather than pretending otherwise.
 *
 * On top of those: read-your-write inside a transaction, and readwrite
 * transactions touching the same stores running in creation order, which is
 * what makes two tabs editing one document serialize instead of interleave.
 */

import { compareKeys, type FactoryData } from './memory-idb-keys.js';
import { DeleteRequest, OpenRequest } from './memory-idb-open.js';
import type { FakeDatabase, FakeTransaction } from './memory-idb-connection.js';

// ---------------------------------------------------------------------------
// The factory
// ---------------------------------------------------------------------------
interface WriteFault {
  afterWrites: number;
}

/**
 * An `IDBFactory` over plain objects.
 *
 * The browser's own `indexedDB` satisfies the same interface, which is the
 * entire point: the store is written against IndexedDB, not against this.
 */
export class MemoryIndexedDb implements IDBFactory {
  private readonly data = new Map<string, FactoryData>();
  private readonly opening = new Map<string, (() => void)[]>();
  private readonly connections = new Set<FakeDatabase>();
  private readonly waiting = new Set<() => void>();
  private readonly running: FakeTransaction[] = [];
  private fault: WriteFault | null = null;
  private readonly handlers: unknown[] = [];

  static cmp = compareKeys;

  cmp = compareKeys;

  queueOpen(name: string, run: () => void): void {
    const queued = this.opening.get(name);
    if (queued !== undefined) {
      queued.push(run);
      return;
    }
    this.opening.set(name, [run]);
    queueMicrotask(run);
  }

  finishOpen(name: string): void {
    const queued = this.opening.get(name);
    queued?.shift();
    const next = queued?.[0];
    if (next === undefined) this.opening.delete(name);
    else queueMicrotask(next);
  }

  registerConnection(db: FakeDatabase): void {
    this.connections.add(db);
  }

  closeConnection(db: FakeDatabase): void {
    this.connections.delete(db);
    this.resumeWaiting();
  }

  private resumeWaiting(): void {
    for (const resume of this.waiting) resume();
  }

  /**
   * An upgrade waits for every connection to close and for their transactions to finish. As Chromium and Firefox do, it
   * reports `blocked` only for a connection still open after its `versionchange`, or one already closing before it: a
   * connection that closes in that handler is waited for in silence, however long its transactions run.
   */
  waitForConnections(name: string, newVersion: number, blocked: () => void, ready: () => void): void {
    const open = (): FakeDatabase[] => [...this.connections].filter((db) => db.name === name);
    const busy = (): boolean => open().length > 0 || this.running.some((tx) => tx.db.name === name);
    const connections = open();
    const closing = this.running.some((tx) => tx.db.name === name && !connections.includes(tx.db));
    for (const db of connections) db.notifyVersionChange(newVersion);
    if (!busy()) {
      queueMicrotask(ready);
      return;
    }
    const resume = (): void => {
      if (busy()) return;
      this.waiting.delete(resume);
      queueMicrotask(ready);
    };
    this.waiting.add(resume);
    if (closing || open().length > 0) blocked();
  }

  dataFor(name: string): FactoryData | undefined {
    return this.data.get(name);
  }

  createData(name: string, version: number): FactoryData {
    const data: FactoryData = { version, stores: new Map() };
    this.data.set(name, data);
    return data;
  }

  dropData(name: string): void {
    this.data.delete(name);
  }

  register(tx: FakeTransaction): void {
    this.running.push(tx);
  }

  unregister(tx: FakeTransaction): void {
    const at = this.running.indexOf(tx);
    if (at >= 0) this.running.splice(at, 1);
    queueMicrotask(() => this.resumeWaiting());
  }

  /**
   * A readwrite transaction waits for every *earlier* readwrite transaction that
   * touches one of its stores. This is what makes a second tab's write and this
   * tab's write serialize instead of interleave.
   *
   * "Earlier" is load-bearing. Blocking on *later* transactions too would make
   * two concurrent writers wait on each other and deadlock — which is exactly
   * what the two-tab test did before this said "earlier".
   *
   * Readonly transactions are never blocked: they may run alongside a readwrite
   * one and see the state from before it, which falls out of the overlay model
   * for free — a readonly transaction reads the shared store, never somebody
   * else's uncommitted overlay.
   */
  isBlocked(tx: FakeTransaction): boolean {
    if (tx.mode !== 'readwrite') return false;
    const at = this.running.indexOf(tx);
    if (at < 0) return false;
    const mine = new Set(tx.storeNames);
    return this.running.slice(0, at).some((other) =>
      !other.finished && !other.isVersionChange && other.mode === 'readwrite' && other.storeNames.some((name) => mine.has(name)));
  }

  /**
   * The pending write fault, *without* consuming it.
   *
   * Peeking rather than taking is what makes the injection behave like a real
   * storage failure: a transaction that does not reach the failing write must
   * leave the fault armed for the next one. A take-on-read would silently
   * disarm the fault on a transaction that had not failed, and the test would
   * pass for the wrong reason.
   */
  peekWriteFault(): WriteFault | null {
    return this.fault;
  }

  clearWriteFault(): void {
    this.fault = null;
  }

  /**
   * Test seam: the next readwrite transaction aborts once it has staged
   * `afterWrites` writes.
   *
   * This is how a test proves §4's "every mutation is one IndexedDB transaction
   * (atomic by construction)". Stage a multi-part mutation, fail it part-way,
   * and assert that *none* of it survived: with one transaction per mutation
   * there is nothing left behind, and with two the first half is already
   * committed.
   */
  abortAfterWrites(afterWrites: number): void {
    this.fault = { afterWrites };
  }

  /**
   * Every value in a store, for asserting on storage rather than through the
   * store's own read path — a read-path bug must not be able to hide a write
   * that did or did not land.
   */
  rawRecords(dbName: string, storeName: string): unknown[] {
    const store = this.data.get(dbName)?.stores.get(storeName);
    if (!store) return [];
    return store.sorted().map((r) => structuredClone(r.value));
  }

  /** Records an exception that escaped a success callback (see `StoreRequest.deliver`). */
  recordHandlerError(error: unknown): void {
    this.handlers.push(error);
  }

  /**
   * Every exception that escaped a request callback, in the order it was thrown. A browser reports one as an uncaught exception and
   * aborts the transaction, as this binding does; it also keeps the exception here, so a test can assert that the store's callbacks
   * let none escape. A request that fails with an error its own `onerror` handles is not one of these.
   */
  handlerErrors(): readonly unknown[] {
    return [...this.handlers];
  }

  open(name: string, version?: number): IDBOpenDBRequest {
    return new OpenRequest(this, name, version);
  }

  deleteDatabase(name: string): IDBOpenDBRequest {
    return new DeleteRequest(this, name);
  }

  databases(): Promise<IDBDatabaseInfo[]> {
    return Promise.resolve(
      [...this.data.entries()].map(([name, data]) => ({ name, version: data.version })),
    );
  }
}
