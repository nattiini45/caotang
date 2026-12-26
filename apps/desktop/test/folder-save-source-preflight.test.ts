import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  SESSIONS_FILE,
  appendSession,
  createEmptyManifest,
  createProjectState,
  projectFileDigests,
  writeProject,
  writeProjectState,
  writeSourceFile,
} from '@caotang/store';
import { closeOpenedStores, openTestStore } from '@caotang/store/testing';

import { memoryFolder } from '../../../e2e/unit/memory-folder.js';
import { folderOverwriteSnapshotFor, holdFolderCopy, saveFolder } from '../src/app/folder-save.js';
import { folderArtifactFs, type DirectoryHandleLike } from '../src/app/fs-access.js';
import { ProjectSession } from '../src/app/session.js';

const SOURCE = 'sources/s_0123456789.pdf';
const PICTURE = 'assets/a_0123456789.png';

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

/** A folder that counts how many times each listed source file's bytes are read through it. */
function countingSourceReads(root: DirectoryHandleLike, paths: readonly string[]): { readonly handle: DirectoryHandleLike; readonly reads: Record<string, number> } {
  const reads: Record<string, number> = Object.fromEntries(paths.map((path) => [path, 0]));
  const wrap = (dir: DirectoryHandleLike, at: string): DirectoryHandleLike => ({
    ...dir,
    async getDirectoryHandle(child, options) {
      return wrap(await dir.getDirectoryHandle(child, options), `${at}${child}/`);
    },
    async getFileHandle(child, options) {
      const handle = await dir.getFileHandle(child, options);
      const path = `${at}${child}`;
      if (!(path in reads)) return handle;
      return {
        ...handle,
        async getFile() {
          reads[path] = (reads[path] ?? 0) + 1;
          return handle.getFile();
        },
      };
    },
  });
  return { handle: wrap(root, ''), reads };
}

/** A folder where `arrival` appears holding `arrivalBytes` after the picture is written, then changes to `replacement` when `trigger` is written. */
function arrivingPictureThenReplaced(root: DirectoryHandleLike, arrival: string, arrivalBytes: Uint8Array, trigger: string, replacement: Uint8Array): DirectoryHandleLike {
  const wrap = (dir: DirectoryHandleLike, at: string): DirectoryHandleLike => ({
    ...dir,
    async getDirectoryHandle(child, options) {
      return wrap(await dir.getDirectoryHandle(child, options), `${at}${child}/`);
    },
    async getFileHandle(child, options) {
      const handle = await dir.getFileHandle(child, options);
      const path = `${at}${child}`;
      const afterClose = path === PICTURE
        ? async () => { await folderArtifactFs(root).writeBytesAtomic(arrival, arrivalBytes); }
        : path === trigger
          ? async () => { await folderArtifactFs(root).writeBytesAtomic(arrival, replacement); }
          : undefined;
      if (afterClose === undefined) return handle;
      return {
        ...handle,
        async createWritable() {
          const writable = await handle.createWritable();
          return {
            ...writable,
            async close() {
              await writable.close();
              await afterClose();
            },
          };
        },
      };
    },
  });
  return wrap(root, '');
}

