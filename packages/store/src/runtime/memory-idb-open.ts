/** `MemoryIndexedDb`'s open and delete requests, with the version upgrade an open runs before it succeeds. */

import { domError, versionChangeEvent } from './memory-idb-keys.js';
import { FakeRequestBase } from './memory-idb-requests.js';
import { FakeDatabase, type FakeTransaction } from './memory-idb-connection.js';
import type { MemoryIndexedDb } from './memory-idb.js';

class OpenRequestBase extends FakeRequestBase implements IDBOpenDBRequest {
  // Typed as the interface declares them and never read by the store: an open request has no object store behind it.
  result!: IDBDatabase;
  source!: IDBObjectStore | IDBIndex | IDBCursor;
  onsuccess: IDBOpenDBRequest['onsuccess'] = null;
  onerror: IDBOpenDBRequest['onerror'] = null;
  onupgradeneeded: IDBOpenDBRequest['onupgradeneeded'] = null;
  onblocked: IDBOpenDBRequest['onblocked'] = null;
  transaction: IDBOpenDBRequest['transaction'] = null;
}

export class OpenRequest extends OpenRequestBase {
  constructor(
    private readonly factory: MemoryIndexedDb,
    private readonly name: string,
    private readonly requested: number | undefined,
  ) {
    super();
    this.factory.queueOpen(this.name, () => this.run());
  }

  private upgrade(): FakeTransaction {
    return this.result.transaction(Array.from(this.result.objectStoreNames), 'versionchange') as FakeTransaction;
  }

  private run(connectionsClosed = false): void {
    const existing = this.factory.dataFor(this.name);
    const current = existing?.version ?? 0;
    const target = this.requested ?? (current === 0 ? 1 : current);

    if (this.requested !== undefined && this.requested < current) {
      this.setDone();
      this.error = domError(
        'VersionError',
        `requested version ${this.requested} is below the current version ${current}`,
      ) as DOMException;
      try {
        this.onerror?.call(this, this.fire('error'));
      } finally {
        this.factory.finishOpen(this.name);
      }
      return;
    }

    if (target > current && !connectionsClosed) {
      this.factory.waitForConnections(this.name, target, () => {
        const event = versionChangeEvent('blocked', current, target);
        this.dispatchEvent(event);
        this.onblocked?.call(this, event);
      }, () => this.run(true));
      return;
    }
    this.finishOpen(current, target);
  }

  private finishOpen(current: number, target: number): void {
    const existing = this.factory.dataFor(this.name);
    const data = existing ?? this.factory.createData(this.name, target);
    data.version = target;
    this.result = new FakeDatabase(this.factory, this.name, data);

    const success = () => {
      this.setDone();
      try {
        this.onsuccess?.call(this, this.fire('success'));
      } finally {
        this.factory.finishOpen(this.name);
      }
    };

    if (target > current) {
      // The upgrade transaction runs to completion before `success` is delivered, so `onupgradeneeded` can create object stores.
      const tx = this.upgrade();
      this.transaction = tx;
      const event = versionChangeEvent('upgradeneeded', current, target);
      const stores = new Map(data.stores);
      const indexes = new Map([...stores.values()].map((store) => [store, new Map(store.indexes)]));
      tx.addEventListener('complete', () => queueMicrotask(success));
      tx.addEventListener('abort', () => {
        data.version = current;
        data.stores = stores;
        for (const [store, previous] of indexes) {
          store.indexes.clear();
          for (const [name, path] of previous) store.indexes.set(name, path);
        }
        if (existing === undefined) this.factory.dropData(this.name);
        this.result.close();
        queueMicrotask(() => {
          this.error = domError('AbortError', 'the version upgrade was aborted') as DOMException;
          this.setDone();
          try {
            this.onerror?.call(this, this.fire('error'));
          } finally {
            this.factory.finishOpen(this.name);
          }
        });
      });
      try {
        tx.runActive(() => {
          this.dispatchEvent(event);
          this.onupgradeneeded?.call(this, event);
        });
      } catch (error) {
        tx.recordHandlerError(error);
        tx.abortWith(domError('AbortError', 'the upgrade handler failed'));
      }
      return;
    }

    queueMicrotask(success);
  }
}

export class DeleteRequest extends OpenRequestBase {
  constructor(
    private readonly factory: MemoryIndexedDb,
    private readonly name: string,
  ) {
    super();
    queueMicrotask(() => {
      this.factory.dropData(this.name);
      this.setDone();
      this.onsuccess?.call(this, this.fire('success'));
    });
  }
}
