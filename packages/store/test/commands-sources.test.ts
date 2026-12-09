/** `source.annotate` and `source.delete` end to end through the command pipeline. */

import { describe, expect, it } from 'vitest';
import { isIdWithPrefix } from '@caotang/ids';
import {
  createActivityLog,
  createIdempotencyCache,
  createUndoStore,
  createViewState,
  execute,
  executeAsync,
  type BusContext,
  type Command,
  type CommandRegistry,
  type ExecutionOutcome,
} from '@caotang/bus';
import {
  addDocument,
  createEmptyManifest,
  createProjectCommandRegistry,
  createProjectState,
  type ProjectState,
} from '../src/index.js';

const OPENED = new Date('2026-10-02T15:00:00.000Z');
const TICK = 1_760_000_000_000;
const clock = { now: () => TICK };
const SOURCE_ID = 's_7K2QX9M4A1';
const ANNOTATION_ID = 'h_5T4RW9KZB2';

const anchor = {
  address: { page: 0 },
  from: 4,
  to: 9,
  exact: 'ferry',
  prefix: 'The ',
  suffix: ' came',
  sourceSha: 'a'.repeat(64),
  textSha: 'b'.repeat(64),
} as const;

function makeState(): ProjectState {
  const state = createProjectState(createEmptyManifest('The Lighthouse Keeper', OPENED));
  addDocument(state, { parentId: 'manuscript', title: 'The Landing', body: 'The ferry came at noon.', now: OPENED, id: 'n_LANDING00000' });
  state.sources = {
    version: 1,
    sources: [{
      id: SOURCE_ID,
      kind: 'pdf',
      title: 'Crossing notes',
      authors: ['Ada Example'],
      year: 2020,
      bibliographyKey: 'crossing2020',
      tags: ['crossing'],
      origin: { importedAt: OPENED.toISOString(), via: 'file' },
      file: `sources/${SOURCE_ID}.pdf`,
      sha256: 'a'.repeat(64),
      bytes: 1024,
      text: { extractor: 'pdfjs', sha256: 'b'.repeat(64), extractedAt: OPENED.toISOString(), pages: 1 },
      addedAt: OPENED.toISOString(),
      updatedAt: OPENED.toISOString(),
    }],
    annotations: [{
      id: ANNOTATION_ID,
      sourceId: SOURCE_ID,
      kind: 'highlight',
      anchor,
      note: 'Existing note',
      tags: ['existing'],
      origin: 'writer',
      createdAt: OPENED.toISOString(),
      updatedAt: OPENED.toISOString(),
    }],
  };
  return state;
}

function harness(permission?: BusContext<ProjectState>['permission']) {
  const state = makeState();
  const registry: CommandRegistry = createProjectCommandRegistry({ clock });
  const notified: ExecutionOutcome[] = [];
  const undo = createUndoStore({ dispatch: (command) => execute(command, bus, registry) });
  const bus: BusContext<ProjectState> = {
    state,
    view: createViewState(),
    read: () => state,
    ...(permission === undefined ? {} : { permission }),
    undo,
    log: createActivityLog(),
    idempotency: createIdempotencyCache(),
    notify: (outcome) => notified.push(outcome),
  };
  return {
    state,
    bus,
    registry,
    undo,
    async run(command: Command) {
      const result = await executeAsync(command, bus, registry);
      if (!result.ok) throw new Error(`${command.name} was refused: ${result.error.message}`);
      return result.value;
    },
  };
}

function command(name: Command['name'], params: Record<string, unknown>, issuedBy: 'user' | 'agent' = 'user'): Command {
  return { id: `cmd_${Math.random().toString(36).slice(2, 12)}`, name, params, issuedBy, createdAt: TICK };
}

