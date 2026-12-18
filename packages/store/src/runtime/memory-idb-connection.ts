/** `MemoryIndexedDb`'s connections and transactions: the overlay, the active window and the commit. */

import {
  BackingStore, compareKeys, domError, keyFromId, keyId, makeStringList, readPath, versionChangeEvent,
  type FactoryData, type StoredRecord,
} from './memory-idb-keys.js';
import { FakeObjectStore } from './memory-idb-objects.js';
import type { MemoryIndexedDb } from './memory-idb.js';

/** `null` in the overlay means "deleted in this transaction, not yet committed". */
type Overlay = Map<string, StoredRecord | null>;

/** What the transaction needs from a queued request, structural so the queue holds a `StoreRequest` of any result type. */
interface PendingRequest {
  aborted: boolean;
  deliver(): void;
  failAborted(): void;
}

export class FakeTransaction extends EventTarget implements IDBTransaction {
  readonly objectStoreNames: DOMStringList;
  readonly db: FakeDatabase;
  readonly storeNames: string[];
  error: DOMException | null = null;
  onabort: ((this: IDBTransaction, ev: Event) => unknown) | null = null;
  oncomplete: ((this: IDBTransaction, ev: Event) => unknown) | null = null;
  onerror: ((this: IDBTransaction, ev: Event) => unknown) | null = null;

  finished = false;
  isVersionChange = false;
  private active = false;
  private pending = 0;
  private queue: PendingRequest[] = [];
  private overlay = new Map<string, Overlay>();
  private stagedWrites = 0;
  private committed = false;

  constructor(
    db: FakeDatabase,
    storeNames: string[],
    readonly mode: IDBTransactionMode,
    private readonly factory: MemoryIndexedDb,
  ) {
    super();
    this.db = db;
    this.storeNames = [...storeNames];
    this.objectStoreNames = makeStringList(this.storeNames);
    this.isVersionChange = mode === 'versionchange';
    this.active = true;
    if (this.isVersionChange) db.attachUpgradeTransaction(this);
    else factory.register(this);
    setTimeout(() => {
      this.active = false;
      this.drain();
    }, 0);
  }

  get durability(): IDBTransactionDurability {
    return 'default';
  }

  objectStore(name: string): FakeObjectStore {
    this.assertActive('objectStore');
    // A transaction is scoped to the stores it was opened with, so a mutation that reaches outside its own store list fails here.
    if (!this.isVersionChange && !this.storeNames.includes(name)) {
      throw domError(
        'NotFoundError',
        `no object store "${name}" in this transaction (opened with [${this.storeNames.join(', ')}])`,
      );
    }
    return new FakeObjectStore(this, this.db.backing(name));
  }

  abort(): void {
    this.assertUnfinished();
    this.abortWith(null);
  }

  commit(): void {
    this.assertUnfinished();
    this.active = false;
    this.drain();
  }

  private assertUnfinished(): void {
    if (this.finished) throw domError('InvalidStateError', 'the transaction has already finished');
  }

  /** Deliver a callback inside the active window, as a request event is. */
  runActive(fn: () => void): void {
    const wasActive = this.active;
    this.active = true;
    try {
      fn();
    } finally {
      this.active = wasActive;
    }
  }

  recordHandlerError(error: unknown): void {
    this.factory.recordHandlerError(error);
  }

  assertActive(what: string): void {
    if (this.finished) {
      throw domError('InvalidStateError', `cannot ${what} on a finished transaction`);
    }
    if (!this.active) {
      throw domError(
        'TransactionInactiveError',
        `cannot ${what}: the transaction is inactive. IndexedDB transactions are only ` +
          'usable while a request callback is running, not after an await.',
      );
    }
  }

  enqueue(request: PendingRequest): void {
    this.pending += 1;
    this.queue.push(request);
    setTimeout(() => this.deliver(), 0);
  }

  private deliver(): void {
    if (this.finished) return;
    // A readwrite transaction must not even read while an earlier overlapping one is in flight: it would see a row the other is
    // about to change, the lost update two tabs editing one document would otherwise make.
    if (this.factory.isBlocked(this)) {
      setTimeout(() => this.deliver(), 0);
      return;
    }
    const request = this.queue.shift();
    if (!request) return;
    this.runActive(() => request.deliver());
    this.pending -= 1;
    this.drain();
  }

  /** Commits once the transaction is inactive with nothing outstanding: a request callback may enqueue another request. */
  private drain(): void {
    if (this.finished || this.active || this.pending > 0) return;
    if (this.factory.isBlocked(this)) {
      setTimeout(() => this.drain(), 0);
      return;
    }
    if (this.mode === 'readonly') {
      this.finishCommitted();
      return;
    }
    const fault = this.factory.peekWriteFault();
    if (fault !== null && this.stagedWrites > fault.afterWrites) {
      this.factory.clearWriteFault();
      this.abortWith(
        domError(
          'QuotaExceededError',
          `fault injection: the write after ${fault.afterWrites} failed, aborting the transaction`,
        ),
      );
      return;
    }
    for (const [storeName, overlay] of this.overlay) {
      const store = this.db.backing(storeName);
      for (const [key, record] of overlay) {
        if (record === null) store.delete(keyFromId(key));
        else store.put(record.key, record.value);
      }
    }
    this.finishCommitted();
  }

  private overlayFor(store: BackingStore): Overlay {
    let overlay = this.overlay.get(store.name);
    if (!overlay) {
      overlay = new Map();
      this.overlay.set(store.name, overlay);
    }
    return overlay;
  }

  stagePut(store: BackingStore, key: IDBValidKey, value: unknown): void {
    this.stagedWrites += 1;
    this.overlayFor(store).set(keyId(key), { key, value: structuredClone(value) });
  }

