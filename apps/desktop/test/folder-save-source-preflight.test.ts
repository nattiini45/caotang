import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SourcesFileData } from '@caotang/sources';
import {
  SESSIONS_FILE,
  appendSession,
  createEmptyManifest,
  createProjectState,
  projectFileDigests,
  readSourceFile,
  writeProject,
  writeProjectState,
  writeSourceFile,
} from '@caotang/store';
import { closeOpenedStores, openTestStore } from '@caotang/store/testing';

import { memoryFolder } from '../../../e2e/unit/memory-folder.js';
import { holdFolderCopy, saveFolder } from '../src/app/folder-save.js';
import { folderArtifactFs, type DirectoryHandleLike } from '../src/app/fs-access.js';
import { ProjectSession } from '../src/app/session.js';

const SOURCE = 'sources/s_0123456789.pdf';
const PICTURE = 'assets/a_0123456789.png';
const ID = 's_0123456789';
const CURRENT = `sources/${ID}.text.${'a'.repeat(64)}.json`;
const FOLDER_ONLY = `sources/${ID}.text.${'b'.repeat(64)}.json`;
const RUNTIME_ONLY = `sources/${ID}.text.${'c'.repeat(64)}.json`;
const STAMP = '2026-12-25T00:00:00.000Z';

/** A shelf whose one source names `artifact` as its reading projection. */
function shelfNaming(artifact: string): SourcesFileData {
  return {
    version: 1,
    sources: [{
      id: ID,
      kind: 'pdf',
      title: 'A paper',
      origin: { importedAt: STAMP, via: 'file' },
      file: SOURCE,
      text: { extractor: 'test-1', sha256: 'a'.repeat(64), extractedAt: STAMP, artifact },
      addedAt: STAMP,
      updatedAt: STAMP,
    }],
    annotations: [],
  };
}

/** A folder handle that counts how many times the file at `watched` is written through it. */
function countingWrites(root: DirectoryHandleLike, watched: string): { handle: DirectoryHandleLike; writes: () => number } {
  let writes = 0;
  const wrap = (dir: DirectoryHandleLike, at: string): DirectoryHandleLike => ({
    ...dir,
    async getDirectoryHandle(child, options) {
      return wrap(await dir.getDirectoryHandle(child, options), `${at}${child}/`);
    },
    async getFileHandle(child, options) {
      const handle = await dir.getFileHandle(child, options);
      if (`${at}${child}` !== watched) return handle;
      return {
        ...handle,
        async createWritable() {
          const writable = await handle.createWritable();
          return {
            async write(data) {
              await writable.write(data);
            },
            async close() {
              writes += 1;
              await writable.close();
            },
          };
        },
      };
    },
  });
  return { handle: wrap(root, ''), writes: () => writes };
}

/** A folder whose picture write replaces the file at `path` with `bytes`, as another program changing it during the picture copy. */
function replacingPictureWrite(root: DirectoryHandleLike, path: string, bytes: Uint8Array): DirectoryHandleLike {
  const wrap = (dir: DirectoryHandleLike, at: string): DirectoryHandleLike => ({
    ...dir,
    async getDirectoryHandle(child, options) {
      return wrap(await dir.getDirectoryHandle(child, options), `${at}${child}/`);
    },
    async getFileHandle(child, options) {
      const handle = await dir.getFileHandle(child, options);
      if (at !== 'assets/') return handle;
      return {
        ...handle,
        async createWritable() {
          const writable = await handle.createWritable();
          return {
            ...writable,
            async close() {
              await writable.close();
              await folderArtifactFs(root).writeBytesAtomic(path, bytes);
            },
          };
        },
      };
    },
  });
  return wrap(root, '');
}

beforeEach(() => {
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('window', new EventTarget());
  const held = new Set<string>();
  vi.stubGlobal('navigator', {
    locks: {
      request: (name: string, _options: unknown, callback: () => Promise<void>) => {
        if (held.has(name)) return Promise.reject(new Error('The lease is still held.'));
        held.add(name);
        return callback().finally(() => held.delete(name));
      },
    },
  });
});

afterEach(() => {
  closeOpenedStores();
  vi.unstubAllGlobals();
});

it('refuses a stored source artifact collision before writing the session log or a picture', async () => {
  const store = await openTestStore();
  const state = createProjectState(createEmptyManifest('Project', new Date('2026-12-25T00:00:00.000Z')));
  const projectId = state.manifest.project.id;
  await writeProjectState(store, state);
  const { handle: root } = memoryFolder();
  const fs = folderArtifactFs(root);
  await fs.writeBytesAtomic(SOURCE, new Uint8Array([9]));
  await writeSourceFile(store, projectId, SOURCE, new Uint8Array([1, 2, 3]));
  await appendSession(store, {
    projectId,
    record: { startedAt: '2026-12-25T09:00:00.000Z', endedAt: '2026-12-25T09:05:00.000Z', wordsWritten: 12, docIds: [] },
  });
  const session = new ProjectSession({ store, projectId, state, shadow: null });
  try {
    await session.assets.writeBytes(PICTURE, new Uint8Array([137, 80, 78, 71]));
    await expect(saveFolder(session, root)).rejects.toThrow('already in the folder with other contents');
    expect(await fs.exists(SESSIONS_FILE)).toBe(false);
    expect(await fs.exists(PICTURE)).toBe(false);
    expect(Array.from(await fs.readBytes(SOURCE))).toEqual([9]);
  } finally {
    await session.close();
  }
});

