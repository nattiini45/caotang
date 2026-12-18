/**
 * The rig the store's command tests share: a fixed clock, the envelope they dispatch, the tree readers, and the
 * two-chapter story the binder, codex and exit-gate tests act on. Its ids are well-formed (Crockford, no I/L/O/U), so a
 * state built from it passes the format's own validator.
 */

import type { Command, PermissionContext } from '@caotang/bus';
import { command, type CommandOptions, fixedClock, type TestBus } from '@caotang/bus/testing';

import { nodeById, type ProjectState } from '../src/index.js';
import { projectWith, storeHarness } from '../src/testing.js';

/** A fixed clock, so an inverse's `createdAt` is an assertion and not a number. */
export const TICK = 1_760_000_000_000;
export const clock = fixedClock(TICK);

export const OPENED = new Date('2026-10-02T15:00:00.000Z');

export const CHAPTER_ONE = 'n_CHAPTR0001';
export const CHAPTER_TWO = 'n_CHAPTR0002';
export const LANDING = 'n_ANDNG00001';
export const STORM = 'n_STRM000001';
export const OTHER = 'n_THER000001';
export const ENTRY = 'c_ENA0000001';
export const ENTRY_TWO = 'c_KSTR000001';
export const LANDING_BODY = 'The ferry was late, as always.';

/** An envelope stamped a second before the clock reads. */
export const cmd = ({ name, params, ...options }: CommandOptions & Pick<Command, 'name' | 'params'>): Command =>
  command(name, params, { createdAt: TICK - 1_000, ...options });

export function node(state: ProjectState, id: string) {
  const found = nodeById(state, id);
  if (!found) throw new Error(`fixture is missing node ${id}`);
  return found;
}

/** Sibling ids under `parentId`, in the order the tree renders them. */
export function children(state: ProjectState, parentId: string): string[] {
  return state.manifest.tree
    .filter((n) => n.parentId === parentId)
    .sort((a, b) => a.order - b.order)
    .map((n) => n.id);
}

/** The store's test bus over {@link storyState}, with the fixed clock and the caller's §4 flow facts when given. */
export function storyHarness(permission?: PermissionContext): TestBus<ProjectState> {
  return storeHarness({ clock, state: storyState(), ...(permission === undefined ? {} : { permission }) });
}

/** Two chapters, three scenes (The Landing carrying status, label, keywords and a synopsis) and two codex entries. */
export function storyState(): ProjectState {
  return projectWith({
    now: OPENED,
    // `binder.setMeta` is vocabulary-validated, and an empty manifest declares no labels.
    labels: [
      { id: 'act-1', name: 'Act 1', color: '#8a8a8a' },
      { id: 'act-2', name: 'Act 2', color: '#4a90d9' },
    ],
    nodes: [
      { type: 'folder', title: 'Chapter 1', id: CHAPTER_ONE },
      { type: 'folder', title: 'Chapter 2', id: CHAPTER_TWO },
      {
        parentId: CHAPTER_ONE,
        title: 'The Landing',
        body: LANDING_BODY,
        id: LANDING,
        status: 'draft',
        label: 'act-1',
        keywords: ['sea', 'grief'],
        synopsis: 'Elena returns to the island.',
      },
      { parentId: CHAPTER_ONE, title: 'The Storm', id: STORM },
      { parentId: CHAPTER_TWO, title: 'The Letter', id: OTHER },
    ],
    codex: [
      { id: ENTRY, name: 'Elena', description: 'The keeper.' },
      { id: ENTRY_TWO, name: 'Kestrel', type: 'other', description: 'The bird.' },
    ],
  });
}
