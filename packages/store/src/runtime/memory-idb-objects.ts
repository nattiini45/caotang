/**
 * `MemoryIndexedDb`'s object stores and indexes — [project-format.md §4](docs/architecture/project-format.md).
 *
 * Each read or write is a request queued on the transaction that opened the store (`memory-idb-requests.ts`); the store
 * validates its key range and index names the way a browser would, so the runtime store's enumeration and refusal paths are
 * exercised against the same shape.
 */


import { domError, isKeyRange, makeStringList, readPath, unsupported, type BackingStore, type StoredRecord } from './memory-idb-keys.js';
import { StoreRequest } from './memory-idb-requests.js';
import type { FakeTransaction } from './memory-idb-connection.js';

// ---------------------------------------------------------------------------
// Object stores and indexes
// ---------------------------------------------------------------------------
export class FakeObjectStore implements IDBObjectStore {
  readonly name: string;
  readonly keyPath: string | string[];
  readonly autoIncrement: boolean;

  constructor(
    readonly transaction: FakeTransaction,
    private readonly store: BackingStore,
  ) {
    this.name = store.name;
    this.keyPath = store.keyPath;
    this.autoIncrement = store.autoIncrement;
  }

  get indexNames(): DOMStringList {
    return makeStringList([...this.store.indexes.keys()]);
  }

  private request<T>(what: string, run: () => T): IDBRequest<T> {
    this.transaction.assertActive(what);
    return new StoreRequest(this.transaction, this, run);
  }

  createIndex(name: string, keyPath: string | string[], _options?: IDBIndexParameters): IDBIndex {
    if (!this.transaction.isVersionChange) {
      throw domError('InvalidStateError', 'createIndex requires a versionchange transaction');
    }
    this.store.createIndex(name, keyPath);
    return new FakeIndex(this, this.store, name);
  }

  deleteIndex(name: string): void {
    this.store.indexes.delete(name);
  }

  index(name: string): IDBIndex {
    if (!this.store.indexes.has(name)) {
      throw domError('NotFoundError', `no index named "${name}" on "${this.name}"`);
    }
    return new FakeIndex(this, this.store, name);
  }

  get(key: IDBValidKey): IDBRequest<unknown> {
    return this.request('get', () => this.transaction.readOne(this.store, key));
  }

  getAll(_query?: IDBValidKey | IDBKeyRange | null): IDBRequest<unknown[]> {
    return this.request('getAll', () => this.transaction.readAll(this.store));
  }

  count(): IDBRequest<number> {
    return this.request('count', () => this.transaction.readAll(this.store).length);
  }

  put(value: unknown, key?: IDBValidKey): IDBRequest<IDBValidKey> {
    return this.request('put', () => this.stage(value, key, false));
  }

  add(value: unknown, key?: IDBValidKey): IDBRequest<IDBValidKey> {
    return this.request('add', () => this.stage(value, key, true));
  }

  /** Stages `value` under its key; `add` refuses a key this transaction can already read. */
  private stage(value: unknown, key: IDBValidKey | undefined, refuseTaken: boolean): IDBValidKey {
    const resolved = key ?? this.transaction.keyForValue(this.store, value);
    if (refuseTaken && this.transaction.readOne(this.store, resolved) !== undefined) {
      throw domError('ConstraintError', `key already exists in "${this.name}"`);
    }
    this.transaction.stagePut(this.store, resolved, value);
    return resolved;
  }

  delete(key: IDBValidKey): IDBRequest<undefined> {
    return this.request('delete', () => {
      this.transaction.stageDelete(this.store, key);
      return undefined;
    });
  }

  clear(): IDBRequest<undefined> {
    return this.request('clear', () => {
      for (const record of this.transaction.readAllRecords(this.store)) {
        this.transaction.stageDelete(this.store, record.key);
      }
      return undefined;
    });
  }

  getKey = unsupported('getKey');
  getAllKeys = unsupported('getAllKeys');
  openCursor = unsupported('openCursor');
  openKeyCursor = unsupported('openKeyCursor');
}

class FakeIndex implements IDBIndex {
  readonly keyPath: string;
  readonly unique = false;
  readonly multiEntry = false;

  constructor(
    readonly objectStore: FakeObjectStore,
    private readonly store: BackingStore,
    readonly name: string,
  ) {
    this.keyPath = (this.store.indexes.get(name) ?? []).join('.');
  }

  /**
   * The records whose indexed value equals `query` (every record without one), in key order. A key range is refused by
   * name rather than answered as an empty list: the binding does not model one, and a fake that half-works hides its gaps.
   */
  private matching<T>(what: string, query: IDBValidKey | IDBKeyRange | null | undefined, pick: (record: StoredRecord) => T): IDBRequest<T[]> {
    const tx = this.objectStore.transaction;
    tx.assertActive(what);
    if (isKeyRange(query)) throw domError('NotSupportedError', `index.${what} with a key range is not modelled by MemoryIndexedDb`);
    return new StoreRequest(tx, this, () => {
      const paths = this.store.indexes.get(this.name) ?? [];
      return tx.readAllRecords(this.store)
        .filter((record) => query === undefined || query === null || readPath(record.value, paths) === query)
        .map(pick);
    });
  }

  getAll(query?: IDBValidKey | IDBKeyRange | null): IDBRequest<unknown[]> {
    return this.matching('getAll', query, (record) => structuredClone(record.value));
  }

  getAllKeys(query?: IDBValidKey | IDBKeyRange | null): IDBRequest<IDBValidKey[]> {
    return this.matching('getAllKeys', query, (record) => structuredClone(record.key));
  }

  get = unsupported('index.get');
  getKey = unsupported('index.getKey');
  count = unsupported('index.count');
  openCursor = unsupported('index.openCursor');
  openKeyCursor = unsupported('index.openKeyCursor');
}
