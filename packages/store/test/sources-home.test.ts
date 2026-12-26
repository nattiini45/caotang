/** The runtime store's per-project home for the source shelf's artifact set (sources-and-evidence.md §2.2). */

import { afterEach, describe, expect, it } from 'vitest';
import {
  addDocument,
  createEmptyManifest,
  createProjectState,
  deleteProject,
  deleteSourceFile,
  readCoherenceFiles,
  readProjectState,
  listSourceFilePaths,
  readSourceFile,
  readSourceFiles,
  readTaskFiles,
  writeCoherenceFiles,
  writeDocumentBody,
  writeSourceFile,
  writeSourceFileBatch,
  writeSourceFiles,
  writeTaskFiles,
  MemoryArtifactFs,
  readProject,
  writeProject,
  ProjectWriteConflictError,
  SourceFileBatchOverlapError,
  type ProjectState,
  type RuntimeStore,
} from '../src/index.js';
import { MemoryIndexedDb } from '../src/runtime/memory-idb.js';
import { MAX_RUNTIME_DB_VERSION, ProjectNotFoundError, SOURCE_ARTIFACT_STORE, commitProject, openRuntimeStore, writeProjectState } from '../src/runtime/store.js';

const OPENED = new Date('2026-12-05T10:00:00.000Z');
const LATER = new Date('2026-12-05T11:00:00.000Z');
const DB = 'caotang-sources-home';
const PROJECT = 'p_9XK2M4Q7RZ';
const PDF = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);
const SHELF = new TextEncoder().encode('{"version":1,"sources":[],"annotations":[]}\n');

function fixtureProject(): ProjectState {
  const manifest = createEmptyManifest('Research', OPENED);
  manifest.project.id = PROJECT;
  const state = createProjectState(manifest);
  addDocument(state, { parentId: 'manuscript', title: 'Notes', body: 'A scene.', now: OPENED, id: 'n_7K2QX9M4A1' });
  return state;
}

const opened: RuntimeStore[] = [];
async function openStore(factory: MemoryIndexedDb, name: string = DB): Promise<RuntimeStore> {
  const store = await openRuntimeStore(factory, name);
  opened.push(store);
  return store;
}
afterEach(() => {
  for (const store of opened.splice(0)) store.close();
});

