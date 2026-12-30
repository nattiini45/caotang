/**
 * The writer's pending review in the store (review.md, issue #439; project-format.md §2's additive `review` key):
 * `review.set` through the shipped `execute()` and undo store, the tolerant load of `review`, and the round trip
 * through the manifest.
 *
 * Every refusal is asserted with the state unchanged, because a refusal that wrote anything would be the bug the bus's
 * validate-first rule exists to stop. The load half is held against a hand-edited manifest: an entry this build cannot
 * read is dropped with a warning and the project still opens.
 */
import { describe, expect, it } from 'vitest';
import { newId } from '@caotang/ids';
import type { ReviewEntry } from '@caotang/review';
import {
  createActivityLog,
  createIdempotencyCache,
  createUndoStore,
  createViewState,
  execute,
  type BusContext,
  type CommandName,
  type CommandRegistry,
  type ExecutionOutcome,
  type UndoStore,
} from '@caotang/bus';

import {
  MemoryArtifactFs,
  addDocument,
  createEmptyManifest,
  createProjectCommandRegistry,
  createProjectState,
  readProject,
  serializeManifest,
  validateManifest,
  writeProject,
  type Manifest,
  type ProjectState,
} from '../src/index.js';

const OPENED = new Date('2026-10-02T15:00:00.000Z');
const LATER_MS = Date.parse('2026-10-08T09:00:00.000Z');
const SCENE = 'n_BEACH00001';
const OTHER_SCENE = 'n_STRM000001';
const GHOST = 'n_GHST000001';

const ENTRY: ReviewEntry = {
  suggestions: [
    { id: 's1', kind: 'insert', at: 4, text: 'very ', author: 'A. Reader', date: '2026-01-02T03:04:05.000Z' },
    { id: 's2', kind: 'delete', at: 9, text: 'old ' },
  ],
  comments: [{ id: 'c1', at: 4, anchor: 'very late', text: 'Why?', author: 'A. Reader' }],
};

const SMALL: ReviewEntry = { suggestions: [{ id: 's1', kind: 'delete', at: 0, text: 'The ' }], comments: [] };

interface Harness {
  readonly state: ProjectState;
  readonly bus: BusContext<ProjectState>;
  readonly registry: CommandRegistry;
  readonly undo: UndoStore;
}

function harness(): Harness {
  const state = createProjectState(createEmptyManifest('The Lighthouse Keeper', OPENED));
  addDocument(state, { parentId: 'manuscript', title: 'The Landing', body: 'The ferry was late.', now: OPENED, id: SCENE });
  addDocument(state, { parentId: 'manuscript', title: 'The Storm', body: 'The wind rose.', now: OPENED, id: OTHER_SCENE });
  const registry = createProjectCommandRegistry({ clock: { now: () => LATER_MS } });
  const undo = createUndoStore({ dispatch: (command) => execute(command, bus, registry) });
  const bus: BusContext<ProjectState> = {
    state,
    view: createViewState(),
    read: () => state,
    undo,
    log: createActivityLog(),
    idempotency: createIdempotencyCache(),
    notify: () => {},
  };
  return { state, bus, registry, undo };
}

function send(h: Harness, name: CommandName, params: Record<string, unknown>, issuedBy: 'user' | 'agent' = 'user') {
  return execute({ id: newId('cmd'), name, params, issuedBy, createdAt: LATER_MS, ...(issuedBy === 'agent' ? { turnId: 'turn_1' } : {}) }, h.bus, h.registry);
}

function succeed(h: Harness, name: CommandName, params: Record<string, unknown>): ExecutionOutcome {
  const result = send(h, name, params);
  if (!result.ok) throw new Error(`${name} was refused: ${result.error.message}`);
  return result.value;
}

function undoGroup(h: Harness, outcome: ExecutionOutcome): void {
  if (outcome.undoGroupId === undefined) throw new Error('the command registered no undo group');
  const undone = h.undo.undo(outcome.undoGroupId);
  if (!undone.ok) throw new Error(`undo refused: ${undone.error.message}`);
  expect(undone.value.failures).toEqual([]);
}