describe('source.annotate', () => {
  it('creates, updates and deletes annotations as one batch, and one undo restores the shelf', async () => {
    const h = harness();
    const before = structuredClone(h.state.sources);
    const outcome = await h.run(command('source.annotate', {
      ops: [
        { action: 'create', sourceId: SOURCE_ID, kind: 'highlight', anchor, note: 'For the crossing', tags: ['crossing'] },
        { action: 'update', annotationId: ANNOTATION_ID, note: null, tags: ['updated'] },
      ],
    }));
    const result = outcome.result as { created: string[]; updated: number; deleted: number };
    expect(result.created).toHaveLength(1);
    expect(isIdWithPrefix('h', result.created[0]!)).toBe(true);
    const created = h.state.sources?.annotations.find((annotation) => annotation.id === result.created[0]);
    expect(created).toMatchObject({ sourceId: SOURCE_ID, note: 'For the crossing', tags: ['crossing'], origin: 'writer' });
    const updated = h.state.sources?.annotations.find((annotation) => annotation.id === ANNOTATION_ID);
    expect(updated).not.toHaveProperty('note');
    expect(updated?.tags).toEqual(['updated']);
    const group = outcome.undoGroupId;
    expect(group).toBeDefined();
    const undone = h.undo.undo(group!);
    expect(undone.ok).toBe(true);
    expect(h.state.sources).toEqual(before);
  });

  it('stamps an agent-created annotation as agent origin', async () => {
    const h = harness({ confirmed: true });
    await h.run(command('source.annotate', {
      ops: [{ action: 'create', sourceId: SOURCE_ID, kind: 'highlight', anchor }],
    }, 'agent'));
    const created = h.state.sources?.annotations.at(-1);
    expect(created?.origin).toBe('agent');
  });

  it('refuses a source with no reading projection before anything changes', async () => {
    const h = harness();
    h.state.sources!.sources[0]!.text = undefined;
    const before = structuredClone(h.state.sources);
    const outcome = await executeAsync(command('source.annotate', {
      ops: [{ action: 'create', sourceId: SOURCE_ID, kind: 'highlight', anchor }],
    }), h.bus, h.registry);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.message).toContain('no selectable text');
    expect(h.state.sources).toEqual(before);
  });

  it('re-runs the full anchor validation before the lazy apply writes', async () => {
    const h = harness();
    const before = structuredClone(h.state.sources);
    const outcome = await executeAsync(command('source.annotate', {
      ops: [{ action: 'create', sourceId: SOURCE_ID, kind: 'highlight', anchor: { ...anchor, to: anchor.to + 1 } }],
    }), h.bus, h.registry);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.message).toContain('complete passage anchor');
    expect(h.state.sources).toEqual(before);
  });
});

describe('source.reanchor', () => {
  it('re-points the anchor in place, keeps id, note and tags, and one undo restores the shelf', async () => {
    const h = harness();
    const before = structuredClone(h.state.sources);
    const moved = { ...anchor, from: 12, to: 17 };
    const outcome = await h.run(command('source.reanchor', { annotationId: ANNOTATION_ID, anchor: moved }));
    expect((outcome.result as { annotationId: string }).annotationId).toBe(ANNOTATION_ID);
    const reanchored = h.state.sources?.annotations.find((annotation) => annotation.id === ANNOTATION_ID);
    expect(reanchored?.anchor).toEqual(moved);
    expect(reanchored?.note).toBe('Existing note');
    expect(reanchored?.tags).toEqual(['existing']);
    expect(reanchored?.updatedAt).not.toBe(before?.annotations[0]?.updatedAt);
    const group = outcome.undoGroupId;
    expect(group).toBeDefined();
    const undone = h.undo.undo(group!);
    expect(undone.ok).toBe(true);
    expect(h.state.sources).toEqual(before);
  });

  it('refuses an anchor of another projection before anything changes', async () => {
    const h = harness();
    const before = structuredClone(h.state.sources);
    const outcome = await executeAsync(command('source.reanchor', { annotationId: ANNOTATION_ID, anchor: { ...anchor, textSha: 'c'.repeat(64) } }), h.bus, h.registry);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.message).toContain('reading projection');
    expect(h.state.sources).toEqual(before);
  });
});

describe('source.delete', () => {
  it('removes the record and its annotations, keeps no artifact bytes in state, and one undo restores both', async () => {
    const h = harness();
    const before = structuredClone(h.state.sources);
    const outcome = await h.run(command('source.delete', { sourceId: SOURCE_ID }));
    expect(h.state.sources?.sources).toEqual([]);
    expect(h.state.sources?.annotations).toEqual([]);
    const group = outcome.undoGroupId;
    expect(group).toBeDefined();
    const undone = h.undo.undo(group!);
    expect(undone.ok).toBe(true);
    expect(h.state.sources).toEqual(before);
    expect(h.state.sources?.sources[0]).not.toHaveProperty('bytesData');
  });

  it('refuses a source with citation annotations unless the command deletes them knowingly', async () => {
    const h = harness();
    h.state.sources!.annotations[0]!.kind = 'citation';
    const before = structuredClone(h.state.sources);
    const refused = await executeAsync(command('source.delete', { sourceId: SOURCE_ID }), h.bus, h.registry);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toContain('cited once');
    expect(h.state.sources).toEqual(before);

    const outcome = await h.run(command('source.delete', { sourceId: SOURCE_ID, deleteCitations: true }));
    expect(outcome.result).toEqual({ sourceId: SOURCE_ID, removedAnnotations: 1 });
    expect(h.state.sources?.annotations).toEqual([]);
  });

  it('refuses an absent source without writing', async () => {
    const h = harness();
    const before = structuredClone(h.state.sources);
    const outcome = await executeAsync(command('source.delete', { sourceId: 's_ZZZZZZZZZZ' }), h.bus, h.registry);
    expect(outcome.ok).toBe(false);
    expect(h.state.sources).toEqual(before);
  });
});


