/**
 * The runtime store's schema — [project-format.md §4](docs/architecture/project-format.md) and
 * [§8](docs/architecture/project-format.md): the database's name and versions, its object stores and indexes, the row shapes,
 * and the refusals that name a row.
 */

import type { Manifest } from '../manifest.js';
import type { SessionRecord } from '../sessions.js';

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------
export const RUNTIME_DB_NAME = 'caotang';
/**
 * 11: `sourceArtifacts` holds one byte row per source artifact file, so writes that do not touch the shelf do not rewrite its binary originals.
 *
 * 6: `goalRuns` holds durable goal checkpoints and their conversation ownership.
 *
 * 5: `agentSessions` holds conversation metadata referencing settled runs. Upgrades
 * from shipped versions add missing stores without rewriting existing records.
 *
 * 4: the `runs` and `runEvents` object stores joined (agent-harness §5.1, the run log). The upgrade is additive: it creates them and
 * leaves every other store and row as it was.
 *
 * 3: the `snapshots` object store joined `projects`, `documents` and
 * `sessions`.
 */
export const RUNTIME_DB_VERSION = 6;
export const CODEX_DETAILS_RUNTIME_DB_VERSION = 7;
export const CODEX_REFERENCES_RUNTIME_DB_VERSION = 8;
export const CODEX_RELATIONS_RUNTIME_DB_VERSION = 9;
export const CODEX_TYPES_RUNTIME_DB_VERSION = 10;
export const SOURCE_ARTIFACTS_RUNTIME_DB_VERSION = 11;
export const MAX_RUNTIME_DB_VERSION = SOURCE_ARTIFACTS_RUNTIME_DB_VERSION;

/** The manifest — structural truth, vocabulary, codex (§2). */
export const PROJECT_STORE = 'projects';
/** One row per document: the body (§4's irreplaceable content) plus its revision. */
export const DOCUMENT_STORE = 'documents';
/** Index for "every document of project P", so enumeration needs no key range. */
export const DOCUMENT_PROJECT_INDEX = 'byProject';
/**
 * One row per `sessions.jsonl` line — the writing-session log.
 *
 * §4 ranks it with the disposable tier ("stats = `sessions.jsonl`") but with one
 * difference that the row shape encodes: it is **append-only**, so its key is
 * `[projectId, index]` and nothing in this file ever puts a row at an index that
 * is already taken. §1's tier list calls the file "append-only, keep" in the same
 * breath as "survives everything except full folder loss"; the two together are
 * why a session line is the one artifact record this store never rewrites.
 */
export const SESSION_STORE = 'sessions';
/** Index for "every session line of project P". */
export const SESSION_PROJECT_INDEX = 'byProject';
/**
 * One row per §5.1 checkpoint body snapshot.
 *
 * **Not the artifact's `.bak` ladder.** `paths.ts` already has `snapshotFile(n)`
 * and `SNAPSHOT_COUNT` for the manifest backup files, and the two are unrelated:
 * those are §5.3's *recovery* ladder on disk, these are §5.1's *undo* snapshots
 * in IndexedDB. The name collision is real and this comment is the only thing
 * standing between the next reader and a diff that moves the wrong tier.
 *
 * The key is `[projectId, docId, revision]` rather than a per-project ordinal,
 * because §5.1 rule 4 says a body unchanged since the last snapshot is not
 * re-stored — the checkpoint *references the existing snapshot*. Keying on the
 * revision a body was captured at makes that dedupe a property of the key: the
 * same revision cannot be written twice, so "re-stored" is impossible rather
 * than merely avoided. `retention.ts` owns the eviction ladder that walks these rows.
 */
export const SNAPSHOT_STORE = 'snapshots';
/** Index for "every snapshot of project P", so the retention sweep needs no key range. */
export const SNAPSHOT_PROJECT_INDEX = 'byProject';
/**
 * One row per agent run (agent-harness §5.1): its record, keyed by `runId`. The log of what the run did is the `runEvents` rows, one
 * per event, keyed `[runId, seq]` so a run's events are one contiguous range in the order they were appended. Neither store carries a
 * key, a header or a request body: the events hold the chat messages the harness built, which are the writer's own text.
 */
