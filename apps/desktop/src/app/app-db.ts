/**
 * The app-level IndexedDB database: the settings, the non-secret provider profile records, the usage ledger's day rows
 * and the request log (ui-modules §5, provider-gateway §4 and §6).
 *
 * It is a database of its own, apart from the project store and the key vault, on purpose. Nothing a project export
 * carries comes from here, and nothing here can carry a credential: the key lives only in the vault (provider-gateway
 * §7), and a profile record has no key field. Every value is one JSON-shaped record under one key, so a reader never
 * sees half of a save.
 *
 * Opening is the only call that can fail for a reason the caller must report. Every later call either returns what is
 * stored or throws, and the caller decides what the writer is told; the app keeps working on defaults when it cannot
 * read or write here.
 */

import type { TaskRunRecord } from '@caotang/tasks';
import { createRuntimeObjectStores, type RuntimeStore } from '@caotang/store';
import { scopedStoreName } from './storage-scope.js';

/** The database name. No project uses it, and the project store has its own. */
export const APP_DB_NAME = 'caotang-app';
/**
 * Version 2 adds the editor's history journals (`STORE_HISTORY`); version 3 adds the writer's reviews of a project's skills
 * (`STORE_SKILL_REVIEWS`); version 4 adds the run history of a project's recurring tasks (`STORE_TASK_RUNS`); version 5 adds the
 * writer's consents for tasks that start by themselves (`STORE_TASK_CONSENTS`); version 6 adds the runtime-shaped stores the home
 * agent's no-project conversation uses; version 7 adds the writer's reviews of a project's macros (`STORE_MACRO_REVIEWS`); version 8 adds
 * the installed extensions (`STORE_EXTENSIONS`); version 9 adds the writer's folder-scoped allow rules of a project (`STORE_SCOPED_RULES`, #520). Each upgrade
 * only adds stores, so the `kv` records, the journals, the reviews and the histories are untouched by it.
 */
const APP_DB_VERSION = 9;
const STORE_KV = 'kv';
/** Per-document undo journals (history-store.ts), keyed `<projectId>:<docId>`. Per-viewer state: no export, bundle or agent reads it. */
const STORE_HISTORY = 'editor-history';
/** One small row for each journal (project, document, when it was last written), so a sweep reads these and not the journals. */
const STORE_HISTORY_META = 'editor-history-meta';

/**
 * The writer's review of each skill, keyed `<projectId>:<skill name>` (skill-reviews.ts). Kept here and never in a project, a bundle or an
 * export, so a shared project cannot ship its own approval (extensibility.md §10).
 */
const STORE_SKILL_REVIEWS = 'skill-reviews';

/**
 * The writer's review of each macro, keyed `<projectId>:<macro slug>` (macro-reviews.ts). Kept here and never in a project, a bundle or an
 * export, so a shared project cannot ship its own approval (extensibility.md §10).
 */
const STORE_MACRO_REVIEWS = 'macro-reviews';

/**
 * The writer's folder-scoped allow rules of a project, keyed `<projectId>` and held whole in one record (scoped-rules.ts, #520). Kept
 * here and never in a project, a bundle or an export, so a shared project cannot ship its own approval, and a copy or import — keyed
 * fresh — inherits none of it.
 */
const STORE_SCOPED_RULES = 'scoped-rules';

/**
 * The installed extensions, keyed by the extension's name (extensions.md §3): the pin, the toggle, the skills and suggested
 * servers the bundle carried, and when it was installed. Kept here and never in a project, a bundle or an export — an
 * extension belongs to the writer's installation, and a shared project cannot ship its own approval.
 */
const STORE_EXTENSIONS = 'extensions';

/**
 * When each recurring task of a project last ran on this machine, and its history (task-runs.ts), keyed `<projectId>:<taskId>`. Kept
 * here and never in a project, a bundle or an export: what a writer has already seen is the writer's, not the folder's.
 */
const STORE_TASK_RUNS = 'task-runs';

/**
 * The writer's consent for each recurring task that starts by itself, keyed `<projectId>:<taskId>` (task-consents.ts). Kept here and
 * never in a project, a bundle or an export: a shared project cannot ship permission to spend a writer's key.
 */
const STORE_TASK_CONSENTS = 'task-consents';