describe('review.set', () => {
  it('writes the document\'s entry, and reports the document with what it holds', () => {
    const h = harness();
    succeed(h, 'review.set', { docId: SCENE, entry: ENTRY });
    expect(h.state.manifest.review).toEqual({ [SCENE]: ENTRY });
    expect(h.bus.log.entries().at(-1)?.summary).toBe('set the pending review of "The Landing": 2 suggestions and 1 comment');
  });

  it('keeps one document\'s entry when another is set', () => {
    const h = harness();
    succeed(h, 'review.set', { docId: SCENE, entry: ENTRY });
    succeed(h, 'review.set', { docId: OTHER_SCENE, entry: SMALL });
    expect(h.state.manifest.review).toEqual({ [SCENE]: ENTRY, [OTHER_SCENE]: SMALL });
  });

  it('clears one document\'s entry, and drops the key with the last one', () => {
    const h = harness();
    succeed(h, 'review.set', { docId: SCENE, entry: ENTRY });
    succeed(h, 'review.set', { docId: OTHER_SCENE, entry: SMALL });
    succeed(h, 'review.set', { docId: SCENE, entry: null });
    expect(h.state.manifest.review).toEqual({ [OTHER_SCENE]: SMALL });
    expect(h.bus.log.entries().at(-1)?.summary).toBe('cleared the pending review of "The Landing"');
    succeed(h, 'review.set', { docId: OTHER_SCENE, entry: null });
    expect(h.state.manifest.review).toBeUndefined();
  });

  it('is undone by the exact inverse: the previous entry, or a clear when there was none', () => {
    const h = harness();
    const first = succeed(h, 'review.set', { docId: SCENE, entry: ENTRY });
    const replaced = succeed(h, 'review.set', { docId: SCENE, entry: SMALL });
    undoGroup(h, replaced);
    expect(h.state.manifest.review).toEqual({ [SCENE]: ENTRY });
    undoGroup(h, first);
    expect(h.state.manifest.review).toBeUndefined();

    // A clear is undone by the entry it removed, and the set before it by the clear it never had.
    const set = succeed(h, 'review.set', { docId: SCENE, entry: ENTRY });
    const cleared = succeed(h, 'review.set', { docId: SCENE, entry: null });
    expect(h.state.manifest.review).toBeUndefined();
    undoGroup(h, cleared);
    expect(h.state.manifest.review).toEqual({ [SCENE]: ENTRY });
    undoGroup(h, set);
    expect(h.state.manifest.review).toBeUndefined();
  });

  it('refuses an id that is not a document, an unreadable entry and an agent, and writes nothing', () => {
    const h = harness();
    expect(send(h, 'review.set', { docId: 'manuscript', entry: ENTRY })).toMatchObject({ ok: false, error: { code: 'invalid-params' } });
    expect(send(h, 'review.set', { docId: SCENE, entry: { suggestions: 'none' } })).toMatchObject({ ok: false, error: { code: 'invalid-params' } });
    expect(send(h, 'review.set', { docId: SCENE, entry: ENTRY }, 'agent')).toMatchObject({ ok: false, error: { code: 'permission-denied', risk: 'never' } });
    expect(h.state.manifest.review).toBeUndefined();
    expect(h.undo.groups()).toEqual([]);
  });
});

describe('a deleted document', () => {
  it('loses its review entry, and the undo of the delete brings it back', () => {
    const h = harness();
    succeed(h, 'review.set', { docId: SCENE, entry: ENTRY });
    succeed(h, 'review.set', { docId: OTHER_SCENE, entry: SMALL });
    const deleted = succeed(h, 'project.deleteNode', { nodeId: SCENE });
    expect(h.state.manifest.review).toEqual({ [OTHER_SCENE]: SMALL });
    undoGroup(h, deleted);
    expect(h.state.manifest.review).toEqual({ [SCENE]: ENTRY, [OTHER_SCENE]: SMALL });
  });

  it('drops the key when the deleted document held the last entry, and the undo restores it', () => {
    const h = harness();
    succeed(h, 'review.set', { docId: SCENE, entry: ENTRY });
    const deleted = succeed(h, 'project.deleteNode', { nodeId: SCENE });
    expect(h.state.manifest.review).toBeUndefined();
    undoGroup(h, deleted);
    expect(h.state.manifest.review).toEqual({ [SCENE]: ENTRY });
  });

  it('leaves an entry whose id is not a document alone', () => {
    const h = harness();
    h.state.manifest.review = { [SCENE]: ENTRY, [GHOST]: SMALL };
    succeed(h, 'project.deleteNode', { nodeId: OTHER_SCENE });
    expect(h.state.manifest.review).toEqual({ [SCENE]: ENTRY, [GHOST]: SMALL });
  });
});