export const RUN_STORE = 'runs';
/** Index for "every run of project P". */
export const RUN_PROJECT_INDEX = 'byProject';
export const RUN_EVENT_STORE = 'runEvents';
/** Index for "every event of run R", read without a key range. */
export const RUN_EVENT_RUN_INDEX = 'byRun';
export const AGENT_SESSION_STORE = 'agentSessions';
export const AGENT_SESSION_PROJECT_INDEX = 'byProject';
export const GOAL_RUN_STORE = 'goalRuns';
export const GOAL_RUN_PROJECT_INDEX = 'byProject';
/**
 * One row per source artifact file (sources-and-evidence.md §2.2), keyed `[projectId, path]`. The bytes are their own rows so
 * a structural commit or body save never rewrites a binary original it did not change.
 */
export const SOURCE_ARTIFACT_STORE = 'sourceArtifacts';
/** Index for "every source artifact of project P". */
export const SOURCE_ARTIFACT_PROJECT_INDEX = 'byProject';

export interface ProjectRow {
  id: string;
  manifest: Manifest;
  storedAt: string;
  revisionFloors?: Record<string, number>;
  /**
   * `ProjectState.declinedCodexFiles`, flattened for storage: the `codex/*.md`
   * files the load that produced this row read and could not import.
   *
   * It lives here because this store rehydrates a `ProjectState` between
   * sessions, and a prune that ran against a rehydrated state which had
   * forgotten the load's reading would delete those files all over again — the
   * fix would hold for one session and quietly stop holding after a restart,
   * which is the same defect wearing a shorter fuse. Optional, because a row
   * written before this field existed reads back without it, and absent means
   * "this row's load declined nothing", not "prune anything".
   */
  declinedCodexFiles?: string[];
  /**
   * `ProjectState.declinedDocFiles`, flattened for storage — the same contract as
   * {@link declinedCodexFiles}, for `docs/*.md` files the load named for a node
   * that is not a document. Optional for the same reason: absent is "declined
   * nothing", and a row written before this field existed reads back without it.
   */
  declinedDocFiles?: string[];
  /**
   * `ProjectState.declinedText`, flattened: the path → text of every file the load
   * declined. The sets above say which files to keep; this is what they held, so an
   * export from a rehydrated state still carries them. Optional, and absent
   * means "declined nothing".
   */
  declinedText?: Record<string, string>;
  /**
   * The project's coherence artifact set (coherence.md §3), by its project-relative path: `coherence.json`, its
   * `.bak.N` snapshots and any kept `.corrupt-<ts>` copy. It is the store's home for the file, the way the rows above
   * are for the load's declines: the coherence module reads and writes it through `ArtifactFs`, and the app mirrors that
   * set here. Optional, and absent means "no file yet", which is what a project that never ran a check has.
   *
   * It is not part of the manifest, so a manifest write leaves it alone (`commitProject` and `writeProjectState` carry it
   * across), and the only writer is {@link writeCoherenceFiles}.
   */
  coherenceFiles?: Record<string, string>;
  /**
   * The project's recurring-tasks artifact set (agent-harness.md §12), by its project-relative path: `tasks.json` and its `.bak.N`
   * snapshots and any kept `.corrupt-<ts>` copy. The same home the coherence set has, for the same reason, and kept apart from it so
   * that rewriting one set cannot tear the other. Optional, and absent means no tasks file yet. A manifest write leaves it alone, and
   * the only writer is {@link writeTaskFiles}.
   */
  taskFiles?: Record<string, string>;
  /**
   * `ProjectState.skills`, flattened: every skill file by its path inside `.agents/skills/` (`<folder>/<path>`), as bytes. The
   * store is a view over the state, so a rehydrated state holds the skills the project had. Optional, and absent means no skills,
   * which is what a row written before skills existed has. A structural commit carries it across, as it does `declinedText`.
   */
  skillFiles?: Record<string, Uint8Array>;
  /**
   * `ProjectState.carriedExtensions`, flattened: every carried file by its path inside `.agents/extensions/` (`<name>/<path>`), as
   * bytes. Optional, and absent means no carried extensions, which is what a row written before they existed has. A structural
   * commit carries it across, as it does `skillFiles`. The app never writes into the folder itself (extensions.md §7), so what is
   * here is exactly what the load read.
   */
  carriedFiles?: Record<string, Uint8Array>;
  /**
   * `ProjectState.agentFiles`, as the texts of its files by project path (`CAOTANG.md`, `memory/MEMORY.md`, `memory/<slug>.md`; agent-files.ts
   * `agentFileTexts`). A rehydrated state parses them again. Optional, and absent means no agent files, which is what a row written before
   * they existed has. A structural commit carries it across, as it does `skillFiles`.
   */
  agentFiles?: Record<string, string>;
  /** The agent files the load held back because their bytes are not UTF-8 text (`AgentFiles.unreadable`). */
  agentFilesUnreadable?: string[];
}

