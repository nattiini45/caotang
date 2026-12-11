/**
 * The project's pictures between the browser's copy and a project folder (project-format §2 `assets/`, storyboard.md §2.2), below the
 * page. A folder save copies every picture the browser holds; a folder holding another file under one of them is refused before any
 * picture is written; a bundle made from the projects list reads the browser's copy with no session open; and a folder opened here puts
 * its pictures into that copy, so a later open from the list still has them. A folder whose attach is refused is still read for its
 * pictures; the dangling-image check runs when a project opens, and only against a list that can be trusted (storyboard.md §2.2).
 *
 * The browser's copy is an in-memory IndexedDB here, set as the page's `indexedDB` for each test, the way the page's own is.
 */

import { globals, standInDomEvents } from './agent-rig.js';
import { emptyProject, expect, sessionOver, test } from './fixtures.js';

import { ProjectAssets } from '../../apps/desktop/src/app/project-assets.js';
import type { ProjectSession } from '../../apps/desktop/src/app/session.js';
import { exportStoredBundle, imageDropNotice, openFolder, openProject, type Opened, type OpenOutcome } from '../../apps/desktop/src/app/lifecycle.js';
import { folderArtifactFs, folderBytes } from '../../apps/desktop/src/app/fs-access.js';
import { addShotNode, addStoryboardFolder, danglingImages } from '../../packages/storyboard/src/index.js';
import {
  MemoryIndexedDb,
  addDocument,
  addFolder,
  writeProject,
  type ProjectState,
} from '../../packages/store/src/index.js';

import { zipEntries } from '../zip-entries.js';
import { filesIn, memoryFolder } from './memory-folder.js';

// The session's autosave listens to the page's visibility and page-hide events, which these stand in for, as session-exports.spec does.
standInDomEvents(['indexedDB']);

const NOW = new Date('2026-10-09T09:00:00Z');
/** Valid asset ids: `a_` and ten Crockford base32 characters (no I, L, O or U). */
const PICTURE = 'a_ABCDEF2345';
const OTHER = 'a_BCDEFGHJKM';
/** A file that starts with the PNG signature, which is all the cover import checks. */
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x80, 0xff, 0xc3, 0x28, 0x00, 0x42]);

/** A project with one chapter and one scene, so the project has a body of its own. */
function manuscript(title: string): ProjectState {
  const state = emptyProject(title, NOW);
  addFolder(state, { parentId: 'manuscript', title: 'Chapter 1', id: 'n_CH100000AA', now: NOW });
  addDocument(state, { parentId: 'n_CH100000AA', title: 'The Landing', id: 'n_SCA0000001', body: 'The boat came in with the tide.', now: NOW });
  return state;
}

/** The pictures of project `projectId`, kept in the browser's copy `factory`. */
async function assetsFor(projectId: string, factory: MemoryIndexedDb): Promise<ProjectAssets> {
  const assets = new ProjectAssets();
  await assets.persistFor(projectId, factory);
  return assets;
}

/** An in-memory project folder holding the given files under their paths. */
async function folderHolding(files: Readonly<Record<string, Uint8Array>>): Promise<ReturnType<typeof memoryFolder>> {
  const folder = memoryFolder();
  for (const [path, bytes] of Object.entries(files)) await folderBytes(folder.handle).writeBytes(path, bytes);
  return folder;
}

async function openedOf(outcome: Promise<OpenOutcome>): Promise<Opened> {
  const result = await outcome;
  if (result.kind !== 'opened') throw new Error('expected the project to open, not to be offered a recovery');
  return result.opened;
}

test('a folder attached after a reload gets every picture the browser holds, not only the ones this page wrote', async () => {
  const factory = new MemoryIndexedDb();
  const first = await assetsFor('p_ATTACHALL01', factory);
  await first.writeBytes(`assets/${PICTURE}.png`, PNG);

  const reopened = await assetsFor('p_ATTACHALL01', factory);
  const { handle, tree } = memoryFolder();
  await reopened.attach(handle);

  expect(filesIn(tree).get(`assets/${PICTURE}.png`)).toEqual(PNG);
});

test('a folder holding another file under one of the pictures is refused before any picture is written', async () => {
  const factory = new MemoryIndexedDb();
  const first = await assetsFor('p_REFUSEALL01', factory);
  await first.writeBytes(`assets/${PICTURE}.png`, PNG);
  await first.writeBytes(`assets/${OTHER}.png`, PNG);

  // A page after a reload: both pictures are in the browser's copy only, so the clash is found there and not in memory.
  const reopened = await assetsFor('p_REFUSEALL01', factory);
  const theirs = Uint8Array.from([1, 2, 3]);
  const { handle, tree } = await folderHolding({ [`assets/${PICTURE}.png`]: theirs });

  await expect(reopened.attach(handle)).rejects.toThrow(`assets/${PICTURE}.png`);
  expect(reopened.hasFolder()).toBe(false);
  // Nothing was written: the other picture is not in the folder, and the clashing file is as it was.
  expect([...filesIn(tree).keys()]).toEqual([`assets/${PICTURE}.png`]);
  expect(filesIn(tree).get(`assets/${PICTURE}.png`)).toEqual(theirs);
});

