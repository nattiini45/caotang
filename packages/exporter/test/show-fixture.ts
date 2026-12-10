/** The AV script tests' project: one show folder under the manuscript, holding one episode. */

import { addDocument, addFolder, createEmptyManifest, createProjectState, type CodexEntry, type ProjectState } from '@caotang/store';

import { COMPILED_AT, PROJECT_NAME } from './fixture.js';

export const OPENED = new Date(COMPILED_AT);

export const SHOW_ID = 'n_SHOW000001';
export const EPISODE_ID = 'n_EPISODE001';

/** Three timed segments — 0 s, 10 s and 41.6 s — so every YouTube gate holds. */
export const EPISODE_BODY = [
  '# Episode 1',
  '',
  '## Cold open',
  'NARRATION: Previously, on the show. [0:10] <!-- lineId: sl_0K3M9T2Q7X -->',
  '',
  '## The interview',
  'HOST_A: Welcome back to the show today. [0:30] <!-- lineId: sl_1000000002 -->',
  'GUEST: We lit the lamp. <!-- lineId: sl_1000000003 -->',
  'A note for the editor, not to be read.',
  '',
  '## Outro',
  'HOST_A: See you next week.',
].join('\n');

export interface ShowProjectOptions {
  readonly episode?: string;
  readonly showMeta?: Record<string, unknown>;
  readonly codex?: CodexEntry[];
  /** False leaves the folder a plain one, not marked as a show. */
  readonly asShow?: boolean;
}

export function makeShowProject(options: ShowProjectOptions = {}): ProjectState {
  const state = createProjectState(createEmptyManifest(PROJECT_NAME, OPENED, { locale: 'en-US' }));
  const show = addFolder(state, { parentId: 'manuscript', title: 'The Show', now: OPENED, id: SHOW_ID });
  if (options.asShow !== false) Object.assign(show, { kind: 'show' });
  if (options.showMeta !== undefined) Object.assign(show, { showMeta: options.showMeta });
  const episode = addDocument(state, {
    parentId: SHOW_ID,
    title: 'Episode 1',
    body: options.episode ?? EPISODE_BODY,
    now: OPENED,
    id: EPISODE_ID,
  });
  Object.assign(episode, { kind: 'av-script' });
  for (const entry of options.codex ?? []) (state.manifest.codex ??= []).push(entry);
  return state;
}