  stageDelete(store: BackingStore, key: IDBValidKey): void {
    this.stagedWrites += 1;
    this.overlayFor(store).set(keyId(key), null);
  }

  /** Read-your-write: the overlay wins over the shared store, for this tx only. */
  readOne(store: BackingStore, key: IDBValidKey): unknown {
    const staged = this.overlay.get(store.name)?.get(keyId(key));
    if (staged === null) return undefined;
    if (staged) return structuredClone(staged.value);
    const record = store.get(key);
    return record ? structuredClone(record.value) : undefined;
  }

  readAllRecords(store: BackingStore): StoredRecord[] {
    const overlay = this.overlay.get(store.name);
    const merged = new Map<string, StoredRecord>();
    for (const record of store.sorted()) merged.set(keyId(record.key), record);
    for (const [key, record] of overlay ?? []) {
      if (record === null) merged.delete(key);
      else merged.set(key, record);
    }
    return [...merged.values()].sort((a, b) => compareKeys(a.key, b.key));
  }

  readAll(store: BackingStore): unknown[] {
    return this.readAllRecords(store).map((record) => structuredClone(record.value));
  }

  keyForValue(store: BackingStore, value: unknown): IDBValidKey {
    const segments = store.keySegments;
    const parts = segments.map((p) => readPath(value, [p]));
    if (parts.some((p) => p === undefined)) {
      throw domError('DataError', `value is missing the key path "${segments.join('.')}"`);
    }
    return (segments.length === 1 ? parts[0] : parts) as IDBValidKey;
  }

  abortWith(error: Error | null): void {
    if (this.finished) return;
    this.finish();
    if (error) this.error = error as DOMException;
    // Dropping the overlay is the whole abort: nothing this transaction wrote ever reached the shared store.
    this.overlay = new Map();
    for (const request of this.queue.splice(0)) {
      request.aborted = true;
      // Each request the abort cut short fails with AbortError before the abort event below, as in a browser.
      queueMicrotask(() => request.failAborted());
    }
    this.fireLater('abort');
  }

  private finishCommitted(): void {
    if (this.committed) return;
    this.committed = true;
    this.finish();
    this.fireLater('complete');
  }

  private finish(): void {
    this.finished = true;
    this.db.detachUpgradeTransaction(this);
    this.factory.unregister(this);
  }

  /** Fires `type` on a microtask, to listeners and then to the matching `on…` handler as it stands then. */
  private fireLater(type: 'abort' | 'complete'): void {
    queueMicrotask(() => {
      const event = new Event(type);
      this.dispatchEvent(event);
      (type === 'abort' ? this.onabort : this.oncomplete)?.call(this as IDBTransaction, event);
    });
  }
}

export class FakeDatabase extends EventTarget implements IDBDatabase {
  onabort: IDBDatabase['onabort'] = null;
  onclose: IDBDatabase['onclose'] = null;
  onerror: IDBDatabase['onerror'] = null;
  onversionchange: IDBDatabase['onversionchange'] = null;
  private closed = false;
  private upgrading: FakeTransaction | null = null;

  constructor(
    readonly factory: MemoryIndexedDb,
    readonly name: string,
    private readonly data: FactoryData,
  ) {
    super();
    this.factory.registerConnection(this);
  }

  get version(): number {
    return this.data.version;
  }

  attachUpgradeTransaction(tx: FakeTransaction): void {
    this.upgrading = tx;
  }

  detachUpgradeTransaction(tx: FakeTransaction): void {
    if (this.upgrading === tx) this.upgrading = null;
  }

  backing(storeName: string): BackingStore {
    const store = this.data.stores.get(storeName);
    if (!store) throw domError('NotFoundError', `no object store named "${storeName}"`);
    return store;
  }

  get objectStoreNames(): DOMStringList {
    return makeStringList([...this.data.stores.keys()]);
  }

  createObjectStore(
    name: string,
    options?: { keyPath?: string | string[] | null; autoIncrement?: boolean },
  ): FakeObjectStore {
    if (this.closed) throw domError('InvalidStateError', 'the connection is closed');
    if (!this.upgrading) {
      throw domError('InvalidStateError', 'createObjectStore requires a versionchange transaction');
    }
    if (this.data.stores.has(name)) {
      throw domError('ConstraintError', `object store "${name}" already exists`);
    }
    const keyPath = options?.keyPath;
    if (keyPath === undefined || keyPath === null) {
      throw domError('NotSupportedError', 'this binding requires an explicit keyPath');
    }
    const store = new BackingStore(name, keyPath, options?.autoIncrement ?? false);
    this.data.stores.set(name, store);
    return new FakeObjectStore(this.upgrading, store);
  }

  deleteObjectStore(name: string): void {
    this.data.stores.delete(name);
  }

  /** A versionchange transaction is only ever started by `OpenRequest`, which attaches it itself. */
  transaction(
    storeNames: string | Iterable<string>,
    mode: IDBTransactionMode = 'readonly',
    _options?: IDBTransactionOptions,
  ): FakeTransaction {
    if (this.closed) throw domError('InvalidStateError', 'the connection is closed');
    const names = typeof storeNames === 'string' ? [storeNames] : [...storeNames];
    for (const storeName of names) this.backing(storeName);
    return new FakeTransaction(this, names, mode, this.factory);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.factory.closeConnection(this);
  }

  notifyVersionChange(newVersion: number): void {
    const event = versionChangeEvent('versionchange', this.version, newVersion);
    this.dispatchEvent(event);
    try {
      this.onversionchange?.call(this, event);
    } catch (error) {
      this.factory.recordHandlerError(error);
    }
  }
}