/**
 * Every store of the database, keyed by `key`; the ones a project's rows are read from carry a `byProject` index. An upgrade makes each
 * store only when it is missing, so it only ever adds stores and the records already kept are untouched.
 */
const STORES: readonly { readonly name: string; readonly byProject?: true }[] = [
  { name: STORE_KV },
  { name: STORE_HISTORY },
  { name: STORE_HISTORY_META },
  { name: STORE_SKILL_REVIEWS, byProject: true },
  { name: STORE_MACRO_REVIEWS, byProject: true },
  { name: STORE_EXTENSIONS },
  { name: STORE_SCOPED_RULES },
  { name: STORE_TASK_RUNS, byProject: true },
  { name: STORE_TASK_CONSENTS, byProject: true },
];

/** The record keys. One value per key, so a save replaces a whole record at once. */
export const APP_KEYS = {
  settings: 'settings',
  profiles: 'profiles',
  usage: 'usage',
  requests: 'requests',
} as const;

/** A kept undo journal. The journal is the editor's (`HistoryJournal`); this database only stores it. */
export interface HistoryRecord {
  readonly key: string;
  readonly projectId: string;
  readonly docId: string;
  readonly updatedAt: number;
  readonly journal: unknown;
}

/** What is known about a kept journal without reading it. */
export type HistoryMeta = Omit<HistoryRecord, 'journal'>;

/** The journals of the editor's history, in the database's `editor-history` stores (history-store.ts). */
export interface HistoryDb {
  /** The journal kept under `key`, or `undefined`. */
  get(key: string): Promise<HistoryRecord | undefined>;
  /** Replaces the journal kept for a document. The journal and its row in the index are written in one transaction. */
  put(record: HistoryRecord): Promise<void>;
  /** Removes the journals kept under these keys. */
  delete(keys: readonly string[]): Promise<void>;
  /** Every kept journal's project, document and last write, without the journals. */
  list(): Promise<readonly HistoryMeta[]>;
}

/**
 * One review (skill-reviews.ts, macro-reviews.ts): the writer read the skill or macro `name` of project `projectId` as it was when its pin
 * was `pin`, at `reviewedAt` (ISO-8601).
 */
export interface PinReviewRecord {
  readonly key: string;
  readonly projectId: string;
  readonly name: string;
  readonly pin: string;
  readonly reviewedAt: string;
}

export type SkillReviewRecord = PinReviewRecord;
export type MacroReviewRecord = PinReviewRecord;

/** Rows a project keeps in one store of this database, keyed `<projectId>:<name>` and read per project through the store's `byProject` index. */
export interface ProjectRowDb<Row> {
  /** Every row kept for a project. */
  list(projectId: string): Promise<readonly Row[]>;
  put(row: Row): Promise<void>;
  /** Removes the rows kept under these keys. */
  delete(keys: readonly string[]): Promise<void>;
}

/** The writer's skill reviews, in the database's `skill-reviews` store. */
export type SkillReviewDb = ProjectRowDb<SkillReviewRecord>;
/** The writer's macro reviews, in the database's `macro-reviews` store. */
export type MacroReviewDb = ProjectRowDb<MacroReviewRecord>;

/** One project's scoped allow rules, held whole: every rule is an `allow` with a `{ subtree: nodeId }` scope (scoped-rules.ts). */
export interface ScopedRulesRecord {
  readonly key: string;
  readonly projectId: string;
  readonly rules: readonly unknown[];
}

/** The writer's folder-scoped allow rules, in the database's `scoped-rules` store. */
export interface ScopedRulesDb {
  /** The rules record kept for a project, or `undefined`. */
  get(projectId: string): Promise<readonly unknown[] | undefined>;
  put(record: ScopedRulesRecord): Promise<void>;
  /** Removes the record kept for a project — when the project is removed, and when its last scoped rule is. */
  delete(projectId: string): Promise<void>;
}

/** The runs of one recurring task of one project on this machine, newest first and bounded (`withRun` in `@caotang/tasks`). */
export interface TaskRunRow {
  readonly key: string;
  readonly projectId: string;
  readonly taskId: string;
  readonly history: readonly TaskRunRecord[];
}

/** The recurring tasks' run history, in the database's `task-runs` store. */
export type TaskRunDb = ProjectRowDb<TaskRunRow>;