export interface SourceArtifactRow {
  projectId: string;
  path: string;
  bytes: Uint8Array;
}

export interface DocumentRow {
  projectId: string;
  id: string;
  body: string;
  revision: number;
}

/**
 * One `sessions.jsonl` line. The A5 record travels whole and unflattened: the
 * line *is* the record, so a reader of the store and a reader of the file see the
 * same four fields rather than a storage shape and a file shape that have to be
 * translated. `index` is the line number, and it is the append-only guarantee.
 */
export interface SessionRow {
  projectId: string;
  index: number;
  record: SessionRecord;
}

/**
 * One §5.1 checkpoint snapshot: the body a document held **before** a
 * compensable text mutation replaced it.
 *
 * `revision` is the document revision the captured body was at. It is the key's
 * part that keeps one body from being captured twice at the same revision. The
 * restore does not put it back: the undo is a write, so the document's revision
 * moves up past it.
 */
export interface SnapshotRow {
  projectId: string;
  docId: string;
  /** The revision the captured body was at; the restore is a write, so the document's revision moves past it. */
  revision: number;
  /** The full pre-mutation body. §5.1 rule 1: full snapshots, not deltas. */
  body: string;
  /** Epoch ms of the capture — display and retention ordering only (§5.1 rule 3). */
  capturedAt: number;
  /** The command that captured it, so a restore can name what it is undoing. */
  command: string;
}

export interface RuntimeStore {
  readonly db: IDBDatabase;
  readonly name: string;
  close(): void;
}

export function documentKey(projectId: string, docId: string): IDBValidKey {
  return [projectId, docId];
}

/** How long a settled run, goal or agent session is kept, and how many a project keeps. */
export interface LogRetention {
  readonly days: number;
  readonly count: number;
}

const DAY_MS = 86_400_000;

/** The rows of `newestFirst` a project no longer keeps: past the newest `count`, or last written more than `days` ago. */
export function pastRetention<R extends { readonly updatedAt: number }>(newestFirst: readonly R[], now: number, keep: LogRetention): R[] {
  const cutoff = now - keep.days * DAY_MS;
  return newestFirst.filter((row, index) => index >= keep.count || row.updatedAt < cutoff);
}

/** One object store: its key path and its one non-unique index. */
interface ObjectStoreSpec {
  readonly name: string;
  readonly keyPath: string | string[];
  readonly index?: readonly [name: string, keyPath: string];
}

/** Compound keys start with the project, so one project is one contiguous key range and the key order is the log order. */
const RUNTIME_OBJECT_STORES: readonly ObjectStoreSpec[] = [
  { name: PROJECT_STORE, keyPath: 'id' },
  { name: DOCUMENT_STORE, keyPath: ['projectId', 'id'], index: [DOCUMENT_PROJECT_INDEX, 'projectId'] },
  { name: SESSION_STORE, keyPath: ['projectId', 'index'], index: [SESSION_PROJECT_INDEX, 'projectId'] },
  { name: SNAPSHOT_STORE, keyPath: ['projectId', 'docId', 'revision'], index: [SNAPSHOT_PROJECT_INDEX, 'projectId'] },
  { name: RUN_STORE, keyPath: 'runId', index: [RUN_PROJECT_INDEX, 'projectId'] },
  { name: RUN_EVENT_STORE, keyPath: ['runId', 'seq'], index: [RUN_EVENT_RUN_INDEX, 'runId'] },
  { name: AGENT_SESSION_STORE, keyPath: ['projectId', 'sessionId'], index: [AGENT_SESSION_PROJECT_INDEX, 'projectId'] },
  { name: GOAL_RUN_STORE, keyPath: 'goalId', index: [GOAL_RUN_PROJECT_INDEX, 'projectId'] },
];

