import { emptyCoherenceFile, serializeCoherenceFile, type CoherenceFile } from '../../packages/coherence/src/index.js';
import { MemoryIndexedDb } from '../../packages/store/src/runtime/memory-idb.js';
import { commitProject, openRuntimeStore, readCoherenceFiles, type RuntimeStore } from '../../packages/store/src/index.js';

import { setActiveAppDb, type AppDb } from '../../apps/desktop/src/app/app-db.js';
import { attachCoherence, legacyCoherenceKey } from '../../apps/desktop/src/app/coherence-io.js';
import type { DirectoryHandleLike, FileHandleLike } from '../../apps/desktop/src/app/fs-access.js';
import { CoherenceFolderError, type CoherencePort, type ProjectSession } from '../../apps/desktop/src/app/session.js';
import { expect, IDS, project, test } from './fixtures.js';
import { filesIn, memoryFolder, textOf, type Directory } from './memory-folder.js';

/**
 * The findings file's homes (coherence.md §3, project-format §1): the project's row in the browser store, and the copy beside the
 * project in an open folder. A session is stood in for by the one method the I/O calls, so the test reads what was attached and
 * saves. The store is a real runtime store over an in-memory IndexedDB, so what a save writes is what a reopen reads back.
 */

interface Attached {
  file?: CoherenceFile;
  writable?: boolean;
  notices?: readonly string[];
  port?: CoherencePort;
}

const PROJECT_ID = 'p_TESTPROJ01';

function fakeSession(): { session: ProjectSession; attached: Attached } {
  const state = project();
  const attached: Attached = {};
  const session = {
    projectId: PROJECT_ID,
    state,
    attachCoherence(loaded: { file: CoherenceFile; writable: boolean; notices: readonly string[] }, port: CoherencePort) {
      attached.file = loaded.file;
      attached.writable = loaded.writable;
      attached.notices = loaded.notices;
      attached.port = port;
      state.coherence = loaded.file;
    },
  } as unknown as ProjectSession;
  return { session, attached };
}

/** A runtime store over a private in-memory database, with the project's row in it, as an opened project has. */
async function storeWithProject(): Promise<RuntimeStore> {
  const store = await openRuntimeStore(new MemoryIndexedDb(), `coherence-io-${Math.random().toString(36).slice(2)}`);
  const state = project();
  await commitProject(store, { projectId: PROJECT_ID, manifest: { ...state.manifest, project: { ...state.manifest.project, id: PROJECT_ID } } });
  return store;
}

/** A stand-in session after `attachCoherence` over `store` (by default one with the project's row) and `folder`: what was attached. */
async function attachedTo(folder: DirectoryHandleLike | null, store?: RuntimeStore): Promise<Attached> {
  const { session, attached } = fakeSession();
  await attachCoherence(session, store ?? (await storeWithProject()), folder);
  return attached;
}

/** The findings file as the store holds it now, parsed. */
async function storedFile(store: RuntimeStore): Promise<unknown> {
  return JSON.parse((await readCoherenceFiles(store, PROJECT_ID))['coherence.json'] ?? '{}');
}

/** A findings file that says only that `docId` is set on day `dayOffset`. */
const dayOf = (docId: string, dayOffset: number): CoherenceFile => ({ ...emptyCoherenceFile(), sceneMeta: { [docId]: { dayOffset } } });

/** Puts `file` into the folder as its coherence.json, as another program writing it would. */
function writeIntoFolder(folder: ReturnType<typeof memoryFolder>, file: CoherenceFile | string): void {
  folder.tree.children.set('coherence.json', { kind: 'file', bytes: new TextEncoder().encode(typeof file === 'string' ? file : serializeCoherenceFile(file)) });
}

/** A store whose database cannot be read: the record is there in principle, and the browser will not give it back. */
function unreadableStore(): RuntimeStore {
  const db = {
    transaction(): never {
      throw new Error('the database is busy');
    },
  };
  return { db, name: 'unreadable', close: () => {} } as unknown as RuntimeStore;
}

/** The findings file as the folder holds it now, parsed. */
function folderFile(tree: Directory): CoherenceFile {
  const bytes = filesIn(tree).get('coherence.json');
  return JSON.parse(textOf(bytes)) as CoherenceFile;
}

/**
 * A folder whose one file cannot be read: opening it fails with a read error, which is not "not found", the way a locked file
 * fails. Everything else is the in-memory folder underneath.
 */
function unreadableFile(base: DirectoryHandleLike, name: string): DirectoryHandleLike {
  return {
    kind: 'directory',
    name: base.name,
    getDirectoryHandle: (child, options) => base.getDirectoryHandle(child, options),
    async getFileHandle(child, options): Promise<FileHandleLike> {
      const handle = await base.getFileHandle(child, options);
      if (child !== name) return handle;
      return {
        ...handle,
        async getFile(): Promise<never> {
          throw Object.assign(new Error('The file is open in another program.'), { name: 'NotReadableError' });
        },
      };
    },
    removeEntry: (child, options) => base.removeEntry(child, options),
    entries: () => base.entries(),
  };
}