describe('the source artifact set in the runtime store', () => {
  it("rehydrates the shelf metadata without taking an original byte payload into the project state", async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    const shelf = new TextEncoder().encode(JSON.stringify({
      version: 1,
      sources: [{
        id: 's_0123456789',
        kind: 'pdf',
        title: 'A paper',
        origin: { importedAt: OPENED.toISOString(), via: 'file' },
        file: 'sources/s_0123456789.pdf',
        sha256: 'A'.repeat(64),
        bytes: PDF.byteLength,
        addedAt: OPENED.toISOString(),
        updatedAt: OPENED.toISOString(),
      }],
      annotations: [],
    }) + '\n');
    await writeSourceFiles(store, PROJECT, { 'sources.json': shelf, 'sources/s_0123456789.pdf': PDF });
    const state = await readProjectState(store, PROJECT);
    expect(state.sources?.sources[0]).toMatchObject({ id: 's_0123456789', title: 'A paper', bytes: PDF.byteLength });
    expect(state.sources?.sources[0]).not.toHaveProperty('bytesData');
  });

  it('writes the shelf metadata on a wholesale runtime write and reads it back', async () => {
    const store = await openStore(new MemoryIndexedDb());
    const state = fixtureProject();
    state.sources = {
      version: 1,
      sources: [{
        id: 's_0123456789',
        kind: 'pdf',
        title: 'A paper',
        origin: { importedAt: OPENED.toISOString(), via: 'file' },
        file: 'sources/s_0123456789.pdf',
        sha256: 'A'.repeat(64),
        bytes: PDF.byteLength,
        addedAt: OPENED.toISOString(),
        updatedAt: OPENED.toISOString(),
      }],
      annotations: [],
    };
    await writeProjectState(store, state, { now: OPENED });
    const shelf = await readSourceFile(store, PROJECT, 'sources.json');
    expect(shelf).toBeDefined();
    expect(JSON.parse(new TextDecoder().decode(shelf))).toMatchObject({ version: 1, sources: [{ id: 's_0123456789', title: 'A paper' }] });
    const reread = await readProjectState(store, PROJECT);
    expect(reread.sources?.sources[0]?.title).toBe('A paper');
  });

  it('leaves the wholesale project write unchanged when the shelf cannot be saved', async () => {
    const store = await openStore(new MemoryIndexedDb());
    const before = fixtureProject();
    await writeProjectState(store, before, { now: OPENED });
    const foreign = new TextEncoder().encode('{"not":"caotang"}\n');
    await writeSourceFile(store, PROJECT, 'sources.json', foreign);
    const attempted = fixtureProject();
    attempted.documents.get('n_7K2QX9M4A1')!.body = 'Replacement.';
    attempted.sources = { version: 1, sources: [], annotations: [] };
    await expect(writeProjectState(store, attempted, { now: LATER })).rejects.toMatchObject({ code: 'read-only' });
    const reread = await readProjectState(store, PROJECT);
    expect(reread.documents.get('n_7K2QX9M4A1')?.body).toBe('A scene.');
    expect(await readSourceFile(store, PROJECT, 'sources.json')).toEqual(foreign);
  });

  it('refuses a wholesale shelf write whose planned bytes were replaced before its transaction', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    await writeSourceFile(store, PROJECT, 'sources/s_0123456789.pdf', PDF);
    await deleteSourceFile(store, PROJECT, 'sources/s_0123456789.pdf');

    const attempted = fixtureProject();
    attempted.documents.get('n_7K2QX9M4A1')!.body = 'Replacement.';
    attempted.sources = { version: 1, sources: [], annotations: [] };
    const racingShelf = new TextEncoder().encode('{"version":1,"sources":[],"annotations":[]}');
    let racing: Promise<void> | undefined;
    let planReads = 0;
    const transaction = store.db.transaction.bind(store.db);
    store.db.transaction = ((storeNames: string | string[], mode?: IDBTransactionMode, options?: IDBTransactionOptions) => {
      const tx = transaction(storeNames as string[], mode, options);
      if (mode === 'readonly' && (Array.isArray(storeNames) ? storeNames : [storeNames]).includes(SOURCE_ARTIFACT_STORE)) {
        planReads += 1;
        // The fourth planning read is the last shelf existence check. Queueing the independent write here puts its
        // readwrite transaction after the plan reads but before the wholesale write transaction, which is the race.
        if (planReads === 4 && racing === undefined) racing = writeSourceFile(store, PROJECT, 'sources.json', racingShelf);
      }
      return tx;
    }) as typeof store.db.transaction;

    const wholesale = writeProjectState(store, attempted, { now: LATER });
    await expect(wholesale).rejects.toBeInstanceOf(ProjectWriteConflictError);
    await expect(racing).resolves.toBeUndefined();
    const reread = await readProjectState(store, PROJECT);
    expect(reread.documents.get('n_7K2QX9M4A1')?.body).toBe('A scene.');
    expect(await readSourceFile(store, PROJECT, 'sources.json')).toEqual(racingShelf);
  });

  it('writes the shelf into a folder artifact through the unknown-preserving shelf save', async () => {
    const fs = new MemoryArtifactFs();
    const state = fixtureProject();
    state.sources = {
      version: 1,
      sources: [{
        id: 's_0123456789',
        kind: 'pdf',
        title: 'A paper',
        origin: { importedAt: OPENED.toISOString(), via: 'file' },
        file: 'sources/s_0123456789.pdf',
        sha256: 'A'.repeat(64),
        bytes: PDF.byteLength,
        addedAt: OPENED.toISOString(),
        updatedAt: OPENED.toISOString(),
      }],
      annotations: [],
    };
    const first = await writeProject(fs, state, { now: OPENED });
    expect(first.written).toContain('sources.json');
    expect(await fs.exists('sources.json')).toBe(true);
    const opened = await readProject(fs);
    expect(opened.state.sources?.sources[0]?.title).toBe('A paper');

    const unchanged = await writeProject(fs, opened.state, { now: LATER });
    expect(unchanged.written).not.toContain('sources.json');
    expect(unchanged.rotated).not.toContain('sources.json.bak.1');

    opened.state.sources!.annotations.push({
      id: 'h_0123456789',
      sourceId: 's_0123456789',
      kind: 'highlight',
      anchor: {
        address: { page: 0 },
        from: 0,
        to: 4,
        exact: 'note',
        prefix: '',
        suffix: '',
        sourceSha: 'A'.repeat(64),
        textSha: 'B'.repeat(64),
      },
      origin: 'writer',
      createdAt: LATER.toISOString(),
      updatedAt: LATER.toISOString(),
    });
    const changed = await writeProject(fs, opened.state, { now: LATER });
    expect(changed.written).toContain('sources.json');
    expect(changed.rotated).toContain('sources.json.bak.1');
    expect(await fs.exists('sources.json.bak.1')).toBe(true);
    const reopened = await readProject(fs);
    expect(reopened.state.sources?.annotations[0]?.id).toBe('h_0123456789');
  });

  it('reads as none for a project without sources and refuses a project the store does not hold', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await expect(readSourceFiles(store, PROJECT)).rejects.toBeInstanceOf(ProjectNotFoundError);
    await expect(writeSourceFiles(store, PROJECT, { 'sources.json': SHELF })).rejects.toBeInstanceOf(ProjectNotFoundError);
    expect(store.db.version).toBe(6);
    expect(store.db.objectStoreNames.contains(SOURCE_ARTIFACT_STORE)).toBe(false);
    await commitProject(store, { projectId: PROJECT, manifest: fixtureProject().manifest, now: OPENED });
    expect(await readSourceFiles(store, PROJECT)).toEqual({});
    expect(store.db.objectStoreNames.contains(SOURCE_ARTIFACT_STORE)).toBe(false);
  });

  it('captures Node Buffer bytes at call time rather than aliasing their memory', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    const bytes = Buffer.from(PDF);
    const writing = writeSourceFiles(store, PROJECT, { 'sources/s_0123456789.pdf': bytes });
    bytes[0] = 0;
    await writing;
    expect(Array.from((await readSourceFiles(store, PROJECT))['sources/s_0123456789.pdf'] ?? [])).toEqual(Array.from(PDF));
  });

  it('captures plain byte arrays at call time rather than aliasing their memory', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    const bytes = PDF.slice();
    const writing = writeSourceFiles(store, PROJECT, { 'sources/s_0123456789.pdf': bytes });
    bytes[0] = 0;
    await writing;
    expect(Array.from((await readSourceFiles(store, PROJECT))['sources/s_0123456789.pdf'] ?? [])).toEqual(Array.from(PDF));
  });

  it('keeps artifact bytes off the project row', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    await writeSourceFiles(store, PROJECT, { 'sources/s_0123456789.pdf': PDF });
    const row = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const request = store.db.transaction(['projects'], 'readonly').objectStore('projects').get(PROJECT);
      request.onsuccess = () => resolve(request.result as Record<string, unknown>);
      request.onerror = () => reject(request.error);
    });
    expect(JSON.stringify(row)).not.toContain('sources/s_0123456789.pdf');
    const count = await new Promise<number>((resolve, reject) => {
      const request = store.db.transaction([SOURCE_ARTIFACT_STORE], 'readonly').objectStore(SOURCE_ARTIFACT_STORE).count();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    expect(count).toBe(1);
  });

  it('removes an artifact whose path is an inherited object property', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    await writeSourceFiles(store, PROJECT, { constructor: PDF });
    await writeSourceFiles(store, PROJECT, {});
    expect(await readSourceFiles(store, PROJECT)).toEqual({});
  });

  it('queues a second first write while the lazy artifact-store upgrade is in flight', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    const first = writeSourceFiles(store, PROJECT, { 'sources.json': SHELF });
    const second = writeSourceFiles(store, PROJECT, { 'sources/s_0123456789.pdf': PDF });
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
    expect(Object.keys(await readSourceFiles(store, PROJECT))).toEqual(['sources/s_0123456789.pdf']);
  });

  it('queues a read behind an in-flight lazy artifact-store upgrade', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    const writing = writeSourceFiles(store, PROJECT, { 'sources/s_0123456789.pdf': PDF });
    await expect(readSourceFiles(store, PROJECT)).resolves.toEqual({ 'sources/s_0123456789.pdf': PDF });
    await writing;
  });

  it('retries a write queued behind another write’s failed lazy upgrade', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    const missing = writeSourceFiles(store, 'p_missing', { 'sources.json': SHELF });
    const queued = writeSourceFiles(store, PROJECT, { 'sources.json': SHELF });
    await expect(missing).rejects.toMatchObject({ name: 'ProjectNotFoundError' });
    await expect(queued).resolves.toBeUndefined();
    expect(await readSourceFiles(store, PROJECT)).toEqual({ 'sources.json': SHELF });
  });

  it('writes the whole set as bytes and a later write replaces it rather than adding to it', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    const mutable = PDF.slice();
    await writeSourceFiles(store, PROJECT, { 'sources.json': SHELF, 'sources/s_0123456789.pdf': mutable });
    mutable[0] = 0;
    const read = await readSourceFiles(store, PROJECT);
    expect(Array.from(read['sources.json'] ?? [])).toEqual(Array.from(SHELF));
    expect(Array.from(read['sources/s_0123456789.pdf'] ?? [])).toEqual(Array.from(PDF));
    await writeSourceFiles(store, PROJECT, { 'sources.json': SHELF });
    expect(Object.keys(await readSourceFiles(store, PROJECT))).toEqual(['sources.json']);
  });

  it('keeps the set across a structural commit, a wholesale write and a reopen of the database', async () => {
    const factory = new MemoryIndexedDb();
    const store = await openStore(factory);
    const state = fixtureProject();
    await writeProjectState(store, state, { now: OPENED });
    await writeSourceFiles(store, PROJECT, { 'sources.json': SHELF, 'sources/s_0123456789.pdf': PDF });

    await commitProject(store, { projectId: PROJECT, manifest: state.manifest, now: LATER });
    await writeProjectState(store, state, { now: LATER });
    expect(Object.keys(await readSourceFiles(store, PROJECT))).toEqual(['sources.json', 'sources/s_0123456789.pdf']);

    store.close();
    opened.splice(opened.indexOf(store), 1);
    const reopened = await openStore(factory);
    const read = await readSourceFiles(reopened, PROJECT);
    expect(Array.from(read['sources/s_0123456789.pdf'] ?? [])).toEqual(Array.from(PDF));
  });

  it('leaves the manifest, bodies and neighbouring artifact sets as they were', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    const before = await readProjectState(store, PROJECT);
    await writeCoherenceFiles(store, PROJECT, { 'coherence.json': '{}' });
    await writeTaskFiles(store, PROJECT, { 'tasks.json': '{}' });
    await writeSourceFiles(store, PROJECT, { 'sources.json': SHELF, 'sources/s_0123456789.pdf': PDF });

    const after = await readProjectState(store, PROJECT);
    expect(after.manifest).toEqual(before.manifest);
    expect(after.documents.get('n_7K2QX9M4A1')?.body).toBe('A scene.');
    expect(await readCoherenceFiles(store, PROJECT)).toEqual({ 'coherence.json': '{}' });
    expect(await readTaskFiles(store, PROJECT)).toEqual({ 'tasks.json': '{}' });

    await writeCoherenceFiles(store, PROJECT, {});
    await writeTaskFiles(store, PROJECT, {});
    expect(Object.keys(await readSourceFiles(store, PROJECT))).toEqual(['sources.json', 'sources/s_0123456789.pdf']);

    await writeDocumentBody(store, { projectId: PROJECT, docId: 'n_7K2QX9M4A1', body: 'A changed scene.' });
    expect(Array.from((await readSourceFiles(store, PROJECT))['sources/s_0123456789.pdf'] ?? [])).toEqual(Array.from(PDF));
  });

  it('adds its artifact store to an existing runtime database and keeps the project readable', async () => {
    const factory = new MemoryIndexedDb();
    const name = 'caotang-sources-upgrade';
    const manifest = fixtureProject().manifest;
    await new Promise<void>((resolve, reject) => {
      const request = factory.open(name, 6);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore('projects', { keyPath: 'id' });
        db.createObjectStore('documents', { keyPath: ['projectId', 'id'] }).createIndex('byProject', 'projectId');
        db.createObjectStore('sessions', { keyPath: ['projectId', 'index'] }).createIndex('byProject', 'projectId');
        db.createObjectStore('snapshots', { keyPath: ['projectId', 'docId', 'revision'] }).createIndex('byProject', 'projectId');
        db.createObjectStore('runs', { keyPath: 'runId' }).createIndex('byProject', 'projectId');
        db.createObjectStore('runEvents', { keyPath: ['runId', 'seq'] }).createIndex('byRun', 'runId');
        db.createObjectStore('agentSessions', { keyPath: ['projectId', 'sessionId'] }).createIndex('byProject', 'projectId');
        db.createObjectStore('goalRuns', { keyPath: 'goalId' }).createIndex('byProject', 'projectId');
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(['projects'], 'readwrite');
        tx.objectStore('projects').put({ id: PROJECT, manifest, storedAt: OPENED.toISOString() });
        tx.onabort = () => reject(tx.error);
        tx.oncomplete = () => { db.close(); resolve(); };
      };
    });

    const store = await openStore(factory, name);
    expect(store.db.version).toBe(6);
    expect(store.db.objectStoreNames.contains(SOURCE_ARTIFACT_STORE)).toBe(false);
    await writeSourceFiles(store, PROJECT, { 'sources/s_0123456789.pdf': PDF });
    expect(store.db.objectStoreNames.contains(SOURCE_ARTIFACT_STORE)).toBe(true);
    expect(store.db.version).toBeGreaterThan(6);
    expect(store.db.version).toBeLessThanOrEqual(MAX_RUNTIME_DB_VERSION);
    expect(Array.from((await readSourceFiles(store, PROJECT))['sources/s_0123456789.pdf'] ?? [])).toEqual(Array.from(PDF));
    expect((await readProjectState(store, PROJECT)).manifest.project.id).toBe(PROJECT);
  });

  it('drops a project’s artifact rows with the project', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    await writeSourceFiles(store, PROJECT, { 'sources/s_0123456789.pdf': PDF });
    expect(await deleteProject(store, PROJECT)).toBe(true);
    const count = await new Promise<number>((resolve, reject) => {
      const request = store.db.transaction([SOURCE_ARTIFACT_STORE], 'readonly').objectStore(SOURCE_ARTIFACT_STORE).count();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    expect(count).toBe(0);
  });

  it('never leaves artifact rows behind when deletion races the first artifact write', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    const writing = writeSourceFiles(store, PROJECT, { 'sources/s_0123456789.pdf': PDF }).then(() => true, () => false);
    const deleting = deleteProject(store, PROJECT);
    expect(await writing).toBe(true);
    expect(await deleting).toBe(true);
    expect(store.db.objectStoreNames.contains(SOURCE_ARTIFACT_STORE)).toBe(true);
    const count = await new Promise<number>((resolve, reject) => {
      const request = store.db.transaction([SOURCE_ARTIFACT_STORE], 'readonly').objectStore(SOURCE_ARTIFACT_STORE).count();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    expect(count).toBe(0);
  });

  it('reads, lists, writes and deletes one artifact without replacing the rest', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    await writeSourceFiles(store, PROJECT, { 'sources.json': SHELF, 'sources/s_0123456789.pdf': PDF });

    const second = Uint8Array.from([1, 2, 3]);
    await writeSourceFile(store, PROJECT, 'sources/s_012345678A.pdf', second);
    expect(Array.from((await readSourceFile(store, PROJECT, 'sources/s_0123456789.pdf')) ?? [])).toEqual(Array.from(PDF));
    expect(await listSourceFilePaths(store, PROJECT)).toEqual(['sources.json', 'sources/s_0123456789.pdf', 'sources/s_012345678A.pdf']);

    await deleteSourceFile(store, PROJECT, 'sources/s_0123456789.pdf');
    expect(await readSourceFile(store, PROJECT, 'sources/s_0123456789.pdf')).toBeUndefined();
    expect(await listSourceFilePaths(store, PROJECT)).toEqual(['sources.json', 'sources/s_012345678A.pdf']);
  });

  it('writes and removes one batch in one mutation and refuses an overlapping path', async () => {
    const memory = new MemoryIndexedDb();
    const store = await openStore(memory);
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    await writeSourceFiles(store, PROJECT, { 'sources.json': SHELF, 'sources/s_0123456789.pdf': PDF });

    await writeSourceFileBatch(store, PROJECT, {
      writes: { 'sources/s_0123456789.text.json': new TextEncoder().encode('{"version":1}') },
      removals: ['sources.json'],
    });
    expect(await listSourceFilePaths(store, PROJECT)).toEqual(['sources/s_0123456789.pdf', 'sources/s_0123456789.text.json']);

    memory.abortAfterWrites(1);
    await expect(writeSourceFileBatch(store, PROJECT, {
      writes: { 'sources.json': SHELF },
      removals: ['sources/s_0123456789.text.json'],
    })).rejects.toThrow(/fault injection/);
    expect(await listSourceFilePaths(store, PROJECT)).toEqual(['sources/s_0123456789.pdf', 'sources/s_0123456789.text.json']);

    await expect(writeSourceFileBatch(store, PROJECT, {
      writes: { 'sources/s_0123456789.pdf': PDF },
      removals: ['sources/s_0123456789.pdf'],
    })).rejects.toThrow(/write and remove the same path/);
    expect(Array.from((await readSourceFile(store, PROJECT, 'sources/s_0123456789.pdf')) ?? [])).toEqual(Array.from(PDF));
  });

  it('refuses a batch that writes and removes one path with a named error that names that path', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    await writeSourceFiles(store, PROJECT, { 'sources/s_0123456789.pdf': PDF });

    const refused = await writeSourceFileBatch(store, PROJECT, {
      writes: { 'sources/s_0123456789.pdf': Uint8Array.from([1, 2, 3]) },
      removals: ['sources/s_0123456789.pdf'],
    }).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SourceFileBatchOverlapError);
    expect(refused).toMatchObject({ name: 'SourceFileBatchOverlapError', path: 'sources/s_0123456789.pdf' });
    expect(Array.from((await readSourceFile(store, PROJECT, 'sources/s_0123456789.pdf')) ?? [])).toEqual(Array.from(PDF));
  });

  it('captures one written artifact’s bytes at call time', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    const bytes = PDF.slice();
    const writing = writeSourceFile(store, PROJECT, 'sources/s_0123456789.pdf', bytes);
    bytes[0] = 0;
    await writing;
    expect(Array.from((await readSourceFile(store, PROJECT, 'sources/s_0123456789.pdf')) ?? [])).toEqual(Array.from(PDF));
  });

  it('queues one-file reads and path listings behind the lazy artifact-store upgrade', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    const writing = writeSourceFile(store, PROJECT, 'sources/s_0123456789.pdf', PDF);
    await expect(readSourceFile(store, PROJECT, 'sources/s_0123456789.pdf')).resolves.toEqual(PDF);
    await expect(listSourceFilePaths(store, PROJECT)).resolves.toEqual(['sources/s_0123456789.pdf']);
    await expect(writeSourceFileBatch(store, PROJECT, {})).resolves.toBeUndefined();
    await writing;
  });

  it('keeps deletion ordering for one artifact write', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    const deleting = deleteProject(store, PROJECT);
    const writing = writeSourceFile(store, PROJECT, 'sources/s_0123456789.pdf', PDF);
    await expect(writing).rejects.toBeInstanceOf(ProjectNotFoundError);
    expect(await deleting).toBe(true);
    expect(store.db.objectStoreNames.contains(SOURCE_ARTIFACT_STORE)).toBe(false);
  });

  it('does not migrate for an empty batch', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    await expect(writeSourceFileBatch(store, PROJECT, {})).resolves.toBeUndefined();
    expect(store.db.objectStoreNames.contains(SOURCE_ARTIFACT_STORE)).toBe(false);
  });

  it('reads and lists none without migrating a database that has no artifact store', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await commitProject(store, { projectId: PROJECT, manifest: fixtureProject().manifest, now: OPENED });
    expect(await readSourceFile(store, PROJECT, 'sources/s_0123456789.pdf')).toBeUndefined();
    expect(await listSourceFilePaths(store, PROJECT)).toEqual([]);
    expect(store.db.objectStoreNames.contains(SOURCE_ARTIFACT_STORE)).toBe(false);
    await expect(readSourceFile(store, 'p_missing', 'sources.json')).rejects.toBeInstanceOf(ProjectNotFoundError);
    await expect(listSourceFilePaths(store, 'p_missing')).rejects.toBeInstanceOf(ProjectNotFoundError);
  });

  it('does not resurrect artifacts when the first artifact write is ordered after deletion', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await writeProjectState(store, fixtureProject(), { now: OPENED });
    const deleting = deleteProject(store, PROJECT);
    const writing = writeSourceFiles(store, PROJECT, { 'sources/s_0123456789.pdf': PDF });
    await expect(writing).rejects.toBeInstanceOf(ProjectNotFoundError);
    expect(await deleting).toBe(true);
    expect(store.db.objectStoreNames.contains(SOURCE_ARTIFACT_STORE)).toBe(false);
  });
});
