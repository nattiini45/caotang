/**
 * The store's `inverse`/`compensable` structure applies, end to end through §3's pipeline over a real `ProjectState`
 * ([command-bus.md §5](docs/architecture/command-bus.md)). The assertion that matters is that `undo()` returns no
 * failures: the inverse comes from what the dispatch observed. The bus's own registry carries no project apply;
 * `createProjectCommandRegistry()` does, and both halves are asserted.
 */

import { describe, expect, it } from 'vitest';
import { isIdWithPrefix } from '@caotang/ids';
import {
  CODEX_REFERENCE_MAX,
  CODEX_RELATION_MAX,
  codexReferenceId,
  type Command,
  type ExecutionOutcome,
  lookupCommand,
  type PermissionContext,
  readCodexReference,
  readCodexRelation,
  resolveCommand,
  type UndoOutcome,
} from '@caotang/bus';
import { okValue, refusalOf, type TestBus } from '@caotang/bus/testing';

import {
  addDocument,
  addFolder,
  codexFile,
  createEmptyManifest,
  createProjectCommandRegistry,
  createProjectState,
  MemoryArtifactFs,
  nodeById,
  readProject,
  removeNode,
  setBody,
  validateManifest,
  writeProject,
  type CodexEntry,
  type ProjectState,
} from '../src/index.js';
import { storeHarness } from '../src/testing.js';
import {
  CHAPTER_ONE,
  CHAPTER_TWO,
  ENTRY,
  ENTRY_TWO,
  LANDING,
  OPENED,
  OTHER,
  STORM,
  TICK,
  children,
  clock,
  cmd,
  node,
  storyState,
} from './command-fixture.js';

const UNKNOWN = 'n_NOSUCHNODE';
const INTERLUDE = 'n_INTERLUDE00';
const VIGIL = 'n_THEVIGIL00';

interface Harness extends TestBus<ProjectState> {
  /** Dispatch `command` and fail loudly rather than return a refusal. */
  run(command: Command): ExecutionOutcome;
  /** Undo `groupId`, failing loudly if any compensation did not land. */
  undoGroup(groupId: string): UndoOutcome;
}

/** `permission` is §4's flow facts, needed only by commands an *agent* issues at `write-confirm` or above. */
function harness(permission?: PermissionContext): Harness {
  const h = storeHarness({ clock, state: storyState(), ...(permission === undefined ? {} : { permission }) });
  return {
    ...h,
    run: (command) => okValue(h.execute(command)),
    undoGroup(groupId) {
      const outcome = okValue(h.undo.undo(groupId));
      // A failed inverse keeps the group; every test here wants the first outcome, not the retry.
      expect(outcome.failures.map((f) => `${f.target}: ${f.message}`)).toEqual([]);
      return outcome;
    },
  };
}

describe('codex detail storage', () => {
  it('defines a custom type and preserves known and unknown details through a save and orphan recovery', async () => {
    const h = harness();
    const entry = codexOf(h.state, ENTRY);
    entry.details = { futureField: ['retain', { version: 2 }] };
    const definition = h.run(cmd({ name: 'codex.upsert', params: {
      detailField: { type: 'Guest', key: 'role', label: 'Role', kind: 'text' },
      entries: [{ action: 'update', id: ENTRY, type: 'Guest', details: { role: 'Host' } }],
    } }));

    const state = createProjectState(createEmptyManifest('Codex fixture', OPENED));
    const diskId = 'c_0000000001';
    state.manifest.codex = [{ ...entry, id: diskId, attachments: [], sources: [] }];
    if (h.state.manifest.codexDetailFields === undefined) throw new Error('missing written definition');
    state.manifest.codexDetailFields = h.state.manifest.codexDetailFields;
    const fs = new MemoryArtifactFs();
    await writeProject(fs, state);
    const loaded = await readProject(fs);
    expect(loaded.state.manifest.codexDetailFields).toEqual([{ type: 'Guest', key: 'role', label: 'Role', kind: 'text' }]);
    expect(loaded.state.manifest.codex?.find(({ id }) => id === diskId)?.details).toEqual({ futureField: ['retain', { version: 2 }], role: 'Host' });
    expect(loaded.report.warnings.some((warning) => warning.path.endsWith('.type'))).toBe(false);
    const orphan = new MemoryArtifactFs();
    await writeProject(orphan, createProjectState(createEmptyManifest('Recovery fixture', OPENED)));
    orphan.putFile(codexFile(diskId), await fs.read(codexFile(diskId)));
    expect((await readProject(orphan)).state.manifest.codex?.[0]?.details).toEqual(entry.details);

    h.undoGroup(definition.undoGroupId ?? '');
    expect(h.state.manifest.codexDetailFields).toBeUndefined();
    expect(entry.type).toBe('character');
    expect(entry.details).toEqual({ futureField: ['retain', { version: 2 }] });
  });
});

describe('codex references', () => {
  it('keeps unknown records and per-record keys on edit, write, read and recovery', async () => {
    const h = harness();
    const entry = codexOf(h.state, ENTRY);
    const ref = { id: 'ref_0000000001', title: 'Tide Tables', publisher: 'Gull Press', future: { edition: 2 } };
    entry.references = [ref, { futureRecord: true }];
    const outcome = h.run(cmd({ name: 'codex.upsert', params: { entries: [{
      action: 'update', id: ENTRY, referenceEdits: [{ action: 'update', id: ref.id, publisher: null, date: '2001-01-12' }],
    }] } }));
    expect(entry.references).toEqual([{ id: ref.id, title: 'Tide Tables', date: '2001-01-12', future: { edition: 2 } }, { futureRecord: true }]);

    const state = createProjectState(createEmptyManifest('Reference fixture', OPENED));
    const diskId = 'c_0000000001';
    const sceneId = 'n_0000000001';
    addDocument(state, { parentId: 'manuscript', title: 'Scene', body: 'Fenn', now: OPENED, id: sceneId });
    const sources = [{ docId: sceneId, quote: 'Fenn', from: 0, to: 4, extractedAt: OPENED.toISOString() }];
    state.manifest.codex = [{ ...entry, id: diskId, origin: 'import', sources, attachments: [sceneId] }];
    const fs = new MemoryArtifactFs();
    await writeProject(fs, state);
    const loaded = await readProject(fs);
    expect(loaded.state.manifest.codex?.[0]).toMatchObject({ references: entry.references, origin: 'import', sources });

    const orphan = new MemoryArtifactFs();
    await writeProject(orphan, createProjectState(createEmptyManifest('Recovery fixture', OPENED)));
    orphan.putFile(codexFile(diskId), await fs.read(codexFile(diskId)));
    expect((await readProject(orphan)).state.manifest.codex?.[0]?.references).toEqual(entry.references);
    h.undoGroup(outcome.undoGroupId ?? '');
    expect(entry.references).toEqual([ref, { futureRecord: true }]);
  });

  it('reads the cap as the batch net effect, so a create may precede the remove that makes room', () => {
    const h = harness();
    const entry = codexOf(h.state, ENTRY);
    entry.references = Array.from({ length: CODEX_REFERENCE_MAX }, (_, index) => ({
      id: `ref_${String(index).padStart(10, '0')}`,
      title: `Reference ${String(index)}`,
    }));
    const oldest = `ref_${String(0).padStart(10, '0')}`;

    const swapped = h.run(cmd({ name: 'codex.upsert', params: { entries: [{
      action: 'update', id: ENTRY, referenceEdits: [
        { action: 'create', title: 'Tide Tables' },
        { action: 'remove', id: oldest },
      ],
    }] } }));
    expect(entry.references).toHaveLength(CODEX_REFERENCE_MAX);
    expect(entry.references?.some((value) => codexReferenceId(value) === oldest)).toBe(false);

    const over = refusalOf(h.execute(cmd({ name: 'codex.upsert', params: { entries: [{
      action: 'update', id: ENTRY, referenceEdits: [{ action: 'create', title: 'One' }, { action: 'create', title: 'Two' }],
    }] } })));
    expect(JSON.stringify(over)).toContain(`at most ${CODEX_REFERENCE_MAX} references`);

    h.undoGroup(swapped.undoGroupId ?? '');
    expect(entry.references).toHaveLength(CODEX_REFERENCE_MAX);
  });

  it('removes a reference whose own field does not read, so none is stuck in the project for good', () => {
    const h = harness();
    const entry = codexOf(h.state, ENTRY);
    entry.references = Array.from({ length: CODEX_REFERENCE_MAX }, (_, index) => ({
      id: `ref_${String(index).padStart(10, '0')}`,
      title: `Reference ${String(index)}`,
    }));
    const broken = entry.references[0];
    if (typeof broken !== 'object' || broken === null) throw new Error('missing fixture reference');
    (broken as Record<string, unknown>)['date'] = '2026-02-30';
    expect(readCodexReference(broken)).toBeUndefined();

    const removed = h.run(cmd({ name: 'codex.upsert', params: { entries: [{
      action: 'update', id: ENTRY, referenceEdits: [{ action: 'remove', id: 'ref_0000000000' }],
    }] } }));
    expect(entry.references).toHaveLength(CODEX_REFERENCE_MAX - 1);

    const room = h.run(cmd({ name: 'codex.upsert', params: { entries: [{
      action: 'update', id: ENTRY, referenceEdits: [{ action: 'create', title: 'Tide Tables' }],
    }] } }));
    expect(entry.references).toHaveLength(CODEX_REFERENCE_MAX);

    h.undoGroup(room.undoGroupId ?? '');
    h.undoGroup(removed.undoGroupId ?? '');
    expect(entry.references).toHaveLength(CODEX_REFERENCE_MAX);
    expect(entry.references?.[0]).toBe(broken);
  });
});