/** A manifest with `review` set to whatever a hand edit might have put there. */
function manifestWith(review: unknown): Manifest {
  const manifest = createEmptyManifest('Review', OPENED);
  (manifest as unknown as Record<string, unknown>)['review'] = review;
  return manifest;
}

function load(review: unknown) {
  return validateManifest(manifestWith(review), { docFiles: [] });
}

describe('review on load', () => {
  it('keeps an entry as the reader normalised it, with no warning', () => {
    const report = load({ [SCENE]: { ...ENTRY, junk: true, suggestions: [{ ...ENTRY.suggestions[0], extra: 1 }, ENTRY.suggestions[1]] } });
    expect(report.ok).toBe(true);
    expect(report.warnings).toEqual([]);
    expect(report.manifest?.review).toEqual({ [SCENE]: ENTRY });
  });

  it('drops a value that is not an object, with a warning, and the project still opens', () => {
    const report = load([]);
    expect(report.ok).toBe(true);
    expect(report.warnings.map((w) => w.path)).toContain('review');
    expect(report.manifest).not.toHaveProperty('review');
  });

  it('drops an entry it cannot read and keeps the others, each warning naming where', () => {
    const report = load({ [SCENE]: ENTRY, [OTHER_SCENE]: 'nope', [GHOST]: { suggestions: [] } });
    expect(report.ok).toBe(true);
    expect(report.manifest?.review).toEqual({ [SCENE]: ENTRY });
    expect(report.warnings.map((w) => w.path)).toEqual([`review.${OTHER_SCENE}`, `review.${GHOST}`]);
  });

  it('drops the key when nothing readable is left', () => {
    const report = load({ [SCENE]: { suggestions: [{ id: 's1', kind: 'replace', at: 0, text: 'x' }] } });
    expect(report.ok).toBe(true);
    expect(report.manifest).not.toHaveProperty('review');
  });
});

describe('review round trip', () => {
  function withReview(): ProjectState {
    const state = createProjectState(createEmptyManifest('The Lighthouse Keeper', OPENED));
    addDocument(state, { parentId: 'manuscript', title: 'The Landing', body: 'The ferry was late.', now: OPENED, id: SCENE });
    state.manifest.review = { [SCENE]: ENTRY };
    return state;
  }

  it('writes each entry through the canonical writer, keyed by document id', () => {
    const text = serializeManifest(withReview().manifest);
    expect(text).toContain(`"review": {`);
    expect(text).toContain(`"${SCENE}": {`);
    expect(JSON.parse(text).review).toEqual({ [SCENE]: ENTRY });
  });

  it('writes no key for a project with nothing pending', () => {
    expect(serializeManifest(createEmptyManifest('Plain', OPENED))).not.toContain('review');
    const empty = withReview();
    empty.manifest.review = {};
    expect(serializeManifest(empty.manifest)).not.toContain('review');
  });

  it('is lossless through the folder: write, read, write again is byte for byte the same', async () => {
    const fs = new MemoryArtifactFs();
    await writeProject(fs, withReview(), { now: OPENED });
    const loaded = await readProject(fs);
    expect(loaded.state.manifest.review).toEqual({ [SCENE]: ENTRY });
    expect(loaded.notices.filter((n) => n.path.startsWith('review'))).toEqual([]);
    const first = await fs.read('caotang.json');
    await writeProject(fs, loaded.state, { now: OPENED });
    expect(await fs.read('caotang.json')).toBe(first);
  });
});