test('a bundle made from the projects list reads the browser’s copy of the pictures, with no session open', async ({ store }) => {
  const factory = new MemoryIndexedDb();
  globals['indexedDB'] = factory;
  const state = manuscript('Listed Book');
  const session = await sessionOver(state, store);
  expect((await session.importCover(PNG)).ok).toBe(true);
  await session.settle();

  // The projects list has no session for the project, so the bundle is made from the browser's copy alone.
  const bundle = await exportStoredBundle(store, state.manifest.project.id);
  expect(bundle.notices).toEqual([]);
  const pictures = [...zipEntries(bundle.bytes).keys()].filter((name) => name.startsWith('assets/'));
  expect(pictures).toHaveLength(1);
});

test('a folder opened here puts its pictures into the browser’s copy, so a later open from the list still has them', async ({ store }) => {
  const factory = new MemoryIndexedDb();
  globals['indexedDB'] = factory;
  const state = manuscript('Folder Book');
  const { handle } = memoryFolder();
  await writeProject(folderArtifactFs(handle), state, { now: NOW });
  await folderBytes(handle).writeBytes(`assets/${PICTURE}.png`, PNG);

  const opened = await openedOf(openFolder(store, handle));
  await opened.session.close();

  // A later open from the list has no folder, so it reads the browser's copy, which must now hold the picture.
  const later = await assetsFor(state.manifest.project.id, factory);
  expect(later.presentIds().has(PICTURE)).toBe(true);
});

const BOARD = 'n_SBFOLDER01';
const SHOT = 'n_SHOTA00001';
const THEIRS = Uint8Array.from([1, 2, 3]);

/** A project whose one shot names `image`. */
function shotProject(image: string): ProjectState {
  const state = emptyProject('Film', NOW);
  addStoryboardFolder(state, { parentId: 'manuscript', title: 'Shots', id: BOARD, now: NOW });
  addShotNode(state, { parentId: BOARD, id: SHOT, title: 'Wide', stored: { shotSize: 'WS', durationSec: 4, image }, now: NOW });
  return state;
}

/** The ids the shots of a session name that its pictures do not hold. */
function dangling(session: ProjectSession): string[] {
  return danglingImages(session.state.manifest.tree, session.assets.presentIds()).map((d) => d.assetId);
}

test('a folder whose attach is refused for a different file is still read: its pictures are present, and the browser’s copy is the one shown', async () => {
  const factory = new MemoryIndexedDb();
  const assets = await assetsFor('p_REFUSEREAD1', factory);
  await assets.writeBytes(`assets/${PICTURE}.png`, PNG);
  const { handle, tree } = await folderHolding({ [`assets/${PICTURE}.png`]: THEIRS, [`assets/${OTHER}.png`]: PNG });

  await assets.listFolder(handle);
  await expect(assets.attach(handle)).rejects.toThrow(`assets/${PICTURE}.png`);

  expect(assets.hasFolder()).toBe(false);
  expect([...assets.presentIds()].sort()).toEqual([PICTURE, OTHER]);
  expect(await assets.readBytes(`assets/${OTHER}.png`)).toEqual(PNG);
  expect(await assets.readBytes(`assets/${PICTURE}.png`)).toEqual(PNG);
  expect(await assets.has(`assets/${OTHER}.png`)).toBe(true);
  // The folder is as it was: reading it wrote nothing and overwrote nothing.
  expect(filesIn(tree).get(`assets/${PICTURE}.png`)).toEqual(THEIRS);
});

test('a shot keeps the picture a refused folder holds, and the one that differs from the browser’s copy, with no drop notice', async ({ store, track }) => {
  globals['indexedDB'] = new MemoryIndexedDb();
  const session = track(await sessionOver(shotProject(OTHER), store));
  await session.assets.writeBytes(`assets/${PICTURE}.png`, PNG);
  const { handle } = await folderHolding({ [`assets/${PICTURE}.png`]: THEIRS, [`assets/${OTHER}.png`]: PNG });

  await expect(session.attachFolder(handle)).rejects.toThrow(PICTURE);
  await session.settle();

  expect(session.imageNotices()).toEqual([]);
  expect(dangling(session)).toEqual([]);
  expect(session.assetsInFolder()).toBe(false);
});

test('a shot naming the picture that differs from the browser’s copy keeps it', async ({ store, track }) => {
  globals['indexedDB'] = new MemoryIndexedDb();
  const session = track(await sessionOver(shotProject(PICTURE), store));
  await session.assets.writeBytes(`assets/${PICTURE}.png`, PNG);
  const { handle } = await folderHolding({ [`assets/${PICTURE}.png`]: THEIRS });

  await expect(session.attachFolder(handle)).rejects.toThrow(PICTURE);
  await session.settle();

  expect(session.imageNotices()).toEqual([]);
  expect(dangling(session)).toEqual([]);
});

