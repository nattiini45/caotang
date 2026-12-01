/**
 * A shot coverage kind this build does not know is kept through a project open, and the open's notices name the kind
 * (av-script.md §6). Below the browser, on a real folder open.
 */

import { expect, test } from '@playwright/test';

import { openFolder, type OpenOutcome } from '../../apps/desktop/src/app/lifecycle.js';
import { folderArtifactFs } from '../../apps/desktop/src/app/fs-access.js';
import { addShotNode, addStoryboardFolder } from '../../packages/storyboard/src/index.js';
import {
  MemoryIndexedDb,
  addDocument,
  createEmptyManifest,
  createProjectState,
  nodeById,
  openRuntimeStore,
  writeProject,
} from '../../packages/store/src/index.js';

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

const NOW = new Date('2026-10-09T09:00:00Z');
const FOLDER = 'n_SB0F01DERA';
const SHOT = 'n_SH0TA00001';
const EPISODE = 'n_EP1S0DE001';

test('an unrecognised coverage kind is kept on open and its notice names the kind', async () => {
  const state = createProjectState(createEmptyManifest('Future coverage', NOW, { locale: 'en-US' }));
  addDocument(state, { parentId: 'manuscript', title: 'Episode 1', body: 'HOST: The ferry waits. [0:03]', kind: 'av-script', now: NOW, id: EPISODE });
  addStoryboardFolder(state, { parentId: 'manuscript', title: 'Episode 1 — Shots', id: FOLDER, now: NOW });
  addShotNode(state, { parentId: FOLDER, id: SHOT, title: 'Wide', stored: {}, now: NOW });
  const shot = nodeById(state, SHOT);
  if (shot === undefined) throw new Error('no shot');
  const anchor = { from: 0, to: 28, exact: 'HOST: The ferry waits. [0:03]', prefix: '', suffix: '', capturedRevision: 0 };
  shot.shot = {
    dialogue: [
      { kind: 'future-kind', docId: EPISODE, anchor },
      { kind: 'future-kind', docId: EPISODE, anchor },
      { kind: 'fountain-element', docId: EPISODE, anchor },
    ],
  };

  const { handle } = memoryFolder();
  await writeProject(folderArtifactFs(handle), state, { now: NOW });
  const outcome: OpenOutcome = await openFolder(await openRuntimeStore(new MemoryIndexedDb()), handle);
  if (outcome.kind !== 'opened') throw new Error(`expected the project to open, got ${outcome.kind}`);
  const notices = outcome.opened.notices.filter((line) => line.includes('future-kind'));
  expect(notices).toHaveLength(1);
  expect(notices[0]).toContain('unrecognised kind');
  expect(notices[0]).toContain('was kept');

  const openedShot = nodeById(outcome.opened.session.state, SHOT);
  expect((openedShot?.shot as { dialogue?: { kind: string }[] }).dialogue?.map((entry) => entry.kind)).toEqual(['future-kind', 'future-kind', 'fountain-element']);
  await outcome.opened.session.close();
});
