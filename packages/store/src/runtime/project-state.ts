/**
 * A project's manifest and bodies in the runtime store — [project-format.md §4](docs/architecture/project-format.md) and
 * [§8](docs/architecture/project-format.md): "every mutation is one IndexedDB transaction (atomic by construction)", and
 * "every mutation bumps a per-document `revision` counter".
 *
 * Revisions are persisted here and never in the manifest: a revision that restarted at 0 on reopen would let an
 * `expectedRevision` captured before a reload silently match a document that had moved on. The `expectedRevision` guard
 * lives inside the write transaction, because a check before it opens is a check-then-act race with a second tab.
 */

import { agentFileTexts, hasAgentFiles, parseAgentFiles, type AgentFiles } from '../agent-files.js';
import {
  CODEX_DETAILS_FORMAT_VERSION,
  CODEX_RELATIONS_FORMAT_VERSION,
  CODEX_REFERENCES_FORMAT_VERSION,
  CODEX_TYPES_FORMAT_VERSION,
  requiredManifestVersion,
  type Manifest,
} from '../manifest.js';
import { createProjectState, rebuildDerived, type ProjectState } from '../state.js';
import {
  AGENT_SESSION_PROJECT_INDEX,
  AGENT_SESSION_STORE,
  CODEX_DETAILS_RUNTIME_DB_VERSION,
  CODEX_REFERENCES_RUNTIME_DB_VERSION,
  CODEX_RELATIONS_RUNTIME_DB_VERSION,
  CODEX_TYPES_RUNTIME_DB_VERSION,
  DOCUMENT_PROJECT_INDEX,
  DOCUMENT_STORE,
  DocumentExistsError,
  GOAL_RUN_PROJECT_INDEX,
  GOAL_RUN_STORE,
  PROJECT_STORE,
  ProjectNotFoundError,
  ProjectWriteConflictError,
  RUN_EVENT_RUN_INDEX,
  RUN_EVENT_STORE,
  RUN_PROJECT_INDEX,
  RUN_STORE,
  RUNTIME_DB_VERSION,
  RevisionConflictError,
  SESSION_PROJECT_INDEX,
  SESSION_STORE,
  SNAPSHOT_PROJECT_INDEX,
  SNAPSHOT_STORE,
  SOURCE_ARTIFACT_PROJECT_INDEX,
  SOURCE_ARTIFACT_STORE,
  SOURCE_ARTIFACTS_RUNTIME_DB_VERSION,
  createSourceArtifactStore,
  documentKey,
  type DocumentRow,
  type ProjectRow,
  type RuntimeStore,
} from './schema.js';
import {
  after,
  deleteByIndex,
  getOrFail,
  getProjectOrFail,
  guarded,
  runtimeHandles,
  transact,
  transactionWithUpgrade,
  type TransactionBody,
} from './transact.js';

type FileMap = ReadonlyMap<string, readonly { readonly path: string; readonly bytes: Uint8Array }[]>;

/** Files grouped by folder as a row stores them: `<folder>/<path>` to bytes, copied. */
export function flattenFiles(groups: FileMap): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  for (const [folder, list] of groups) for (const file of list) files[`${folder}/${file.path}`] = file.bytes.slice();
  return files;
}

