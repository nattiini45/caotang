/**
 * The rows beside a project's manifest — [project-format.md §4](docs/architecture/project-format.md): the artifact sets the
 * project row carries (coherence, tasks, skills, agent files), the `sessions.jsonl` log, and the §5.1 body snapshots. Each
 * write is one transaction that touches neither the manifest nor the bodies.
 */

import type { AgentFiles } from '../agent-files.js';
import { assertSessionRecord, type SessionRecord } from '../sessions.js';
import {
  SESSION_PROJECT_INDEX,
  SESSION_STORE,
  SNAPSHOT_PROJECT_INDEX,
  SNAPSHOT_STORE,
  SnapshotExistsError,
  type ProjectRow,
  type RuntimeStore,
  type SessionRow,
  type SnapshotRow,
} from './schema.js';
import { addNew, getAllByIndex, readByIndex, readProjectRow, transact, updateProjectRow } from './transact.js';
import { agentFilesRowOf, flattenFiles } from './project-state.js';

/** The project row without `fields`, so a set written empty leaves no key behind. */
function without(row: ProjectRow, ...fields: (keyof ProjectRow)[]): ProjectRow {
  const next = { ...row };
  for (const field of fields) delete next[field];
  return next;
}

/**
 * The project's coherence artifact set, by path (ProjectRow.coherenceFiles). A project with no set reads as none, which is
 * the empty file the coherence module starts from; a project that is not in the store at all is an error, since there is
 * nothing to attach a set to.
 */
export function readCoherenceFiles(store: RuntimeStore, projectId: string): Promise<Record<string, string>> {
  return readProjectRow(store, projectId, (row) => ({ ...(row.coherenceFiles ?? {}) }));
}

/**
 * Replaces the project's coherence artifact set with `files` (ProjectRow.coherenceFiles). It rewrites the whole set, because
 * the module's own save rotates snapshots, so a partial write would tear the set it is meant to protect. The manifest and
 * the bodies are not touched: this is one `put` of the project row, read and written in one transaction.
 */
export function writeCoherenceFiles(store: RuntimeStore, projectId: string, files: Readonly<Record<string, string>>): Promise<void> {
  return updateProjectRow(store, projectId, (row) => ({ ...row, coherenceFiles: { ...files } }));
}

/** The project's recurring-tasks artifact set, by path (ProjectRow.taskFiles), read as {@link readCoherenceFiles} reads its set. */
export function readTaskFiles(store: RuntimeStore, projectId: string): Promise<Record<string, string>> {
  return readProjectRow(store, projectId, (row) => ({ ...(row.taskFiles ?? {}) }));
}

/** Replaces the project's recurring-tasks artifact set with `files` (ProjectRow.taskFiles), whole, in one read-and-put transaction. */
export function writeTaskFiles(store: RuntimeStore, projectId: string, files: Readonly<Record<string, string>>): Promise<void> {
  return updateProjectRow(store, projectId, (row) => ({ ...row, taskFiles: { ...files } }));
}

/**
 * Replaces the project's skills with `skills` (ProjectRow.skillFiles): one `put` of the project row, read and written in one
 * transaction. The manifest and the bodies are not touched, so a change to a skill does not restate the manuscript.
 */
export function writeProjectSkills(
  store: RuntimeStore,
  projectId: string,
  skills: ReadonlyMap<string, readonly { readonly path: string; readonly bytes: Uint8Array }[]>,
): Promise<void> {
  const files = flattenFiles(skills);
  return updateProjectRow(store, projectId, (row) => ({
    ...without(row, 'skillFiles'),
    ...(Object.keys(files).length > 0 ? { skillFiles: files } : {}),
  }));
}

/**
 * Replaces the project's agent files with `files` (ProjectRow.agentFiles): one `put` of the project row, read and written in one transaction.
 * The manifest and the bodies are not touched, so a change to the writer's instructions or a memory note does not restate the manuscript.
 */
export function writeProjectAgentFiles(store: RuntimeStore, projectId: string, files: AgentFiles): Promise<void> {
  return updateProjectRow(store, projectId, (row) => ({ ...without(row, 'agentFiles', 'agentFilesUnreadable'), ...agentFilesRowOf(files) }));
}

/**
 * Append one line to a project's session log — one transaction, one `add`.
 *
 * §4: "`sessions.jsonl` — append-only, never rewritten, survives everything
 * except full folder loss." Two parts of that sentence are load-bearing here and
 * neither is about timing.
 *
 * **The line number is read inside this transaction.** Choosing the index in
 * JavaScript and then opening a transaction is the check-then-act race with a
 * different payload: two sessions ended in the same tick would both compute
 * "next is 4", and the second would either overwrite the first's line or fail.
 * The read and the write belong together, and the directional readwrite
 * serialization already in the binding is what makes the second one wait rather
 * than race.
 *
 * **`add`, not `put`.** A put at a taken index overwrites a line, which is the
 * one thing the format forbids, and it would do it silently. `add` refuses the
 * duplicate key, so "never rewritten" is a property of the store call rather than
 * a promise in a comment — the class of bug this log exists to avoid, turned
 * into a constraint the runtime enforces.
 *
 * The record is validated *before* the transaction opens: a line no reader
 * accepts is worse than a refused write, because it would be skipped silently by
 * every future read of this project's history.
 */