test('a folder refused for its compile log still lends its pictures to the shots', async ({ store, track }) => {
  globals['indexedDB'] = new MemoryIndexedDb();
  const session = track(await sessionOver(shotProject(OTHER), store));
  const { handle } = await folderHolding({ [`assets/${OTHER}.png`]: PNG, 'exports/compile-log.json': new TextEncoder().encode('{}') });

  await expect(session.attachFolder(handle)).rejects.toThrow();
  await session.settle();

  expect(session.exportsToFolder()).toBe(false);
  expect(session.imageNotices()).toEqual([]);
  expect(await session.assets.readBytes(`assets/${OTHER}.png`)).toEqual(PNG);
});

test('with no browser copy and no folder listed nothing is dropped, and the check runs once a folder is listed', async ({ store, track }) => {
  globals['indexedDB'] = undefined;
  const session = track(await sessionOver(shotProject(PICTURE), store));
  await session.settle();
  await session.checkImageReferences();
  expect(session.assets.listingAuthoritative()).toBe(false);
  expect(session.imageNotices()).toEqual([]);
  expect(dangling(session)).toEqual([PICTURE]);

  // A folder that holds the picture is a list that can be trusted, and the reference resolves.
  const { handle } = await folderHolding({ [`assets/${PICTURE}.png`]: PNG });
  await session.attachFolder(handle);
  expect(session.assets.listingAuthoritative()).toBe(true);
  expect(session.imageNotices()).toEqual([]);
  expect(dangling(session)).toEqual([]);
});

test('a folder that lists empty is a list that can be trusted: the reference is dropped, once', async ({ store, track }) => {
  globals['indexedDB'] = undefined;
  const session = track(await sessionOver(shotProject(PICTURE), store));
  await session.settle();
  expect(session.imageNotices()).toEqual([]);

  await session.attachFolder(memoryFolder().handle);
  expect(session.imageNotices()).toHaveLength(1);
  expect(session.imageNotices()[0]).toContain(PICTURE);
  await session.checkImageReferences();
  expect(session.imageNotices()).toHaveLength(1);
});

test('a browser copy that cannot be listed is not an empty one: nothing is dropped', async ({ store, track }) => {
  // Reads of the asset store fail, as an unreadable database would; the store opens.
  class ListFails extends MemoryIndexedDb {
    override open(name: string, version?: number): IDBOpenDBRequest {
      const request = super.open(name, version);
      return new Proxy(request, {
        set(target, key, value: unknown) {
          if (key !== 'onsuccess' || typeof value !== 'function') return Reflect.set(target, key, value);
          target.onsuccess = function (this: IDBRequest<IDBDatabase>, ...args: [Event]) {
            const db = target.result;
            const transaction = db.transaction.bind(db);
            db.transaction = ((names: string | string[], mode?: IDBTransactionMode) => {
              if (mode === 'readonly') throw new Error('the asset store cannot be read');
              return transaction(names, mode);
            }) as typeof db.transaction;
            return (value as (event: Event) => void).apply(this, args);
          };
          return true;
        },
        get(target, key) {
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      });
    }
  }
  globals['indexedDB'] = new ListFails();
  const session = track(await sessionOver(shotProject(PICTURE), store));
  await session.settle();
  expect(session.assets.durable()).toBe(false);
  expect((session.assets as unknown as { durableListFailed: boolean }).durableListFailed).toBe(true);
  expect(session.assets.listingAuthoritative()).toBe(false);
  expect(session.imageNotices()).toEqual([]);
  expect(dangling(session)).toEqual([PICTURE]);
});

test('opening a project from the list runs the image check before any view opens, and the drop is saved', async ({ store }) => {
  const state = shotProject(PICTURE);
  const id = state.manifest.project.id;
  globals['indexedDB'] = new MemoryIndexedDb();
  const first = await sessionOver(state, store);
  await first.assets.writeBytes(`assets/${PICTURE}.png`, PNG);
  await first.settle();
  expect(first.imageNotices()).toEqual([]);
  await first.close();

  // The browser's copy is emptied, as cleared site data would: the file is gone and the reference dangles.
  globals['indexedDB'] = new MemoryIndexedDb();
  const opened = await openProject(store, id);
  expect(opened.imageNotices()).toHaveLength(1);
  expect(opened.imageNotices()[0]).toContain(PICTURE);
  expect(imageDropNotice(opened)).toHaveLength(1);
  // The board's own call has nothing left to do.
  await opened.checkImageReferences();
  expect(opened.imageNotices()).toHaveLength(1);
  await opened.close();

  const again = await openProject(store, id);
  expect(again.imageNotices()).toEqual([]);
  expect(imageDropNotice(again)).toEqual([]);
  await again.close();
});