/** A folder where the source at `source` can no longer be read once the picture at `picture` has been written through it. */
function breakingSourceAfterPicture(root: DirectoryHandleLike, source: string, picture: string): DirectoryHandleLike {
  let broken = false;
  const wrap = (dir: DirectoryHandleLike, at: string): DirectoryHandleLike => ({
    ...dir,
    async getDirectoryHandle(child, options) {
      return wrap(await dir.getDirectoryHandle(child, options), `${at}${child}/`);
    },
    async getFileHandle(child, options) {
      const handle = await dir.getFileHandle(child, options);
      const path = `${at}${child}`;
      if (path === source) {
        return {
          ...handle,
          async getFile() {
            if (broken) throw new Error('the source file cannot be read');
            return handle.getFile();
          },
        };
      }
      if (path === picture) {
        return {
          ...handle,
          async createWritable() {
            const writable = await handle.createWritable();
            return {
              ...writable,
              async close() {
                await writable.close();
                broken = true;
              },
            };
          },
        };
      }
      return handle;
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

/** A folder holding this project's earlier save, and a store holding the new state whose source artifact it lacks. */
async function folderWithoutSource() {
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
  const beforeDigests = await projectFileDigests(fs);
  const session = new ProjectSession({ store, projectId, state, shadow: null });
  return { store, projectId, fs, realRoot, oldManifest, oldShelf, sourceBytes, beforeDigests, session };
}

it('leaves an identical source that appeared during picture copy as it is and saves', async () => {
  const h = await folderWithoutSource();
  try {
    const root = replacingPictureWrite(h.realRoot, SOURCE, h.sourceBytes);
    holdFolderCopy(h.session, root, h.oldManifest, h.beforeDigests);
    await h.session.assets.writeBytes(PICTURE, new Uint8Array([137, 80, 78, 71]));
    const outcome = await saveFolder(h.session, root);
    expect(outcome.kind).toBe('saved');
    expect(Array.from(await h.fs.readBytes(SOURCE))).toEqual(Array.from(h.sourceBytes));
    expect(await h.fs.exists(PICTURE)).toBe(true);
    expect(await h.fs.read('caotang.json')).not.toBe(h.oldManifest);
  } finally {
    await h.session.close();
  }
});

it('reads newly copied sources once rather than rechecking them on each retry pass', async () => {
  const h = await folderWithoutSource();
  const second = 'sources/s_0123456789.text.json';
  const projection = new TextEncoder().encode('{"version":1}');
  await writeSourceFile(h.store, h.projectId, second, projection);
  try {
    const { handle: root, reads } = countingSourceReads(h.realRoot, [SOURCE, second]);
    holdFolderCopy(h.session, root, h.oldManifest, h.beforeDigests);
    await h.session.assets.writeBytes(PICTURE, new Uint8Array([137, 80, 78, 71]));
    const outcome = await saveFolder(h.session, root);
    expect(outcome.kind).toBe('saved');
    expect(reads).toEqual({ [SOURCE]: 1, [second]: 1 });
    expect(Array.from(await h.fs.readBytes(SOURCE))).toEqual(Array.from(h.sourceBytes));
    expect(await h.fs.readBytes(second)).toEqual(projection);
  } finally {
    await h.session.close();
  }
});

it('reports a differing source that appeared during picture copy as partial drift', async () => {
  const h = await folderWithoutSource();
  try {
    const root = replacingPictureWrite(h.realRoot, SOURCE, new Uint8Array([9]));
    holdFolderCopy(h.session, root, h.oldManifest, h.beforeDigests);
    await h.session.assets.writeBytes(PICTURE, new Uint8Array([137, 80, 78, 71]));
    const outcome = await saveFolder(h.session, root);
    expect(outcome).toMatchObject({ kind: 'refused', reason: 'files', partial: true });
    expect(await h.fs.read('caotang.json')).toBe(h.oldManifest);
    expect(await h.fs.read('sources.json')).toBe(h.oldShelf);
    expect(Array.from(await h.fs.readBytes(SOURCE))).toEqual([9]);
  } finally {
    await h.session.close();
  }
});

it('rechecks an identical source that arrived after preflight before writing the shelf and manifest', async () => {
  const h = await folderWithoutSource();
  const arrival = 'sources/s_0123456789.text.json';
  const arrivalBytes = new TextEncoder().encode('{"version":1}');
  await writeSourceFile(h.store, h.projectId, arrival, arrivalBytes);
  try {
    const root = arrivingPictureThenReplaced(h.realRoot, arrival, arrivalBytes, SOURCE, new Uint8Array([9]));
    holdFolderCopy(h.session, root, h.oldManifest, h.beforeDigests);
    await h.session.assets.writeBytes(PICTURE, new Uint8Array([137, 80, 78, 71]));
    const outcome = await saveFolder(h.session, root);
    expect(outcome).toMatchObject({ kind: 'refused', reason: 'files', partial: true });
    expect(await h.fs.read('caotang.json')).toBe(h.oldManifest);
    expect(await h.fs.read('sources.json')).toBe(h.oldShelf);
    expect(Array.from(await h.fs.readBytes(arrival))).toEqual([9]);
  } finally {
    await h.session.close();
  }
});

it('omits the overwrite snapshot when a matching source cannot be read after picture copy', async () => {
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
    const root = breakingSourceAfterPicture(realRoot, SOURCE, PICTURE);
    holdFolderCopy(session, root, oldManifest, beforeDigests);
    await session.assets.writeBytes(PICTURE, new Uint8Array([137, 80, 78, 71]));
    const outcome = await saveFolder(session, root);
    expect(outcome).toMatchObject({ kind: 'refused', reason: 'files', partial: true });
    expect(folderOverwriteSnapshotFor(outcome)).toBeUndefined();
    expect(await fs.read('caotang.json')).toBe(oldManifest);
    expect(await fs.read('sources.json')).toBe(oldShelf);
  } finally {
    await session.close();
  }
});