it('refuses a matching source changed during picture copy before writing the shelf or manifest', async () => {
  const now = new Date('2026-12-25T00:00:00.000Z');
  const store = await openTestStore();
  const folderState = createProjectState(createEmptyManifest('Earlier', now));
  const projectId = folderState.manifest.project.id;
  folderState.sources = {
    version: 1,
    sources: [{
      id: 's_1123456789',
      kind: 'pdf',
      title: 'An earlier paper',
      origin: { importedAt: now.toISOString(), via: 'file' },
      addedAt: now.toISOString(),
      updatedAt: now.toISOString(),
    }],
    annotations: [],
  };
  const { handle: realRoot } = memoryFolder();
  const fs = folderArtifactFs(realRoot);
  await writeProject(fs, folderState);
  const oldManifest = await fs.read('caotang.json');
  const oldShelf = await fs.read('sources.json');

  const state = createProjectState(createEmptyManifest('Project', now));
  state.manifest.project.id = projectId;
  state.sources = {
    version: 1,
    sources: [{
      id: 's_0123456789',
      kind: 'pdf',
      title: 'A paper',
      origin: { importedAt: now.toISOString(), via: 'file' },
      addedAt: now.toISOString(),
      updatedAt: now.toISOString(),
    }],
    annotations: [],
  };
  await writeProjectState(store, state);
  const sourceBytes = new Uint8Array([1, 2, 3]);
  await writeSourceFile(store, projectId, SOURCE, sourceBytes);
  await fs.writeBytesAtomic(SOURCE, sourceBytes);
  const beforeDigests = await projectFileDigests(fs);
  const session = new ProjectSession({ store, projectId, state, shadow: null });
  try {
    const root = replacingPictureWrite(realRoot, SOURCE, new Uint8Array([9]));
    holdFolderCopy(session, root, oldManifest, beforeDigests);
    await session.assets.writeBytes(PICTURE, new Uint8Array([137, 80, 78, 71]));

    const outcome = await saveFolder(session, root);

    expect(outcome).toMatchObject({ kind: 'refused', reason: 'files', partial: true });
    expect(await fs.read('caotang.json')).toBe(oldManifest);
    expect(await fs.read('sources.json')).toBe(oldShelf);
    expect(Array.from(await fs.readBytes(SOURCE))).toEqual([9]);
    expect(await fs.exists('caotang.json.bak.1')).toBe(false);
  } finally {
    await session.close();
  }
});

it('protects a projection the folder shelf names until it is copied back, even as that shelf rotates into recovery', async () => {
  const now = new Date(STAMP);
  const store = await openTestStore();
  const state = createProjectState(createEmptyManifest('Project', now));
  const projectId = state.manifest.project.id;
  state.sources = shelfNaming(CURRENT);
  await writeProjectState(store, state);
  // The folder was partly copied: its shelf still names FOLDER_ONLY, which only the runtime copy holds, and the folder lacks the file.
  const folderState = createProjectState(createEmptyManifest('Project', now));
  folderState.manifest.project.id = projectId;
  folderState.sources = shelfNaming(FOLDER_ONLY);
  const { handle: root } = memoryFolder();
  const fs = folderArtifactFs(root);
  await writeProject(fs, folderState);
  const bytes = new TextEncoder().encode('{"version":1}');
  await writeSourceFile(store, projectId, CURRENT, bytes);
  await writeSourceFile(store, projectId, FOLDER_ONLY, bytes);
  const oldManifest = await fs.read('caotang.json');
  const beforeDigests = await projectFileDigests(fs);
  const session = new ProjectSession({ store, projectId, state, shadow: null });
  try {
    holdFolderCopy(session, root, oldManifest, beforeDigests);
    const outcome = await saveFolder(session, root);
    expect(outcome.kind).toBe('saved');
    // The folder shelf written by this save becomes sources.json.bak.1; the projection it names was copied back, not deleted first.
    expect(await fs.exists(FOLDER_ONLY)).toBe(true);
    expect(await readSourceFile(store, projectId, FOLDER_ONLY)).toEqual(bytes);
    const recovery = JSON.parse(await fs.read('sources.json.bak.1')) as SourcesFileData;
    expect(recovery.sources[0]?.text?.artifact).toBe(FOLDER_ONLY);
  } finally {
    await session.close();
  }
});

it('does not copy a projection retained only by the runtime backup on consecutive saves', async () => {
  const now = new Date(STAMP);
  const store = await openTestStore();
  const state = createProjectState(createEmptyManifest('Project', now));
  const projectId = state.manifest.project.id;
  state.sources = shelfNaming(CURRENT);
  await writeProjectState(store, state);
  const { handle: baseRoot } = memoryFolder();
  const baseFs = folderArtifactFs(baseRoot);
  await writeProject(baseFs, state);
  const bytes = new TextEncoder().encode('{"version":1}');
  await writeSourceFile(store, projectId, CURRENT, bytes);
  await writeSourceFile(store, projectId, RUNTIME_ONLY, bytes);
  // Only the runtime's own recovery shelf names RUNTIME_ONLY; the folder's shelf and recovery generations do not.
  await writeSourceFile(store, projectId, 'sources.json.bak.1', new TextEncoder().encode(JSON.stringify(shelfNaming(RUNTIME_ONLY))));
  const { handle: root, writes } = countingWrites(baseRoot, RUNTIME_ONLY);
  const fs = folderArtifactFs(baseRoot);
  const oldManifest = await fs.read('caotang.json');
  const beforeDigests = await projectFileDigests(fs);
  const session = new ProjectSession({ store, projectId, state, shadow: null });
  try {
    holdFolderCopy(session, root, oldManifest, beforeDigests);
    expect((await saveFolder(session, root)).kind).toBe('saved');
    expect((await saveFolder(session, root)).kind).toBe('saved');
    expect(writes()).toBe(0);
    expect(await fs.exists(RUNTIME_ONLY)).toBe(false);
    expect(await readSourceFile(store, projectId, RUNTIME_ONLY)).toEqual(bytes);
  } finally {
    await session.close();
  }
});

