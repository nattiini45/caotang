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
import { folderOverwriteSnapshotFor, holdFolderCopy, saveFolder } from '../src/app/folder-save.js';
import { folderArtifactFs, type DirectoryHandleLike } from '../src/app/fs-access.js';
import { ProjectSession } from '../src/app/session.js';
import { deferred } from './support/async.js';

const pdfHost = vi.hoisted(() => ({ lines: 'Passage 1.' }));
vi.mock('../src/source-pdf/host.js', () => ({
  SourcePdfHost: class {
    async extract(): Promise<unknown> {
      return {
        projection: { version: 1, extractor: 'test', pages: [{ width: 100, height: 100, lines: [pdfHost.lines] }] },
        metadata: { title: 'A paper' },
        scan: false,
      };
    }
    dispose(): void {}
  },
}));

const SOURCE = 'sources/s_0123456789.pdf';
const PICTURE = 'assets/a_0123456789.png';
const ID = 's_0123456789';
const CURRENT = `sources/${ID}.text.${'a'.repeat(64)}.json`;
const FOLDER_ONLY = `sources/${ID}.text.${'b'.repeat(64)}.json`;
const RUNTIME_ONLY = `sources/${ID}.text.${'c'.repeat(64)}.json`;
const ROTATED_OUT = `sources/${ID}.text.${'d'.repeat(64)}.json`;
const STAMP = '2026-12-25T00:00:00.000Z';

/** A shelf whose one source names `artifact` as its reading projection. */
function shelfNaming(artifact: string, title = 'A paper'): SourcesFileData {
  return {
    version: 1,
    sources: [{
      id: ID,
      kind: 'pdf',
      title,
      origin: { importedAt: STAMP, via: 'file' },
      file: SOURCE,
      text: { extractor: 'test-1', sha256: 'a'.repeat(64), extractedAt: STAMP, artifact },
      addedAt: STAMP,
      updatedAt: STAMP,
    }],
    annotations: [],
  };
}


/** A folder handle whose read of `path` pauses once when `armed` reports true. */
function pausingShelfRead(
  root: DirectoryHandleLike,
  path: string,
  armed: () => boolean,
): { handle: DirectoryHandleLike; started: Promise<void>; release: () => void } {
  const started = deferred<void>();
  const gate = deferred<void>();
  let fired = false;
  const wrap = (dir: DirectoryHandleLike, at: string): DirectoryHandleLike => ({
    ...dir,
    async getDirectoryHandle(child, options) {
      return wrap(await dir.getDirectoryHandle(child, options), `${at}${child}/`);
    },
    async getFileHandle(child, options) {
      if (!fired && `${at}${child}` === path && armed()) {
        fired = true;
        started.resolve();
        await gate.promise;
      }
      return dir.getFileHandle(child, options);
    },
  });
  return { handle: wrap(root, ''), started: started.promise, release: () => gate.resolve() };
}

/** A session that arms a destination read pause when a sweep or the selection reach is requested. */
class ReachArmedSession extends ProjectSession {
  onReach: (() => void) | undefined;
  onSweep: (() => void) | undefined;
  override sourceProjectionReach(): ReadonlySet<string> {
    const reach = super.sourceProjectionReach();
    const arm = this.onReach;
    this.onReach = undefined;
    arm?.();
    return reach;
  }
  override sourceProjectionSweep(...args: Parameters<ProjectSession['sourceProjectionSweep']>): ReturnType<ProjectSession['sourceProjectionSweep']> {
    const reader = super.sourceProjectionSweep(...args);
    const arm = this.onSweep;
    this.onSweep = undefined;
    arm?.();
    return reader;
  }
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
function replacingPictureWrite(root: DirectoryHandleLike, path: string, bytes: Uint8Array, also: () => void = () => {}): DirectoryHandleLike {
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
              also();
            },
          };
        },
      };
    },
  });
  return wrap(root, '');
}

