/**
 * `binder.importTree`'s descriptor (import-preview.md §5, issue #267): the shared import preview's commit, validated whole before
 * anything is written.
 *
 * What is pinned: the gate's class (never for an agent, compensable, async); the tree in reading order with parents by index,
 * folders in folders allowed and a document straight under the manuscript refused; research placement for front matter; the
 * vocabulary terms the import adds; the picture refs; the codex rows checked by `codex.importBatch`'s own validator against the
 * new documents, with `node` handed back; and one refusal that lists every failing node.
 */

import { describe, expect, it } from 'vitest';

import { COMMAND_REGISTRY, type PerOpFailure } from '../src/index.js';
import { IMPORT_TREE_NODES_MAX, binderImportTree } from '../src/descriptors-import.js';
import { CHAPTER_ONE, CODEX_ENTRY, MANUSCRIPT, makeSnapshot } from './fixtures.js';

const SCENE = 'The ferry came at noon. Mara watched it.';
const BOOK = [
  { type: 'folder', title: 'Part One' },
  { type: 'folder', title: 'Chapter 1: The Landing', parent: 0 },
  { type: 'document', title: 'Chapter 1 · 1', parent: 1, body: SCENE },
  { type: 'document', title: 'Before chapter 1', place: 'research', body: 'For my mother.' },
];

function failuresOf(result: ReturnType<typeof binderImportTree.validate>): PerOpFailure[] {
  expect(result.ok).toBe(false);
  if (result.ok) return [];
  return (result.error.details?.['failures'] as PerOpFailure[] | undefined) ?? [];
}

