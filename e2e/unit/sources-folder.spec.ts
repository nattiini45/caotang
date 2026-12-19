import {
  addDocument,
  readSourceFiles,
  writeProject,
  writeSourceFile,
  type ProjectState,
  type RuntimeStore,
} from '../../packages/store/src/index.js';

import { answerFolderDiffers, completeRecovery, openFolder, saveFolder } from '../../apps/desktop/src/app/lifecycle.js';
import { folderArtifactFs, type DirectoryHandleLike } from '../../apps/desktop/src/app/fs-access.js';

import { memoryFolder } from './memory-folder.js';
import { standInPageEvents } from './page-events.js';

import { emptyProject, expect, expectKind, test, type Closable } from './fixtures.js';

standInPageEvents();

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
  const state = emptyProject(title, NOW);
  addDocument(state, { parentId: 'manuscript', title: 'Notes', body: 'A scene.', now: NOW });
  return state;
}

async function writeFixture(root: DirectoryHandleLike): Promise<ProjectState> {
  const state = project('Shelf folder');
  await writeProject(folderArtifactFs(root), state, { now: NOW });
  return state;
}

async function writeSourceFiles(root: DirectoryHandleLike, shelf: Uint8Array): Promise<void> {
  const fs = folderArtifactFs(root);
  await fs.writeBytesAtomic('sources.json', shelf);
  await fs.writeBytesAtomic('sources.json.bak.1', BACKUP);
  await fs.writeBytesAtomic('sources.json.corrupt-2026-10-08T09-00-00-000Z', CORRUPT);
  await fs.writeBytesAtomic(PDF_PATH, PDF);
  await fs.writeBytesAtomic(PROJECTION_PATH, PROJECTION);
  await fs.writeBytesAtomic('sources/not-a-source.pdf', Uint8Array.from([9]));
}

/** A folder holding the fixture project, and its source files over `shelf` when one is given. */
async function shelfFolder(shelf?: Uint8Array): Promise<DirectoryHandleLike> {
  const { handle: root } = memoryFolder();
  await writeFixture(root);
  if (shelf !== undefined) await writeSourceFiles(root, shelf);
  return root;
}

/** Opens `root`, which must open without a question, and tracks the session so it closes after the test. */
async function openedSession(store: RuntimeStore, root: DirectoryHandleLike, track: <T extends Closable>(value: T) => T) {
  const outcome = await openFolder(store, root);
  expectKind(outcome, 'opened');
  return track(outcome.opened.session);
}

/** Opens `root` once and closes it, so the store holds a copy; then `change` alters the folder and the next open must ask. */
async function differingFolder(store: RuntimeStore, root: DirectoryHandleLike, change: () => Promise<void>) {
  const first = await openFolder(store, root);
  expectKind(first, 'opened');
  await first.opened.session.close();
  await change();
  const asked = await openFolder(store, root);
  expectKind(asked, 'differs');
  return asked.differs;
}

function expectBytes(actual: Uint8Array | undefined, expected: Uint8Array): void {
  expect(Array.from(actual ?? [])).toEqual(Array.from(expected));
}

test('a folder open carries the live shelf, its artifacts and its recovery files byte-for-byte', async ({ store, track }) => {
  const session = await openedSession(store, await shelfFolder(SHELF_A), track);

  const files = await readSourceFiles(store, session.projectId);
  expectBytes(files['sources.json'], SHELF_A);
  expectBytes(files['sources.json.bak.1'], BACKUP);
  expectBytes(files['sources.json.corrupt-2026-10-08T09-00-00-000Z'], CORRUPT);
  expectBytes(files[PDF_PATH], PDF);
  expectBytes(files[PROJECTION_PATH], PROJECTION);
  expect(files['sources/not-a-source.pdf']).toBeUndefined();
});

test('a folder save copies a source artifact the runtime mirror holds before the shelf metadata', async ({ store, track }) => {
  const root = await shelfFolder();
  const session = await openedSession(store, root, track);
  const added = 'sources/s_1123456789.pdf';
  await writeSourceFile(store, session.projectId, added, PDF);

  const saved = await saveFolder(session, root);

  expect(saved).toEqual({ kind: 'saved' });
  expectBytes(await folderArtifactFs(root).readBytes(added), PDF);
});

test('a folder whose source files differ from the stored copy asks instead of replacing them', async ({ store, track }) => {
  const root = await shelfFolder(SHELF_A);
  const differs = await differingFolder(store, root, () => folderArtifactFs(root).writeBytesAtomic('sources.json', SHELF_B));

  const session = track((await answerFolderDiffers(store, differs, 'use-folder')).session);
  const files = await readSourceFiles(store, session.projectId);
  expectBytes(files['sources.json'], SHELF_B);
  expectBytes(files[PDF_PATH], PDF);
});

test('a differing-folder answer copies the source bytes when the writer answers', async ({ store, track }) => {
  const root = await shelfFolder(SHELF_A);
  const differs = await differingFolder(store, root, () => folderArtifactFs(root).writeBytesAtomic('sources.json', SHELF_B));
  await folderArtifactFs(root).writeBytesAtomic('sources.json', SHELF_C);

  const session = track((await answerFolderDiffers(store, differs, 'use-folder')).session);
  const files = await readSourceFiles(store, session.projectId);
  expectBytes(files['sources.json'], SHELF_C);
});

test('using a differing folder removes a stored source artifact the folder no longer holds', async ({ store, track }) => {
  const root = await shelfFolder(SHELF_A);
  const differs = await differingFolder(store, root, () => folderArtifactFs(root).remove(PDF_PATH));

  const session = track((await answerFolderDiffers(store, differs, 'use-folder')).session);
  const files = await readSourceFiles(store, session.projectId);
  expect(files[PDF_PATH]).toBeUndefined();
  expectBytes(files[PROJECTION_PATH], PROJECTION);
});

test('an accepted folder recovery carries the shelf files beside the damaged manifest', async ({ store, track }) => {
  const { handle: root } = memoryFolder();
  const state = await writeFixture(root);
  await writeProject(folderArtifactFs(root), state, { now: NOW });
  await folderArtifactFs(root).writeAtomic('caotang.json', '{"formatVersion": 1, "project": ');
  await writeSourceFiles(root, SHELF_B);

  const outcome = await openFolder(store, root);
  expectKind(outcome, 'recover');
  const accepted = await completeRecovery(store, outcome.recovery);

  expectKind(accepted, 'opened');
  const session = track(accepted.opened.session);
  const files = await readSourceFiles(store, session.projectId);
  expectBytes(files['sources.json'], SHELF_B);
  expectBytes(files['sources.json.bak.1'], BACKUP);
  expectBytes(files[PDF_PATH], PDF);
});