export async function appendSession(
  store: RuntimeStore,
  request: { projectId: string; record: SessionRecord },
): Promise<void> {
  // `async` so a refused record *rejects* rather than throwing out of the call:
  // every other failure of a store write arrives as a rejection, and a caller
  // that chains `.catch` (or `Promise.all` over several appends) must not have to
  // know that this one validation happens before the promise exists.
  assertSessionRecord(request.record, 'appendSession');
  return transact<void>(store.db, [SESSION_STORE], 'readwrite', (tx, done, fail) => {
    getAllByIndex<SessionRow>(tx, SESSION_STORE, SESSION_PROJECT_INDEX, request.projectId, fail, (rows, sessions) => {
      // Highest index plus one, not the row count: a log with a gap must not have its later lines overwritten.
      // remaining lines overwritten by a line numbered from zero.
      const next = rows.reduce((max, row) => (row.index > max ? row.index : max), -1) + 1;
      sessions.add({ projectId: request.projectId, index: next, record: request.record } satisfies SessionRow);
      done();
    });
  });
}

/** Every session line of a project, in the order they were appended: the primary key is `[projectId, index]`. */
/**
 * Every session line of a project, in the order they were appended.
 *
 * Order is the log: §4's `endedAt`-per-line consumers ([goals-progress.md
 * §2.1](docs/architecture/goals-progress.md)) sum a day, and
 * [goals-progress.md §9](docs/architecture/goals-progress.md) reconstructs a
 * history from these lines, so an out-of-order read is a wrong number rather
 * than a cosmetic one. The index `getAll` returns rows in primary-key order, and
 * the primary key is `[projectId, index]`.
 */
export async function readSessions(store: RuntimeStore, projectId: string): Promise<SessionRecord[]> {
  return (await readByIndex<SessionRow>(store, SESSION_STORE, SESSION_PROJECT_INDEX, projectId)).map((row) => row.record);
}

/**
 * Capture one §5.1 checkpoint snapshot — one transaction, one `add`.
 *
 * **Two mechanisms hold rule 4's dedupe, and no test can tell which one did.**
 * The key carries the revision, so a `put` at a taken key would silently replace
 * a body a checkpoint is relying on; the in-transaction `get` below refuses it
 * first, and `add` would refuse it too. **Measured both ways, and
 * the asymmetry is the point:** reverting `add` to `put` leaves all 27 tests in
 * `compensable.test.ts` green, and neutralising the `get` leaves exactly one
 * failing — the same test. Either mechanism alone is sufficient, so each masks
 * the other and neither is load-bearing on its own. Keep both; do not cite one of
 * them as the guard.
 *
 * The *named* refusal (`SnapshotExistsError`) is the `get`'s, not `add`'s — `add`
 * would abort the transaction with a raw `ConstraintError`. That is why both are
 * here: the `get` names the row, `add` refuses it whatever the read says.
 *
 * **What this refuses, exactly: a second capture at a revision already held.**
 * The body is validated for nothing else — no size limit (rule 1 is "full bodies,
 * not deltas"), and **no check that the document has a row**. Measured: a
 * capture for a `docId` with no row is accepted and persisted, because the
 * transaction spans `[SNAPSHOT_STORE]` alone. The bus path cannot reach that
 * (commands.ts's `requireDocument` throws first), but this function is exported
 * from the package, so a retention or recovery caller can. Whether a snapshot
 * naming no document is a refusal worth having is a separate decision; the
 * guarantee here is only the dedupe, and only that is tested.
 */
export async function writeBodySnapshot(
  store: RuntimeStore,
  snapshot: Omit<SnapshotRow, 'projectId'> & { projectId: string },
): Promise<void> {
  return addNew(store, SNAPSHOT_STORE, [snapshot.projectId, snapshot.docId, snapshot.revision], snapshot satisfies SnapshotRow,
    () => new SnapshotExistsError(snapshot.projectId, snapshot.docId, snapshot.revision));
}

/**
 * Every snapshot of one project, in primary-key order — `[projectId, docId,
 * revision]`, so grouped by document and ascending by revision within it.
 *
 * That order is what the retention sweep needs, and it is the order the *key*
 * already has: no sort is performed here, because a sort the caller cannot see
 * is a second definition of the same ordering.
 */
export function readBodySnapshots(store: RuntimeStore, projectId: string): Promise<SnapshotRow[]> {
  return readByIndex<SnapshotRow>(store, SNAPSHOT_STORE, SNAPSHOT_PROJECT_INDEX, projectId);
}
