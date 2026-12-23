/**
 * The app database's schema: its name and version, the names of its stores, every store the upgrade creates, the record keys
 * and the record shapes the database keeps (ui-modules §5, provider-gateway §4 and §6). Part of the app database
 * (app-db.ts); the row helpers live in rows.ts, the opening in open.ts and the session's handle in active.ts.
 */
import type { TaskRunRecord } from '@caotang/tasks';
import type { RuntimeStore } from '@caotang/store';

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
export const APP_DB_VERSION = 9;
export const STORE_KV = 'kv';
/** Per-document undo journals (history-store.ts), keyed `<projectId>:<docId>`. Per-viewer state: no export, bundle or agent reads it. */
export const STORE_HISTORY = 'editor-history';
/** One small row for each journal (project, document, when it was last written), so a sweep reads these and not the journals. */
export const STORE_HISTORY_META = 'editor-history-meta';

/**
 * The writer's review of each skill, keyed `<projectId>:<skill name>` (skill-reviews.ts). Kept here and never in a project, a bundle or an
 * export, so a shared project cannot ship its own approval (extensibility.md §10).
 */
export const STORE_SKILL_REVIEWS = 'skill-reviews';

/**
 * The writer's review of each macro, keyed `<projectId>:<macro slug>` (macro-reviews.ts). Kept here and never in a project, a bundle or an
 * export, so a shared project cannot ship its own approval (extensibility.md §10).
 */
export const STORE_MACRO_REVIEWS = 'macro-reviews';

/**
 * The writer's folder-scoped allow rules of a project, keyed `<projectId>` and held whole in one record (scoped-rules.ts, #520). Kept
 * here and never in a project, a bundle or an export, so a shared project cannot ship its own approval, and a copy or import — keyed
 * fresh — inherits none of it.
 */
export const STORE_SCOPED_RULES = 'scoped-rules';

/**
 * The installed extensions, keyed by the extension's name (extensions.md §3): the pin, the toggle, the skills and suggested
 * servers the bundle carried, and when it was installed. Kept here and never in a project, a bundle or an export — an
 * extension belongs to the writer's installation, and a shared project cannot ship its own approval.
 */
export const STORE_EXTENSIONS = 'extensions';

/**
 * When each recurring task of a project last ran on this machine, and its history (task-runs.ts), keyed `<projectId>:<taskId>`. Kept
 * here and never in a project, a bundle or an export: what a writer has already seen is the writer's, not the folder's.
 */
export const STORE_TASK_RUNS = 'task-runs';

/**
 * The writer's consent for each recurring task that starts by itself, keyed `<projectId>:<taskId>` (task-consents.ts). Kept here and
 * never in a project, a bundle or an export: a shared project cannot ship permission to spend a writer's key.
 */
export const STORE_TASK_CONSENTS = 'task-consents';

/**
 * Every store of the database, keyed by `key`; the ones a project's rows are read from carry a `byProject` index. An upgrade makes each
 * store only when it is missing, so it only ever adds stores and the records already kept are untouched.
 */
export const STORES: readonly { readonly name: string; readonly byProject?: true }[] = [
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
