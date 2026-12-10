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
import { guarded, readProjectRow, transact, updateProjectRow } from './transact.js';
import { agentFilesRowOf, flattenFiles } from './project-state.js';

/** The project row without `fields`, so a set written empty leaves no key behind. */
function without(row: ProjectRow, ...fields: (keyof ProjectRow)[]): ProjectRow {
  const next = { ...row };
  for (const field of fields) delete next[field];
  return next;
}

/**
 * The project's coherence artifact set, by path (`ProjectRow.coherenceFiles`). A project with no set reads as none; a project
 * not in the store is `ProjectNotFoundError`, since there is nothing to attach a set to.
 */
export function readCoherenceFiles(store: RuntimeStore, projectId: string): Promise<Record<string, string>> {
  return readProjectRow(store, projectId, (row) => ({ ...(row.coherenceFiles ?? {}) }));
}

/** Replaces the coherence artifact set whole: the module's save rotates snapshots, so a partial write would tear the set. */
export function writeCoherenceFiles(store: RuntimeStore, projectId: string, files: Readonly<Record<string, string>>): Promise<void> {
  return updateProjectRow(store, projectId, (row) => ({ ...row, coherenceFiles: { ...files } }));
}

/** The project's recurring-tasks artifact set, by path (`ProjectRow.taskFiles`), read as {@link readCoherenceFiles} reads its set. */
export function readTaskFiles(store: RuntimeStore, projectId: string): Promise<Record<string, string>> {
  return readProjectRow(store, projectId, (row) => ({ ...(row.taskFiles ?? {}) }));
}

/** Replaces the recurring-tasks artifact set with `files`, whole. */
export function writeTaskFiles(store: RuntimeStore, projectId: string, files: Readonly<Record<string, string>>): Promise<void> {
  return updateProjectRow(store, projectId, (row) => ({ ...row, taskFiles: { ...files } }));
}

/** Replaces the project's skills (`ProjectRow.skillFiles`), so a change to a skill does not restate the manuscript. */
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

/** Replaces the project's agent files (`ProjectRow.agentFiles`), so a memory note does not restate the manuscript. */
export function writeProjectAgentFiles(store: RuntimeStore, projectId: string, files: AgentFiles): Promise<void> {
  return updateProjectRow(store, projectId, (row) => ({ ...without(row, 'agentFiles', 'agentFilesUnreadable'), ...agentFilesRowOf(files) }));
}

/**
 * Append one line to a project's session log — one transaction, one `add` (§4: "append-only, never rewritten"). The line
 * number is read inside the transaction, and `add` refuses a taken index, so two sessions ended in the same tick cannot
 * overwrite one another. The record is validated first, because a line no reader accepts would be skipped by every later read.
 */
export async function appendSession(
  store: RuntimeStore,
  request: { projectId: string; record: SessionRecord },
): Promise<void> {
  // `async` so a refused record rejects rather than throwing out of the call, like every other store failure.
  assertSessionRecord(request.record, 'appendSession');
  return transact<void>(store.db, [SESSION_STORE], 'readwrite', (tx, done, fail) => {
    const sessions = tx.objectStore(SESSION_STORE);
    const existing = sessions.index(SESSION_PROJECT_INDEX).getAll(request.projectId);
    existing.onsuccess = guarded(fail, () => {
      // Highest index plus one, not the row count: a log with a gap must not have its later lines overwritten.
      const next = (existing.result as SessionRow[]).reduce((max, row) => (row.index > max ? row.index : max), -1) + 1;
      sessions.add({ projectId: request.projectId, index: next, record: request.record } satisfies SessionRow);
      done();
    });
  });
}

/** Every session line of a project, in the order they were appended: the primary key is `[projectId, index]`. */
export function readSessions(store: RuntimeStore, projectId: string): Promise<SessionRecord[]> {
  return transact<SessionRecord[]>(store.db, [SESSION_STORE], 'readonly', (tx, done, fail) => {
    const request = tx.objectStore(SESSION_STORE).index(SESSION_PROJECT_INDEX).getAll(projectId);
    request.onsuccess = guarded(fail, () => done((request.result as SessionRow[]).map((row) => row.record)));
  });
}

/**
 * Capture one §5.1 checkpoint snapshot — one transaction, one `add`. Rule 4's dedupe is held twice: the in-transaction `get`
 * refuses a taken revision by name ({@link SnapshotExistsError}), and `add` would refuse it anyway. Nothing else is checked:
 * no size limit (rule 1 is "full bodies"), and no check that the document has a row.
 */
export async function writeBodySnapshot(
  store: RuntimeStore,
  snapshot: Omit<SnapshotRow, 'projectId'> & { projectId: string },
): Promise<void> {
  return transact<void>(store.db, [SNAPSHOT_STORE], 'readwrite', (tx, done, fail) => {
    const snapshots = tx.objectStore(SNAPSHOT_STORE);
    const existing = snapshots.get([snapshot.projectId, snapshot.docId, snapshot.revision]);
    existing.onsuccess = guarded(fail, () => {
      if (existing.result !== undefined) {
        fail(new SnapshotExistsError(snapshot.projectId, snapshot.docId, snapshot.revision));
        return;
      }
      snapshots.add(snapshot satisfies SnapshotRow);
      done();
    });
  });
}

/** Every snapshot of one project, in primary-key order: grouped by document and ascending by revision within it. */
export function readBodySnapshots(store: RuntimeStore, projectId: string): Promise<SnapshotRow[]> {
  return transact<SnapshotRow[]>(store.db, [SNAPSHOT_STORE], 'readonly', (tx, done, fail) => {
    const request = tx.objectStore(SNAPSHOT_STORE).index(SNAPSHOT_PROJECT_INDEX).getAll(projectId);
    request.onsuccess = guarded(fail, () => done(request.result as SnapshotRow[]));
  });
}