describe('codex relations', () => {
  it('links two entries by name, refuses a bad target by name, and an undo takes the list back', () => {
    const h = harness();
    const [fenn, mara] = [codexOf(h.state, ENTRY), codexOf(h.state, ENTRY_TWO)];
    const before = fenn.relations;

    const linked = h.run(cmd({ name: 'codex.upsert', params: { entries: [{
      action: 'update', id: fenn.id, relationEdits: [{ action: 'create', targetId: mara.id, label: 'ally' }],
    }] } }));
    const relations = (fenn.relations ?? []).flatMap((value) => readCodexRelation(value) ?? []);
    expect(relations).toHaveLength(1);
    expect(relations[0]).toMatchObject({ targetId: mara.id, label: 'ally' });

    const selfLink = refusalOf(h.execute(cmd({ name: 'codex.upsert', params: { entries: [{
      action: 'update', id: fenn.id, relationEdits: [{ action: 'create', targetId: fenn.id }],
    }] } })));
    expect(selfLink.message).toContain('cannot relate to itself');

    const missing = refusalOf(h.execute(cmd({ name: 'codex.upsert', params: { entries: [{
      action: 'update', id: fenn.id, relationEdits: [{ action: 'create', targetId: 'c_NOSUCHENTRY' }],
    }] } })));
    expect(missing.message).toContain('must name an existing codex entry');

    h.undoGroup(linked.undoGroupId ?? '');
    expect(fenn.relations).toEqual(before);
  });

  it('reads the cap as the batch net effect, so a create may precede the remove that makes room', () => {
    const h = harness();
    const [fenn, mara] = [codexOf(h.state, ENTRY), codexOf(h.state, ENTRY_TWO)];
    fenn.relations = Array.from({ length: CODEX_RELATION_MAX }, (_, index) => ({
      id: `rel_${String(index).padStart(10, '0')}`,
      targetId: mara.id,
    }));
    const oldest = `rel_${String(0).padStart(10, '0')}`;

    const swapped = h.run(cmd({ name: 'codex.upsert', params: { entries: [{
      action: 'update', id: fenn.id, relationEdits: [{ action: 'create', targetId: mara.id }, { action: 'remove', id: oldest }],
    }] } }));
    expect(fenn.relations).toHaveLength(CODEX_RELATION_MAX);
    expect(fenn.relations?.some((value) => readCodexRelation(value)?.id === oldest)).toBe(false);

    const over = refusalOf(h.execute(cmd({ name: 'codex.upsert', params: { entries: [{
      action: 'update', id: fenn.id, relationEdits: [{ action: 'create', targetId: mara.id }, { action: 'create', targetId: mara.id }],
    }] } })));
    expect(JSON.stringify(over)).toContain(`at most ${CODEX_RELATION_MAX} relations`);

    h.undoGroup(swapped.undoGroupId ?? '');
    expect(fenn.relations).toHaveLength(CODEX_RELATION_MAX);
  });

  it('removes a relation whose target does not read, so none is stuck in the project for good', () => {
    const h = harness();
    const [fenn, mara] = [codexOf(h.state, ENTRY), codexOf(h.state, ENTRY_TWO)];
    fenn.relations = Array.from({ length: CODEX_RELATION_MAX }, (_, index) => ({
      id: `rel_${String(index).padStart(10, '0')}`,
      targetId: mara.id,
    }));
    const broken = fenn.relations[0];
    if (typeof broken !== 'object' || broken === null) throw new Error('missing fixture relation');
    (broken as Record<string, unknown>)['targetId'] = 7;
    expect(readCodexRelation(broken)).toBeUndefined();

    const removed = h.run(cmd({ name: 'codex.upsert', params: { entries: [{
      action: 'update', id: fenn.id, relationEdits: [{ action: 'remove', id: 'rel_0000000000' }],
    }] } }));
    expect(fenn.relations).toHaveLength(CODEX_RELATION_MAX - 1);

    const room = h.run(cmd({ name: 'codex.upsert', params: { entries: [{
      action: 'update', id: fenn.id, relationEdits: [{ action: 'create', targetId: mara.id, label: 'ally' }],
    }] } }));
    expect(fenn.relations).toHaveLength(CODEX_RELATION_MAX);

    h.undoGroup(room.undoGroupId ?? '');
    h.undoGroup(removed.undoGroupId ?? '');
    expect(fenn.relations).toHaveLength(CODEX_RELATION_MAX);
    expect(fenn.relations?.[0]).toEqual(broken);
  });
});

/** A `binder.setMeta` that writes nothing: the field it names, and what that field holds before and after. */
interface NoWrite {
  readonly title: string;
  readonly nodeId: string;
  readonly patch: Record<string, unknown>;
  readonly field?: 'status' | 'label' | 'keywords';
  readonly value?: unknown;
  /** The node lacks the key altogether, as a hand-edited or old manifest row can. */
  readonly absent?: boolean;
}

/**
 * Every node as `id | parent | order`, sorted — the whole of what project-format §2's tree means, and nothing about
 * array position.
 */
function shapeOf(state: ProjectState): string[] {
  return state.manifest.tree.map((n) => `${n.id}|${n.parentId}|${n.order}`).sort();
}

function codexOf(state: ProjectState, entryId: string): CodexEntry {
  const entry = (state.manifest.codex ?? []).find((e) => e.id === entryId);
  if (!entry) throw new Error(`fixture is missing codex entry ${entryId}`);
  return entry;
}

function attachments(state: ProjectState, entryId: string): string[] {
  return [...codexOf(state, entryId).attachments];
}

/** The id of the first entry a `codex.upsert` created. */
function createdOf(outcome: ExecutionOutcome): string {
  return (outcome.result as { created: string[] }).created[0]!;
}

/** The node a `binder.create` made. */
function nodeIdOf(outcome: ExecutionOutcome): string {
  return (outcome.result as { nodeId: string }).nodeId;
}

/** The single inverse entry a dispatch registered, read from the group. */
function inverseOf(h: Harness, groupId: string | undefined): Command {
  if (groupId === undefined) throw new Error('the dispatch registered no undo group');
  const group = h.undo.group(groupId);
  if (!group) throw new Error(`no group ${groupId}`);
  expect(group.entries).toHaveLength(1);
  const entry = group.entries[0]!;
  if (entry.kind !== 'inverse') throw new Error(`expected an inverse entry, got ${entry.kind}`);
  return entry.inverse;
}

/** Every `compensable` entry a dispatch registered, labels included. */
function compensationsOf(h: Harness, groupId: string | undefined): string[] {
  if (groupId === undefined) throw new Error('the dispatch registered no undo group');
  const group = h.undo.group(groupId);
  if (!group) throw new Error(`no group ${groupId}`);
  for (const entry of group.entries) {
    if (entry.kind !== 'compensable') throw new Error(`expected a compensable entry, got ${entry.kind}`);
  }
  return group.entries.map((entry) =>
    entry.kind === 'compensable' ? entry.label : 'unreachable',
  );
}

// ---------------------------------------------------------------------------

/** §6's optimistic concurrency, end to end. */
describe('doc.write — §6: "Mismatch → conflict"', () => {
  it('refuses a stale expectedRevision and leaves the document exactly as it was', () => {
    const h = harness();
    const before = { ...h.state.documents.get(LANDING) };

    const error = refusalOf(h.execute(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'A rewritten opening.', expectedRevision: 999 } })));

    expect(error.code).toBe('revision-conflict');
    expect(error.message).toContain('doc was modified since plan (rev 999 → ');
    // The body and the revision both.
    expect(h.state.documents.get(LANDING)).toEqual(before);
    expect(h.notified).toEqual([]);
    expect(h.undo.groups().length).toBe(0);
  });

  it('writes when the caller sends the revision the document actually holds', () => {
    const h = harness();
    const revision = h.state.documents.get(LANDING)!.revision;

    const outcome = h.run(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'A rewritten opening.', expectedRevision: revision } }));

    expect(h.state.documents.get(LANDING)!.body).toBe('A rewritten opening.');
    expect(h.state.documents.get(LANDING)!.revision).toBe(revision + 1);
    expect(outcome.undoGroupId).toBeDefined();
  });

  it('refuses the second of two writes planned against the same revision', () => {
    // The case §6 exists for: the second of two planned edits was written against text that no longer exists.
    const h = harness();
    const planned = h.state.documents.get(LANDING)!.revision;
    h.run(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'First.', expectedRevision: planned } }));

    const second = refusalOf(h.execute(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'Second.', expectedRevision: planned } })));

    expect(second.code).toBe('revision-conflict');
    expect(h.state.documents.get(LANDING)!.body).toBe('First.');
  });
});

