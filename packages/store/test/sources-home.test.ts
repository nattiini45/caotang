/** The runtime store's per-project home for the source shelf's artifact set (sources-and-evidence.md §2.2). */

import { afterEach, describe, expect, it } from 'vitest';
import {
  addDocument,
  createEmptyManifest,
  createProjectState,
  readCoherenceFiles,
  readProjectState,
  readSourceFiles,
  readTaskFiles,
  writeCoherenceFiles,
  writeDocumentBody,
  writeSourceFiles,
  writeTaskFiles,
  type ProjectState,
  type RuntimeStore,
} from '../src/index.js';
import { MemoryIndexedDb } from '../src/runtime/memory-idb.js';
import { ProjectNotFoundError, commitProject, openRuntimeStore, writeProjectState } from '../src/runtime/store.js';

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
async function openStore(factory: MemoryIndexedDb): Promise<RuntimeStore> {
  const store = await openRuntimeStore(factory, DB);
  opened.push(store);
  return store;
}
afterEach(() => {
  for (const store of opened.splice(0)) store.close();
});

describe('the source artifact set on the project row', () => {
  it('reads as none for a project without sources and refuses a project the store does not hold', async () => {
    const store = await openStore(new MemoryIndexedDb());
    await expect(readSourceFiles(store, PROJECT)).rejects.toBeInstanceOf(ProjectNotFoundError);
    await expect(writeSourceFiles(store, PROJECT, { 'sources.json': SHELF })).rejects.toBeInstanceOf(ProjectNotFoundError);
    await commitProject(store, { projectId: PROJECT, manifest: fixtureProject().manifest, now: OPENED });
    expect(await readSourceFiles(store, PROJECT)).toEqual({});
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
});