/** The inverse of {@link flattenFiles}, into `into`, each folder's files sorted by path. */
function groupFiles(files: Record<string, Uint8Array> | undefined, into: Map<string, { path: string; bytes: Uint8Array }[]>): void {
  for (const [path, bytes] of Object.entries(files ?? {})) {
    const slash = path.indexOf('/');
    const folder = path.slice(0, slash);
    const list = into.get(folder) ?? [];
    list.push({ path: path.slice(slash + 1), bytes: bytes.slice() });
    into.set(folder, list);
  }
  for (const list of into.values()) list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The agent files as a row stores them: the texts by path, and the paths held back. Neither key when there are none. */
export function agentFilesRowOf(files: AgentFiles): Pick<ProjectRow, 'agentFiles' | 'agentFilesUnreadable'> {
  return {
    ...(hasAgentFiles(files) ? { agentFiles: agentFileTexts(files) } : {}),
    ...(files.unreadable.length === 0 ? {} : { agentFilesUnreadable: [...files.unreadable] }),
  };
}

/** The row fields a state owns besides its manifest: what the load declined, the skills, the carried extensions, the agent files. */
function stateRowFields(state: ProjectState): Partial<ProjectRow> {
  return {
    declinedCodexFiles: [...state.declinedCodexFiles],
    declinedDocFiles: [...state.declinedDocFiles],
    declinedText: Object.fromEntries(state.declinedText),
    ...(state.skills.size === 0 ? {} : { skillFiles: flattenFiles(state.skills) }),
    ...(state.carriedExtensions.size === 0 ? {} : { carriedFiles: flattenFiles(state.carriedExtensions) }),
    ...agentFilesRowOf(state.agentFiles),
  };
}

/** What each state-owned field reads as when a row does not carry it. */
const STATE_FIELD_DEFAULTS = {
  declinedCodexFiles: [], declinedDocFiles: [], declinedText: {}, skillFiles: {}, carriedFiles: {}, agentFiles: {}, agentFilesUnreadable: [],
} as const satisfies Partial<Record<keyof ProjectRow, unknown>>;

/** The row fields a manifest write does not own, carried across from the row it replaces (a coherence set is not the manifest's). */
const CARRIED_FIELDS = [
  'declinedCodexFiles', 'declinedDocFiles', 'declinedText', 'skillFiles', 'carriedFiles', 'agentFiles', 'agentFilesUnreadable',
  'coherenceFiles', 'taskFiles',
] as const satisfies readonly (keyof ProjectRow)[];

function carriedFrom(previous: ProjectRow | undefined, fields: readonly (typeof CARRIED_FIELDS)[number][] = CARRIED_FIELDS): Partial<ProjectRow> {
  const row: Partial<Record<keyof ProjectRow, unknown>> = {};
  for (const field of fields) {
    const value = previous?.[field];
    if (value !== undefined) row[field] = Array.isArray(value) ? [...value] : { ...value };
  }
  return row as Partial<ProjectRow>;
}

/** `floors` raised to every later `[id, revision]` mark: each document's revision high-water. */
function highWater(floors: Iterable<readonly [string, number]>, ...marks: Iterable<readonly [string, number]>[]): Map<string, number> {
  const result = new Map(floors);
  for (const list of marks) for (const [id, revision] of list) result.set(id, Math.max(result.get(id) ?? 0, revision));
  return result;
}

const revisionsOf = (rows: Iterable<{ readonly id: string; readonly revision: number }>) => Array.from(rows, (row) => [row.id, row.revision] as const);

function persistedManifest(manifest: Manifest): Manifest {
  const formatVersion = requiredManifestVersion(manifest);
  return formatVersion === manifest.formatVersion ? manifest : { ...manifest, formatVersion };
}

/** The database version a manifest format needs, newest first. */
const MANIFEST_DB_VERSIONS: readonly (readonly [formatVersion: number, dbVersion: number])[] = [
  [CODEX_TYPES_FORMAT_VERSION, CODEX_TYPES_RUNTIME_DB_VERSION],
  [CODEX_RELATIONS_FORMAT_VERSION, CODEX_RELATIONS_RUNTIME_DB_VERSION],
  [CODEX_REFERENCES_FORMAT_VERSION, CODEX_REFERENCES_RUNTIME_DB_VERSION],
  [CODEX_DETAILS_FORMAT_VERSION, CODEX_DETAILS_RUNTIME_DB_VERSION],
];

function writeProjectTransaction<T>(store: RuntimeStore, manifest: Manifest, body: TransactionBody<T>, sourceArtifacts = false): Promise<T> {
  const minimum = MANIFEST_DB_VERSIONS.find(([format]) => manifest.formatVersion >= format)?.[1] ?? RUNTIME_DB_VERSION;
  return sourceArtifacts
    ? transactionWithUpgrade(store, Math.max(minimum, SOURCE_ARTIFACTS_RUNTIME_DB_VERSION), [PROJECT_STORE, DOCUMENT_STORE, SOURCE_ARTIFACT_STORE], body, createSourceArtifactStore)
    : transactionWithUpgrade(store, minimum, [PROJECT_STORE, DOCUMENT_STORE], body);
}

/** Every project id in the runtime store, sorted. */
// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------
export function listProjectIds(store: RuntimeStore): Promise<string[]> {
  return transact<string[]>(store.db, [PROJECT_STORE], 'readonly', (tx, done, fail) => {
    const request = tx.objectStore(PROJECT_STORE).getAll();
    request.onsuccess = guarded(fail, () => done((request.result as ProjectRow[]).map((row) => row.id).sort()));
  });
}

/**
 * Rebuild the in-memory project state from the runtime store.
 *
 * Revisions come back as stored, not as zero: see the module header on why a
 * reload must not restart the counter.
 */
function readProjectStateRows(store: RuntimeStore, projectId: string): Promise<ProjectState> {
  return transact<ProjectState>(store.db, [PROJECT_STORE, DOCUMENT_STORE], 'readonly', (tx, done, fail) => {
    getProjectOrFail(tx, projectId, fail, (row) => {
      const documentsRequest = tx.objectStore(DOCUMENT_STORE).index(DOCUMENT_PROJECT_INDEX).getAll(projectId);
      documentsRequest.onsuccess = guarded(fail, () => {
        const state = createProjectState(row.manifest);
        state.revisionFloors = new Map(Object.entries(row.revisionFloors ?? {}));
        for (const name of row.declinedCodexFiles ?? []) state.declinedCodexFiles.add(name);
        for (const name of row.declinedDocFiles ?? []) state.declinedDocFiles.add(name);
        for (const [path, text] of Object.entries(row.declinedText ?? {})) state.declinedText.set(path, text);
        groupFiles(row.skillFiles, state.skills);
        groupFiles(row.carriedFiles, state.carriedExtensions);
        if (row.agentFiles !== undefined || row.agentFilesUnreadable !== undefined) {
          state.agentFiles = parseAgentFiles(row.agentFiles ?? {}, row.agentFilesUnreadable ?? []).files;
        }
        for (const document of documentsRequest.result as DocumentRow[]) {
          state.revisionFloors.set(document.id, Math.max(state.revisionFloors.get(document.id) ?? 0, document.revision));
          state.documents.set(document.id, { id: document.id, body: document.body, revision: document.revision });
        }
        // §2's "loader recomputes on open if absent", and this is the *other*
        // loader. Added, and it is not a duplicate of `readProject`'s
        // call for a measured reason: a project row written by a build before
        // the counts had a producer carries `"wordCounts": {}`, so rehydrating
        // it reproduces exactly the state the artifact loader has to repair —
        // and this one was reachable without any filesystem involved at all.
        // Runs after the rows are in, for the same reason `readProject` does:
        // the documents are the input.
        // In-memory only, like every rebuild here — the durable row is written
        // by the next `commitProject`, and §2 makes the field a cache.
        rebuildDerived(state);
        done(state);
      });
    });
  });
}

/**
 * Rebuild the in-memory project state from the runtime store, including the source shelf's metadata.
 *
 * The shelf file is read after the project rows rather than in their transaction: it is an artifact row, not part of
 * the manifest/documents transaction, and no original bytes or projections are copied into the state. Both the parser
 * and the row port load on use so a project shell does not pay for the shelf before one exists.
 */
export async function readProjectState(store: RuntimeStore, projectId: string): Promise<ProjectState> {
  const state = await readProjectStateRows(store, projectId);
  if (!store.db.objectStoreNames.contains(SOURCE_ARTIFACT_STORE)) return state;
  const [{ runtimeSourceArtifactFs }, { loadSources, loadResearch }] = await Promise.all([
    import('../runtime-source-artifact-fs.js'),
    import('@caotang/sources'),
  ]);
  const shelf = await loadSources(runtimeSourceArtifactFs(store, projectId), { readOnly: true });
  if (shelf.status !== 'absent') state.sources = shelf.file;
  const research = await loadResearch(runtimeSourceArtifactFs(store, projectId), { readOnly: true });
  if (research.status !== 'absent') state.research = research.file;
  return state;
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------
export interface ProjectCommit {
  projectId: string;
  manifest: Manifest;
  /**
   * Documents this change **creates**. An entry naming a row that already exists
   * is refused — the whole commit, with `DocumentExistsError` — so no body and
   * no revision is overwritten by a call that meant to add a node.
   *
   * `writeDocumentBody` is the only writer on the **ordinary** path, and the only
   * one that *bumps* a revision; that is what makes §4's "every mutation bumps a
   * per-document revision" true where it is load-bearing — the autosave and
   * agent writes that carry an `expectedRevision`. It is **not** true of the
   * whole store, and the exception is deliberate rather than overlooked:
   * `writeProjectState` writes bodies too and *assigns* the revisions its state
   * carries, so an import moves a counter (measured: an import over a document
   * at revision 3 lands it at 1). That path's own comment carries the reason —
   * an artifact has no revision, and nothing outside this store holds a
   * captured one — so §4's sentence is exactly true of `writeDocumentBody` and
   * approximately true of the store. Do not read a rewind through the wholesale
   * path as the failure this interface is about.
   *
   * "Refused" rather than "skipped" is load-bearing, and it was chosen over the
   * quieter alternative: an entry that already exists is not a harmless repeat,
   * it is a caller that believes it is adding a document and is not. Skipping it
   * would let the commit succeed with the addition silently missing, which is
   * the failure class this store's `add`-not-`put` discipline exists to remove.
   */
  createDocuments?: readonly { id: string; body?: string }[];
  /** Document ids whose node left the tree. Their rows go with them. */
  removeDocumentIds?: readonly string[];
  now?: Date;
}

/**
 * Commit a structural change — the manifest plus the document rows it creates and removes — in one transaction over both
 * object stores. The row is read first, because the fields the load owns (`ProjectRow.declinedCodexFiles` and the rest) are
 * not this commit's to clear.
 */
export function commitProject(store: RuntimeStore, commit: ProjectCommit): Promise<void> {
  const storedAt = (commit.now ?? new Date()).toISOString();
  const manifest = persistedManifest(commit.manifest);
  return writeProjectTransaction<void>(store, manifest, (tx, _done, fail) => {
    const projects = tx.objectStore(PROJECT_STORE);
    const documents = tx.objectStore(DOCUMENT_STORE);
    // The row is read before it is written for one reason: `declinedCodexFiles`
    // belongs to the *load*, not to this commit. A structural commit carries a
    // manifest and nothing else, so a blind `put` would clear the record of
    // which `codex/*.md` files the loader could not read — and the next
    // artifact write would prune them, which is the exact data loss
    // `ProjectRow.declinedCodexFiles` exists to prevent. Read and write stay in
    // one transaction, so there is no window between them.
    const existingRequest = projects.get(commit.projectId);
    existingRequest.onsuccess = guarded(fail, () => {
      const previous = existingRequest.result as ProjectRow | undefined;
      const floors = { ...previous?.revisionFloors };
      const row: ProjectRow = { id: commit.projectId, manifest, storedAt, revisionFloors: floors, ...carriedFrom(previous) };
      for (const doc of commit.createDocuments ?? []) {
        // `add`, not `put`: a taken id refuses (and aborts) the whole commit instead of replacing a body and its revision.
        // `add`, not `put`. A `put` at a key that is taken overwrites the row, so a
        // `createDocuments` entry naming a document that already exists would
        // replace its body and restart its revision at 0 — the one failure
        // the counter exists to prevent, and the exact opposite of what this
        // interface's own comment promises its callers.
        // `sessions.jsonl` makes the same move, where a `put` would have
        // rewritten a line in a file that is append-only by definition. The point in
        // both cases is that the rule becomes **a constraint the runtime
        // enforces** rather than a check this function might forget or
        // reorder — the same reason the permission gate puts hard-deny ahead of the
        // inheritance branch instead of inside it.
        // The refusal aborts the transaction, so the manifest swap staged
        // here, the other rows this commit creates and every id it removes go
        // with it. That is §4's "one transaction (atomic by construction)"
        // doing the work: a refused create cannot leave a new manifest
        // attached to a half-created document.
        const floor = floors[doc.id];
        const revision = floor === undefined ? 0 : floor + 1;
        floors[doc.id] = revision;
        const create = documents.add({ projectId: commit.projectId, id: doc.id, body: doc.body ?? '', revision } satisfies DocumentRow);
        create.onerror = () => {
          // `ConstraintError` is the refusal; the id is the fact the caller
          // needs. Anything else is passed through rather than relabelled,
          // because a handler that maps every failure onto one diagnosis
          // hides the next fault behind this one.
          fail(
            create.error?.name === 'ConstraintError'
              ? new DocumentExistsError(commit.projectId, doc.id)
              : (create.error ?? new Error(`could not create "${doc.id}"`)),
          );
        };
      }
      projects.put(row);
      for (const id of commit.removeDocumentIds ?? []) {
        const read = documents.get(documentKey(commit.projectId, id));
        read.onsuccess = guarded(fail, () => {
          const document = read.result as DocumentRow | undefined;
          if (document !== undefined) {
            floors[id] = Math.max(floors[id] ?? 0, document.revision);
            projects.put(row);
          }
          documents.delete(documentKey(commit.projectId, id));
        });
      }
    });
  });
}

export interface WriteDocumentOptions {
  projectId: string;
  docId: string;
  body: string;
  /**
   * [command-bus.md](docs/architecture/command-bus.md) §6's optional optimistic
   * concurrency check. Omitted means "no opinion" — a write that is not guarding
   * against a concurrent change.
   *
   * The user typing path does **not** omit it, despite this looking like a
   * single-writer app where a guard has nothing to catch:
   * [editor-engine.md](docs/architecture/editor-engine.md) §9 is explicit that
   * "autosave flushes carry the revision they were based on", so the autosave
   * scheduler always supplies one. Omitting it there would make the counter
   * inert for the only writer that runs while the user is not looking, which is
   * exactly the window a second tab gets. See `runtime/autosave.ts`.
   */
  expectedRevision?: number;
}

export interface WriteDocumentResult {
  /** The revision after the write: above the retained floor, or unchanged for a no-op. */
  revision: number;
  /** False when the body was already exactly this, so no revision was burned. */
  changed: boolean;
}

/**
 * Write a document body and bump its revision — one transaction, one row.
 *
 * The read that the `expectedRevision` guard needs happens *inside* this
 * transaction. That is the whole reason this function exists separately from
 * `commitProject`: the check and the write it guards must not be separated by a
 * task boundary, or a second tab can slip a write between them and the check
 * protects nothing.
 */
export function writeDocumentBody(store: RuntimeStore, options: WriteDocumentOptions): Promise<WriteDocumentResult> {
  const { projectId, docId } = options;
  return transact<WriteDocumentResult>(store.db, [PROJECT_STORE, DOCUMENT_STORE], 'readwrite', (tx, done, fail) => {
    const notFound = (): Error => new ProjectNotFoundError(`${projectId}/${docId} — no document row to write`);
    getOrFail<DocumentRow>(tx, DOCUMENT_STORE, documentKey(projectId, docId), fail, notFound, (row, documents) => {
      if (options.expectedRevision !== undefined && row.revision !== options.expectedRevision) {
        fail(new RevisionConflictError(docId, options.expectedRevision, row.revision));
        return;
      }
      if (row.body === options.body) {
        // An identical write is not a mutation, so it does not bump (§4).
        done({ revision: row.revision, changed: false });
        return;
      }
      getProjectOrFail(tx, projectId, fail, (project, projects) => {
        const floor = project.revisionFloors?.[docId] ?? 0;
        const next: DocumentRow = { ...row, body: options.body, revision: Math.max(row.revision, floor) + 1 };
        documents.put(next);
        projects.put({ ...project, revisionFloors: { ...project.revisionFloors, [docId]: Math.max(floor, next.revision) } });
        done({ revision: next.revision, changed: true });
      });
    });
  });
}

export interface WriteProjectStateResult {
  /** Rows dropped because their document is no longer in the state. */
  removedDocumentIds: string[];
}

/** Whether the stored rows are still the state `expected` describes: the restore's guard against a concurrent write. */
function storedAsExpected(
  previous: ProjectRow | undefined,
  existing: readonly DocumentRow[],
  expected: ProjectState,
  expectedCoherence: string | null | undefined,
): boolean {
  if (previous === undefined || JSON.stringify(previous.manifest) !== JSON.stringify(persistedManifest(expected.manifest))) return false;
  const expectedFloors = highWater(expected.revisionFloors ?? [], revisionsOf(expected.documents.values()));
  const actualFloors = highWater(Object.entries(previous.revisionFloors ?? {}), revisionsOf(existing));
  if (actualFloors.size !== expectedFloors.size || ![...actualFloors].every(([id, revision]) => expectedFloors.get(id) === revision)) return false;
  const expectedRow = stateRowFields(expected);
  for (const [field, empty] of Object.entries(STATE_FIELD_DEFAULTS) as [keyof typeof STATE_FIELD_DEFAULTS, unknown][]) {
    if (JSON.stringify(previous[field] ?? empty) !== JSON.stringify(expectedRow[field] ?? empty)) return false;
  }
  return existing.length === expected.documents.size
    && existing.every((row) => {
      const doc = expected.documents.get(row.id);
      return doc !== undefined && doc.body === row.body && doc.revision === row.revision;
    })
    && (expectedCoherence === undefined || (previous.coherenceFiles?.['coherence.json'] ?? null) === expectedCoherence);
}

/**
 * Replace a project's stored state wholesale — the ingest and export path. The *state* says what the revisions are: an
 * artifact carries none, so an import starts every document at 0. The reconcile is exact — a row whose document is absent
 * is removed and reported, or the next export would resurrect a document the author deleted.
 */
export async function writeProjectState(
  store: RuntimeStore,
  state: ProjectState,
  options: { now?: Date; expected?: ProjectState; expectedCoherence?: string | null; coherence?: string } = {},
): Promise<WriteProjectStateResult> {
  const projectId = state.manifest.project.id;
  const storedAt = (options.now ?? new Date()).toISOString();
  const manifest = persistedManifest(state.manifest);
  const sourceShelf = state.sources === undefined
    ? undefined
    : await (await import('../runtime-source-shelf.js')).plan(store, projectId, state.sources);
  const researchRecord = state.research === undefined
    ? undefined
    : await (await import('../runtime-research.js')).planResearch(store, projectId, state.research);
  return writeProjectTransaction<WriteProjectStateResult>(
    store,
    manifest,
    (tx, done, fail) => {
      const projects = tx.objectStore(PROJECT_STORE);
      const documents = tx.objectStore(DOCUMENT_STORE);
      const project: ProjectRow = { id: projectId, manifest, storedAt, ...stateRowFields(state) };
      // The coherence set is not in the state, so the row keeps the one it held (ProjectRow.coherenceFiles). The read
      // comes first in this transaction, so the put that follows it sees the row as it was.
      const previousRequest = projects.get(projectId);
      previousRequest.onsuccess = guarded(fail, () => {
        const previous = previousRequest.result as ProjectRow | undefined;
        const existingRequest = documents.index(DOCUMENT_PROJECT_INDEX).getAll(projectId);
        existingRequest.onsuccess = guarded(fail, () => {
          const existing = existingRequest.result as DocumentRow[];
          if (options.expected !== undefined && !storedAsExpected(previous, existing, options.expected, options.expectedCoherence)) {
            fail(new ProjectWriteConflictError());
            return;
          }
          // The coherence and task sets are not in the state, so the row keeps the ones it held.
          Object.assign(project, carriedFrom(previous, ['coherenceFiles', 'taskFiles']));
          if (options.coherence !== undefined) project.coherenceFiles = { ...project.coherenceFiles, 'coherence.json': options.coherence };
          const marks = revisionsOf([...existing, ...state.documents.values()]);
          project.revisionFloors = Object.fromEntries(highWater(Object.entries(previous?.revisionFloors ?? {}), state.revisionFloors ?? [], marks));
          projects.put(project);

          for (const record of state.documents.values()) {
            documents.put({ projectId, id: record.id, body: record.body, revision: record.revision } satisfies DocumentRow);
          }
          const removed: string[] = [];
          for (const row of existing) {
            if (state.documents.has(row.id)) continue;
            removed.push(row.id);
            documents.delete(documentKey(projectId, row.id));
          }
          const finish = () => done({ removedDocumentIds: removed.sort() });
          const afterResearch = () => {
            if (researchRecord === undefined) finish();
            else researchRecord.apply(tx, projectId, finish, fail);
          };
          if (sourceShelf === undefined) afterResearch();
          else sourceShelf.apply(tx, projectId, afterResearch, fail);
        });
      });
    },
    state.sources !== undefined || state.research !== undefined,
  );
}

/**
 * The stores a project's rows live in, by their project index. Snapshots go with the project in the same transaction
 * (§5.1 rule 6), and so do its agent runs and their events (agent-harness §5.1): both hold the writer's own text.
 */
const PROJECT_INDEXES: readonly (readonly [store: string, index: string])[] = [
  [DOCUMENT_STORE, DOCUMENT_PROJECT_INDEX],
  [SESSION_STORE, SESSION_PROJECT_INDEX],
  [SNAPSHOT_STORE, SNAPSHOT_PROJECT_INDEX],
  [AGENT_SESSION_STORE, AGENT_SESSION_PROJECT_INDEX],
  [GOAL_RUN_STORE, GOAL_RUN_PROJECT_INDEX],
];

/** Drop a project and all of its rows — one transaction over every store the project can use. */
export function deleteProject(store: RuntimeStore, projectId: string): Promise<boolean> {
  const connection = runtimeHandles.get(store);
  const pending = connection?.upgrading ?? connection?.deleting?.get(projectId);
  if (pending !== undefined) return after(pending, () => deleteProject(store, projectId));
  const indexes = store.db.objectStoreNames.contains(SOURCE_ARTIFACT_STORE)
    ? [...PROJECT_INDEXES, [SOURCE_ARTIFACT_STORE, SOURCE_ARTIFACT_PROJECT_INDEX] as const]
    : PROJECT_INDEXES;
  const storeNames = [PROJECT_STORE, RUN_STORE, RUN_EVENT_STORE, ...indexes.map(([name]) => name)];
  const running = transact<boolean>(store.db, storeNames, 'readwrite', (tx, done, fail) => {
    const projects = tx.objectStore(PROJECT_STORE);
    const existing = projects.get(projectId);
    existing.onsuccess = guarded(fail, () => {
      done(existing.result !== undefined);
      projects.delete(projectId);
      for (const [name, index] of indexes) deleteByIndex(tx, name, index, projectId, fail);
      deleteByIndex(tx, RUN_STORE, RUN_PROJECT_INDEX, projectId, fail, (runIds) => {
        for (const runId of runIds) deleteByIndex(tx, RUN_EVENT_STORE, RUN_EVENT_RUN_INDEX, runId, fail);
      });
    });
  });
  if (connection === undefined) return running;
  const deletions = connection.deleting ?? new Map<string, Promise<unknown>>();
  connection.deleting = deletions;
  const deleting = running.finally(() => {
    deletions.delete(projectId);
    if (deletions.size === 0) delete connection.deleting;
  });
  deletions.set(projectId, deleting);
  return deleting;
}
