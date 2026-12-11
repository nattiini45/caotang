/** The AV script tests' project: one show folder under the manuscript, holding one episode. */

import { addDocument, addFolder, createEmptyManifest, createProjectState, type CodexEntry, type ProjectState } from '@caotang/store';

import type { ExportFormat, ExportResult } from '../src/index.js';
import { COMPILED_AT, PROJECT_NAME } from './fixture.js';
import { mediaRig, type ExporterRig } from './rig.js';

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

/** A codex character the speaker `HOST_A` resolves to, so a format shows its display name. */
export const HOST_ALICE = {
  id: 'c_HOSTA00001',
  name: 'Host Alice',
  aliases: ['HOST_A'],
  type: 'character',
  description: '',
  includePolicy: 'auto',
  caseSensitive: false,
  exclude: [],
  attachments: [],
  keywords: [],
} as unknown as CodexEntry;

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
  addEpisode(state, EPISODE_ID, 'Episode 1', options.episode ?? EPISODE_BODY);
  for (const entry of options.codex ?? []) (state.manifest.codex ??= []).push(entry);
  return state;
}

/** A project with no show and no episode in it. */
export function emptyProject(): ProjectState {
  return createProjectState(createEmptyManifest(PROJECT_NAME, OPENED, { locale: 'en-US' }));
}

/** A rig (`rig.ts`) over a show project, under the media tests' byline, with no pictures. */
export function showRig(state: ProjectState = makeShowProject()): ExporterRig {
  return mediaRig({ state, pictures: false });
}

/** The whole manuscript of a show project, compiled through the §4 API. */
export function compileShow(format: ExportFormat, state: ProjectState = makeShowProject()): Promise<ExportResult> {
  return showRig(state).exporter.compile({ includeRootIds: ['manuscript'] }, format);
}

/** The text of the first file {@link compileShow} writes. */
export async function firstShowText(format: ExportFormat, state: ProjectState = makeShowProject()): Promise<string> {
  return (await compileShow(format, state)).files[0]!.blob.text();
}

/** Adds an episode document (the `av-script` kind) under the show, or under `parentId`. */
export function addEpisode(state: ProjectState, id: string, title: string, body: string, parentId = SHOW_ID): void {
  addDocument(state, { parentId, title, body, now: OPENED, id, kind: 'av-script' });
}
