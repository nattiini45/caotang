import { expect, test } from '@playwright/test';

import {
  MemoryIndexedDb,
  createEmptyManifest,
  createProjectState,
  openRuntimeStore,
  readSourceFiles,
  writeProjectState,
  writeSourceFiles,
  type ProjectState,
} from '../../packages/store/src/index.js';

import { createFolderProject, exportStoredBundle, importBundle, removeProject, type Opened, type OpenOutcome } from '../../apps/desktop/src/app/lifecycle.js';
import { folderArtifactFs } from '../../apps/desktop/src/app/fs-access.js';

import { zipEntries } from '../zip-entries.js';
import { memoryFolder } from './memory-folder.js';

const globals = globalThis as unknown as Record<string, unknown>;
let previous: { document: unknown; window: unknown } | null = null;

test.beforeAll(() => {
  previous = { document: globals['document'], window: globals['window'] };
  globals['document'] = new EventTarget();
  globals['window'] = new EventTarget();
});

test.afterAll(() => {
  if (previous === null) return;
  globals['document'] = previous.document;
  globals['window'] = previous.window;
});

const NOW = new Date('2026-10-08T09:00:00Z');
const SHELF = '{"version":1,"sources":[],"annotations":[]}\n';
const PDF_PATH = 'sources/s_0123456789.pdf';
const PROJECTION_PATH = 'sources/s_0123456789.text.json';
const PDF = Uint8Array.from([37, 80, 68, 70, 0, 255]);
const PROJECTION = new TextEncoder().encode('{"version":1,"pages":[]}');
const SHELF_BYTES = new TextEncoder().encode(SHELF);

function project(title: string): ProjectState {
  return createProjectState(createEmptyManifest(title, NOW, { locale: 'en-US' }));
}

function sourceFiles(): Record<string, Uint8Array> {
  return {
    'sources.json': SHELF_BYTES.slice(),
    [PDF_PATH]: PDF.slice(),
    [PROJECTION_PATH]: PROJECTION.slice(),
  };
}

async function openedOf(outcome: Promise<OpenOutcome>): Promise<Opened> {
  const result = await outcome;
  if (result.kind !== 'opened') throw new Error('expected the project to open, not to pause or be offered a recovery');
  return result.opened;
}

function expectBytes(actual: Uint8Array | undefined, expected: Uint8Array): void {
  expect(Array.from(actual ?? [])).toEqual(Array.from(expected));
}

test('a stored source shelf and its artifacts survive a bundle export and import byte-for-byte', async () => {
  const store = await openRuntimeStore(new MemoryIndexedDb());
  const state = project('Bundled sources');
  await writeProjectState(store, state, { now: NOW });
  const stored = sourceFiles();
  stored['sources.json.bak.1'] = Uint8Array.from([1]);
  stored['sources.json.corrupt-2026-10-08T09-00-00-000Z'] = Uint8Array.from([2]);
  await writeSourceFiles(store, state.manifest.project.id, stored);

  const bundle = await exportStoredBundle(store, state.manifest.project.id);
  const entries = zipEntries(bundle.bytes);
  expectBytes(entries.get('sources.json'), SHELF_BYTES);
  expectBytes(entries.get(PDF_PATH), PDF);
  expectBytes(entries.get(PROJECTION_PATH), PROJECTION);
  expect(entries.has('sources.json.bak.1')).toBe(false);
  expect(entries.has('sources.json.corrupt-2026-10-08T09-00-00-000Z')).toBe(false);

  await removeProject(store, state.manifest.project.id);
  const opened = await openedOf(importBundle(store, bundle.bytes, 'Bundled sources.caotang'));
  const imported = await readSourceFiles(store, opened.session.projectId);
  expectBytes(imported['sources.json'], SHELF_BYTES);
  expectBytes(imported[PDF_PATH], PDF);
  expectBytes(imported[PROJECTION_PATH], PROJECTION);
  await opened.session.close();
});

test('copying a stored project into a new folder writes its source shelf and artifacts byte-for-byte', async () => {
  const store = await openRuntimeStore(new MemoryIndexedDb());
  const state = project('Copied sources');
  await writeProjectState(store, state, { now: NOW });
  await writeSourceFiles(store, state.manifest.project.id, sourceFiles());

  const { handle } = memoryFolder();
  const opened = await openedOf(createFolderProject(store, handle, 'Copied sources', state.manifest.project.id));
  const fs = folderArtifactFs(handle);
  expectBytes(await fs.readBytes('sources.json'), SHELF_BYTES);
  expectBytes(await fs.readBytes(PDF_PATH), PDF);
  expectBytes(await fs.readBytes(PROJECTION_PATH), PROJECTION);
  await opened.session.close();
});
