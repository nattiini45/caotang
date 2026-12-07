import { expect, test } from '@playwright/test';

import {
  MemoryIndexedDb,
  addDocument,
  createEmptyManifest,
  createProjectState,
  openRuntimeStore,
  readSourceFiles,
  writeProject,
  writeSourceFile,
  type ProjectState,
} from '../../packages/store/src/index.js';

import { answerFolderDiffers, completeRecovery, openFolder, saveFolder } from '../../apps/desktop/src/app/lifecycle.js';
import { folderArtifactFs } from '../../apps/desktop/src/app/fs-access.js';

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
const PDF_PATH = 'sources/s_0123456789.pdf';
const PROJECTION_PATH = 'sources/s_0123456789.text.json';
const PDF = Uint8Array.from([37, 80, 68, 70, 0, 255]);
const PROJECTION = new TextEncoder().encode('{"version":1,"pages":[]}');
const SHELF_A = Uint8Array.from([0xff, 0x00, 0x41]);
const SHELF_B = new TextEncoder().encode('{"version":1,"sources":[],"annotations":[]}\n');
const SHELF_C = new TextEncoder().encode('{"version":1,"sources":[],"annotations":[],"later":true}\n');
const BACKUP = new TextEncoder().encode('{"version":1,"sources":[],"annotations":[]}');
const CORRUPT = Uint8Array.from([1, 2, 3]);

function project(title: string): ProjectState {
  const state = createProjectState(createEmptyManifest(title, NOW, { locale: 'en-US' }));
  addDocument(state, { parentId: 'manuscript', title: 'Notes', body: 'A scene.', now: NOW });
  return state;
}

async function writeFixture(root: Parameters<typeof folderArtifactFs>[0]): Promise<ProjectState> {
  const state = project('Shelf folder');
  await writeProject(folderArtifactFs(root), state, { now: NOW });
  return state;
}

async function writeSourceFiles(root: Parameters<typeof folderArtifactFs>[0], shelf: Uint8Array): Promise<void> {
  const fs = folderArtifactFs(root);
  await fs.writeBytesAtomic('sources.json', shelf);
  await fs.writeBytesAtomic('sources.json.bak.1', BACKUP);
  await fs.writeBytesAtomic('sources.json.corrupt-2026-10-08T09-00-00-000Z', CORRUPT);
  await fs.writeBytesAtomic(PDF_PATH, PDF);
  await fs.writeBytesAtomic(PROJECTION_PATH, PROJECTION);
  await fs.writeBytesAtomic('sources/not-a-source.pdf', Uint8Array.from([9]));
}

function expectBytes(actual: Uint8Array | undefined, expected: Uint8Array): void {
  expect(Array.from(actual ?? [])).toEqual(Array.from(expected));
}

test('a folder open carries the live shelf, its artifacts and its recovery files byte-for-byte', async () => {
  const { handle: root } = memoryFolder();
  await writeFixture(root);
  await writeSourceFiles(root, SHELF_A);
  const store = await openRuntimeStore(new MemoryIndexedDb(), 'caotang-sources-folder-open');

  const outcome = await openFolder(store, root);

  expect(outcome.kind).toBe('opened');
  if (outcome.kind !== 'opened') return;
  const files = await readSourceFiles(store, outcome.opened.session.projectId);
  expectBytes(files['sources.json'], SHELF_A);
  expectBytes(files['sources.json.bak.1'], BACKUP);
  expectBytes(files['sources.json.corrupt-2026-10-08T09-00-00-000Z'], CORRUPT);
  expectBytes(files[PDF_PATH], PDF);
  expectBytes(files[PROJECTION_PATH], PROJECTION);
  expect(files['sources/not-a-source.pdf']).toBeUndefined();
  await outcome.opened.session.close();
  store.close();
});


test('a folder save copies a source artifact the runtime mirror holds before the shelf metadata', async () => {
  const { handle: root } = memoryFolder();
  await writeFixture(root);
  const store = await openRuntimeStore(new MemoryIndexedDb(), 'caotang-sources-folder-save');
  const outcome = await openFolder(store, root);
  expect(outcome.kind).toBe('opened');
  if (outcome.kind !== 'opened') return;
  const added = 'sources/s_1123456789.pdf';
  await writeSourceFile(store, outcome.opened.session.projectId, added, PDF);

  const saved = await saveFolder(outcome.opened.session, root);

  expect(saved).toEqual({ kind: 'saved' });
  expectBytes(await folderArtifactFs(root).readBytes(added), PDF);
  await outcome.opened.session.close();
  store.close();
});

