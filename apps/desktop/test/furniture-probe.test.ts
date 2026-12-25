/**
 * The goal probe's section-limit and page readouts (goals-progress §11, furniture-store/session.ts): pages are estimated
 * at 250 counted words, and a limited section is counted with its exclusions.
 */
import { expect, it } from 'vitest';

import { addDocument, addFolder, createEmptyManifest, createProjectState } from '@caotang/store';

import { goalProbeFor } from '../src/app/furniture-store/session.js';

const T = new Date('2026-10-08T09:00:00.000Z');
const FOLDER = 'n_ABSTR00001';
const BODY = 'n_BODY000001';
const words = (count: number): string => Array.from({ length: count }, () => 'w').join(' ');

function stateWith(body: string) {
  const state = createProjectState(createEmptyManifest('Limits', T));
  addFolder(state, { parentId: 'manuscript', title: 'Abstract', now: T, id: FOLDER });
  addDocument(state, { parentId: FOLDER, title: 'Body', body, now: T, id: BODY });
  return state;
}

it('reads pages at 250 counted words a page and counts a section with its exclusions', () => {
  const short = goalProbeFor(stateWith('one two three[^1]\n\n[^1]: four five six'), () => 0, []);
  expect(short.isGoalTarget(FOLDER)).toBe(true);
  expect(short.limitOf?.(FOLDER, 'words', [])).toBe(7);
  expect(short.limitOf?.(FOLDER, 'words', ['footnotes'])).toBe(3);
  expect(short.limitOf?.(FOLDER, 'chars', ['footnotes'])).toBe(11);
  expect(short.pagesOf?.(FOLDER)).toBe(1);

  expect(goalProbeFor(stateWith(words(250)), () => 0, []).pagesOf?.(FOLDER)).toBe(1);
  expect(goalProbeFor(stateWith(words(251)), () => 0, []).pagesOf?.(FOLDER)).toBe(2);
  expect(goalProbeFor(stateWith(''), () => 0, []).pagesOf?.(FOLDER)).toBe(0);
});