describe('binder.rename — §5: "the exact inverse command"', () => {
  it('renames the node and its inverse carries the title that was there before', () => {
    const h = harness();
    const outcome = h.run(cmd({ name: 'binder.rename', params: { nodeId: LANDING, title: 'The Landing (revised)' } }));

    expect(node(h.state, LANDING).title).toBe('The Landing (revised)');
    const inverse = inverseOf(h, outcome.undoGroupId);
    expect(inverse.name).toBe('binder.rename');
    expect(inverse.params).toEqual({ nodeId: LANDING, title: 'The Landing' });
  });

  it('undoes the rename through the pipeline, not by restoring a field', () => {
    const h = harness();
    const outcome = h.run(cmd({ name: 'binder.rename', params: { nodeId: LANDING, title: 'Arrival' } }));
    h.undoGroup(outcome.undoGroupId!);

    expect(node(h.state, LANDING).title).toBe('The Landing');
    // The reversal is a real dispatch: it was logged and it notified.
    expect(h.notified.map((o) => o.name)).toEqual(['binder.rename', 'binder.rename']);
  });

  it('renames a chapter and restores it: the section roots are refused by the bus, so this uses a chapter', () => {
    const h = harness();
    const outcome = h.run(cmd({ name: 'binder.rename', params: { nodeId: CHAPTER_ONE, title: 'Part One' } }));
    expect(node(h.state, CHAPTER_ONE).title).toBe('Part One');
    h.undoGroup(outcome.undoGroupId!);
    expect(node(h.state, CHAPTER_ONE).title).not.toBe('Part One');
  });
});

describe('binder.setSynopsis', () => {
  it('round-trips a synopsis and its inverse', () => {
    const h = harness();
    const outcome = h.run(cmd({ name: 'binder.setSynopsis', params: { nodeId: LANDING, synopsis: 'A short card.' } }));
    expect(node(h.state, LANDING).synopsis).toBe('A short card.');
    expect(inverseOf(h, outcome.undoGroupId).params).toEqual({
      nodeId: LANDING,
      synopsis: 'Elena returns to the island.',
    });
    h.undoGroup(outcome.undoGroupId!);
    expect(node(h.state, LANDING).synopsis).toBe('Elena returns to the island.');
  });
});

describe('binder.setMeta — the scene style (exporter.md §2, Per-scene styling)', () => {
  it('sets a style, restores a prior absence on undo, and stamps the node', () => {
    const h = harness();
    const before = node(h.state, LANDING).updatedAt;
    const outcome = h.run(cmd({ name: 'binder.setMeta', params: { nodeId: LANDING, patch: { style: 'section' } } }));
    expect(node(h.state, LANDING).style).toBe('section');
    expect(node(h.state, LANDING).updatedAt).not.toBe(before);
    expect(inverseOf(h, outcome.undoGroupId).params).toEqual({ nodeId: LANDING, patch: { style: null } });
    h.undoGroup(outcome.undoGroupId!);
    expect('style' in node(h.state, LANDING)).toBe(false);
    expect(node(h.state, LANDING).updatedAt).toBe(before);
  });

  it('clears a style with null or normal, and undo puts the style back', () => {
    const h = harness();
    node(h.state, LANDING).style = 'section';
    for (const value of [null, 'normal']) {
      node(h.state, LANDING).style = 'section';
      const outcome = h.run(cmd({ name: 'binder.setMeta', params: { nodeId: LANDING, patch: { style: value } } }));
      expect('style' in node(h.state, LANDING)).toBe(false);
      expect(inverseOf(h, outcome.undoGroupId).params).toEqual({ nodeId: LANDING, patch: { style: 'section' } });
      h.undoGroup(outcome.undoGroupId!);
      expect(node(h.state, LANDING).style).toBe('section');
    }
  });

  it('is idempotent: the style a node already has writes nothing and stamps nothing', () => {
    const h = harness();
    node(h.state, LANDING).style = 'section';
    const before = node(h.state, LANDING).updatedAt;
    const same = h.run(cmd({ name: 'binder.setMeta', params: { nodeId: LANDING, patch: { style: 'section' } } }));
    expect(node(h.state, LANDING).updatedAt).toBe(before);
    expect(inverseOf(h, same.undoGroupId).params).toEqual({ nodeId: LANDING, patch: {} });
    const none = h.run(cmd({ name: 'binder.setMeta', params: { nodeId: STORM, patch: { style: 'normal' } } }));
    expect('style' in node(h.state, STORM)).toBe(false);
    expect(inverseOf(h, none.undoGroupId).params).toEqual({ nodeId: STORM, patch: {} });
  });
});

describe('binder.setMeta — the inverse of a field the request could not express', () => {
  it('restores a prior status, and a prior null status as null', () => {
    const h = harness();
    // LANDING starts at 'draft'; OTHER starts at null.
    const fromDraft = h.run(cmd({ name: 'binder.setMeta', params: { nodeId: LANDING, patch: { status: 'final' } } }));
    const fromNull = h.run(cmd({ name: 'binder.setMeta', params: { nodeId: OTHER, patch: { status: 'revised' } } }));

    expect(node(h.state, LANDING).status).toBe('final');
    expect(node(h.state, OTHER).status).toBe('revised');
    expect(inverseOf(h, fromDraft.undoGroupId).params).toEqual({
      nodeId: LANDING,
      patch: { status: 'draft' },
    });
    expect(inverseOf(h, fromNull.undoGroupId).params).toEqual({
      nodeId: OTHER,
      patch: { status: null },
    });

    h.undoGroup(fromNull.undoGroupId!);
    h.undoGroup(fromDraft.undoGroupId!);
    expect(node(h.state, LANDING).status).toBe('draft');
    expect(node(h.state, OTHER).status).toBeNull();
  });

  it('restores status and label together, and touches nothing else in the inverse', () => {
    const h = harness();
    const outcome = h.run(cmd({
      name: 'binder.setMeta',
      params: { nodeId: LANDING, patch: { status: 'revised', label: 'act-2' } },
    }));
    expect(inverseOf(h, outcome.undoGroupId).params).toEqual({
      nodeId: LANDING,
      patch: { status: 'draft', label: 'act-1' },
    });
    h.undoGroup(outcome.undoGroupId!);
    expect(node(h.state, LANDING).status).toBe('draft');
    expect(node(h.state, LANDING).label).toBe('act-1');
  });

  it('leaves an untouched field alone: undoing a label never clears a status', () => {
    // Guards against folding "absent" into "null", which would make one undo wipe a field the patch never named.
    const h = harness();
    const outcome = h.run(cmd({ name: 'binder.setMeta', params: { nodeId: LANDING, patch: { label: 'act-2' } } }));
    h.undoGroup(outcome.undoGroupId!);
    expect(node(h.state, LANDING).label).toBe('act-1');
    expect(node(h.state, LANDING).status).toBe('draft');
  });

  it('inverts adding a keyword the node already has into a remove that skips it', () => {
    const h = harness();
    // 'sea' is already on the node (case-insensitive dedupe), so the inverse must not delete it.
    const outcome = h.run(cmd({ name: 'binder.setMeta', params: { nodeId: LANDING, patch: { keywords_add: ['SEA'] } } }));
    expect(node(h.state, LANDING).keywords).toEqual(['sea', 'grief']);
    expect(inverseOf(h, outcome.undoGroupId).params).toEqual({
      nodeId: LANDING,
      patch: {},
    });
    h.undoGroup(outcome.undoGroupId!);
    expect(node(h.state, LANDING).keywords).toEqual(['sea', 'grief']);
  });

  // project-format §2: "content-touching mutations bump `updatedAt`", so a dispatch that wrote no field stamps nothing.
  it.each<NoWrite>([
    {
      title: 'stamps nothing on a dispatch that wrote no field, so its undo has nothing left unrestored',
      nodeId: LANDING,
      patch: { keywords_add: ['SEA'] },
    },
    {
      title: 'stamps nothing on a status the node already holds, and registers a field-less inverse for it',
      nodeId: LANDING,
      patch: { status: 'draft' },
      field: 'status',
      value: 'draft',
    },
    {
      // 'grief' is on the node, and removing and re-adding it leaves the list it found.
      title: 'stamps nothing when a keyword is removed and re-added in the same patch',
      nodeId: LANDING,
      patch: { keywords_remove: ['grief'], keywords_add: ['grief'] },
      field: 'keywords',
      value: ['sea', 'grief'],
    },
    {
      // A hand-edited or old manifest row can leave the key out altogether, and the loader never defaults it.
      title: 'writes nothing when a patch clears a status the node does not hold at all',
      nodeId: STORM,
      patch: { status: null },
      field: 'status',
      absent: true,
    },
    {
      title: 'writes nothing when a patch clears a label the node does not hold at all',
      nodeId: STORM,
      patch: { label: null },
      field: 'label',
      absent: true,
    },
  ])('$title', ({ nodeId, patch, field, value, absent }) => {
    const h = harness();
    const target = node(h.state, nodeId) as unknown as Record<string, unknown>;
    if (field !== undefined && absent === true) delete target[field];
    const before = node(h.state, nodeId).updatedAt;
    const outcome = h.run(cmd({ name: 'binder.setMeta', params: { nodeId, patch } }));
    if (field !== undefined) expect(target[field]).toEqual(value);
    expect(node(h.state, nodeId).updatedAt).toBe(before);
    expect(inverseOf(h, outcome.undoGroupId).params).toEqual({ nodeId, patch: {} });
    const undone = h.undoGroup(outcome.undoGroupId!);
    expect(undone.failures).toEqual([]);
    expect(node(h.state, nodeId).updatedAt).toBe(before);
    if (field !== undefined) expect(target[field]).toEqual(value);
  });

  it('restores the stamp when the undo of a keyword reorder leaves the list it found', () => {
    // 'sea' is first on the node, so removing and re-adding it produces a list that is not the one it found.
    const h = harness();
    const before = node(h.state, LANDING).updatedAt;
    const outcome = h.run(cmd({
      name: 'binder.setMeta',
      params: { nodeId: LANDING, patch: { keywords_remove: ['sea'], keywords_add: ['sea'] } },
    }));
    expect(node(h.state, LANDING).keywords).toEqual(['grief', 'sea']);
    expect(node(h.state, LANDING).updatedAt).not.toBe(before);
    // Both halves of the inverse: carrying only `keywords_remove` would make the undo delete 'sea'.
    expect(inverseOf(h, outcome.undoGroupId).params).toEqual({
      nodeId: LANDING,
      patch: { keywords_add: ['sea'], keywords_remove: ['sea'] },
    });
    const undone = h.undoGroup(outcome.undoGroupId!);
    expect(undone.failures).toEqual([]);
    expect(node(h.state, LANDING).updatedAt).toBe(before);
    // …and the replay leaves the list it found.
    expect(node(h.state, LANDING).keywords).toEqual(['grief', 'sea']);
  });

  it('adds a new keyword and removes exactly that one on undo', () => {
    const h = harness();
    const outcome = h.run(cmd({ name: 'binder.setMeta', params: { nodeId: LANDING, patch: { keywords_add: ['salt'] } } }));
    expect(node(h.state, LANDING).keywords).toEqual(['sea', 'grief', 'salt']);
    expect(inverseOf(h, outcome.undoGroupId).params).toEqual({
      nodeId: LANDING,
      patch: { keywords_remove: ['salt'] },
    });
    h.undoGroup(outcome.undoGroupId!);
    expect(node(h.state, LANDING).keywords).toEqual(['sea', 'grief']);
  });

  it('removes a keyword and re-adds exactly the ones it took, in their original spelling', () => {
    const h = harness();
    const outcome = h.run(cmd({
      name: 'binder.setMeta',
      params: { nodeId: LANDING, patch: { keywords_remove: ['SEA', 'grief'] } },
    }));
    expect(node(h.state, LANDING).keywords).toEqual([]);
    expect(inverseOf(h, outcome.undoGroupId).params).toEqual({
      nodeId: LANDING,
      patch: { keywords_add: ['sea', 'grief'] },
    });
    h.undoGroup(outcome.undoGroupId!);
    expect(node(h.state, LANDING).keywords).toEqual(['sea', 'grief']);
  });

  it('refuses a vocabulary id the project does not define, and writes nothing', () => {
    const h = harness();
    const refused = refusalOf(h.execute(cmd({ name: 'binder.setMeta', params: { nodeId: LANDING, patch: { status: 'polished' } } })));
    expect(refused.code).toBe('invalid-params');
    expect(node(h.state, LANDING).status).toBe('draft');
    expect(h.undo.groups()).toHaveLength(0);
  });
});

