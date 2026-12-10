/**
 * In-memory IndexedDB — the headless binding for the runtime store ([project-format.md §4 and §8](docs/architecture/project-format.md)).
 *
 * A *binding*, as `MemoryArtifactFs` is the artifact filesystem's: the browser's `indexedDB` and this class both satisfy `IDBFactory`,
 * and the store is written against that interface alone, so a store that misuses the API fails typecheck here. It models the two
 * rules a permissive fake would let the store break:
 *
 *  1. **A transaction is atomic and isolated.** Writes land in a per-transaction overlay and reach the shared store only on commit;
 *     an abort discards all of them (`abortAfterWrites` makes one observable part-way through).
 *  2. **A transaction is only usable while it is active.** After an `await` or a `setTimeout` a request throws
 *     `TransactionInactiveError`, which is why the store chains requests in callbacks.
 *
 * On top of those: read-your-write inside a transaction, and readwrite transactions over the same stores running in creation order,
 * so two tabs editing one document serialize instead of interleave. The parts live in `memory-idb-*.ts`.
 */

import { compareKeys, type FactoryData } from './memory-idb-keys.js';
import { DeleteRequest, OpenRequest } from './memory-idb-open.js';
import type { FakeDatabase, FakeTransaction } from './memory-idb-connection.js';

interface WriteFault {
  afterWrites: number;
}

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
    for (const resume of this.waiting) resume();
  }

  waitForConnections(name: string, newVersion: number, blocked: () => void, ready: () => void): void {
    const connections = [...this.connections].filter((db) => db.name === name);
    for (const db of connections) db.notifyVersionChange(newVersion);
    const hasConnections = (): boolean => [...this.connections].some((db) => db.name === name) || this.running.some((tx) => tx.db.name === name);
    if (!hasConnections()) {
      queueMicrotask(ready);
      return;
    }
    const resume = (): void => {
      if (hasConnections()) return;
      this.waiting.delete(resume);
      queueMicrotask(ready);
    };
    this.waiting.add(resume);
    blocked();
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
    queueMicrotask(() => {
      for (const resume of this.waiting) resume();
    });
  }

  /**
   * A readwrite transaction waits for every *earlier* readwrite transaction that touches one of its stores; waiting on later ones
   * too would deadlock two concurrent writers. Readonly transactions are never blocked: they read the shared store, never another
   * transaction's uncommitted overlay.
   */
  isBlocked(tx: FakeTransaction): boolean {
    if (tx.mode !== 'readwrite') return false;
    const at = this.running.indexOf(tx);
    if (at < 0) return false;
    const mine = new Set(tx.storeNames);
    return this.running.slice(0, at).some((other) => {
      if (other.finished || other.isVersionChange) return false;
      if (other.mode !== 'readwrite') return false;
      const theirs = new Set(other.storeNames);
      return [...mine].some((name) => theirs.has(name));
    });
  }

  /** The pending write fault, not consumed: a transaction that does not reach the failing write leaves it armed for the next. */
  peekWriteFault(): WriteFault | null {
    return this.fault;
  }

  clearWriteFault(): void {
    this.fault = null;
  }

  /**
   * Test seam: the next readwrite transaction aborts once it has staged `afterWrites` writes. A multi-part mutation failed part-way
   * leaves nothing behind only if it was one transaction — §4's "atomic by construction".
   */
  abortAfterWrites(afterWrites: number): void {
    this.fault = { afterWrites };
  }

  /** Every value in a store, read past the store's own read path so a read-path bug cannot hide a write. */
  rawRecords(dbName: string, storeName: string): unknown[] {
    const store = this.data.get(dbName)?.stores.get(storeName);
    if (!store) return [];
    return store.sorted().map((r) => structuredClone(r.value));
  }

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