const SOURCE_ARTIFACT_OBJECT_STORE: ObjectStoreSpec = {
  name: SOURCE_ARTIFACT_STORE, keyPath: ['projectId', 'path'], index: [SOURCE_ARTIFACT_PROJECT_INDEX, 'projectId'],
};

function createObjectStores(db: IDBDatabase, specs: readonly ObjectStoreSpec[]): void {
  for (const { name, keyPath, index } of specs) {
    if (db.objectStoreNames.contains(name)) continue;
    const store = db.createObjectStore(name, { keyPath });
    if (index !== undefined) store.createIndex(index[0], index[1], { unique: false });
  }
}

/**
 * Creates the runtime store's object stores in `db`, missing ones only. The app database reuses this shape for the home
 * conversation's rows, so it cannot drift into a lookalike schema.
 */
export function createRuntimeObjectStores(db: IDBDatabase): void {
  createObjectStores(db, RUNTIME_OBJECT_STORES);
}

export function createSourceArtifactStore(db: IDBDatabase): void {
  createObjectStores(db, [SOURCE_ARTIFACT_OBJECT_STORE]);
}

/**
 * A document-writing command carried an `expectedRevision` that no longer
 * holds. [command-bus.md](docs/architecture/command-bus.md) §6 turns this into
 * `CommandError('conflict', 'doc was modified since plan (rev N → M)')`; the
 * store throws the fact and lets the bus own the envelope, because the bus is
 * where the undo group and the callId dedupe live.
 */
// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------
export class RevisionConflictError extends Error {
  constructor(
    readonly docId: string,
    readonly expected: number,
    readonly actual: number,
  ) {
    super(`doc was modified since the write was planned (rev ${expected} → ${actual}): ${docId}`);
    this.name = 'RevisionConflictError';
  }
}

export class ProjectNotFoundError extends Error {
  constructor(readonly projectId: string) {
    super(`no project "${projectId}" in the runtime store`);
    this.name = 'ProjectNotFoundError';
  }
}

export class ProjectWriteConflictError extends Error {
  constructor() {
    super('the stored project changed before the restore could be saved; no restore files were written');
    this.name = 'ProjectWriteConflictError';
  }
}

/**
 * A `commitProject` named a document row that already exists. `createDocuments` means *create*, so the whole commit is
 * refused rather than replacing a body; the class exists so the refusal names the document, which `ConstraintError` does not.
 */
/**
 * A `commitProject` named a document row that already exists.
 *
 * `createDocuments` means *create*. An id that is already in the store is a
 * command replayed against a tree that has moved, or a command built from a
 * stale one — and writing the row would replace a body the author has, so the
 * commit is refused whole rather than half-applied.
 *
 * The store raises the refusal either way: this class exists so the refusal
 * **names the document**, which `ConstraintError` does not. One structural
 * commit creates several rows in one transaction, and a caller that cannot say
 * which id collided cannot write a message anyone can act on — see
 * `RevisionConflictError` for the same trade, and command-bus.md §6, which owns
 * the `CommandError` envelope this fact is turned into.
 */
export class DocumentExistsError extends Error {
  constructor(
    readonly projectId: string,
    readonly docId: string,
  ) {
    super(`cannot create "${docId}": that row already exists in project "${projectId}"`);
    this.name = 'DocumentExistsError';
  }
}

/**
 * A snapshot was captured for a revision that already has one.
 *
 * §5.1 rule 4's dedupe is expressed by the key, so this refusal is what a
 * duplicate capture *looks like* rather than a silent overwrite. The caller
 * (`restore` in the compensable applies) treats it as the success it is — a
 * second snapshot of an unchanged body is the same snapshot — and a caller that
 * meant to replace a body at a revision it has already snapshotted has a real
 * bug worth naming. Same trade as `DocumentExistsError`, for the same reason.
 */
export class SnapshotExistsError extends Error {
  constructor(
    readonly projectId: string,
    readonly docId: string,
    readonly revision: number,
  ) {
    super(`cannot capture "${docId}" at revision ${revision}: project "${projectId}" already has that snapshot`);
    this.name = 'SnapshotExistsError';
  }
}