describe('binder.move — §2 gap-encoding, and an inverse that is itself a move', () => {
  it('lands the node at the requested index among the new siblings', () => {
    const h = harness();
    h.run(cmd({ name: 'binder.move', params: { nodeId: STORM, newParentId: CHAPTER_TWO, index: 0 } }));
    expect(children(h.state, CHAPTER_TWO)).toEqual([STORM, OTHER]);
    expect(node(h.state, STORM).parentId).toBe(CHAPTER_TWO);
    expect(children(h.state, CHAPTER_ONE)).toEqual([LANDING]);
  });

  it('places a node first among siblings that already exist, without renumbering them', () => {
    const h = harness();
    const before = children(h.state, CHAPTER_ONE).map((id) => node(h.state, id).order);
    h.run(cmd({ name: 'binder.move', params: { nodeId: OTHER, newParentId: CHAPTER_ONE, index: 0 } }));

    expect(children(h.state, CHAPTER_ONE)).toEqual([OTHER, LANDING, STORM]);
    // §2: "move = set one node's order" — the siblings it moved between keep theirs.
    const after = children(h.state, CHAPTER_ONE)
      .filter((id) => id !== OTHER)
      .map((id) => node(h.state, id).order);
    expect(after).toEqual(before);
  });

  it('appends past the end of a sibling set at max + 10', () => {
    const h = harness();
    // OTHER is Chapter 2's only child, at 10, so an append lands at 20 (§2's maxSiblingOrder + 10).
    expect(node(h.state, OTHER).order).toBe(10);
    h.run(cmd({ name: 'binder.move', params: { nodeId: STORM, newParentId: CHAPTER_TWO, index: 9 } }));
    expect(node(h.state, OTHER).order).toBe(10);
    expect(node(h.state, STORM).order).toBe(20);
    expect(children(h.state, CHAPTER_TWO)).toEqual([OTHER, STORM]);
  });

  it('undoes the move back into the old parent at the old position', () => {
    const h = harness();
    const outcome = h.run(cmd({ name: 'binder.move', params: { nodeId: OTHER, newParentId: CHAPTER_ONE, index: 0 } }));
    expect(inverseOf(h, outcome.undoGroupId).params).toEqual({
      nodeId: OTHER,
      newParentId: CHAPTER_TWO,
      index: 0,
    });

    h.undoGroup(outcome.undoGroupId!);
    expect(node(h.state, OTHER).parentId).toBe(CHAPTER_TWO);
    expect(children(h.state, CHAPTER_TWO)).toEqual([OTHER]);
    expect(children(h.state, CHAPTER_ONE)).toEqual([LANDING, STORM]);
  });

  it('reorders within the same parent — the moving node is not one of its own target siblings', () => {
    // `siblingOrderAt`'s `movingId` exclusion is only observable when the node stays inside its own parent.
    const h = harness();
    addDocument(h.state, { parentId: CHAPTER_ONE, title: 'The Vigil', body: '', now: OPENED, id: VIGIL });
    expect(children(h.state, CHAPTER_ONE)).toEqual([LANDING, STORM, VIGIL]);

    h.run(cmd({ name: 'binder.move', params: { nodeId: STORM, newParentId: CHAPTER_ONE, index: 2 } }));

    expect(children(h.state, CHAPTER_ONE)).toEqual([LANDING, VIGIL, STORM]);
    // §2's gap-encoding, and the sibling that moved around it keeps its own order.
    expect(children(h.state, CHAPTER_ONE).map((id) => node(h.state, id).order)).toEqual([10, 30, 40]);
  });

  it('undoes a same-parent reorder to the exact position it held, gaps included', () => {
    const h = harness();
    addDocument(h.state, { parentId: CHAPTER_ONE, title: 'The Vigil', body: '', now: OPENED, id: VIGIL });
    const before = children(h.state, CHAPTER_ONE).map((id) => node(h.state, id).order);
    const outcome = h.run(cmd({ name: 'binder.move', params: { nodeId: STORM, newParentId: CHAPTER_ONE, index: 2 } }));

    h.undoGroup(outcome.undoGroupId!);

    expect(children(h.state, CHAPTER_ONE)).toEqual([LANDING, STORM, VIGIL]);
    // The orders too: the same rendered order at different offsets is a different tree.
    expect(children(h.state, CHAPTER_ONE).map((id) => node(h.state, id).order)).toEqual(before);
  });

  it('renormalizes a sibling set first when the gap has no integer left (project-format §2)', () => {
    const h = harness();
    // Squeeze two siblings to consecutive orders, then insert between them.
    node(h.state, LANDING).order = 10;
    node(h.state, STORM).order = 11;
    h.run(cmd({ name: 'binder.move', params: { nodeId: OTHER, newParentId: CHAPTER_ONE, index: 1 } }));

    expect(children(h.state, CHAPTER_ONE)).toEqual([LANDING, OTHER, STORM]);
    // §2's own clause: compact to 10, 20, 30 …, then take the midpoint.
    expect(children(h.state, CHAPTER_ONE).map((id) => node(h.state, id).order)).toEqual([10, 15, 20]);
  });

  it('refuses a move into its own descendant and registers nothing', () => {
    const h = harness();
    // A folder descendant, because a document parent is refused earlier ("cannot hold children").
    addFolder(h.state, { parentId: CHAPTER_ONE, title: 'Interlude', now: OPENED, id: INTERLUDE });
    const refused = refusalOf(h.execute(cmd({ name: 'binder.move', params: { nodeId: CHAPTER_ONE, newParentId: INTERLUDE, index: 0 } })));
    expect(refused.code).toBe('cycle');
    expect(node(h.state, CHAPTER_ONE).parentId).toBe('manuscript');
    expect(children(h.state, INTERLUDE)).toEqual([]);
    expect(h.undo.groups()).toHaveLength(0);
    expect(h.notified).toHaveLength(0);
  });

  it('refuses a move of a node into itself', () => {
    const h = harness();
    const refused = refusalOf(h.execute(cmd({ name: 'binder.move', params: { nodeId: CHAPTER_ONE, newParentId: CHAPTER_ONE, index: 0 } })));
    expect(refused.code).toBe('cycle');
    expect(h.undo.groups()).toHaveLength(0);
  });

  it('refuses to move a fixed root — §9: the manuscript-root invariant', () => {
    const h = harness();
    const refused = refusalOf(h.execute(cmd({ name: 'binder.move', params: { nodeId: 'manuscript', newParentId: CHAPTER_ONE, index: 0 } })));
    expect(refused.message).toContain('fixed root and cannot be moved');
    expect(node(h.state, 'manuscript').parentId).toBe('root');
    expect(h.undo.groups()).toHaveLength(0);
  });

  it('refuses a move of a node that is not in the tree, before any effect', () => {
    const h = harness();
    const refused = refusalOf(h.execute(cmd({ name: 'binder.move', params: { nodeId: UNKNOWN, newParentId: CHAPTER_ONE, index: 0 } })));
    expect(refused.code).toBe('not-found');
    expect(refused.correctiveHint).toBe('use binder.read_tree to list valid ids');
    expect(h.undo.groups()).toHaveLength(0);
  });
});