/** A folder where `path` appears holding `bytes` once the file at `trigger` is written, as another program adding it during the source copy. */
function arrivingAfterWrite(root: DirectoryHandleLike, trigger: string, path: string, bytes: Uint8Array, also: () => unknown = () => {}): DirectoryHandleLike {
  const wrap = (dir: DirectoryHandleLike, at: string): DirectoryHandleLike => ({
    ...dir,
    async getDirectoryHandle(child, options) {
      return wrap(await dir.getDirectoryHandle(child, options), `${at}${child}/`);
    },
    async getFileHandle(child, options) {
      const handle = await dir.getFileHandle(child, options);
      if (`${at}${child}` !== trigger) return handle;
      return {
        ...handle,
        async createWritable() {
          const writable = await handle.createWritable();
          return {
            ...writable,
            async close() {
              await writable.close();
              await folderArtifactFs(root).writeBytesAtomic(path, bytes);
              await also();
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

it('leaves an identical source a shelf re-enumeration finds as it is and saves', async () => {
  const h = await folderWithoutSource();
  try {
    const root = replacingPictureWrite(h.realRoot, SOURCE, h.sourceBytes, () => {
      h.session.state.sources = structuredClone(h.session.state.sources);
    });
    holdFolderCopy(h.session, root, h.oldManifest, h.beforeDigests);
    await h.session.assets.writeBytes(PICTURE, new Uint8Array([137, 80, 78, 71]));
    const outcome = await saveFolder(h.session, root);
    expect(outcome.kind).toBe('saved');
    expect(Array.from(await h.fs.readBytes(SOURCE))).toEqual(Array.from(h.sourceBytes));
  } finally {
    await h.session.close();
  }
});

it.each([
  ['when a later one collides', () => {}],
  ['when the shelf is enumerated again', (session: ProjectSession) => { session.state.sources = structuredClone(session.state.sources); }],
] as const)('does not write back a source deleted after this save copied it %s', async (_when, change) => {
  const h = await folderWithoutSource();
  const second = 'sources/s_0123456789.text.json';
  const secondBytes = new TextEncoder().encode('{"version":1}');
  await writeSourceFile(h.store, h.projectId, second, secondBytes);
  try {
    const collides = _when === 'when a later one collides';
    const trigger = collides ? SOURCE : second;
    const root = arrivingAfterWrite(h.realRoot, trigger, second, secondBytes, async () => {
      await h.fs.remove(SOURCE);
      change(h.session);
    });
    holdFolderCopy(h.session, root, h.oldManifest, h.beforeDigests);
    const outcome = await saveFolder(h.session, root);
    expect(outcome).toMatchObject({ kind: 'refused', reason: 'files', partial: true });
    expect(await h.fs.exists(SOURCE)).toBe(false);
    expect(await h.fs.read('caotang.json')).toBe(h.oldManifest);
    expect(await h.fs.read('sources.json')).toBe(h.oldShelf);
  } finally {
    await h.session.close();
  }
});

it('reports a matching source edited while the shelf changed under the picture copy as a partial save', async () => {
  const h = await folderWithoutSource();
  await h.fs.writeBytesAtomic(SOURCE, h.sourceBytes);
  try {
    const root = replacingPictureWrite(h.realRoot, SOURCE, new Uint8Array([9]), () => {
      h.session.state.sources = structuredClone(h.session.state.sources);
    });
    holdFolderCopy(h.session, root, h.oldManifest, await projectFileDigests(h.fs));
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

it('keeps an untouched external edit out of the baseline a partial save leaves', async () => {
  const h = await folderWithoutSource();
  await h.fs.writeBytesAtomic(SOURCE, h.sourceBytes);
  try {
    const root = replacingPictureWrite(h.realRoot, SOURCE, new Uint8Array([9]), () => {
      h.session.state.sources = structuredClone(h.session.state.sources);
    });
    holdFolderCopy(h.session, root, h.oldManifest, await projectFileDigests(h.fs));
    const external = h.oldShelf.replace('An earlier paper', 'Edited elsewhere');
    await h.fs.writeBytesAtomic('sources.json', new TextEncoder().encode(external));
    await h.session.assets.writeBytes(PICTURE, new Uint8Array([137, 80, 78, 71]));

    const asked = await saveFolder(h.session, root);
    expect(asked).toMatchObject({ kind: 'refused', reason: 'files' });
    const partial = await saveFolder(h.session, root, { overwriteConfirmed: true, overwriteSnapshot: folderOverwriteSnapshotFor(asked)! });
    expect(partial).toMatchObject({ kind: 'refused', reason: 'files', partial: true });
    await h.fs.writeBytesAtomic(SOURCE, h.sourceBytes);

    const retried = await saveFolder(h.session, root);

    expect(retried).toMatchObject({ kind: 'refused', reason: 'files' });
    expect(await h.fs.read('sources.json')).toBe(external);
  } finally {
    await h.session.close();
  }
});

it('keeps a projection both copies hold when it saves to a folder without a baseline', async () => {
  const now = new Date(STAMP);
  const store = await openTestStore();
  const state = createProjectState(createEmptyManifest('Project', now));
  const projectId = state.manifest.project.id;
  state.sources = shelfNaming(CURRENT);
  await writeProjectState(store, state);
  const { handle: root } = memoryFolder();
  const fs = folderArtifactFs(root);
  await writeProject(fs, state);
  const bytes = new TextEncoder().encode('{"version":1}');
  for (const path of [CURRENT, RUNTIME_ONLY]) {
    await writeSourceFile(store, projectId, path, bytes);
    await fs.writeBytesAtomic(path, bytes);
  }
  const session = new ProjectSession({ store, projectId, state, shadow: null });
  try {
    const asked = await saveFolder(session, root);
    const outcome = asked.kind === 'saved' ? asked : await saveFolder(session, root, { overwriteConfirmed: true, overwriteSnapshot: folderOverwriteSnapshotFor(asked)! });
    expect(outcome.kind).toBe('saved');
    expect(await fs.exists(RUNTIME_ONLY)).toBe(true);
    expect(await readSourceFile(store, projectId, RUNTIME_ONLY)).toEqual(bytes);
  } finally {
    await session.close();
  }
});

it('refuses at once when a source the folder held is deleted before the preflight', async () => {
  const h = await folderWithoutSource();
  const others = ['sources/s_0123456789.text.json', 'sources/s_2123456789.pdf', 'sources/s_3123456789.pdf'];
  for (const path of others) await writeSourceFile(h.store, h.projectId, path, new TextEncoder().encode(path));
  await h.fs.writeBytesAtomic(SOURCE, h.sourceBytes);
  const beforeDigests = await projectFileDigests(h.fs);
  try {
    let gone = false;
    let lookups = 0;
    const counted = countingSourceReads(h.realRoot, [SOURCE]);
    const wrap = (dir: DirectoryHandleLike, at: string): DirectoryHandleLike => ({
      ...dir,
      async getDirectoryHandle(child, options) {
        return wrap(await dir.getDirectoryHandle(child, options), `${at}${child}/`);
      },
      async getFileHandle(child, options) {
        const path = `${at}${child}`;
        if (path === others[2]) lookups += 1;
        // Another program removes the source once the save has digested the folder.
        if (path === SOURCE && !gone && counted.reads[SOURCE]! > 0) {
          gone = true;
          await h.fs.remove(SOURCE);
        }
        return dir.getFileHandle(child, options);
      },
    });
    const root = wrap(counted.handle, '');
    holdFolderCopy(h.session, root, h.oldManifest, beforeDigests);
    const outcome = await saveFolder(h.session, root);
    expect(outcome).toMatchObject({ kind: 'refused', reason: 'files', partial: true });
    expect(await h.fs.exists(SOURCE)).toBe(false);
    // The other pending files are looked at by the preflight and the one planning pass, not again for each of them.
    expect(lookups).toBeLessThanOrEqual(2);
  } finally {
    await h.session.close();
  }
});

it('rereads a source it already wrote only once after a collision, not on each retry pass', async () => {
  const h = await folderWithoutSource();
  const colliding = 'sources/s_0123456789.text.json';
  const later = 'sources/s_2123456789.pdf';
  const secondColliding = 'sources/s_3123456789.pdf';
  const collidingBytes = new TextEncoder().encode('{"version":1}');
  const laterBytes = new Uint8Array([4, 5, 6]);
  const secondBytes = new Uint8Array([7, 8]);
  await writeSourceFile(h.store, h.projectId, colliding, collidingBytes);
  await writeSourceFile(h.store, h.projectId, later, laterBytes);
  await writeSourceFile(h.store, h.projectId, secondColliding, secondBytes);
  try {
    // Two collisions: one after the first write, and one after a write of the first retry.
    const arriving = arrivingAfterWrite(arrivingAfterWrite(h.realRoot, SOURCE, colliding, collidingBytes), later, secondColliding, secondBytes);
    const { handle: root, reads } = countingSourceReads(arriving, [SOURCE, later]);
    holdFolderCopy(h.session, root, h.oldManifest, h.beforeDigests);
    const outcome = await saveFolder(h.session, root);
    expect(outcome.kind).toBe('saved');
    // The source written before the collisions is checked once more before the metadata, and once by the digest after the save.
    expect(reads).toEqual({ [SOURCE]: 2, [later]: 2 });
    expect(Array.from(await h.fs.readBytes(colliding))).toEqual(Array.from(collidingBytes));
    expect(Array.from(await h.fs.readBytes(later))).toEqual(Array.from(laterBytes));
    expect(Array.from(await h.fs.readBytes(secondColliding))).toEqual(Array.from(secondBytes));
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

it('keeps the saved shelf snapshot consistent with the copied projections when a re-extraction lands during the destination read', async () => {
  const now = new Date(STAMP);
  const store = await openTestStore();
  const state = createProjectState(createEmptyManifest('Project', now));
  const projectId = state.manifest.project.id;
  await writeProjectState(store, state);
  const pdf = new TextEncoder().encode('%PDF-1.7\nfixture\n');
  const { handle: baseRoot } = memoryFolder();
  const folderFs = folderArtifactFs(baseRoot);
  const armed = { value: false };
  const pause = pausingShelfRead(baseRoot, 'sources.json', () => armed.value);
  const session = new ReachArmedSession({ store, projectId, state, shadow: null });
  try {
    const imported = await session.importStagedSources([{ stagingId: await session.stageSourcePdf(pdf), fileName: 'paper.pdf' }]);
    expect(imported.ok).toBe(true);
    const source = session.state.sources?.sources[0];
    if (source === undefined) throw new Error('no source was imported');
    pdfHost.lines = 'Passage 2.';
    expect((await session.retextSource({ sourceId: source.id, stagingId: await session.stageSourcePdf(pdf) })).ok).toBe(true);
    const republished = session.state.sources?.sources[0]?.text?.artifact;
    if (republished === undefined) throw new Error('the re-extraction did not repoint the record');
    const newest = session.undo.groups().at(-1);
    if (newest === undefined) throw new Error('no undo group for the re-extraction');
    expect((await session.undoGroup(newest.id)).kind).toBe('done');
    // The undone projection is retained only by the runtime's recovery shelf.
    const current = session.state.sources;
    if (current === undefined) throw new Error('the shelf disappeared');
    const backup: SourcesFileData = { ...current, sources: current.sources.map((entry) => ({ ...entry, text: { ...entry.text!, artifact: republished } })), annotations: [] };
    await writeSourceFile(store, projectId, 'sources.json.bak.1', new TextEncoder().encode(JSON.stringify(backup)));
    // The folder was saved before the undo: its live shelf is the canonical shelf and it holds no re-extraction projection.
    const folderState = createProjectState(createEmptyManifest('Project', now));
    folderState.manifest.project.id = projectId;
    folderState.sources = JSON.parse(JSON.stringify(current)) as SourcesFileData;
    await writeProject(folderFs, folderState);
    const oldManifest = await folderFs.read('caotang.json');
    const beforeDigests = await projectFileDigests(folderFs);
    holdFolderCopy(session, pause.handle, oldManifest, beforeDigests);
    session.onReach = () => {
      armed.value = true;
    };
    const saving = saveFolder(session, pause.handle);
    await pause.started;
    // The destination read is paused after reachability was captured; republish the same projection so the live shelf names it.
    pdfHost.lines = 'Passage 2.';
    expect((await session.retextSource({ sourceId: source.id, stagingId: await session.stageSourcePdf(pdf) })).ok).toBe(true);
    expect(session.state.sources?.sources[0]?.text?.artifact).toBe(republished);
    armed.value = false;
    pause.release();
    const outcome = await saving;
    expect(outcome.kind).toBe('saved');
    expect(await folderFs.exists(republished)).toBe(true);
    const saved = JSON.parse(await folderFs.read('sources.json')) as SourcesFileData;
    expect(saved.sources[0]?.text?.artifact).toBe(republished);
    expect(Array.from(await folderFs.readBytes(republished))).toEqual(Array.from((await readSourceFile(store, projectId, republished)) ?? []));
  } finally {
    await session.close();
  }
});

it('restores a projection only an existing destination recovery shelf names', async () => {
  const now = new Date(STAMP);
  const store = await openTestStore();
  const state = createProjectState(createEmptyManifest('Project', now));
  const projectId = state.manifest.project.id;
  state.sources = shelfNaming(CURRENT);
  await writeProjectState(store, state);
  const folderState = createProjectState(createEmptyManifest('Project', now));
  folderState.manifest.project.id = projectId;
  folderState.sources = shelfNaming(CURRENT);
  const { handle: root } = memoryFolder();
  const fs = folderArtifactFs(root);
  await writeProject(fs, folderState);
  // Both live shelves name CURRENT; only the destination's existing recovery shelf names FOLDER_ONLY, whose bytes live only in runtime storage.
  await fs.writeAtomic('sources.json.bak.1', JSON.stringify(shelfNaming(FOLDER_ONLY)));
  const bytes = new TextEncoder().encode('{"version":1}');
  await writeSourceFile(store, projectId, CURRENT, bytes);
  await writeSourceFile(store, projectId, FOLDER_ONLY, bytes);
  await fs.writeBytesAtomic(CURRENT, bytes);
  const oldManifest = await fs.read('caotang.json');
  const beforeDigests = await projectFileDigests(fs);
  const session = new ProjectSession({ store, projectId, state, shadow: null });
  try {
    holdFolderCopy(session, root, oldManifest, beforeDigests);
    const outcome = await saveFolder(session, root);
    expect(outcome.kind).toBe('saved');
    expect(await fs.exists(FOLDER_ONLY)).toBe(true);
    expect(Array.from(await fs.readBytes(FOLDER_ONLY))).toEqual(Array.from(bytes));
    expect(Array.from((await readSourceFile(store, projectId, FOLDER_ONLY)) ?? [])).toEqual(Array.from(bytes));
  } finally {
    await session.close();
  }
});

it('removes a runtime projection after the destination rotates out its last recovery reference', async () => {
  const now = new Date(STAMP);
  const store = await openTestStore();
  const state = createProjectState(createEmptyManifest('Project', now));
  const projectId = state.manifest.project.id;
  state.sources = shelfNaming(CURRENT, 'Saved');
  await writeProjectState(store, state);
  const folderState = createProjectState(createEmptyManifest('Project', now));
  folderState.manifest.project.id = projectId;
  folderState.sources = shelfNaming(CURRENT, 'Earlier');
  const { handle: root } = memoryFolder();
  const fs = folderArtifactFs(root);
  await writeProject(fs, folderState);
  const bytes = new TextEncoder().encode('{"version":1}');
  await writeSourceFile(store, projectId, CURRENT, bytes);
  await writeSourceFile(store, projectId, ROTATED_OUT, bytes);
  await fs.writeBytesAtomic(CURRENT, bytes);
  // Only the folder's oldest recovery generation names ROTATED_OUT, which is missing from the folder and copied in by this save; runtime has already rotated that generation out.
  await fs.writeAtomic('sources.json.bak.1', JSON.stringify(shelfNaming(CURRENT, 'Earlier')));
  await fs.writeAtomic('sources.json.bak.2', JSON.stringify(shelfNaming(CURRENT, 'Earlier')));
  await fs.writeAtomic('sources.json.bak.3', JSON.stringify(shelfNaming(ROTATED_OUT, 'Earlier')));
  const oldManifest = await fs.read('caotang.json');
  const beforeDigests = await projectFileDigests(fs);
  const session = new ProjectSession({ store, projectId, state, shadow: null });
  try {
    holdFolderCopy(session, root, oldManifest, beforeDigests);
    const outcome = await saveFolder(session, root);
    expect(outcome.kind).toBe('saved');
    // The shelf write rotated that generation out: both stores drop the projection it was the last reference to.
    expect(await fs.exists(ROTATED_OUT)).toBe(false);
    expect(await readSourceFile(store, projectId, ROTATED_OUT)).toBeUndefined();
  } finally {
    await session.close();
  }
});

it('copies and publishes a projection created during the first runtime sweep', async () => {
  const now = new Date(STAMP);
  const store = await openTestStore();
  const state = createProjectState(createEmptyManifest('Project', now));
  const projectId = state.manifest.project.id;
  await writeProjectState(store, state);
  const pdf = new TextEncoder().encode('%PDF-1.7\nfixture\n');
  const { handle: baseRoot } = memoryFolder();
  const folderFs = folderArtifactFs(baseRoot);
  const armed = { value: false };
  const pause = pausingShelfRead(baseRoot, 'sources.json', () => armed.value);
  const session = new ReachArmedSession({ store, projectId, state, shadow: null });
  try {
    const imported = await session.importStagedSources([{ stagingId: await session.stageSourcePdf(pdf), fileName: 'paper.pdf' }]);
    expect(imported.ok).toBe(true);
    const source = session.state.sources?.sources[0];
    if (source === undefined) throw new Error('no source was imported');
    // The folder is saved with the canonical shelf, which names no re-extraction projection.
    const folderState = createProjectState(createEmptyManifest('Project', now));
    folderState.manifest.project.id = projectId;
    folderState.sources = JSON.parse(JSON.stringify(session.state.sources)) as SourcesFileData;
    await writeProject(folderFs, folderState);
    const oldManifest = await folderFs.read('caotang.json');
    const beforeDigests = await projectFileDigests(folderFs);
    holdFolderCopy(session, pause.handle, oldManifest, beforeDigests);
    session.onSweep = () => {
      armed.value = true;
    };
    const saving = saveFolder(session, pause.handle);
    await pause.started;
    // The first runtime sweep is paused with the preflight already done; re-extracting now creates a projection it never enumerated.
    pdfHost.lines = 'Passage 2.';
    expect((await session.retextSource({ sourceId: source.id, stagingId: await session.stageSourcePdf(pdf) })).ok).toBe(true);
    const created = session.state.sources?.sources[0]?.text?.artifact;
    if (created === undefined) throw new Error('the re-extraction did not repoint the record');
    expect(await readSourceFile(store, projectId, created)).toBeDefined();
    armed.value = false;
    pause.release();
    const outcome = await saving;
    expect(outcome.kind).toBe('saved');
    expect(await folderFs.exists(created)).toBe(true);
    const saved = JSON.parse(await folderFs.read('sources.json')) as SourcesFileData;
    expect(saved.sources[0]?.text?.artifact).toBe(created);
    expect(Array.from(await folderFs.readBytes(created))).toEqual(Array.from((await readSourceFile(store, projectId, created)) ?? []));
  } finally {
    await session.close();
  }
});



