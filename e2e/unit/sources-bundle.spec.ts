import {
  MANIFEST_FILE,
  MemoryArtifactFs,
  ZIP_ENGINE,
  addDocument,
  readSourceFiles,
  writeProject,
  writeProjectState,
  writeSourceFiles,
  type ProjectState,
  type RuntimeStore,
} from '../../packages/store/src/index.js';

import { completeEncodingReview, createFolderProject, exportStoredBundle, importBundle, removeProject, type OpenOutcome } from '../../apps/desktop/src/app/lifecycle.js';
import { folderArtifactFs } from '../../apps/desktop/src/app/fs-access.js';

import { zipEntries } from '../zip-entries.js';
import { memoryFolder } from './memory-folder.js';
import { standInPageEvents } from './page-events.js';

import { emptyProject, expect, expectKind, test, type Closable } from './fixtures.js';

standInPageEvents();

const NOW = new Date('2026-10-08T09:00:00Z');
const SHELF = '{"version":1,"sources":[],"annotations":[]}\n';
const PDF_PATH = 'sources/s_0123456789.pdf';
const PROJECTION_PATH = 'sources/s_0123456789.text.json';
const PDF = Uint8Array.from([37, 80, 68, 70, 0, 255]);
const PROJECTION = new TextEncoder().encode('{"version":1,"pages":[]}');
const SHELF_BYTES = Uint8Array.from([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(SHELF)]);

function project(title: string): ProjectState {
  return emptyProject(title, NOW);
}

function sourceFiles(): Record<string, Uint8Array> {
  return {
    'sources.json': SHELF_BYTES.slice(),
    [PDF_PATH]: PDF.slice(),
    [PROJECTION_PATH]: PROJECTION.slice(),
  };
}

/** A project titled `title` written to `store` with the given source files, as a page that made it holds it. */
async function storedProject(store: RuntimeStore, title: string, files: Record<string, Uint8Array>): Promise<ProjectState> {
  const state = project(title);
  await writeProjectState(store, state, { now: NOW });
  await writeSourceFiles(store, state.manifest.project.id, files);
  return state;
}

/** The session of an outcome that opened, tracked so it closes after the test. A pause or a recovery offer is a broken fixture. */
async function openedSession(outcome: OpenOutcome | Promise<OpenOutcome>, track: <T extends Closable>(value: T) => T) {
  const result = await outcome;
  expectKind(result, 'opened', 'expected the project to open, not to pause or be offered a recovery');
  return track(result.opened.session);
}

function expectBytes(actual: Uint8Array | undefined, expected: Uint8Array): void {
  expect(Array.from(actual ?? [])).toEqual(Array.from(expected));
}

test('a stored source shelf and its artifacts survive a bundle export and import byte-for-byte', async ({ store, track }) => {
  const state = await storedProject(store, 'Bundled sources', {
    ...sourceFiles(),
    'sources.json.bak.1': Uint8Array.from([1]),
    'sources.json.corrupt-2026-10-08T09-00-00-000Z': Uint8Array.from([2]),
  });

  const bundle = await exportStoredBundle(store, state.manifest.project.id);
  const entries = zipEntries(bundle.bytes);
  expectBytes(entries.get('sources.json'), SHELF_BYTES);
  expectBytes(entries.get(PDF_PATH), PDF);
  expectBytes(entries.get(PROJECTION_PATH), PROJECTION);
  expect(entries.has('sources.json.bak.1')).toBe(false);
  expect(entries.has('sources.json.corrupt-2026-10-08T09-00-00-000Z')).toBe(false);

  await removeProject(store, state.manifest.project.id);
  const session = await openedSession(importBundle(store, bundle.bytes, 'Bundled sources.caotang'), track);
  const imported = await readSourceFiles(store, session.projectId);
  expectBytes(imported['sources.json'], SHELF_BYTES);
  expectBytes(imported[PDF_PATH], PDF);
  expectBytes(imported[PROJECTION_PATH], PROJECTION);
});

test('a stored shelf whose bytes are not UTF-8 survives a bundle export and import byte-for-byte', async ({ store, track }) => {
  const invalidShelf = Uint8Array.from([0xff, 0x00, 0x41]);
  const state = await storedProject(store, 'Invalid shelf', { 'sources.json': invalidShelf, [PDF_PATH]: PDF });

  const exported = await exportStoredBundle(store, state.manifest.project.id);
  const session = await openedSession(importBundle(store, exported.bytes, 'Invalid.caotang'), track);

  const files = await readSourceFiles(store, session.projectId);
  expectBytes(files['sources.json'], invalidShelf);
  expectBytes(files[PDF_PATH], PDF);
});

test('a bundle paused for a document encoding still carries its source shelf and artifacts into the adopt', async ({ store, track }) => {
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

  const outcome = await importBundle(store, bytes, 'Encoding.caotang');
  expectKind(outcome, 'encoding');
  const session = await openedSession(completeEncodingReview(store, outcome.encoding, [{ path, action: 'leave' }]), track);

  const files = await readSourceFiles(store, session.projectId);
  expectBytes(files['sources.json'], SHELF_BYTES);
  expectBytes(files[PDF_PATH], PDF);
  expectBytes(files[PROJECTION_PATH], PROJECTION);
});

test('a foreign file under sources is left out instead of blocking the bundle', async ({ store }) => {
  const state = await storedProject(store, 'Foreign source file', {
    ...sourceFiles(),
    'sources/not-a-caotang-artifact.txt': Uint8Array.from([1, 2, 3]),
  });

  const bundle = await exportStoredBundle(store, state.manifest.project.id);
  const entries = zipEntries(bundle.bytes);

  expectBytes(entries.get('sources.json'), SHELF_BYTES);
  expectBytes(entries.get(PDF_PATH), PDF);
  expect(entries.has('sources/not-a-caotang-artifact.txt')).toBe(false);
});

test('copying a stored project into a new folder writes its source shelf and artifacts byte-for-byte', async ({ store, track }) => {
  const state = await storedProject(store, 'Copied sources', sourceFiles());

  const { handle } = memoryFolder();
  await openedSession(createFolderProject(store, handle, 'Copied sources', state.manifest.project.id), track);
  const fs = folderArtifactFs(handle);
  expectBytes(await fs.readBytes('sources.json'), SHELF_BYTES);
  expectBytes(await fs.readBytes(PDF_PATH), PDF);
  expectBytes(await fs.readBytes(PROJECTION_PATH), PROJECTION);
});
