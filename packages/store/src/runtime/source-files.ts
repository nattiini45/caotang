/**
 * Source artifact rows in the runtime store — sources-and-evidence.md §2.2. Kept beside the runtime store rather than inside it
 * so a project shell does not pay for the byte-row operations until a source shelf is opened or adopted.
 */

import {
  PROJECT_STORE,
  SOURCE_ARTIFACT_PROJECT_INDEX,
  SOURCE_ARTIFACT_STORE,
  SOURCE_ARTIFACTS_RUNTIME_DB_VERSION,
  ProjectNotFoundError,
  createSourceArtifactStore,
  guarded,
  runtimeHandles,
  transact,
  transactionWithUpgrade,
  type RuntimeStore,
  type SourceArtifactRow,
  type TransactionBody,
} from './store.js';

function writeSourceFilesTransaction<T>(store: RuntimeStore, body: TransactionBody<T>): Promise<T> {
  return transactionWithUpgrade(store, SOURCE_ARTIFACTS_RUNTIME_DB_VERSION, [PROJECT_STORE, SOURCE_ARTIFACT_STORE], body, createSourceArtifactStore);
}

/** The project's source artifact set, by path and as bytes. */
export function readSourceFiles(store: RuntimeStore, projectId: string): Promise<Record<string, Uint8Array>> {
  const upgrading = runtimeHandles.get(store)?.upgrading;
  if (upgrading !== undefined) return upgrading.then(() => readSourceFiles(store, projectId), () => readSourceFiles(store, projectId));
  if (!store.db.objectStoreNames.contains(SOURCE_ARTIFACT_STORE)) {
    // A database that has no artifact store cannot hold source artifacts, so a read must not write a schema migration.
    return readProjectPresence(store, projectId, {});
  }
  return transact<Record<string, Uint8Array>>(store.db, [PROJECT_STORE, SOURCE_ARTIFACT_STORE], 'readonly', (tx, done, fail) => {
    const request = tx.objectStore(PROJECT_STORE).get(projectId);
    request.onsuccess = guarded(fail, () => {
      if (request.result === undefined) {
        fail(new ProjectNotFoundError(projectId));
        return;
      }
      const artifactsRequest = tx.objectStore(SOURCE_ARTIFACT_STORE).index(SOURCE_ARTIFACT_PROJECT_INDEX).getAll(projectId);
      artifactsRequest.onsuccess = guarded(fail, () => {
        done(Object.fromEntries((artifactsRequest.result as SourceArtifactRow[]).map((row) => [row.path, new Uint8Array(row.bytes)])));
      });
    });
  });
}

/** One artifact mutation whose byte writes and removals land in the same transaction. */
export interface SourceFileBatch {
  readonly writes?: Readonly<Record<string, Uint8Array>>;
  readonly removals?: readonly string[];
}

/**
 * One batch named the same path in both its writes and its removals. The two halves would contradict each other in the
 * same transaction, so the batch is refused whole and the error names the path.
 */
export class SourceFileBatchOverlapError extends Error {
  constructor(readonly path: string) {
    super(`a source file batch cannot write and remove the same path: ${path}`);
    this.name = 'SourceFileBatchOverlapError';
  }
}

function readProjectPresence<T>(store: RuntimeStore, projectId: string, empty: T): Promise<T> {
  return transact<T>(store.db, [PROJECT_STORE], 'readonly', (tx, done, fail) => {
    const request = tx.objectStore(PROJECT_STORE).get(projectId);
    request.onsuccess = guarded(fail, () => {
      if (request.result === undefined) fail(new ProjectNotFoundError(projectId));
      else done(empty);
    });
  });
}

/** One source artifact's bytes, or `undefined` when the project does not hold that path. */
export function readSourceFile(store: RuntimeStore, projectId: string, path: string): Promise<Uint8Array | undefined> {
  const upgrading = runtimeHandles.get(store)?.upgrading;
  if (upgrading !== undefined) return upgrading.then(() => readSourceFile(store, projectId, path), () => readSourceFile(store, projectId, path));
  if (!store.db.objectStoreNames.contains(SOURCE_ARTIFACT_STORE)) return readProjectPresence(store, projectId, undefined);
  return transact<Uint8Array | undefined>(store.db, [PROJECT_STORE, SOURCE_ARTIFACT_STORE], 'readonly', (tx, done, fail) => {
    const request = tx.objectStore(PROJECT_STORE).get(projectId);
    request.onsuccess = guarded(fail, () => {
      if (request.result === undefined) {
        fail(new ProjectNotFoundError(projectId));
        return;
      }
      const artifactRequest = tx.objectStore(SOURCE_ARTIFACT_STORE).get([projectId, path]);
      artifactRequest.onsuccess = guarded(fail, () => {
        const row = artifactRequest.result as SourceArtifactRow | undefined;
        done(row === undefined ? undefined : new Uint8Array(row.bytes));
      });
    });
  });
}

