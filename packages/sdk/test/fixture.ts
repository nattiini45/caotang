/**
 * The "Lighthouse Keeper" project folder the Node hosts' tests share (the SDK here; the CLI and the MCP server import it as
 * `../../sdk/test/fixture.js`, as they import `endpoint.js`): written by the store into a temporary folder, so a host opens it as a
 * person's. Nothing is mocked.
 */

import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { addDocument, addFolder, type ProjectState } from '@caotang/store';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import { projectWith, type NodeSpec } from '@caotang/store/testing';
import { writeProjectFixture } from '../../store/test/project-folder-fixture.js';

export const OPENED = new Date('2026-10-08T09:00:00.000Z');
export const CHAPTER_ONE = 'n_CHAPTR0001';
export const CHAPTER_TWO = 'n_CHAPTR0002';
export const LANDING = 'n_BEACH00001';
export const STORM = 'n_TEMPEST001';
export const FRIEND = 'n_BRAVE00001';
export const ELENA = 'c_HANNE00001';
export const SHOTS_FOLDER = 'n_SH0TS00001';
export const SHOT_ONE = 'n_SH0T0NE001';
export const TAVERN = 'n_TAVERN0001';
export const LANDING_BODY = 'The ferry was late, as always.';

const TAVERN_INK = ['-> tavern', '=== tavern ===', 'Innkeeper: Ah, a traveller.', '* [Order an ale] -> END', '* [Leave] -> END', ''].join('\n');

export interface SeedOptions {
  /** The project's name. Default 'The Lighthouse Keeper'. */
  readonly name?: string;
  /**
   * `three` (default): the three scenes the demo provider's intents name, The Landing and The Storm in Chapter 1 and The Friend in
   * Chapter 2. `landing`: Chapter 1 holding The Landing alone.
   */
  readonly scenes?: 'three' | 'landing';
  /** The Landing's synopsis. */
  readonly synopsis?: string;
  /** Whether the codex holds Elena, the keeper. Default true. */
  readonly codex?: boolean;
  /** A storyboard folder holding one shot, after the scenes. */
  readonly shot?: { readonly action?: string; readonly image?: string };
  /** A dialogue container, The Tavern, at the end of the manuscript. */
  readonly dialogue?: boolean;
}

/** The fixture project as a state, before it is written. */
export function lighthouseState(options: SeedOptions = {}): ProjectState {
  const landing: NodeSpec = {
    parentId: CHAPTER_ONE,
    title: 'The Landing',
    body: LANDING_BODY,
    id: LANDING,
    ...(options.synopsis === undefined ? {} : { synopsis: options.synopsis }),
  };
  const nodes: NodeSpec[] =
    options.scenes === 'landing'
      ? [{ title: 'Chapter 1', type: 'folder', id: CHAPTER_ONE }, landing]
      : [
          { title: 'Chapter 1', type: 'folder', id: CHAPTER_ONE },
          { title: 'Chapter 2', type: 'folder', id: CHAPTER_TWO },
          landing,
          { parentId: CHAPTER_ONE, title: 'The Storm', body: 'Rain.\n\n***\n\nThe lamp failed.', id: STORM },
          { parentId: CHAPTER_TWO, title: 'The Friend', id: FRIEND },
        ];
  const state = projectWith({
    ...(options.name === undefined ? {} : { title: options.name }),
    now: OPENED,
    nodes,
    ...(options.codex === false ? {} : { codex: [{ id: ELENA, name: 'Elena', description: 'The keeper.' }] }),
  });
  if (options.shot !== undefined) addShot(state, options.shot.action, options.shot.image);
  if (options.dialogue === true) {
    addDocument(state, { parentId: 'manuscript', title: 'The Tavern', type: 'dialogue', body: TAVERN_INK, now: OPENED, id: TAVERN });
  }
  return state;
}

/**
 * A storyboard folder holding one shot, as the storyboard package writes them (storyboard.md 2.1): a folder of kind `storyboard`, and a
 * node of type `shot` carrying its stored metadata. Written by hand, so the hosts' tests do not depend on the storyboard package.
 */
function addShot(state: ProjectState, action = 'The harbour, empty.', image?: string): void {
  const folder = addFolder(state, { parentId: 'manuscript', title: 'Shots', now: OPENED, id: SHOTS_FOLDER });
  Object.assign(folder, { kind: 'storyboard' });
  const stamp = OPENED.toISOString();
  const shot = {
    id: SHOT_ONE,
    parentId: SHOTS_FOLDER,
    type: 'shot',
    title: 'Shot one',
    order: 0,
    status: null,
    label: null,
    keywords: [],
    synopsis: '',
    notes: '',
    createdAt: stamp,
    updatedAt: stamp,
    shot: { shotSize: 'WS', action, durationSec: 6, ...(image === undefined ? {} : { image }) },
  };
  state.manifest.tree.push(shot as unknown as (typeof state.manifest.tree)[number]);
}

/** Writes the fixture project into `root`. */
export async function seedProject(root: string, options: SeedOptions = {}): Promise<void> {
  await writeProjectFixture(root, lighthouseState(options), OPENED);
}

/**
 * Every file under a folder, relative and sorted, with its bytes: the whole observable state of the folder. `base64` (default) keeps
 * every byte; `utf8` reads each file as text.
 */
export function folderBytes(root: string, encoding: 'base64' | 'utf8' = 'base64', dir = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const rel = dir === '' ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) Object.assign(out, folderBytes(root, encoding, rel));
    else out[rel] = readFileSync(join(root, rel)).toString(encoding);
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** A fresh folder under the system temp directory, named for the host and the test. The caller removes it. */
export function tempDir(label: string, host = 'sdk'): string {
  return mkdtempSync(join(tmpdir(), `caotang-${host}-${label}-`));
}

/** Removes a folder the tests made. Retries cover Windows holding a file handle for a moment after close. */
export function removeDir(path: string): void {
  rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

/**
 * A folder for the calling file's cases: made before and removed after each case, or once for the whole file with `per: 'file'`.
 * Seeded with the fixture project unless `seed` is false.
 */
export function setupFolder(label: string, options: { readonly seed?: boolean; readonly per?: 'case' | 'file' } = {}): { readonly root: string } {
  const folder = { root: '' };
  const [before, after] = options.per === 'file' ? [beforeAll, afterAll] : [beforeEach, afterEach];
  before(async () => {
    folder.root = tempDir(label);
    if (options.seed !== false) await seedProject(folder.root);
  });
  after(() => removeDir(folder.root));
  return folder;
}

/** Every item an async iterable yields, pushed onto `into` as it arrives, so a caller can read what came before a rejection. */
export async function collect<T>(iterable: AsyncIterable<T>, into: T[] = []): Promise<T[]> {
  for await (const item of iterable) into.push(item);
  return into;
}
