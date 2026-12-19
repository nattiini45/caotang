/**
 * Opening the app database: the upgrade that creates missing stores, and the AppDb the rest of the app reads and writes
 * through. Part of the app database (app-db.ts); the schema is in schema.ts, the row helpers in rows.ts and the session's
 * handle in active.ts.
 */
import { createRuntimeObjectStores, type RuntimeStore } from '@caotang/store';
import { scopedStoreName } from '../storage-scope.js';
import { committed, projectRows, readOne, writeAll } from './rows.js';
import { APP_DB_NAME, APP_DB_VERSION, STORE_EXTENSIONS, STORE_HISTORY, STORE_HISTORY_META, STORE_KV, STORE_MACRO_REVIEWS, STORE_SCOPED_RULES, STORE_SKILL_REVIEWS, STORE_TASK_CONSENTS, STORE_TASK_RUNS, STORES, type AppDb, type HistoryMeta, type HistoryRecord, type KvRow, type ScopedRulesRecord } from './schema.js';

/**
 * Opens the app database. `factory` is the browser's `indexedDB`, or a stand-in in a test. Rejects when the open fails,
 * which the caller turns into a notice and an app that runs on defaults. The name carries the studio's storage scope, so a
 * hosted shell's accounts open separate databases (storage-scope.ts).
 */
export function openAppDb(factory: IDBFactory, name: string = scopedStoreName(APP_DB_NAME)): Promise<AppDb> {
  return new Promise<AppDb>((resolve, reject) => {
    const request = factory.open(name, APP_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of STORES) {
        if (db.objectStoreNames.contains(store.name)) continue;
        const created = db.createObjectStore(store.name, { keyPath: 'key' });
        if (store.byProject === true) created.createIndex('byProject', 'projectId');
      }
      // The home conversation reuses the store package's session/run rows, in this app database rather than the project
      // runtime database. Project rows are never written: nothing here is a project.
      createRuntimeObjectStores(db);
    };
    request.onsuccess = () => {
      const db = request.result;
      const runtime: RuntimeStore = { db, name: db.name, close: () => undefined };
      const journals = [STORE_HISTORY, STORE_HISTORY_META];
      resolve({
        runtime,
        async get<T>(key: string): Promise<T | undefined> {
          const row = await readOne<{ key: string; value: T } | undefined>(db, STORE_KV, (objects) => objects.get(key));
          return row?.value;
        },
        put: (key, value) => writeAll(db, STORE_KV, (tx) => tx.objectStore(STORE_KV).put({ key, value })),
        async list<T>(prefix: string): Promise<readonly KvRow<T>[]> {
          // A key range narrows the read where the host has one; the filter below keeps the answer exact where it does not.
          const range = typeof IDBKeyRange === 'undefined' ? undefined : IDBKeyRange.bound(prefix, `${prefix}￿`);
          const rows = await readOne<KvRow<T>[]>(db, STORE_KV, (objects) => objects.getAll(range));
          return rows.filter((row) => row.key.startsWith(prefix)).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
        },
        delete: (key) => writeAll(db, STORE_KV, (tx) => tx.objectStore(STORE_KV).delete(key)),
        history: {
          async get(key: string): Promise<HistoryRecord | undefined> {
            const tx = db.transaction(journals, 'readonly');
            const journal = tx.objectStore(STORE_HISTORY).get(key) as IDBRequest<{ key: string; journal: unknown } | undefined>;
            const meta = tx.objectStore(STORE_HISTORY_META).get(key) as IDBRequest<HistoryMeta | undefined>;
            await committed(tx);
            if (journal.result === undefined || meta.result === undefined) return undefined;
            return { ...meta.result, journal: journal.result.journal };
          },
          put: ({ journal, ...meta }) => writeAll(db, journals, (tx) => {
            tx.objectStore(STORE_HISTORY).put({ key: meta.key, journal });
            tx.objectStore(STORE_HISTORY_META).put(meta);
          }),
          async delete(keys: readonly string[]): Promise<void> {
            if (keys.length === 0) return;
            await writeAll(db, journals, (tx) => {
              for (const key of keys) {
                tx.objectStore(STORE_HISTORY).delete(key);
                tx.objectStore(STORE_HISTORY_META).delete(key);
              }
            });
          },
          list: () => readOne(db, STORE_HISTORY_META, (objects) => objects.getAll()),
        },
        reviews: projectRows(db, STORE_SKILL_REVIEWS),
        macroReviews: projectRows(db, STORE_MACRO_REVIEWS),
        extensions: {
          async list<T>(): Promise<readonly T[]> {
            const rows = await readOne<{ key: string; value: T }[]>(db, STORE_EXTENSIONS, (objects) => objects.getAll());
            return rows.map((row) => row.value);
          },
          put: (name, value) => writeAll(db, STORE_EXTENSIONS, (tx) => tx.objectStore(STORE_EXTENSIONS).put({ key: name, value })),
          delete: (name) => writeAll(db, STORE_EXTENSIONS, (tx) => tx.objectStore(STORE_EXTENSIONS).delete(name)),
        },
        scopedRules: {
          async get(projectId: string): Promise<readonly unknown[] | undefined> {
            const row = await readOne<ScopedRulesRecord | undefined>(db, STORE_SCOPED_RULES, (objects) => objects.get(projectId));
            return row?.rules;
          },
          put: (record) => writeAll(db, STORE_SCOPED_RULES, (tx) => tx.objectStore(STORE_SCOPED_RULES).put(record)),
          delete: (projectId) => writeAll(db, STORE_SCOPED_RULES, (tx) => tx.objectStore(STORE_SCOPED_RULES).delete(projectId)),
        },
        taskRuns: projectRows(db, STORE_TASK_RUNS),
        taskConsents: projectRows(db, STORE_TASK_CONSENTS),
        close(): void {
          db.close();
        },
      });
    };
    request.onerror = () => reject(request.error ?? new Error('The app database could not be opened.'));
    request.onblocked = () => reject(new Error('The app database is open in another tab, so it cannot be upgraded here.'));
  });
}
