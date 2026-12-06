import { expect, test } from '@playwright/test';

import {
  MANIFEST_FILE,
  MemoryArtifactFs,
  MemoryIndexedDb,
  ZIP_ENGINE,
  addDocument,
  createEmptyManifest,
  createProjectState,
  openRuntimeStore,
  readSourceFiles,
  writeProject,
  writeProjectState,
  writeSourceFiles,
  type ProjectState,
} from '../../packages/store/src/index.js';

import { completeEncodingReview, createFolderProject, exportStoredBundle, importBundle, removeProject, type Opened, type OpenOutcome } from '../../apps/desktop/src/app/lifecycle.js';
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
const SHELF_BYTES = Uint8Array.from([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(SHELF)]);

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

test('a stored shelf whose bytes are not UTF-8 survives a bundle export and import byte-for-byte', async () => {
  const invalidShelf = Uint8Array.from([0xff, 0x00, 0x41]);
  const store = await openRuntimeStore(new MemoryIndexedDb(), 'caotang-sources-invalid-bundle');
  const state = project('Invalid shelf');
  await writeProjectState(store, state, { now: NOW });
  await writeSourceFiles(store, state.manifest.project.id, { 'sources.json': invalidShelf, [PDF_PATH]: PDF });

  const exported = await exportStoredBundle(store, state.manifest.project.id);
  const outcome = await importBundle(store, exported.bytes, 'Invalid.caotang');

  const openedProject = await openedOf(Promise.resolve(outcome));
  const files = await readSourceFiles(store, openedProject.session.projectId);
  expect(Array.from(files['sources.json'] ?? [])).toEqual(Array.from(invalidShelf));
  expect(Array.from(files[PDF_PATH] ?? [])).toEqual(Array.from(PDF));
  await openedProject.session.close();
  store.close();
});

test('a bundle paused for a document encoding still carries its source shelf and artifacts into the adopt', async () => {
  const state = project('Encoding pause');
  const node = addDocument(state, { parentId: 'manuscript', title: 'Notes', body: 'A scene.', now: NOW });
  const fs = new MemoryArtifactFs();
  await writeProject(fs, state, { now: NOW });
  const path = `docs/${node.id}.md`;
  const documentBytes = Uint8Array.from([0xff, 0xfe, 0x41]);
  const { zipSync } = await ZIP_ENGINE.load();
  const bytes = zipSync({
    [MANIFEST_FILE]: new TextEncoder().encode(fs.snapshot()[MANIFEST_FILE]!),
    [path]: documentBytes,
    'sources.json': SHELF_BYTES,
    [PDF_PATH]: PDF,
    [PROJECTION_PATH]: PROJECTION,
  });
  const store = await openRuntimeStore(new MemoryIndexedDb(), 'caotang-sources-encoding-bundle');

  const outcome = await importBundle(store, bytes, 'Encoding.caotang');
  expect(outcome.kind).toBe('encoding');
  if (outcome.kind !== 'encoding') return;
  const done = await completeEncodingReview(store, outcome.encoding, [{ path, action: 'leave' }]);

  const openedProject = await openedOf(Promise.resolve(done));
  const files = await readSourceFiles(store, openedProject.session.projectId);
  expect(Array.from(files['sources.json'] ?? [])).toEqual(Array.from(SHELF_BYTES));
  expect(Array.from(files[PDF_PATH] ?? [])).toEqual(Array.from(PDF));
  expect(Array.from(files[PROJECTION_PATH] ?? [])).toEqual(Array.from(PROJECTION));
  await openedProject.session.close();
  store.close();
});

test('a foreign file under sources is left out instead of blocking the bundle', async () => {
  const store = await openRuntimeStore(new MemoryIndexedDb(), 'caotang-sources-foreign-bundle');
  const state = project('Foreign source file');
  await writeProjectState(store, state, { now: NOW });
  await writeSourceFiles(store, state.manifest.project.id, {
    ...sourceFiles(),
    'sources/not-a-caotang-artifact.txt': Uint8Array.from([1, 2, 3]),
  });

  const bundle = await exportStoredBundle(store, state.manifest.project.id);
  const entries = zipEntries(bundle.bytes);

  expectBytes(entries.get('sources.json'), SHELF_BYTES);
  expectBytes(entries.get(PDF_PATH), PDF);
  expect(entries.has('sources/not-a-caotang-artifact.txt')).toBe(false);
  store.close();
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
