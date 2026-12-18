/**
 * The transaction helpers the app database reads and writes rows with: awaited commit, a one-request read, a one-transaction
 * write and the per-project row view over a store's `byProject` index. Part of the app database (app-db.ts); the store
 * names and record shapes live in schema.ts and the opening in open.ts.
 */
import type { ProjectRowDb } from './schema.js';

/** Resolves once the transaction has committed, and rejects when it fails or is aborted. */
export function committed(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('The app database transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('The app database transaction was aborted.'));
  });
}

/** Runs one read in a transaction of its own and resolves with its result once the transaction commits. */
export async function readOne<T>(db: IDBDatabase, store: string, request: (objects: IDBObjectStore) => IDBRequest): Promise<T> {
  const tx = db.transaction(store, 'readonly');
  const pending = request(tx.objectStore(store));
  await committed(tx);
  return pending.result as T;
}

/** Makes the changes in one transaction over `stores`, and resolves once it commits. */
export async function writeAll(db: IDBDatabase, stores: string | string[], change: (tx: IDBTransaction) => void): Promise<void> {
  const tx = db.transaction(stores, 'readwrite');
  change(tx);
  await committed(tx);
}

/** One store of rows a project keeps, read through its `byProject` index. */
export function projectRows<Row>(db: IDBDatabase, store: string): ProjectRowDb<Row> {
  return {
    list: (projectId) => readOne(db, store, (objects) => objects.index('byProject').getAll(projectId)),
    put: (row) => writeAll(db, store, (tx) => tx.objectStore(store).put(row)),
    async delete(keys) {
      if (keys.length === 0) return;
      await writeAll(db, store, (tx) => {
        for (const key of keys) tx.objectStore(store).delete(key);
      });
    },
  };
}