test.describe('the findings file beside the project (coherence.md §3)', () => {
  test('a findings file already in the open folder is the one the project opens with', async () => {
    const folder = memoryFolder();
    writeIntoFolder(folder, dayOf(IDS.sceneA, 3));

    const attached = await attachedTo(folder.handle);
    expect(attached.file?.sceneMeta[IDS.sceneA]).toEqual({ dayOffset: 3 });
    expect(attached.writable).toBe(true);
  });

  test('a run the MCP server saved in the open folder is in the run history the project opens with', async () => {
    const folder = memoryFolder();
    const run = {
      id: 'r_SERVER0001',
      at: '2026-10-08T09:00:00.000Z',
      kind: 'deterministic' as const,
      checkIds: ['codex.never-mentioned'],
      scope: { docIds: [IDS.sceneA], mode: 'full' as const },
      findingsUpserted: [],
      status: 'complete' as const,
    };
    writeIntoFolder(folder, { ...emptyCoherenceFile(), runs: [run] });

    const attached = await attachedTo(folder.handle);
    expect(attached.file?.runs.map((held) => held.id)).toEqual(['r_SERVER0001']);
  });

  test('a save writes the file into the project’s row in the store, and reads back from there on reopen', async () => {
    const store = await storeWithProject();
    const attached = await attachedTo(null, store);

    const saved: CoherenceFile = dayOf(IDS.sceneB, 9);
    await attached.port?.save(saved);
    expect(await storedFile(store)).toEqual(JSON.parse(serializeCoherenceFile(saved)));

    // A second session over the same store reads the same file back, which is what a reopen of the project does.
    const reopened = await attachedTo(null, store);
    expect(reopened.file?.sceneMeta[IDS.sceneB]).toEqual({ dayOffset: 9 });
  });

  test('a save writes the file into the open folder as well, and the folder reads it back', async () => {
    const folder = memoryFolder();
    const attached = await attachedTo(folder.handle);

    await attached.port?.save(dayOf(IDS.sceneB, 9));
    expect(folderFile(folder.tree).sceneMeta[IDS.sceneB]).toEqual({ dayOffset: 9 });
  });

  test('a folder attached after the project opened receives the findings file as it stands, at once', async () => {
    const attached = await attachedTo(null);
    expect(attached.file).toEqual(emptyCoherenceFile());

    const standing: CoherenceFile = dayOf(IDS.sceneC, 2);
    await attached.port?.save(standing);
    const folder = memoryFolder();
    expect(filesIn(folder.tree).has('coherence.json')).toBe(false);

    // The folder holds the file as soon as it is attached, before any later save.
    await attached.port?.attachFolder(folder.handle, standing);
    expect(folderFile(folder.tree).sceneMeta[IDS.sceneC]).toEqual({ dayOffset: 2 });

    await attached.port?.save(dayOf(IDS.sceneC, 4));
    expect(folderFile(folder.tree).sceneMeta[IDS.sceneC]).toEqual({ dayOffset: 4 });
  });

  test('a findings file the MCP server changed after this session read the folder is not replaced, and the browser keeps the findings', async () => {
    const folder = memoryFolder();
    const read: CoherenceFile = dayOf(IDS.sceneA, 3);
    writeIntoFolder(folder, read);
    const store = await storeWithProject();
    const attached = await attachedTo(folder.handle, store);

    // The server saves its own findings run into the folder.
    const fromServer: CoherenceFile = { ...read, sceneMeta: { ...read.sceneMeta, [IDS.sceneB]: { dayOffset: 9 } } };
    writeIntoFolder(folder, fromServer);

    const next: CoherenceFile = { ...read, sceneMeta: { [IDS.sceneC]: { dayOffset: 5 } } };
    await expect(attached.port?.save(next)).rejects.toThrow(CoherenceFolderError);
    await expect(attached.port?.save(next)).rejects.toThrow('changed by another program');
    expect(folderFile(folder.tree)).toEqual(JSON.parse(serializeCoherenceFile(fromServer)));
    // The browser's copy was saved before the folder's was checked.
    expect(await storedFile(store)).toEqual(JSON.parse(serializeCoherenceFile(next)));
  });

  test('the app’s own earlier saves are not a change: the file is replaced again, and the previous one rotates to coherence.json.bak.1', async () => {
    const folder = memoryFolder();
    const attached = await attachedTo(folder.handle);

    await attached.port?.save(dayOf(IDS.sceneB, 1));
    await attached.port?.save(dayOf(IDS.sceneB, 2));
    expect(folderFile(folder.tree).sceneMeta[IDS.sceneB]).toEqual({ dayOffset: 2 });
    expect(filesIn(folder.tree).has('coherence.json.bak.1')).toBe(true);
  });

  test('a findings file the server wrote into a folder that held none is not replaced either', async () => {
    const folder = memoryFolder();
    const attached = await attachedTo(folder.handle);
    writeIntoFolder(folder, dayOf(IDS.sceneB, 9));

    await expect(attached.port?.save(dayOf(IDS.sceneC, 5))).rejects.toThrow(CoherenceFolderError);
    expect(folderFile(folder.tree).sceneMeta[IDS.sceneB]).toEqual({ dayOffset: 9 });
  });

  test('saving the project into the folder again checks the findings file against the digest held, not the file as it is now', async () => {
    const folder = memoryFolder();
    const attached = await attachedTo(folder.handle);
    const standing: CoherenceFile = dayOf(IDS.sceneA, 1);
    await attached.port?.attachFolder(folder.handle, standing);

    const fromServer: CoherenceFile = { ...standing, sceneMeta: { [IDS.sceneB]: { dayOffset: 9 } } };
    writeIntoFolder(folder, fromServer);
    await expect(attached.port?.attachFolder(folder.handle, standing)).rejects.toThrow(CoherenceFolderError);
    expect(folderFile(folder.tree).sceneMeta[IDS.sceneB]).toEqual({ dayOffset: 9 });
  });

  test('a file the server writes while the app saves is reported, and the next save refuses too', async () => {
    const folder = memoryFolder();
    const attached = await attachedTo(folder.handle);
    // The folder answers a write of coherence.json by taking the server's text over it just after.
    const fromServer = serializeCoherenceFile(dayOf(IDS.sceneB, 9));
    const racing: DirectoryHandleLike = {
      ...folder.handle,
      async getFileHandle(child, options): Promise<FileHandleLike> {
        const handle = await folder.handle.getFileHandle(child, options);
        if (child !== 'coherence.json') return handle;
        return {
          ...handle,
          async createWritable() {
            const writable = await handle.createWritable();
            return {
              ...writable,
              async close() {
                await writable.close();
                writeIntoFolder(folder, fromServer);
              },
            };
          },
        };
      },
    };
    const standing: CoherenceFile = dayOf(IDS.sceneA, 1);
    await expect(attached.port?.attachFolder(racing, standing)).rejects.toThrow('while Caotang was saving');
    expect(textOf(filesIn(folder.tree).get('coherence.json'))).toBe(fromServer);
    await expect(attached.port?.save({ ...standing, sceneMeta: { [IDS.sceneC]: { dayOffset: 2 } } })).rejects.toThrow(CoherenceFolderError);
    expect(textOf(filesIn(folder.tree).get('coherence.json'))).toBe(fromServer);
  });

  test('a findings file in the open folder that cannot be read does not stop the project from opening, and is not written over', async () => {
    const folder = memoryFolder();
    writeIntoFolder(folder, dayOf(IDS.sceneA, 3));
    const locked = unreadableFile(folder.handle, 'coherence.json');

    const attached = await attachedTo(locked);
    // The stored copy is what opens, the writer is told which file failed, and the project is writable.
    expect(attached.file).toEqual(emptyCoherenceFile());
    expect(attached.writable).toBe(true);
    expect(attached.notices?.join(' ')).toContain('coherence.json in the project folder could not be read');

    // A save goes to the store only: the folder's copy keeps the day it had.
    await attached.port?.save(dayOf(IDS.sceneA, 7));
    expect(folderFile(folder.tree).sceneMeta[IDS.sceneA]).toEqual({ dayOffset: 3 });

    // Attaching the same folder again names the file rather than writing over it.
    await expect(attached.port?.attachFolder(locked, emptyCoherenceFile())).rejects.toThrow('coherence.json in the project folder');
    expect(folderFile(folder.tree).sceneMeta[IDS.sceneA]).toEqual({ dayOffset: 3 });
  });

  test('a stored set that cannot be read is never written over: the file is read-only and no save reaches the store', async () => {
    const attached = await attachedTo(null, unreadableStore());
    expect(attached.writable).toBe(false);
    expect(attached.notices?.join(' ')).toContain('could not be read from this browser');

    await expect(attached.port?.save(dayOf(IDS.sceneB, 9))).rejects.toThrow('not saved over');
  });

  test('a findings file the app database held before the store had a home is read once, and the first save moves it into the store', async () => {
    const legacy: CoherenceFile = dayOf(IDS.sceneA, 5);
    const db: AppDb = {
      get: async <T,>(key: string): Promise<T | undefined> =>
        key === legacyCoherenceKey(PROJECT_ID) ? ({ 'coherence.json': serializeCoherenceFile(legacy) } as unknown as T) : undefined,
      put: async () => {},
      close: () => {},
    } as unknown as AppDb;
    setActiveAppDb(db);
    try {
      const store = await storeWithProject();
      const attached = await attachedTo(null, store);
      expect(attached.file?.sceneMeta[IDS.sceneA]).toEqual({ dayOffset: 5 });

      await attached.port?.save(legacy);
      expect(await storedFile(store)).toMatchObject({ sceneMeta: { [IDS.sceneA]: { dayOffset: 5 } } });
    } finally {
      setActiveAppDb(null);
    }
  });
});