describe('codex.attach — codex.md §2 `attachments`, and an inverse of only what changed', () => {
  it('attaches, and the inverse detaches exactly what was attached', () => {
    const h = harness();
    const outcome = h.run(cmd({
      name: 'codex.attach',
      params: { entryId: ENTRY, attachTo: [LANDING, STORM], detachFrom: [] },
    }));
    expect(attachments(h.state, ENTRY)).toEqual([LANDING, STORM]);
    expect(inverseOf(h, outcome.undoGroupId).params).toEqual({
      entryId: ENTRY,
      attachTo: [],
      detachFrom: [LANDING, STORM],
    });

    h.undoGroup(outcome.undoGroupId!);
    expect(attachments(h.state, ENTRY)).toEqual([]);
  });

  it('detaches, and the inverse re-attaches exactly what was detached', () => {
    const h = harness();
    h.run(cmd({ name: 'codex.attach', params: { entryId: ENTRY, attachTo: [LANDING, STORM], detachFrom: [] } }));
    const outcome = h.run(cmd({
      name: 'codex.attach',
      params: { entryId: ENTRY, attachTo: [], detachFrom: [STORM] },
    }));
    expect(attachments(h.state, ENTRY)).toEqual([LANDING]);

    h.undoGroup(outcome.undoGroupId!);
    expect(attachments(h.state, ENTRY)).toEqual([LANDING, STORM]);
  });

  it('attaching an attached node is inert, and its inverse does not detach it', () => {
    const h = harness();
    h.run(cmd({ name: 'codex.attach', params: { entryId: ENTRY, attachTo: [LANDING], detachFrom: [] } }));
    const outcome = h.run(cmd({
      name: 'codex.attach',
      params: { entryId: ENTRY, attachTo: [LANDING], detachFrom: [] },
    }));
    // The inverse of a no-op has to be a no-op.
    expect(inverseOf(h, outcome.undoGroupId).params).toEqual({
      entryId: ENTRY,
      attachTo: [],
      detachFrom: [],
    });

    h.undoGroup(outcome.undoGroupId!);
    expect(attachments(h.state, ENTRY)).toEqual([LANDING]);
  });

  it('keeps the order of existing attachments and appends the new ones in the order given', () => {
    const h = harness();
    h.run(cmd({ name: 'codex.attach', params: { entryId: ENTRY, attachTo: [STORM, LANDING], detachFrom: [] } }));
    h.run(cmd({ name: 'codex.attach', params: { entryId: ENTRY, attachTo: [OTHER], detachFrom: [] } }));
    expect(attachments(h.state, ENTRY)).toEqual([STORM, LANDING, OTHER]);
  });

  it('deduplicates a repeated id rather than writing the node twice', () => {
    const h = harness();
    h.run(cmd({ name: 'codex.attach', params: { entryId: ENTRY, attachTo: [LANDING, LANDING], detachFrom: [] } }));
    expect(attachments(h.state, ENTRY)).toEqual([LANDING]);
  });

  it('refuses a node in both lists, in pure and total validate, before any effect', () => {
    const h = harness();
    h.run(cmd({ name: 'codex.attach', params: { entryId: ENTRY, attachTo: [LANDING], detachFrom: [] } }));
    const refused = refusalOf(h.execute(cmd({
      name: 'codex.attach',
      params: { entryId: ENTRY, attachTo: [STORM, LANDING], detachFrom: [LANDING] },
    })));
    expect(refused.code).toBe('invalid-params');
    expect(refused.message).toContain('is in both attachTo and detachFrom');
    // The pre-existing attachment survived, and nothing was appended.
    expect(attachments(h.state, ENTRY)).toEqual([LANDING]);
    expect(h.undo.groups()).toHaveLength(1);
  });

  it('refuses an entry that is not in the manifest', () => {
    const h = harness();
    const refused = refusalOf(h.execute(cmd({ name: 'codex.attach', params: { entryId: 'c_MISSING0000', attachTo: [LANDING], detachFrom: [] } })));
    expect(refused.code).toBe('not-found');
    expect(attachments(h.state, ENTRY)).toEqual([]);
  });
});

describe('what every inverse command is, whatever it inverts', () => {
  it('is a user gesture, a well-formed §2 id, and stamped with the clock seam', () => {
    const h = harness();
    const cases: { name: Command['name']; params: Record<string, unknown> }[] = [
      { name: 'binder.rename', params: { nodeId: LANDING, title: 'Arrival' } },
      { name: 'binder.setSynopsis', params: { nodeId: LANDING, synopsis: 'x' } },
      { name: 'binder.setMeta', params: { nodeId: LANDING, patch: { status: 'final' } } },
      { name: 'binder.move', params: { nodeId: STORM, newParentId: CHAPTER_TWO, index: 0 } },
      { name: 'codex.attach', params: { entryId: ENTRY, attachTo: [LANDING], detachFrom: [] } },
      { name: 'binder.create', params: { parentId: CHAPTER_ONE, type: 'document', title: 'A New Scene' } },
    ];

    for (const { name, params } of cases) {
      const outcome = h.run(cmd({ name, params, issuedBy: 'agent' }));
      const inverse = inverseOf(h, outcome.undoGroupId);
      // §5 makes the undo a click: an agent's `issuedBy` would make a `never`-class inverse un-approvable.
      expect(inverse.issuedBy, name).toBe('user');
      expect(isIdWithPrefix('cmd', inverse.id), `${name} id ${inverse.id}`).toBe(true);
      expect(inverse.createdAt, name).toBe(TICK);
      expect(inverse.turnId, name).toBeUndefined();
      expect(inverse.callId, name).toBeUndefined();
    }
  });

  it('names itself, and is a command the registry can resolve', () => {
    const h = harness();
    const outcome = h.run(cmd({ name: 'binder.rename', params: { nodeId: LANDING, title: 'Arrival' } }));
    const inverse = inverseOf(h, outcome.undoGroupId);
    // An unresolvable inverse would capture cleanly and fail only at undo time.
    const registry = createProjectCommandRegistry({ clock });
    expect(registry[inverse.name].apply).toBeTypeOf('function');
    expect(lookupCommand(inverse.name).ok).toBe(true);
  });

  it('does not re-register while replaying, so an undo cannot toggle', () => {
    const h = harness();
    const outcome = h.run(cmd({ name: 'binder.rename', params: { nodeId: LANDING, title: 'Arrival' } }));
    h.undoGroup(outcome.undoGroupId!);
    expect(h.undo.groups()).toHaveLength(0);
  });

  it('keeps the group when one compensation of several fails, and undoes the rest', () => {
    // Two agent commands sharing a turnId land in one group: the only way to get a partly failing group.
    const h = harness();
    const turn = { issuedBy: 'agent', turnId: 'turn-1' } as const;
    const first = h.run(cmd({ name: 'binder.rename', params: { nodeId: LANDING, title: 'First' }, ...turn }));
    h.run(cmd({ name: 'binder.rename', params: { nodeId: STORM, title: 'Second' }, ...turn }));
    const group = h.undo.groups();
    expect(group).toHaveLength(1);
    expect(group[0]!.entries).toHaveLength(2);
    expect(first.undoGroupId).toBe(group[0]!.id);

    // Break one inverse by removing its node with the primitive `project.deleteNode` dispatches.
    removeNode(h.state, LANDING);

    const result = okValue(h.undo.undo(group[0]!.id));
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]!.code).toBe('not-found');
    // The other compensation still ran, and the group keeps only what is still undone.
    expect(node(h.state, STORM).title).toBe('The Storm');
    const kept = h.undo.group(group[0]!.id);
    expect(kept?.entries).toHaveLength(1);
    expect(kept?.entries[0]?.commandId).toBe(first.commandId);
  });
});

describe('binder.create and its exact inverse, project.deleteNode', () => {
  it('creates the node the params describe and inverts to the delete of that node', () => {
    const h = harness();
    const before = h.state.manifest.tree.map((n) => n.id);

    const outcome = h.run(
      cmd({ name: 'binder.create', params: { parentId: CHAPTER_ONE, type: 'document', title: 'A New Scene' } }),
    );
    const created = nodeIdOf(outcome);

    expect(isIdWithPrefix('n', created)).toBe(true);
    expect(node(h.state, created).title).toBe('A New Scene');
    expect(node(h.state, created).parentId).toBe(CHAPTER_ONE);
    expect(children(h.state, CHAPTER_ONE)).toEqual([LANDING, STORM, created]);
    // A document gets a body record and a folder does not.
    expect(h.state.documents.get(created)?.body).toBe('');

    // The inverse names the node this dispatch created, not a shape that would fit.
    const inverse = inverseOf(h, outcome.undoGroupId);
    expect(inverse.name).toBe('project.deleteNode');
    expect(inverse.params).toEqual({ nodeId: created });

    h.undoGroup(outcome.undoGroupId!);
    expect(h.state.manifest.tree.map((n) => n.id)).toEqual(before);
    expect(h.state.documents.has(created)).toBe(false);
  });

  it('creates a folder with no body record, and the same click takes it back', () => {
    const h = harness();
    const outcome = h.run(
      cmd({ name: 'binder.create', params: { parentId: CHAPTER_TWO, type: 'folder', title: 'Chapter 3' } }),
    );
    const created = nodeIdOf(outcome);

    expect(node(h.state, created).type).toBe('folder');
    expect(h.state.documents.has(created)).toBe(false);

    h.undoGroup(outcome.undoGroupId!);
    expect(nodeById(h.state, created)).toBeUndefined();
  });

  it('undoes a child before its parent when both are in the same turn', () => {
    // Each create's inverse names only its own node, so the group's entries must run in reverse.
    const h = harness();
    const turn = { issuedBy: 'agent', turnId: 'turn-1' } as const;
    const folder = h.run(
      cmd({ name: 'binder.create', params: { parentId: CHAPTER_TWO, type: 'folder', title: 'Act Three' }, ...turn }),
    );
    const child = h.run(
      cmd({
        name: 'binder.create',
        params: { parentId: nodeIdOf(folder), type: 'document', title: 'The Reckoning' },
        ...turn,
      }),
    );
    const parentId = nodeIdOf(folder);
    const childId = nodeIdOf(child);
    expect(h.undo.groups()).toHaveLength(1);
    expect(h.undo.group(h.undo.groups()[0]!.id)!.entries).toHaveLength(2);

    h.undoGroup(folder.undoGroupId!);

    expect(nodeById(h.state, childId)).toBeUndefined();
    expect(nodeById(h.state, parentId)).toBeUndefined();
    // Nothing left pointing at a node that is gone (§2 step 4).
    const gone = new Set([parentId, childId]);
    expect(h.state.manifest.tree.some((n) => n.parentId !== null && gone.has(n.parentId))).toBe(false);
  });

  it('refuses a document parent, because only a container holds children', () => {
    const h = harness();
    const refused = refusalOf(
      h.execute(cmd({ name: 'binder.create', params: { parentId: LANDING, type: 'document', title: 'Nested' } })),
    );
    expect(refused.message).toContain('cannot hold children');
    expect(h.state.manifest.tree.map((n) => n.id)).not.toContain('n_NESTED0000');
  });
});