test('a folder whose source files differ from the stored copy asks instead of replacing them', async () => {
  const { handle: root } = memoryFolder();
  await writeFixture(root);
  await writeSourceFiles(root, SHELF_A);
  const store = await openRuntimeStore(new MemoryIndexedDb(), 'caotang-sources-folder-differs');
  const first = await openFolder(store, root);
  expect(first.kind).toBe('opened');
  if (first.kind !== 'opened') return;
  await first.opened.session.close();
  await folderArtifactFs(root).writeBytesAtomic('sources.json', SHELF_B);

  const asked = await openFolder(store, root);

  expect(asked.kind).toBe('differs');
  if (asked.kind !== 'differs') return;
  const opened = await answerFolderDiffers(store, asked.differs, 'use-folder');
  const files = await readSourceFiles(store, opened.session.projectId);
  expectBytes(files['sources.json'], SHELF_B);
  expectBytes(files[PDF_PATH], PDF);
  await opened.session.close();
  store.close();
});

test('a differing-folder answer copies the source bytes when the writer answers', async () => {
  const { handle: root } = memoryFolder();
  await writeFixture(root);
  await writeSourceFiles(root, SHELF_A);
  const store = await openRuntimeStore(new MemoryIndexedDb(), 'caotang-sources-folder-answer-snapshot');
  const first = await openFolder(store, root);
  expect(first.kind).toBe('opened');
  if (first.kind !== 'opened') return;
  await first.opened.session.close();
  await folderArtifactFs(root).writeBytesAtomic('sources.json', SHELF_B);

  const asked = await openFolder(store, root);
  expect(asked.kind).toBe('differs');
  if (asked.kind !== 'differs') return;
  await folderArtifactFs(root).writeBytesAtomic('sources.json', SHELF_C);

  const opened = await answerFolderDiffers(store, asked.differs, 'use-folder');
  const files = await readSourceFiles(store, opened.session.projectId);
  expectBytes(files['sources.json'], SHELF_C);
  await opened.session.close();
  store.close();
});

test('using a differing folder removes a stored source artifact the folder no longer holds', async () => {
  const { handle: root } = memoryFolder();
  await writeFixture(root);
  await writeSourceFiles(root, SHELF_A);
  const store = await openRuntimeStore(new MemoryIndexedDb(), 'caotang-sources-folder-remove-artifact');
  const first = await openFolder(store, root);
  expect(first.kind).toBe('opened');
  if (first.kind !== 'opened') return;
  await first.opened.session.close();
  await folderArtifactFs(root).remove(PDF_PATH);

  const asked = await openFolder(store, root);

  expect(asked.kind).toBe('differs');
  if (asked.kind !== 'differs') return;
  const opened = await answerFolderDiffers(store, asked.differs, 'use-folder');
  const files = await readSourceFiles(store, opened.session.projectId);
  expect(files[PDF_PATH]).toBeUndefined();
  expectBytes(files[PROJECTION_PATH], PROJECTION);
  await opened.session.close();
  store.close();
});

test('an accepted folder recovery carries the shelf files beside the damaged manifest', async () => {
  const { handle: root } = memoryFolder();
  const state = await writeFixture(root);
  await writeProject(folderArtifactFs(root), state, { now: NOW });
  await folderArtifactFs(root).writeAtomic('caotang.json', '{"formatVersion": 1, "project": ');
  await writeSourceFiles(root, SHELF_B);
  const store = await openRuntimeStore(new MemoryIndexedDb(), 'caotang-sources-folder-recovery');

  const outcome = await openFolder(store, root);
  expect(outcome.kind).toBe('recover');
  if (outcome.kind !== 'recover') return;
  const accepted = await completeRecovery(store, outcome.recovery);

  expect(accepted.kind).toBe('opened');
  if (accepted.kind !== 'opened') return;
  const files = await readSourceFiles(store, accepted.opened.session.projectId);
  expectBytes(files['sources.json'], SHELF_B);
  expectBytes(files['sources.json.bak.1'], BACKUP);
  expectBytes(files[PDF_PATH], PDF);
  await accepted.opened.session.close();
  store.close();
});
