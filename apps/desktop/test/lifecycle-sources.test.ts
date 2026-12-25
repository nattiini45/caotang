import { afterEach, expect, it } from 'vitest';
import type { SourcesFileData } from '@caotang/sources';
import {
  createEmptyManifest,
  createProjectState,
  MemoryArtifactFs,
  reachableSourceProjectionPaths,
  readSourceFile,
  writeProjectState,
  writeSourceFile,
} from '@caotang/store';
import { closeOpenedStores, openTestStore } from '@caotang/store/testing';

import {
  copyStoredSourceFiles,
  readSourceBundleParts,
  sweepFolderSourceProjections,
  sweepStoredSourceProjections,
} from '../src/app/lifecycle-sources.js';

const SOURCE = 'sources/s_0123456789.pdf';
const PROJECTION = 'sources/s_0123456789.text.json';
const ID = 's_0123456789';
const CURRENT = `sources/${ID}.text.${'a'.repeat(64)}.json`;
const OLD = `sources/${ID}.text.${'b'.repeat(64)}.json`;
const STAMP = '2026-12-07T00:00:00.000Z';

function shelf(): SourcesFileData {
  return {
    version: 1,
    sources: [{
      id: ID,
      kind: 'pdf',
      title: 'A paper',
      origin: { importedAt: STAMP, via: 'file' },
      file: SOURCE,
      text: { extractor: 'test-1', sha256: 'a'.repeat(64), extractedAt: STAMP, artifact: CURRENT },
      addedAt: STAMP,
      updatedAt: STAMP,
    }],
    annotations: [],
  };
}

afterEach(closeOpenedStores);

async function runtime() {
  const store = await openTestStore();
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
  await copyStoredSourceFiles(store, projectId, fs);
  expect(await fs.readBytes(SOURCE)).toEqual(pdf);
  expect(await fs.readBytes(PROJECTION)).toEqual(projection);
  expect(await fs.exists('sources.json')).toBe(false);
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
  await copyStoredSourceFiles(store, projectId, fs);
  expect(fs.writes).toBe(0);
});

it('sweeps an unreachable re-extraction projection from the runtime store and keeps a reachable one', async () => {
  const { store, projectId } = await runtime();
  const bytes = new TextEncoder().encode('{}');
  await writeSourceFile(store, projectId, SOURCE, new Uint8Array([1, 2, 3]));
  await writeSourceFile(store, projectId, CURRENT, bytes);
  await writeSourceFile(store, projectId, OLD, bytes);
  const removed = await sweepStoredSourceProjections(store, projectId, reachableSourceProjectionPaths(shelf()));
  expect(removed).toEqual([OLD]);
  expect(await readSourceFile(store, projectId, OLD)).toBeUndefined();
  expect(await readSourceFile(store, projectId, CURRENT)).toEqual(bytes);
  expect(await readSourceFile(store, projectId, SOURCE)).toBeDefined();
});

it('carries only reachable re-extraction projections in a bundle split', async () => {
  const { store, projectId } = await runtime();
  const bytes = new TextEncoder().encode('{}');
  await writeSourceFile(store, projectId, 'sources.json', new TextEncoder().encode('{"version":1,"sources":[],"annotations":[]}'));
  await writeSourceFile(store, projectId, SOURCE, new Uint8Array([1, 2, 3]));
  await writeSourceFile(store, projectId, CURRENT, bytes);
  await writeSourceFile(store, projectId, OLD, bytes);
  const parts = await readSourceBundleParts(store, projectId, reachableSourceProjectionPaths(shelf()));
  expect(Object.keys(parts.sourceFiles).sort()).toEqual([CURRENT, SOURCE].sort());
  expect(parts.sourceFiles[OLD]).toBeUndefined();
});

it('sweeps an unreachable re-extraction projection from a folder and keeps a reachable one', async () => {
  const fs = new MemoryArtifactFs();
  await fs.writeAtomic(SOURCE, 'original');
  await fs.writeAtomic(CURRENT, '{}');
  await fs.writeAtomic(OLD, '{}');
  const removed = await sweepFolderSourceProjections(fs, reachableSourceProjectionPaths(shelf()));
  expect(removed).toEqual([OLD]);
  expect(await fs.exists(OLD)).toBe(false);
  expect(await fs.exists(CURRENT)).toBe(true);
  expect(await fs.exists(SOURCE)).toBe(true);
});

it('refuses a differing artifact before writing any missing artifact', async () => {
  const { store, projectId } = await runtime();
  const fs = new MemoryArtifactFs();
  const missing = 'sources/s_1123456789.pdf';
  await writeSourceFile(store, projectId, SOURCE, new Uint8Array([1]));
  await writeSourceFile(store, projectId, missing, new Uint8Array([2]));
  await fs.writeBytesAtomic(SOURCE, new Uint8Array([9]));
  await expect(copyStoredSourceFiles(store, projectId, fs)).rejects.toThrow('already in the folder with other contents');
  expect(await fs.exists(missing)).toBe(false);
  expect(await readSourceFile(store, projectId, SOURCE)).toEqual(new Uint8Array([1]));
});