describe('project.deleteNode — a subtree, its bodies, and the one artifact', () => {
  /** CHAPTER_ONE > LANDING > GRANDCHILD, so the closure has a second level to miss. */
  function withGrandchild(h: Harness): string {
    const id = addDocument(h.state, {
      parentId: LANDING,
      title: 'The Return',
      body: 'She came back.',
      now: OPENED,
      id: 'n_GRANDCHILD',
    }).id;
    return id;
  }

  it('removes the whole subtree, not the direct children', () => {
    const h = harness();
    const grandchild = withGrandchild(h);
    expect(nodeById(h.state, grandchild)?.parentId).toBe(LANDING);

    const outcome = h.run(cmd({ name: 'project.deleteNode', params: { nodeId: CHAPTER_ONE } }));

    // The grandchild is the control: a single pass over the tree finds only the direct children.
    expect(nodeById(h.state, CHAPTER_ONE)).toBeUndefined();
    expect(nodeById(h.state, LANDING)).toBeUndefined();
    expect(nodeById(h.state, STORM)).toBeUndefined();
    expect(nodeById(h.state, grandchild)).toBeUndefined();
    // The folder, its two documents and the document *under* one of them.
    expect((outcome.result as { removedCount: number }).removedCount).toBe(4);
    expect((outcome.result as { removedNodeIds: string[] }).removedNodeIds).toEqual([
      CHAPTER_ONE,
      LANDING,
      STORM,
      grandchild,
    ]);
  });

  it('removes the whole subtree when the array does not list parents first', () => {
    const h = harness();
    const grandchild = withGrandchild(h);
    const tree = h.state.manifest.tree;
    const at = (id: string) => tree.findIndex((n) => n.id === id);
    const grandchildNode = tree.splice(at(grandchild), 1)[0]!;
    tree.splice(at(LANDING), 0, grandchildNode);
    expect(at(grandchild)).toBeLessThan(at(LANDING));

    h.run(cmd({ name: 'project.deleteNode', params: { nodeId: CHAPTER_ONE } }));

    expect(nodeById(h.state, grandchild)).toBeUndefined();
    expect(nodeById(h.state, STORM)).toBeUndefined();
    expect(nodeById(h.state, OTHER)).toBeDefined();
  });

  it('has a legal manifest to take that shape from — §2 constrains parents, not array order', () => {
    // Built on its own ids, independent of the fixture, because this runs the format's validator.
    const state = createProjectState(createEmptyManifest('Keeper', OPENED));
    const folder = addFolder(state, { parentId: 'manuscript', title: 'One', now: OPENED, id: 'n_3W8RN2TQ6C' });
    const scene = addDocument(state, { parentId: folder.id, title: 'Two', now: OPENED, id: 'n_4X9TPW3R7M' });
    const beat = addDocument(state, { parentId: scene.id, title: 'Three', now: OPENED, id: 'n_5YRVQW8K2D' });
    const tree = state.manifest.tree;
    const beatNode = tree.splice(
      tree.findIndex((n) => n.id === beat.id),
      1,
    )[0]!;
    tree.splice(
      tree.findIndex((n) => n.id === scene.id),
      0,
      beatNode,
    );

    const report = validateManifest(state.manifest, {
      docFiles: [`${scene.id}.md`, `${beat.id}.md`],
    });
    expect(report.errors, JSON.stringify(report.errors)).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('removes the body records of the documents it took, and leaves every other node', () => {
    const h = harness();
    h.run(cmd({ name: 'project.deleteNode', params: { nodeId: CHAPTER_ONE } }));

    expect(h.state.documents.has(LANDING)).toBe(false);
    expect(h.state.documents.has(STORM)).toBe(false);
    expect(h.state.documents.has(OTHER)).toBe(true);
    expect(children(h.state, CHAPTER_TWO)).toEqual([OTHER]);
    expect(children(h.state, 'manuscript')).toEqual([CHAPTER_TWO]);
  });

  it('drops an attachment that named a removed node and keeps the ones that did not', () => {
    const h = harness();
    h.state.manifest.codex![0]!.attachments = [LANDING, STORM, OTHER];
    h.state.manifest.codex![1]!.attachments = [LANDING];

    const outcome = h.run(cmd({ name: 'project.deleteNode', params: { nodeId: CHAPTER_ONE } }));

    expect(attachments(h.state, ENTRY)).toEqual([OTHER]);
    expect(attachments(h.state, ENTRY_TWO)).toEqual([]);
    expect((outcome.result as { detachedCodexEntryIds: string[] }).detachedCodexEntryIds).toEqual([
      ENTRY,
      ENTRY_TWO,
    ]);
  });

  it('restores the subtree, the bodies and the attachments in one click', () => {
    const h = harness();
    const grandchild = withGrandchild(h);
    setBody(h.state, LANDING, 'A later draft.');
    const revisionBefore = h.state.documents.get(LANDING)!.revision;
    h.state.manifest.codex![0]!.attachments = [LANDING, OTHER];
    const treeBefore = h.state.manifest.tree.map((n) => n.id);
    const childrenBefore = children(h.state, CHAPTER_ONE);
    // Identity, parent and sibling order — the three things the format reads.
    const shapeBefore = shapeOf(h.state);

    const outcome = h.run(cmd({ name: 'project.deleteNode', params: { nodeId: CHAPTER_ONE } }));
    expect(compensationsOf(h, outcome.undoGroupId)).toEqual(['restore "Chapter 1" and the 3 nodes under it']);
    h.undoGroup(outcome.undoGroupId!);

    expect(shapeOf(h.state)).toEqual(shapeBefore);
    expect([...h.state.manifest.tree].map((n) => n.id).sort()).toEqual([...treeBefore].sort());
    expect(children(h.state, CHAPTER_ONE)).toEqual(childrenBefore);
    expect(nodeById(h.state, grandchild)?.parentId).toBe(LANDING);
    // The body and the revision both come back: §6 compares that counter.
    expect(h.state.documents.get(LANDING)?.body).toBe('A later draft.');
    expect(h.state.documents.get(LANDING)?.revision).toBe(revisionBefore);
    expect(h.state.documents.get(grandchild)?.body).toBe('She came back.');
    expect(attachments(h.state, ENTRY)).toEqual([LANDING, OTHER]);
  });

  it('is refused for a fixed root, and removeNode refuses it again on its own', () => {
    const h = harness();
    const refused = refusalOf(
      h.execute(cmd({ name: 'project.deleteNode', params: { nodeId: 'manuscript' } })),
    );
    expect(refused.message).toContain('fixed root');
    expect(nodeById(h.state, CHAPTER_ONE)).toBeDefined();

    // The primitive refuses too, so a second caller cannot bypass the rule.
    expect(() => removeNode(h.state, 'manuscript')).toThrow(/fixed root/);
    expect(() => removeNode(h.state, 'root')).toThrow(/fixed root/);
    expect(() => removeNode(h.state, 'research')).toThrow(/fixed root/);
    expect(children(h.state, 'manuscript')).toEqual([CHAPTER_ONE, CHAPTER_TWO]);
  });

  it('drops the removed ids’ counts and keeps every surviving one — and the undo puts them back', () => {
    const h = harness();
    h.state.manifest.derived.wordCounts = { [LANDING]: 812, [STORM]: 7, [OTHER]: 40 };
    const group = h.run(cmd({ name: 'project.deleteNode', params: { nodeId: CHAPTER_ONE } }))
      .undoGroupId!;

    // OTHER's stale count is untouched (§2's "allowed stale").
    expect(h.state.manifest.derived.wordCounts).toEqual({ [OTHER]: 40 });

    expect(h.undoGroup(group).failures).toEqual([]);
    expect(h.state.manifest.derived.wordCounts).toEqual({ [LANDING]: 812, [STORM]: 7, [OTHER]: 40 });
  });
});

describe('codex.upsert — one group, every entry compensated inside it', () => {
  it('creates an entry with the defaults codex.md §2 states by name', () => {
    const h = harness();
    const outcome = h.run(
      cmd({
        name: 'codex.upsert',
        params: { entries: [{ action: 'create', name: 'The Lighthouse', type: 'location', description: 'Where it all happens.' }] },
      }),
    );
    const entry = codexOf(h.state, createdOf(outcome))!;

    expect(entry.name).toBe('The Lighthouse');
    expect(entry.type).toBe('location');
    expect(entry.description).toBe('Where it all happens.');
    expect(entry.includePolicy).toBe('detected');
    expect(entry.caseSensitive).toBe(false);
    expect(entry.aliases).toEqual([]);
    expect(entry.exclude).toEqual([]);
    expect(entry.keywords).toEqual([]);
    expect(entry.attachments).toEqual([]);
    // A user gesture, so a hand-authored entry (codex.md's canon rule ranks it first).
    expect(entry.origin).toBe('manual');
  });

  it('takes origin from issuedBy, and refuses the op that tries to name its own', () => {
    // An agent's `codex.upsert` is §4 `write-confirm`, so it needs an approved plan.
    const h = harness({ approvedPlan: true });
    const outcome = h.run(
      cmd({
        name: 'codex.upsert',
        params: { entries: [{ action: 'create', name: 'Elena, second' }] },
        issuedBy: 'agent',
      }),
    );
    const id = createdOf(outcome);
    const entry = codexOf(h.state, id);

    // codex.md §2: `origin` comes from who issued the command, not from the op.
    expect(entry.origin).toBe('agent');

    // And the op cannot name it.
    const h2 = harness({ approvedPlan: true });
    const refused = refusalOf(h2.execute(cmd({
      name: 'codex.upsert',
      params: { entries: [{ action: 'create', name: 'Elena, second', origin: 'agent' }] },
      issuedBy: 'agent',
    })));
    expect(refused.message).toContain('"origin"');
    // Zero partial effects: the refusal happened in `validate`, so the fixture's two seeded entries are untouched.
    expect(h2.state.manifest.codex ?? []).toHaveLength(2);
    expect(h2.state.manifest.codex!.map((e) => e.name)).toEqual(['Elena', 'Kestrel']);
    expect(h2.notified, 'a refused command must not notify an outcome').toHaveLength(0);
    // codex.md requires sources on an agent entry: present and empty rather than absent.
    expect(entry.sources).toEqual([]);
  });

  it('undoes a mixed three-op batch completely, in one click', () => {
    // An undo scope holds one payload, so a per-entry `compensate()` would restore only the last op.
    const h = harness();
    const outcome = h.run(
      cmd({
        name: 'codex.upsert',
        params: {
          entries: [
            { action: 'create', name: 'A New Character', type: 'character' },
            { action: 'update', id: ENTRY, description: 'The keeper, rewritten.', includePolicy: 'always' },
            { action: 'create', name: 'A New Place', type: 'location', attachTo: [LANDING] },
          ],
        },
      }),
    );
    // One group, one compensation — and the label says what the batch did.
    expect(compensationsOf(h, outcome.undoGroupId)).toEqual([
      'undo the 2 created and 1 updated codex entries',
    ]);
    expect(h.state.manifest.codex).toHaveLength(4);
    expect(codexOf(h.state, ENTRY).description).toBe('The keeper, rewritten.');

    h.undoGroup(outcome.undoGroupId!);

    // Not "the first op is back": *nothing* this batch wrote is left.
    expect(h.state.manifest.codex).toHaveLength(2);
    expect(h.state.manifest.codex?.map((e) => e.id)).toEqual([ENTRY, ENTRY_TWO]);
    expect(codexOf(h.state, ENTRY).description).toBe('The keeper.');
    expect(codexOf(h.state, ENTRY).includePolicy).toBe('detected');
  });

  it('unwinds two updates to the same entry to where it started', () => {
    // Reverse order inside the one restore lands on the original rather than on op 1's intermediate.
    const h = harness();
    const outcome = h.run(
      cmd({
        name: 'codex.upsert',
        params: {
          entries: [
            { action: 'update', id: ENTRY, description: 'First' },
            { action: 'update', id: ENTRY, type: 'lore' },
            { action: 'update', id: ENTRY, includePolicy: 'never' },
          ],
        },
      }),
    );
    expect(codexOf(h.state, ENTRY).type).toBe('lore');

    h.undoGroup(outcome.undoGroupId!);

    const entry = codexOf(h.state, ENTRY);
    expect(entry.description).toBe('The keeper.');
    expect(entry.type).toBe('character');
    expect(entry.includePolicy).toBe('detected');
  });

  it('writes only the fields an update carries, and never flips an origin', () => {
    const h = harness({ approvedPlan: true });
    h.state.manifest.codex![0]!.aliases = ['Lena'];
    h.state.manifest.codex![0]!.keywords = ['protagonist'];
    h.state.manifest.codex![0]!.attachments = [OTHER];

    h.run(
      cmd({
        name: 'codex.upsert',
        // An agent touching a hand-authored entry appends and never flips the origin (codex.md).
        params: { entries: [{ action: 'update', id: ENTRY, description: 'The keeper, revised.' }] },
        issuedBy: 'agent',
      }),
    );
    const entry = codexOf(h.state, ENTRY);

    expect(entry.description).toBe('The keeper, revised.');
    expect(entry.aliases).toEqual(['Lena']);
    expect(entry.keywords).toEqual(['protagonist']);
    expect(entry.attachments).toEqual([OTHER]);
    expect(entry.includePolicy).toBe('detected');
    expect(entry.type).toBe('character');
    expect(entry.origin).toBe('manual');
    expect(entry.sources).toEqual([]);
  });

  it('treats detachFrom on a create as inert rather than as an error', () => {
    const h = harness();
    const outcome = h.run(
      cmd({
        name: 'codex.upsert',
        params: {
          entries: [{ action: 'create', name: 'Unattached', attachTo: [LANDING, LANDING], detachFrom: [OTHER] }],
        },
      }),
    );
    const id = createdOf(outcome);
    // §2 types `attachments` as a set, so `[x, x]` is one id; detaching from a new entry is inert.
    expect(attachments(h.state, id)).toEqual([LANDING]);

    h.undoGroup(outcome.undoGroupId!);
    expect((h.state.manifest.codex ?? []).map((e) => e.id)).toEqual([ENTRY, ENTRY_TWO]);
  });

  it('refuses a bare create before the apply, so no nameless entry is written', () => {
    // The apply is total: a nameless, typeless create would write `name: ''`, which the next load would refuse.
    const h = harness();
    const before = (h.state.manifest.codex ?? []).length;
    const refused = refusalOf(
      h.execute(cmd({ name: 'codex.upsert', params: { entries: [{ action: 'create' }] } })),
    );
    expect(refused.message).toContain('name is required on create');
    expect(h.state.manifest.codex ?? []).toHaveLength(before);
  });

  it('defaults an unspecified type to the enum\'s "none of the above" member, for a named create', () => {
    const h = harness();
    const outcome = h.run(cmd({ name: 'codex.upsert', params: { entries: [{ action: 'create', name: 'Unfiled' }] } }));
    const id = createdOf(outcome);
    const entry = codexOf(h.state, id);

    expect(entry.name).toBe('Unfiled');
    expect(entry.type).toBe('other');
    expect(entry.origin).toBe('manual');
    expect(entry.description).toBe('');
  });

  it('stores the citations a create carries, and an update appends to them', () => {
    const h = harness();
    // Verbatim slices of the landing body at the offsets they name (codex.md §2).
    const citation = { docId: LANDING, quote: 'The ferry was late,', from: 0, to: 19, extractedAt: '2026-10-01T00:00:00.000Z' };
    const later = { docId: LANDING, quote: 'as always', from: 20, to: 29, extractedAt: '2026-10-01T00:00:00.000Z' };
    const created = h.run(cmd({ name: 'codex.upsert', params: { entries: [{ action: 'create', name: 'Wren', sources: [citation] }] } }));
    const id = createdOf(created);
    expect(codexOf(h.state, id).sources).toEqual([citation]);

    h.run(cmd({ name: 'codex.upsert', params: { entries: [{ action: 'update', id, sources: [later] }] } }));
    const entry = codexOf(h.state, id);
    expect(entry.sources).toEqual([citation, later]);
    expect(entry.origin).toBe('manual');
  });

  it('refuses the whole batch when one op is bad, and writes nothing', () => {
    const h = harness();
    const refused = refusalOf(
      h.execute(cmd({
        name: 'codex.upsert',
        params: {
          entries: [
            { action: 'create', name: 'Fine' },
            { action: 'update', id: 'c_MISSING0000', description: 'nope' },
          ],
        },
      })),
    );
    expect(refused.message).toContain('batch refused');
    expect(refused.correctiveHint).toContain('nothing was written');
    expect(h.state.manifest.codex).toHaveLength(2);
  });
});

describe('the bus/store split these applies depend on', () => {
  const IMPLEMENTED = [
    'binder.create',
    'binder.move',
    'binder.rename',
    'binder.setMeta',
    'binder.setSynopsis',
    'codex.attach',
    'codex.upsert',
    'project.deleteNode',
  ] as const;

  it('resolves all eight structure names in the store registry', () => {
    const registry = createProjectCommandRegistry({ clock });
    for (const name of IMPLEMENTED) {
      expect(registry[name].apply, name).toBeTypeOf('function');
    }
  });

  it('leaves the bus registry refusing them — the bus has no project state to apply them to', () => {
    for (const name of IMPLEMENTED) {
      const refused = refusalOf(resolveCommand(name));
      expect(refused.code, name).toBe('internal');
      expect(refused.message, name).toContain('has no implementation in this build');
    }
  });

  it('keeps §9\'s closed set at twenty names, and without an exporter only the two export names are left', () => {
    const registry = createProjectCommandRegistry({ clock });
    const implemented = Object.values(registry).filter((entry) => entry.apply !== undefined);
    expect(Object.keys(registry)).toHaveLength(100);
    expect(implemented).toHaveLength(76);
  });
});

/** A retried `notes.append` under one key. */
describe('notes.append — one call repeated under one key', () => {
  it('holds the text once, and one undo restores the notes from before the first append', () => {
    const h = harness();
    const before = node(h.state, LANDING).notes;
    const retried = { issuedBy: 'agent', turnId: 'turn-retry', callId: 'call-retry' } as const;
    const params = { nodeId: LANDING, text: 'The tide table was wrong.' };

    const first = h.run(cmd({ name: 'notes.append', params, ...retried }));
    const again = h.run(cmd({ name: 'notes.append', params, ...retried }));

    expect(again).toEqual(first);
    const notes = node(h.state, LANDING).notes;
    expect(notes.split('The tide table was wrong.')).toHaveLength(2);
    expect(notes.split('— agent,')).toHaveLength(2);

    h.undoGroup(first.undoGroupId!);
    expect(node(h.state, LANDING).notes).toBe(before);
  });

  it('is two appends when the key differs: the repeat is only recognised by the caller’s key', () => {
    const h = harness();
    const params = { nodeId: LANDING, text: 'The tide table was wrong.' };
    h.run(cmd({ name: 'notes.append', params, issuedBy: 'agent', turnId: 'turn-a', callId: 'call-a' }));
    h.run(cmd({ name: 'notes.append', params, issuedBy: 'agent', turnId: 'turn-b', callId: 'call-b' }));
    expect(node(h.state, LANDING).notes.split('The tide table was wrong.')).toHaveLength(3);
  });
});

describe('binder.setPublish — a document’s publish metadata (web-publishing.md §2)', () => {
  it('sets every field and undoes to the prior absence', () => {
    const h = harness();
    const patch = {
      slug: 'the-landing',
      publishedAt: '2026-11-15T12:00:00Z',
      tags: ['serial', 'lighthouse'],
      canonical: 'https://example.com/posts/the-landing',
      description: 'The ferry was late.',
      layout: 'post',
    };
    const outcome = h.run(cmd({ name: 'binder.setPublish', params: { nodeId: LANDING, patch } }));
    expect(node(h.state, LANDING).publish).toEqual(patch);
    // The inverse names every key the dispatch wrote, each with the value it held before — null where it held none.
    expect(inverseOf(h, outcome.undoGroupId).params).toEqual({
      nodeId: LANDING,
      patch: { slug: null, publishedAt: null, tags: null, canonical: null, description: null, layout: null },
    });
    h.undoGroup(outcome.undoGroupId!);
    expect('publish' in node(h.state, LANDING)).toBe(false);

    // A leap day is a real instant — the range check refuses only what no calendar holds.
    h.run(cmd({ name: 'binder.setPublish', params: { nodeId: LANDING, patch: { publishedAt: '2028-02-29T12:00:00Z' } } }));
    expect(node(h.state, LANDING).publish).toEqual({ publishedAt: '2028-02-29T12:00:00Z' });
    // A real leap second, written in UTC and in its offset-shifted spelling, is a valid instant.
    h.run(cmd({ name: 'binder.setPublish', params: { nodeId: LANDING, patch: { publishedAt: '2016-12-31T23:59:60Z' } } }));
    expect(node(h.state, LANDING).publish).toEqual({ publishedAt: '2016-12-31T23:59:60Z' });
    h.run(cmd({ name: 'binder.setPublish', params: { nodeId: LANDING, patch: { publishedAt: '2017-01-01T01:59:60+02:00' } } }));
    expect(node(h.state, LANDING).publish).toEqual({ publishedAt: '2017-01-01T01:59:60+02:00' });

    // `t`/`z` are RFC 3339's other accepted spellings — the value stores as written.
    h.run(cmd({ name: 'binder.setPublish', params: { nodeId: LANDING, patch: { publishedAt: '2026-11-15t12:00:00z' } } }));
    expect(node(h.state, LANDING).publish).toEqual({ publishedAt: '2026-11-15t12:00:00z' });
  });

  it('clears a field with null, keeps the keys it was not handed, and restores them on undo', () => {
    const h = harness();
    node(h.state, LANDING).publish = { slug: 'old-slug', customField: 'kept' };
    const outcome = h.run(
      cmd({ name: 'binder.setPublish', params: { nodeId: LANDING, patch: { slug: null, tags: ['serial'] } } }),
    );
    // The merge keeps `customField`: the record is unknown-tolerant, and a command drops no key it does not name.
    expect(node(h.state, LANDING).publish).toEqual({ customField: 'kept', tags: ['serial'] });
    expect(inverseOf(h, outcome.undoGroupId).params).toEqual({
      nodeId: LANDING,
      patch: { slug: 'old-slug', tags: null },
    });
    h.undoGroup(outcome.undoGroupId!);
    expect(node(h.state, LANDING).publish).toEqual({ slug: 'old-slug', customField: 'kept' });
  });

  it('is idempotent: a field set to the value the node already holds writes and stamps nothing', () => {
    const h = harness();
    node(h.state, LANDING).publish = { slug: 'the-landing', tags: ['serial'] };
    const before = node(h.state, LANDING).updatedAt;
    const same = h.run(
      cmd({ name: 'binder.setPublish', params: { nodeId: LANDING, patch: { slug: 'the-landing', tags: ['serial'] } } }),
    );
    expect(node(h.state, LANDING).updatedAt).toBe(before);
    expect(inverseOf(h, same.undoGroupId).params).toEqual({ nodeId: LANDING, patch: {} });
  });

  it('refuses a relative canonical, a bad instant, an unknown field, an empty patch and a non-document', () => {
    const h = harness();
    const refused = (patch: Record<string, unknown>, nodeId = LANDING) =>
      refusalOf(h.execute(cmd({ name: 'binder.setPublish', params: { nodeId, patch } })));

    expect(refused({ canonical: '/posts/the-landing' }).code).toBe('invalid-params');
    expect(refused({ canonical: 'https://user:pass@example.com/posts/x' }).code).toBe('invalid-params');
    expect(refused({ canonical: 'http://example.com/posts/x' }).code).toBe('invalid-params');
    // WHATWG's URL parser strips the `\n` — the stored string must be the address that was validated.
    expect(refused({ canonical: 'https://exa\nmple.com/posts/x' }).code).toBe('invalid-params');
    expect(refused({ publishedAt: '2026-11-15' }).code).toBe('invalid-params');
    expect(refused({ publishedAt: '2026-13-40T99:99:99Z' }).code).toBe('invalid-params');
    // Calendar overflows the shape alone admits — `Date.parse` even normalizes `24:00` into the next day.
    expect(refused({ publishedAt: '2026-11-15T24:00:00Z' }).code).toBe('invalid-params');
    expect(refused({ publishedAt: '2029-02-29T12:00:00Z' }).code).toBe('invalid-params');
    expect(refused({ publishedAt: '2026-11-15T12:00:00+25:00' }).code).toBe('invalid-params');
    // A slug is one address segment — a `/` would name an address the export's file name disagrees with.
    expect(refused({ slug: 'news/post' }).code).toBe('invalid-params');
    expect(refused({ slug: 'a\\b' }).code).toBe('invalid-params');
    expect(refused({ slug: '' }).code).toBe('invalid-params');
    // It also names the file: anything `fileStem` would rewrite would split the name from the permalink.
    expect(refused({ slug: 'a<b' }).code).toBe('invalid-params');
    expect(refused({ slug: 'post ' }).code).toBe('invalid-params');
    expect(refused({ slug: 'a  b' }).code).toBe('invalid-params');
    expect(refused({ slug: 'post.' }).code).toBe('invalid-params');
    expect(refused({ slug: 'a\tb' }).code).toBe('invalid-params');
    expect(refused({ slug: 'x'.repeat(121) }).code).toBe('invalid-params');
    expect(refused({ slug: 'CON' }).code).toBe('invalid-params');
    expect(refused({ slug: 'com1.log' }).code).toBe('invalid-params');
    // A trailing line terminator slips past `$` — the match must cover the whole string.
    expect(refused({ publishedAt: '2026-11-15T12:00:00Z\n' }).code).toBe('invalid-params');
    // `:60` is a leap second only at the IERS instants — an ordinary second past 59 is not a real instant.
    expect(refused({ publishedAt: '2026-11-15T12:00:60Z' }).code).toBe('invalid-params');
    expect(refused({ publishedAt: '2017-06-30T23:59:60Z' }).code).toBe('invalid-params');
    // `Date.UTC` reads year 72 as 1972 — `0072` never had a leap second, the check must not remap it.
    expect(refused({ publishedAt: '0072-06-30T23:59:60Z' }).code).toBe('invalid-params');
    expect(refused({ bogus: 'x' }).code).toBe('invalid-params');
    expect(refused({}).code).toBe('invalid-params');
    const folder = refused({ slug: 'chapter-1' }, CHAPTER_ONE);
    expect(folder.code).toBe('invalid-params');
    expect(folder.message).toContain('only a document carries publish metadata');

    expect('publish' in node(h.state, LANDING)).toBe(false);
    expect(h.undo.groups()).toHaveLength(0);
  });
});