/** The project's source artifact paths, sorted, without reading the artifacts' bytes. */
export function listSourceFilePaths(store: RuntimeStore, projectId: string): Promise<string[]> {
  const upgrading = runtimeHandles.get(store)?.upgrading;
  if (upgrading !== undefined) return upgrading.then(() => listSourceFilePaths(store, projectId), () => listSourceFilePaths(store, projectId));
  if (!store.db.objectStoreNames.contains(SOURCE_ARTIFACT_STORE)) return readProjectPresence(store, projectId, []);
  return transact<string[]>(store.db, [PROJECT_STORE, SOURCE_ARTIFACT_STORE], 'readonly', (tx, done, fail) => {
    const request = tx.objectStore(PROJECT_STORE).get(projectId);
    request.onsuccess = guarded(fail, () => {
      if (request.result === undefined) {
        fail(new ProjectNotFoundError(projectId));
        return;
      }
      const keysRequest = tx.objectStore(SOURCE_ARTIFACT_STORE).index(SOURCE_ARTIFACT_PROJECT_INDEX).getAllKeys(projectId);
      keysRequest.onsuccess = guarded(fail, () => {
        done((keysRequest.result as [string, string][]).map((key) => key[1]).sort());
      });
    });
  });
}

function writeCopiedSourceFileBatch(store: RuntimeStore, projectId: string, copied: Required<SourceFileBatch>): Promise<void> {
  const deleting = runtimeHandles.get(store)?.deleting?.get(projectId);
  if (deleting !== undefined) return deleting.then(() => writeCopiedSourceFileBatch(store, projectId, copied), () => writeCopiedSourceFileBatch(store, projectId, copied));
  return writeSourceFilesTransaction<void>(store, (tx, done, fail) => {
    const projects = tx.objectStore(PROJECT_STORE);
    const artifacts = tx.objectStore(SOURCE_ARTIFACT_STORE);
    const request = projects.get(projectId);
    request.onsuccess = guarded(fail, () => {
      if (request.result === undefined) {
        fail(new ProjectNotFoundError(projectId));
        return;
      }
      for (const path of copied.removals) artifacts.delete([projectId, path]);
      for (const [path, bytes] of Object.entries(copied.writes)) artifacts.put({ projectId, path, bytes } satisfies SourceArtifactRow);
      done(undefined);
    });
  });
}

/** Writes and removes the named artifacts in one transaction. A path may not be in both halves of the batch; one that is refuses the batch with {@link SourceFileBatchOverlapError}. */
export function writeSourceFileBatch(store: RuntimeStore, projectId: string, batch: SourceFileBatch): Promise<void> {
  const writes = Object.fromEntries(Object.entries(batch.writes ?? {}).map(([path, bytes]) => [path, new Uint8Array(bytes)]));
  const removals = [...new Set(batch.removals ?? [])];
  const upgrading = runtimeHandles.get(store)?.upgrading;
  if (upgrading !== undefined) return upgrading.then(() => writeSourceFileBatch(store, projectId, { writes, removals }), () => writeSourceFileBatch(store, projectId, { writes, removals }));
  if (Object.keys(writes).length === 0 && removals.length === 0) return readProjectPresence(store, projectId, undefined);
  for (const path of removals) {
    if (Object.hasOwn(writes, path)) return Promise.reject(new SourceFileBatchOverlapError(path));
  }
  return writeCopiedSourceFileBatch(store, projectId, { writes, removals });
}

/** Writes one source artifact without touching the project's other artifact rows. */
export function writeSourceFile(store: RuntimeStore, projectId: string, path: string, bytes: Uint8Array): Promise<void> {
  return writeSourceFileBatch(store, projectId, { writes: { [path]: bytes } });
}

/** Removes one source artifact without touching the project's other artifact rows. */
export function deleteSourceFile(store: RuntimeStore, projectId: string, path: string): Promise<void> {
  return writeSourceFileBatch(store, projectId, { removals: [path] });
}

/**
 * Replaces the project's source artifact set with `files`, whole, in one transaction over its artifact rows.
 * The module's own save rotates recovery generations, so a partial write would tear the set it is meant to protect.
 */
export function writeSourceFiles(store: RuntimeStore, projectId: string, files: Readonly<Record<string, Uint8Array>>): Promise<void> {
  // Copy before the first asynchronous transaction step: bytes the caller mutates after this call must not be the bytes the write captures.
  const copied = Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, new Uint8Array(bytes)]));
  return writeCopiedSourceFiles(store, projectId, copied);
}

function writeCopiedSourceFiles(store: RuntimeStore, projectId: string, copied: Readonly<Record<string, Uint8Array>>): Promise<void> {
  const deleting = runtimeHandles.get(store)?.deleting?.get(projectId);
  if (deleting !== undefined) return deleting.then(() => writeCopiedSourceFiles(store, projectId, copied), () => writeCopiedSourceFiles(store, projectId, copied));
  return writeSourceFilesTransaction<void>(store, (tx, done, fail) => {
    const projects = tx.objectStore(PROJECT_STORE);
    const artifacts = tx.objectStore(SOURCE_ARTIFACT_STORE);
    const request = projects.get(projectId);
    request.onsuccess = guarded(fail, () => {
      if (request.result === undefined) {
        fail(new ProjectNotFoundError(projectId));
        return;
      }
      const existingRequest = artifacts.index(SOURCE_ARTIFACT_PROJECT_INDEX).getAll(projectId);
      existingRequest.onsuccess = guarded(fail, () => {
        for (const row of existingRequest.result as SourceArtifactRow[]) {
          if (!Object.hasOwn(copied, row.path)) artifacts.delete([projectId, row.path]);
        }
        for (const [path, bytes] of Object.entries(copied)) artifacts.put({ projectId, path, bytes } satisfies SourceArtifactRow);
        done(undefined);
      });
    });
  });
}

