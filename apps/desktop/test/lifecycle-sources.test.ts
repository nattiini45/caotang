import { expect, it } from 'vitest';
import { createEmptyManifest, createProjectState, MemoryArtifactFs, MemoryIndexedDb, openRuntimeStore, readSourceFile, writeProjectState, writeSourceFile } from '@caotang/store';

import { copyStoredSourceFiles } from '../src/app/lifecycle-sources.js';

const SOURCE = 'sources/s_0123456789.pdf';
const PROJECTION = 'sources/s_0123456789.text.json';

async function runtime() {
  const store = await openRuntimeStore(new MemoryIndexedDb());
  const state = createProjectState(createEmptyManifest('Project', new Date('2026-12-07T00:00:00.000Z')));
  await writeProjectState(store, state);
  return { store, projectId: state.manifest.project.id };
}

it('copies stored source artifacts byte-exact and leaves shelf metadata to the shelf writer', async () => {
  const { store, projectId } = await runtime();
  const fs = new MemoryArtifactFs();
  const pdf = new Uint8Array([1, 2, 3]);
  const projection = new TextEncoder().encode('{"version":1}');
  await writeSourceFile(store, projectId, SOURCE, pdf);
  await writeSourceFile(store, projectId, PROJECTION, projection);
  await writeSourceFile(store, projectId, 'sources.json', new TextEncoder().encode('{"version":1}'));
  try {
    await copyStoredSourceFiles(store, projectId, fs);
    expect(await fs.readBytes(SOURCE)).toEqual(pdf);
    expect(await fs.readBytes(PROJECTION)).toEqual(projection);
    expect(await fs.exists('sources.json')).toBe(false);
  } finally {
    store.close();
  }
});

it('does not rewrite an artifact the folder already holds byte-exact', async () => {
  const { store, projectId } = await runtime();
  const bytes = new Uint8Array([1, 2, 3]);
  class CountingFs extends MemoryArtifactFs {
    writes = 0;
    override async writeBytesAtomic(path: string, next: Uint8Array): Promise<void> {
      this.writes += 1;
      await super.writeBytesAtomic(path, next);
    }
  }
  const fs = new CountingFs();
  await writeSourceFile(store, projectId, SOURCE, bytes);
  await fs.writeBytesAtomic(SOURCE, bytes);
  fs.writes = 0;
  try {
    await copyStoredSourceFiles(store, projectId, fs);
    expect(fs.writes).toBe(0);
  } finally {
    store.close();
  }
});

it('refuses a differing artifact before writing any missing artifact', async () => {
  const { store, projectId } = await runtime();
  const fs = new MemoryArtifactFs();
  const missing = 'sources/s_1123456789.pdf';
  await writeSourceFile(store, projectId, SOURCE, new Uint8Array([1]));
  await writeSourceFile(store, projectId, missing, new Uint8Array([2]));
  await fs.writeBytesAtomic(SOURCE, new Uint8Array([9]));
  try {
    await expect(copyStoredSourceFiles(store, projectId, fs)).rejects.toThrow('already in the folder with other contents');
    expect(await fs.exists(missing)).toBe(false);
    expect(await readSourceFile(store, projectId, SOURCE)).toEqual(new Uint8Array([1]));
  } finally {
    store.close();
  }
});