describe('binder.importTree — the descriptor', () => {
  it('is the writer’s alone, compensable, async and registered by the bus', () => {
    expect(COMMAND_REGISTRY['binder.importTree'].descriptor).toBe(binderImportTree);
    expect(binderImportTree.agentRisk).toBe('never');
    expect(binderImportTree.undo).toBe('compensable');
    expect(binderImportTree.asyncApply).toBe(true);
  });

  it('accepts a Part → Chapter → Scene tree under the manuscript, with front matter in research', () => {
    const result = binderImportTree.validate({ nodes: BOOK }, makeSnapshot());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.parentId).toBe(MANUSCRIPT);
    expect(result.value.nodes.map((node) => node.parent ?? node.place ?? null)).toEqual([null, 0, 1, 'research']);
  });

  it('imports under a chapter of this project, where a document may sit at the top', () => {
    const result = binderImportTree.validate({ parentId: CHAPTER_ONE, nodes: [{ type: 'document', title: 'Loose scene', body: 'x' }] }, makeSnapshot());
    expect(result.ok).toBe(true);
  });

  it('refuses a document straight under the manuscript, a parent that is not an earlier folder, and a body on a folder, in one refusal', () => {
    const failures = failuresOf(
      binderImportTree.validate(
        {
          nodes: [
            { type: 'document', title: 'Loose', body: 'x' },
            { type: 'folder', title: 'Chapter', body: 'not here' },
            { type: 'document', title: 'Orphan', parent: 5 },
            { type: 'document', title: 'Child of a scene', parent: 0 },
            { type: 'document', title: '   ' },
          ],
        },
        makeSnapshot(),
      ),
    );
    expect(failures.map((failure) => failure.target)).toEqual(['nodes[0]', 'nodes[1].body', 'nodes[2].parent', 'nodes[3].parent', 'nodes[4].title', 'nodes[4]']);
    expect(failures[0]?.message).toContain('A document goes inside a chapter');
  });

  it('takes a status the import adds by name, and refuses one that is neither held nor added', () => {
    const ok = binderImportTree.validate(
      { nodes: [{ type: 'folder', title: 'C' }, { type: 'document', title: 'S', parent: 0, status: 'Beta read', label: 'act-1' }], vocabulary: { statuses: ['Beta read'] } },
      makeSnapshot(),
    );
    expect(ok.ok).toBe(true);
    const failures = failuresOf(binderImportTree.validate({ nodes: [{ type: 'folder', title: 'C' }, { type: 'document', title: 'S', parent: 0, status: 'Beta read' }] }, makeSnapshot()));
    expect(failures[0]?.target).toBe('nodes[1].status');
  });

  it('refuses a term to add that the project already holds by name', () => {
    const snapshot = makeSnapshot();
    const named = { ...snapshot, manifest: { ...snapshot.manifest, vocabulary: { ...snapshot.manifest.vocabulary, statuses: [{ id: 'draft', name: 'Draft' }] } } };
    const result = binderImportTree.validate({ nodes: [{ type: 'folder', title: 'C' }], vocabulary: { statuses: ['draft'] } }, named);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('already the term "draft"');
  });

  it('checks the codex rows against the new documents with codex.importBatch’s own rules, and hands back the node index', () => {
    const from = SCENE.indexOf('Mara');
    const result = binderImportTree.validate({ nodes: BOOK, codex: { entries: [{ name: 'Mara', type: 'character', node: 2, cite: { from, to: from + 4, quote: 'Mara' } }] } }, makeSnapshot());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.codex?.entries[0]).toMatchObject({ name: 'Mara', node: 2 });
    expect(result.value.codex?.entries[0]).not.toHaveProperty('attachTo');

    // A collision with the codex is refused, never merged; a quote that is not the text at its offsets is refused.
    const collision = binderImportTree.validate({ nodes: BOOK, codex: { entries: [{ name: 'elena', node: 2, cite: { from, to: from + 4, quote: 'Mara' } }] } }, makeSnapshot());
    expect(collision.ok).toBe(false);
    if (!collision.ok) expect(collision.error.message).toMatch(/^codex: /);
    const misquoted = binderImportTree.validate({ nodes: BOOK, codex: { entries: [{ name: 'Mara', node: 2, cite: { from: 0, to: 4, quote: 'Mara' } }] } }, makeSnapshot());
    expect(misquoted.ok).toBe(false);
    // `node` must name an imported document.
    expect(failuresOf(binderImportTree.validate({ nodes: BOOK, codex: { entries: [{ name: 'Mara', node: 1, cite: { from, to: from + 4, quote: 'Mara' } }] } }, makeSnapshot()))[0]?.target).toBe('codex.entries[0].node');
  });

  it('refuses attachments on an explicitly unattached metadata row', () => {
    const result = binderImportTree.validate({ nodes: BOOK, codex: { entries: [{ name: 'Mara', type: 'character', unattached: true, alsoAttach: [2] }] } }, makeSnapshot());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(JSON.stringify(result.error)).toContain('an unattached entry names no imported document');
  });

  it('accepts an explicitly unattached metadata row without inventing a citation, and still validates its fields', () => {
    const result = binderImportTree.validate({ nodes: BOOK, codex: { entries: [{ name: 'Mara', type: 'character', unattached: true }] } }, makeSnapshot());
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
    if (!result.ok) return;
    expect(result.value.codex?.entries[0]).toMatchObject({ name: 'Mara', unattached: true });
    expect(result.value.codex?.entries[0]).not.toHaveProperty('cite');
    expect(result.value.codex?.entries[0]).not.toHaveProperty('node');

    const badType = binderImportTree.validate({ nodes: BOOK, codex: { entries: [{ name: 'Mara', type: 'person', unattached: true }] } }, makeSnapshot());
    expect(badType.ok).toBe(false);
    const cited = failuresOf(binderImportTree.validate({ nodes: BOOK, codex: { entries: [{ name: 'Mara', unattached: true, attachTo: 'x', cite: { from: 0, to: 1, quote: 'T' } }] } }, makeSnapshot()));
    expect(cited.some((failure) => failure.target === 'entries[0].unattached')).toBe(true);
  });

  it('keeps visualRefs and linked note attachments inside the import and validates them whole', () => {
    const from = SCENE.indexOf('Mara');
    const params = {
      nodes: BOOK,
      pictures: [{ ref: 'import:plottr-image-1', stagingId: 'stg_1' }],
      codex: { entries: [{ name: 'Mara', type: 'character', node: 2, cite: { from, to: from + 4, quote: 'Mara' }, visualRefs: ['import:plottr-image-1'], alsoAttach: [3] }] },
    };
    const result = binderImportTree.validate(params, makeSnapshot());
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
    if (result.ok) expect(result.value.codex?.entries[0]).toMatchObject({ visualRefs: ['import:plottr-image-1'], alsoAttach: [3] });
    const bad = failuresOf(binderImportTree.validate({ ...params, codex: { entries: [{ ...params.codex.entries[0], visualRefs: ['import:missing'], alsoAttach: [0, 3, 3] }] } }, makeSnapshot()));
    expect(bad.map((failure) => failure.target)).toEqual(['codex.entries[0].visualRefs', 'codex.entries[0].alsoAttach']);
  });

  it('rewrites imported scene declarations to codex ids and pending payoff scenes', () => {
    const nodes = [
      { type: 'folder', title: 'C' },
      { type: 'document', title: 'Opening', parent: 0, body: 'Opening.', sceneMeta: { pov: 'elena', dayOffset: -14, durationDays: 2, expectedPresent: ['Elena', 'Missing'], storyPart: 'prologue', threads: [{ id: 'Quest', payoff: 'pending:import:2' }] } },
      { type: 'document', title: 'Payoff', parent: 0, body: 'Payoff.', sceneMeta: { dayOffset: 0, mainStory: true } },
    ];
    const result = binderImportTree.validate({ nodes }, makeSnapshot({ coherence: { findings: [], sceneMeta: {} } }));
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
    if (!result.ok) return;
    expect(result.value.nodes[1]?.sceneMeta).toEqual({ pov: CODEX_ENTRY, dayOffset: -14, durationDays: 2, expectedPresent: [CODEX_ENTRY], storyPart: 'prologue', threads: [{ id: 'Quest', payoff: 'pending:import:2' }] });
    expect(result.value.nodes[2]?.sceneMeta).toEqual({ dayOffset: 0, mainStory: true });

    const unresolved = binderImportTree.validate({ nodes: [{ type: 'folder', title: 'C' }, { type: 'document', title: 'S', parent: 0, body: 'x', sceneMeta: { pov: 'Nobody' } }] }, makeSnapshot({ coherence: { findings: [], sceneMeta: {} } }));
    expect(unresolved.ok).toBe(true);
    if (unresolved.ok) expect(unresolved.value.nodes[1]?.sceneMeta).toBeUndefined();

    const missingCoherence = binderImportTree.validate({ nodes }, makeSnapshot());
    expect(missingCoherence.ok).toBe(false);
    const badDay = failuresOf(binderImportTree.validate({ nodes: [{ type: 'folder', title: 'C' }, { type: 'document', title: 'S', parent: 0, body: 'x', sceneMeta: { dayOffset: 1.5 } }] }, makeSnapshot({ coherence: { findings: [], sceneMeta: {} } })));
    expect(badDay[0]?.target).toBe('nodes[1].sceneMeta.dayOffset');
    const badNotes = failuresOf(binderImportTree.validate({ nodes: [{ type: 'folder', title: 'C' }, { type: 'document', title: 'S', parent: 0, body: 'x', sceneMeta: { threads: [{ id: 'Object', payoff: 'pending:import:2', note: {} }, { id: 'Long', payoff: 'pending:import:2', note: 'x'.repeat(201) }] } }, { type: 'document', title: 'P', parent: 0, body: 'x' }] }, makeSnapshot({ coherence: { findings: [], sceneMeta: {} } })));
    expect(badNotes[0]?.target).toBe('nodes[1].sceneMeta.threads');
  });

  it('validates imported manuscript goals as positive word counts with real dates', () => {
    const result = binderImportTree.validate({ nodes: BOOK, goals: [{ target: 50_000, deadline: '2026-05-05' }] }, makeSnapshot());
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
    if (result.ok) expect(result.value.goals).toEqual([{ target: 50_000, deadline: '2026-05-05' }]);
    const failures = failuresOf(binderImportTree.validate({ nodes: BOOK, goals: [{ target: 0, deadline: '2026-02-30' }] }, makeSnapshot()));
    expect(failures.map((failure) => failure.target)).toEqual(['goals[0].target', 'goals[0].deadline']);
  });

  it('takes pictures with unique import: refs and staging ids, and refuses a path as a ref', () => {
    const nodes = [{ type: 'folder', title: 'C' }, { type: 'document', title: 'S', parent: 0, body: '![Map](import:media/image1.png)' }];
    expect(binderImportTree.validate({ nodes, pictures: [{ ref: 'import:media/image1.png', stagingId: 'stg_1', alt: 'Map' }] }, makeSnapshot()).ok).toBe(true);
    const failures = failuresOf(
      binderImportTree.validate(
        { nodes, pictures: [{ ref: '../assets/x.png', stagingId: 'stg_1' }, { ref: 'import:a.png', stagingId: 'stg_2' }, { ref: 'import:a.png', stagingId: 'stg_3' }, { ref: 'import:b.png', stagingId: 'stg_2' }] },
        makeSnapshot(),
      ),
    );
    expect(failures.map((failure) => failure.target)).toEqual(['pictures[0].ref', 'pictures[2].ref', 'pictures[3].stagingId']);
  });

  it('accepts a tree of codex pages alone, while an empty tree with no codex is still refused', () => {
    const body = 'Mara Vale is a smuggler.';
    const result = binderImportTree.validate({ nodes: [], codex: { entries: [{ name: 'Mara Vale', type: 'character', page: 0, cite: { from: 0, to: 9, quote: 'Mara Vale' } }], pages: [{ title: 'Mara Vale', body }] } }, makeSnapshot());
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
    expect(binderImportTree.validate({ nodes: [] }, makeSnapshot()).ok).toBe(false);
  });

  it('refuses an empty tree without codex, a tree over the cap, and a media folder as the destination', () => {
    expect(binderImportTree.validate({ nodes: [] }, makeSnapshot()).ok).toBe(false);
    const many = Array.from({ length: IMPORT_TREE_NODES_MAX + 1 }, (_, i) => ({ type: 'folder', title: `F${i}` }));
    const over = binderImportTree.validate({ nodes: many }, makeSnapshot());
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error.code).toBe('limit-exceeded');
    const board = makeSnapshot({ extraNodes: [{ id: 'n_BOARD00000', parentId: CHAPTER_ONE, type: 'folder', kind: 'storyboard', title: 'Board' }] });
    expect(binderImportTree.validate({ parentId: 'n_BOARD00000', nodes: [{ type: 'folder', title: 'C' }] }, board).ok).toBe(false);
  });

  it('refuses a key a node does not carry', () => {
    const failures = failuresOf(binderImportTree.validate({ nodes: [{ type: 'folder', title: 'C', origin: 'import' }] }, makeSnapshot()));
    expect(failures[0]?.target).toBe('nodes[0].origin');
  });

  it('takes a document kind (a screenplay, an AV script, a comic script) and hands it back; a node without one stays prose', () => {
    const nodes = [
      { type: 'folder', title: 'C' },
      { type: 'document', title: 'Scene', parent: 0, body: 'INT. ROOM - DAY', kind: 'screenplay' },
      { type: 'document', title: 'Prose', parent: 0, body: 'A line.' },
    ];
    const result = binderImportTree.validate({ nodes }, makeSnapshot());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.nodes[1]?.kind).toBe('screenplay');
    expect(result.value.nodes[2]?.kind).toBeUndefined();
    expect(result.value.nodes[0]?.kind).toBeUndefined();
  });

  it('refuses a document kind on a folder and a kind a document does not take', () => {
    const failures = failuresOf(
      binderImportTree.validate(
        {
          nodes: [
            { type: 'folder', title: 'C', kind: 'screenplay' },
            { type: 'folder', title: 'D' },
            { type: 'document', title: 'S', parent: 1, body: 'x', kind: 'prose' },
          ],
        },
        makeSnapshot(),
      ),
    );
    expect(failures.map((failure) => failure.target)).toEqual(['nodes[0].kind', 'nodes[2].kind']);
  });

  it('takes a folder kind (a show, a storyboard) as binder.create does, so a captions import can make a show (#287)', () => {
    const nodes = [
      { type: 'folder', title: 'The Show', kind: 'show' },
      { type: 'document', title: 'Episode 12', parent: 0, body: '# Episode 12', kind: 'av-script' },
      { type: 'folder', title: 'Plain' },
    ];
    const result = binderImportTree.validate({ nodes }, makeSnapshot());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.nodes[0]?.kind).toBe('show');
    expect(result.value.nodes[1]?.kind).toBe('av-script');
    expect(result.value.nodes[2]?.kind).toBeUndefined();
  });

  it('refuses a folder kind a folder does not take, and names the ones it does', () => {
    const failures = failuresOf(binderImportTree.validate({ nodes: [{ type: 'folder', title: 'C', kind: 'av-script' }] }, makeSnapshot()));
    expect(failures.map((failure) => failure.target)).toEqual(['nodes[0].kind']);
    expect(failures[0]?.message).toContain('"show", "storyboard"');
  });
});
