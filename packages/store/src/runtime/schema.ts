/**
 * The runtime store's schema — [project-format.md §4](docs/architecture/project-format.md) and
 * [§8](docs/architecture/project-format.md): the database's name and versions, its object stores and indexes, the row shapes,
 * and the refusals that name a row.
 */

import type { Manifest } from '../manifest.js';
import type { SessionRecord } from '../sessions.js';

export const RUNTIME_DB_NAME = 'caotang';
/**
 * 11: `sourceArtifacts`, one byte row per source artifact file. 7–10: codex details, references, relations and types (opened
 * only for a manifest that needs them). 6: `goalRuns`. 5: `agentSessions`. 4: `runs` and `runEvents` (agent-harness §5.1).
 * 3: `snapshots`. Every upgrade is additive: it creates the missing stores and leaves every other store and row as it was.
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
/** One row per document: the body plus its revision. */
export const DOCUMENT_STORE = 'documents';
export const DOCUMENT_PROJECT_INDEX = 'byProject';
/** One row per `sessions.jsonl` line, keyed `[projectId, index]`: append-only, so no row is ever put at a taken index. */
export const SESSION_STORE = 'sessions';
export const SESSION_PROJECT_INDEX = 'byProject';
/**
 * One row per §5.1 checkpoint body snapshot — the *undo* tier, unrelated to the `.bak` recovery ladder of `paths.ts`. Keyed
 * `[projectId, docId, revision]`, so rule 4's "an unchanged body is not re-stored" is a property of the key. `retention.ts`
 * owns the eviction ladder.
 */
export const SNAPSHOT_STORE = 'snapshots';
export const SNAPSHOT_PROJECT_INDEX = 'byProject';
/** One row per agent run, keyed by `runId` (agent-harness §5.1); its events are `runEvents` rows keyed `[runId, seq]`. */
export const RUN_STORE = 'runs';
export const RUN_PROJECT_INDEX = 'byProject';
export const RUN_EVENT_STORE = 'runEvents';
export const RUN_EVENT_RUN_INDEX = 'byRun';
export const AGENT_SESSION_STORE = 'agentSessions';
export const AGENT_SESSION_PROJECT_INDEX = 'byProject';
export const GOAL_RUN_STORE = 'goalRuns';
export const GOAL_RUN_PROJECT_INDEX = 'byProject';
/** One row per source artifact file (sources-and-evidence.md §2.2), keyed `[projectId, path]`, so a commit never rewrites the bytes. */
export const SOURCE_ARTIFACT_STORE = 'sourceArtifacts';
export const SOURCE_ARTIFACT_PROJECT_INDEX = 'byProject';

export interface ProjectRow {
  id: string;
  manifest: Manifest;
  storedAt: string;
  revisionFloors?: Record<string, number>;
  /**
   * `ProjectState.declinedCodexFiles`, flattened: the `codex/*.md` files the load could not import. Kept here so a prune
   * against a rehydrated state does not delete them after a restart. Absent means "declined nothing".
   */
  declinedCodexFiles?: string[];
  /** `ProjectState.declinedDocFiles`, flattened, with the same contract. */
  declinedDocFiles?: string[];
  /** `ProjectState.declinedText`, flattened: what the declined files held, so an export from a rehydrated state carries them. */
  declinedText?: Record<string, string>;
  /**
   * The coherence artifact set (coherence.md §3) by project path: `coherence.json`, its `.bak.N` snapshots and any kept
   * `.corrupt-<ts>` copy. Not the manifest's, so a manifest write carries it across; only `writeCoherenceFiles` writes it.
   */
  coherenceFiles?: Record<string, string>;
  /** The recurring-tasks artifact set (agent-harness.md §12), kept apart from the coherence set so one cannot tear the other. */
  taskFiles?: Record<string, string>;
  /** `ProjectState.skills`, flattened: each skill file by `<folder>/<path>` inside `.agents/skills/`, as bytes. */
  skillFiles?: Record<string, Uint8Array>;
  /** `ProjectState.carriedExtensions`, flattened by `<name>/<path>` inside `.agents/extensions/` (extensions.md §7). */
  carriedFiles?: Record<string, Uint8Array>;
  /** `ProjectState.agentFiles` as their texts by project path (agent-files.ts `agentFileTexts`). */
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

/** One `sessions.jsonl` line: the A5 record whole, and its line number, which is the append-only guarantee. */
export interface SessionRow {
  projectId: string;
  index: number;
  record: SessionRecord;
}

/** One §5.1 checkpoint snapshot: the body a document held before a compensable text mutation replaced it. */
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
 * A document-writing command carried an `expectedRevision` that no longer holds. The bus turns this fact into
 * command-bus.md §6's `conflict` envelope.
 */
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
 * A snapshot was captured for a revision that already has one. The compensable applies treat it as the success it is — a
 * second snapshot of an unchanged body is the same snapshot — so it is a refusal by name rather than a silent overwrite.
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