/** The installed extensions, in the database's `extensions` store (extensions.md §3). App-scoped: keyed by the extension's name, no project. */
export interface ExtensionDb {
  /** Every installed extension, in key order. */
  list<T>(): Promise<readonly T[]>;
  /** Replaces the record kept under the extension's name. */
  put(name: string, value: unknown): Promise<void>;
  /** Removes the record under the extension's name. A name with nothing stored is not an error. */
  delete(name: string): Promise<void>;
}

/** One consent: the writer allowed task `taskId` of project `projectId` to start by itself as its body hash was `hash`, at `grantedAt` (ISO-8601). */
export interface TaskConsentRow {
  readonly key: string;
  readonly projectId: string;
  readonly taskId: string;
  readonly hash: string;
  readonly grantedAt: string;
}

/** The recurring tasks' self-start consents, in the database's `task-consents` store. */
export type TaskConsentDb = ProjectRowDb<TaskConsentRow>;

/** One record of the `kv` store, as `AppDb.list` returns it. */
export interface KvRow<T = unknown> {
  readonly key: string;
  readonly value: T;
}

export interface AppDb {
  /** The value stored under `key`, or `undefined` when nothing has been stored there. */
  get<T>(key: string): Promise<T | undefined>;
  /** Replaces the value under `key`. Resolves when the transaction has committed. */
  put(key: string, value: unknown): Promise<void>;
  /** Every record whose key starts with `prefix`, in key order. The background tasks of a project are read this way (task-store.ts). */
  list<T>(prefix: string): Promise<readonly KvRow<T>[]>;
  /** Removes the record under `key`. A key with nothing stored is not an error. */
  delete(key: string): Promise<void>;
  /** The editor's undo journals. Absent on a stand-in that keeps only settings; the editor then keeps no undo across a reload. */
  readonly history?: HistoryDb;
  /** The writer's skill reviews. Absent on a stand-in that keeps only settings; no skill is then reviewed across a reload. */
  readonly reviews?: SkillReviewDb;
  /** The writer's macro reviews. Absent on a stand-in that keeps only settings; no macro is then trusted across a reload. */
  readonly macroReviews?: MacroReviewDb;
  /** The installed extensions. Absent on a stand-in that keeps only settings; nothing is then installed across a reload. */
  readonly extensions?: ExtensionDb;
  /** The writer's folder-scoped allow rules. Absent on a stand-in that keeps only settings; no scoped approval survives a reload. */
  readonly scopedRules?: ScopedRulesDb;
  /** The recurring tasks' run history. Absent on a stand-in that keeps only settings; a task is then offered again after a reload. */
  readonly taskRuns?: TaskRunDb;
  /** The recurring tasks' self-start consents. Absent on a stand-in that keeps only settings; no model task then starts by itself. */
  readonly taskConsents?: TaskConsentDb;
  /** The runtime-store view of the same IndexedDB connection, for the home agent's session/run rows. Closing it is a no-op. */
  readonly runtime?: RuntimeStore;
  close(): void;
}

/** Resolves once the transaction has committed, and rejects when it fails or is aborted. */
function committed(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('The app database transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('The app database transaction was aborted.'));
  });
}

/** Runs one read in a transaction of its own and resolves with its result once the transaction commits. */
async function readOne<T>(db: IDBDatabase, store: string, request: (objects: IDBObjectStore) => IDBRequest): Promise<T> {
  const tx = db.transaction(store, 'readonly');
  const pending = request(tx.objectStore(store));
  await committed(tx);
  return pending.result as T;
}

/** Makes the changes in one transaction over `stores`, and resolves once it commits. */
async function writeAll(db: IDBDatabase, stores: string | string[], change: (tx: IDBTransaction) => void): Promise<void> {
  const tx = db.transaction(stores, 'readwrite');
  change(tx);
  await committed(tx);
}

/** One store of rows a project keeps, read through its `byProject` index. */
function projectRows<Row>(db: IDBDatabase, store: string): ProjectRowDb<Row> {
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

/**
 * The app database this session uses, for the records that belong to a project but are kept here until the store can hold
 * them (the coherence file and the saved furniture; see `coherence-io.ts` and `furniture-store.ts`). Set once the services
 * are open. `null` means no database, and those records are then kept for the session only.
 */
let activeDb: AppDb | null = null;

export function setActiveAppDb(db: AppDb | null): void {
  activeDb = db;
}

export function activeAppDb(): AppDb | null {
  return activeDb;
}