describe('source.rename and source.setMeta', () => {
  it('renames a source and one undo restores the shelf', async () => {
    const h = harness();
    const before = structuredClone(h.state.sources);
    const outcome = await h.run(command('source.rename', { sourceId: SOURCE_ID, title: 'Crossing studies' }));
    expect(outcome.result).toEqual({ sourceId: SOURCE_ID, title: 'Crossing studies' });
    expect(h.state.sources?.sources[0]?.title).toBe('Crossing studies');
    const undone = h.undo.undo(outcome.undoGroupId!);
    expect(undone.ok).toBe(true);
    expect(h.state.sources).toEqual(before);
  });

  it('sets and clears the source url as provenance inside origin', async () => {
    const h = harness();
    const outcome = await h.run(command('source.setMeta', {
      sourceId: SOURCE_ID,
      patch: { url: 'https://example.com/tide-study' },
    }));
    expect(outcome.result).toEqual({ sourceId: SOURCE_ID, changed: ['url'] });
    expect(h.state.sources?.sources[0]?.origin.url).toBe('https://example.com/tide-study');
    expect(h.state.sources?.sources[0]).not.toHaveProperty('url');

    const cleared = await h.run(command('source.setMeta', { sourceId: SOURCE_ID, patch: { url: null } }));
    expect(cleared.result).toEqual({ sourceId: SOURCE_ID, changed: ['url'] });
    expect(h.state.sources?.sources[0]?.origin).not.toHaveProperty('url');
    const undone = h.undo.undo(cleared.undoGroupId!);
    expect(undone.ok).toBe(true);
    expect(h.state.sources?.sources[0]?.origin.url).toBe('https://example.com/tide-study');
  });

  it('refuses a url that is not an http or https address and one that changes nothing', async () => {
    const h = harness();
    await expect(h.run(command('source.setMeta', { sourceId: SOURCE_ID, patch: { url: 'ftp://example.com/x' } }))).rejects.toThrow();
    await expect(h.run(command('source.setMeta', { sourceId: SOURCE_ID, patch: { url: 'not an address' } }))).rejects.toThrow();
    await expect(h.run(command('source.setMeta', { sourceId: SOURCE_ID, patch: { url: null } }))).rejects.toThrow();
  });

  it('sets and clears source metadata as one undoable write', async () => {
    const h = harness();
    const before = structuredClone(h.state.sources);
    const outcome = await h.run(command('source.setMeta', {
      sourceId: SOURCE_ID,
      patch: { authors: ['Ada Example', 'Ben Example'], year: 2021, bibliographyKey: 'example2021', tags: ['method'] },
    }));
    expect(outcome.result).toEqual({ sourceId: SOURCE_ID, changed: ['authors', 'year', 'bibliographyKey', 'tags'] });
    expect(h.state.sources?.sources[0]).toMatchObject({ authors: ['Ada Example', 'Ben Example'], year: 2021, bibliographyKey: 'example2021', tags: ['method'] });

    const cleared = await h.run(command('source.setMeta', {
      sourceId: SOURCE_ID,
      patch: { authors: null, year: null, bibliographyKey: null, tags: null },
    }));
    expect(cleared.result).toEqual({ sourceId: SOURCE_ID, changed: ['authors', 'year', 'bibliographyKey', 'tags'] });
    const source = h.state.sources?.sources[0];
    expect(source).not.toHaveProperty('authors');
    expect(source).not.toHaveProperty('year');
    expect(source).not.toHaveProperty('bibliographyKey');
    expect(source).not.toHaveProperty('tags');
    const undone = h.undo.undo(cleared.undoGroupId!);
    expect(undone.ok).toBe(true);
    expect(h.state.sources?.sources[0]).toMatchObject({ authors: ['Ada Example', 'Ben Example'], year: 2021, bibliographyKey: 'example2021', tags: ['method'] });
    const undoneRename = h.undo.undo(outcome.undoGroupId!);
    expect(undoneRename.ok).toBe(true);
    expect(h.state.sources).toEqual(before);
  });

  it('re-runs full metadata validation before the lazy apply writes', async () => {
    const h = harness();
    const before = structuredClone(h.state.sources);
    const outcome = await executeAsync(command('source.setMeta', { sourceId: SOURCE_ID, patch: { year: 2020.5 } }), h.bus, h.registry);
    expect(outcome.ok).toBe(false);
    expect(h.state.sources).toEqual(before);
  });
});
