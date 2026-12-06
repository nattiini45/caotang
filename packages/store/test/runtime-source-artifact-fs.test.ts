/** The runtime store's ArtifactFs binding for the source shelf's artifact set (sources-and-evidence.md §2.2). */

import { afterEach, describe, expect, it } from 'vitest';
import {
  ArtifactNotFoundError,
  addDocument,
  createEmptyManifest,
  createProjectState,
  runtimeSourceArtifactFs,
  writeSourceFile,
  type ProjectState,
  type RuntimeStore,
} from '../src/index.js';
import { MemoryIndexedDb } from '../src/runtime/memory-idb.js';
import { openRuntimeStore, writeProjectState } from '../src/runtime/store.js';

const OPENED = new Date('2026-12-05T10:00:00.000Z');
const PROJECT = 'p_9XK2M4Q7RZ';
const PDF_PATH = 'sources/s_0123456789.pdf';
const PDF = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);

function fixtureProject(): ProjectState {
  const manifest = createEmptyManifest('Research', OPENED);
  manifest.project.id = PROJECT;
  const state = createProjectState(manifest);
  addDocument(state, { parentId: 'manuscript', title: 'Notes', body: 'A scene.', now: OPENED, id: 'n_7K2QX9M4A1' });
  return state;
}

const opened: RuntimeStore[] = [];
async function openStore(): Promise<RuntimeStore> {
  const store = await openRuntimeStore(new MemoryIndexedDb(), 'caotang-runtime-source-artifact-fs');
  opened.push(store);
  await writeProjectState(store, fixtureProject(), { now: OPENED });
  return store;
}
afterEach(() => {
  for (const store of opened.splice(0)) store.close();
});

describe('the runtime source artifact filesystem', () => {
  it('writes, reads, lists and removes bytes by path', async () => {
    const store = await openStore();
    const fs = runtimeSourceArtifactFs(store, PROJECT);
    await fs.writeBytesAtomic(PDF_PATH, PDF);
    expect(Array.from(await fs.readBytes(PDF_PATH))).toEqual(Array.from(PDF));
    expect(await fs.exists(PDF_PATH)).toBe(true);
    expect(await fs.exists('sources')).toBe(true);
    expect(await fs.listFiles('sources')).toEqual(['s_0123456789.pdf']);
    expect(await fs.listDirs('')).toEqual(['sources']);
    await fs.remove(PDF_PATH);
    expect(await fs.exists(PDF_PATH)).toBe(false);
    await expect(fs.readBytes(PDF_PATH)).rejects.toBeInstanceOf(ArtifactNotFoundError);
  });

  it('reads and writes text as UTF-8 without sharing the caller\'s bytes', async () => {
    const store = await openStore();
    const fs = runtimeSourceArtifactFs(store, PROJECT);
    const bytes = new TextEncoder().encode('{"version":1}\n');
    await fs.writeBytesAtomic('sources.json', bytes);
    bytes[0] = 0;
    expect(await fs.read('sources.json')).toBe('{"version":1}\n');
    await fs.writeAtomic('sources.json.bak.1', '{"version":1,"sources":[]}\n');
    expect(Array.from(await fs.readBytes('sources.json.bak.1'))).toEqual(Array.from(new TextEncoder().encode('{"version":1,"sources":[]}\n')));
  });

  it('throws ArtifactNotFoundError for an absent file and for a missing binary read', async () => {
    const store = await openStore();
    const fs = runtimeSourceArtifactFs(store, PROJECT);
    await expect(fs.read('sources.json')).rejects.toBeInstanceOf(ArtifactNotFoundError);
    await expect(fs.readBytes(PDF_PATH)).rejects.toBeInstanceOf(ArtifactNotFoundError);
  });

  it('rejects a binary file read as text when it is not UTF-8', async () => {
    const store = await openStore();
    const fs = runtimeSourceArtifactFs(store, PROJECT);
    await writeSourceFile(store, PROJECT, PDF_PATH, PDF);
    await expect(fs.read(PDF_PATH)).rejects.toThrow();
  });

  it('does not let a remove remove a directory, and removing an absent file is a no-op', async () => {
    const store = await openStore();
    const fs = runtimeSourceArtifactFs(store, PROJECT);
    await fs.writeBytesAtomic(PDF_PATH, PDF);
    await expect(fs.remove('sources')).rejects.toThrow('refusing to remove a directory');
    await fs.remove('sources/missing.pdf');
    expect(Array.from(await fs.readBytes(PDF_PATH))).toEqual(Array.from(PDF));
  });

  it('keeps an ensured directory present for this binding, and refuses to remove it', async () => {
    const store = await openStore();
    const fs = runtimeSourceArtifactFs(store, PROJECT);
    await fs.ensureDir('sources');
    expect(await fs.exists('sources')).toBe(true);
    expect(await fs.listDirs('')).toEqual(['sources']);
    await expect(fs.remove('sources')).rejects.toThrow('refusing to remove a directory');
  });

  it('lists only direct files and direct directories', async () => {
    const store = await openStore();
    const fs = runtimeSourceArtifactFs(store, PROJECT);
    await fs.writeBytesAtomic('sources/s_0123456789.pdf', PDF);
    await fs.writeAtomic('sources.json', '{}\n');
    await fs.writeAtomic('sources.json.bak.1', '{}\n');
    expect(await fs.listFiles('')).toEqual(['sources.json', 'sources.json.bak.1']);
    expect(await fs.listFiles('sources')).toEqual(['s_0123456789.pdf']);
    expect(await fs.listDirs('')).toEqual(['sources']);
    expect(await fs.listDirs('sources')).toEqual([]);
  });
});
