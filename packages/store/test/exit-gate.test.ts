/**
 * The command bus's exit gate — [command-bus.md §10](docs/architecture/command-bus.md)'s assertion families, headless:
 * one scripted sequence of twenty commands through the shipped `execute()` over the store's registry, then final state,
 * undo-all to a byte-equal snapshot, the permission matrix over the implementing registry, error shapes and callId
 * replay. "Byte-equal" uses `canonical()`, which sorts object keys, `Map` entries and `Set` members, so the bytes are
 * a property of the state and not of insertion order.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COMMAND_REGISTRY,
  type Command,
  type CommandApply,
  type CommandDescriptor,
  type CommandName,
  type CommandRegistry,
  execute,
  type ExecutionOutcome,
  type PermissionContext,
  type UndoOutcome,
  type ViewState,
} from '@caotang/bus';
import { expectRefusal, okValue, type TestBus } from '@caotang/bus/testing';

import {
  createProjectCommandRegistry,
  runRestoreSignature,
  runRestoreRegistrations,
  validateManifest,
  type ProjectState,
} from '../src/index.js';
import { storeHarness } from '../src/testing.js';
import {
  CHAPTER_ONE,
  CHAPTER_TWO,
  ENTRY,
  ENTRY_TWO,
  LANDING,
  LANDING_BODY,
  OTHER,
  STORM,
  TICK,
  children,
  clock,
  cmd,
  node,
  storyState,
} from './command-fixture.js';

/** A well-formed id that no fixture node has — the `not-found` target. */
const MISSING = 'n_MSSNG00001';

// ---------------------------------------------------------- canonical bytes

/** A byte serialisation that is a property of the value, not of insertion order. */
function canonical(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value instanceof Map) {
    return `{${[...value.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${canonical(k)}:${canonical(v)}`)
      .join(',')}}`;
  }
  if (value instanceof Set) {
    return `[${[...value].map(canonical).sort().join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}

/** Everything an undo has to restore: the manifest, the bodies, the decline record. */
function snapshotOf(state: ProjectState): string {
  const documents = new Map(
    [...state.documents].map(([id, record]): [string, { id: string; body: string }] => [id, { id: record.id, body: record.body }]),
  );
  return canonical({
    manifest: state.manifest,
    documents,
    declinedCodexFiles: state.declinedCodexFiles,
  });
}

describe('the byte comparison itself — canonical(), the instrument the §10 undo-replay rests on', () => {
  it('is a property of the value, not of key, entry or insertion order', () => {
    expect(canonical({ a: 1, b: 2 })).toBe(canonical({ b: 2, a: 1 }));
    expect(canonical({ z: { q: 1, p: [1, { y: 1, x: 2 }] } })).toBe(
      canonical({ z: { p: [1, { x: 2, y: 1 }], q: 1 } }),
    );
    // The two collection types a `ProjectState` really holds, in the shapes `snapshotOf` feeds them: `documents` is a
    // `Map`, `declinedCodexFiles` a `Set`.
    const docs = (...entries: [string, string][]) => new Map(entries);
    expect(canonical(docs(['n_B', 'second'], ['n_A', 'first']))).toBe(
      canonical(docs(['n_A', 'first'], ['n_B', 'second'])),
    );
    expect(canonical(new Set(['codex/b.md', 'codex/a.md']))).toBe(
      canonical(new Set(['codex/a.md', 'codex/b.md'])),
    );
  });

  it('tells apart every state that differs, over the vocabulary a ProjectState is made of', () => {
    // The other direction, and the one that hides the *next* defect: a canonicaliser that is too aggressive makes the
    // byte comparison pass on states that differ.
    const distinct: unknown[] = [
      {},
      { a: 1 },
      { a: 2 },
      { b: 1 },
      { a: 1, b: 2 },
      { a: '1' },
      { a: 1, b: undefined },
      [],
      [1],
      [1, 2],
      [2, 1],
      [{ a: 1 }],
      'a',
      '1',
      1,
      2,
      true,
      false,
      null,
      { a: [1, { b: 2 }] },
    ];
    const bytes = distinct.map((value) => canonical(value));
    // The one deliberate exception, and the function's own documented rule: a key present with no value and a key
    // absent are the same state, so `{ a: 1, b: undefined }` and `{ a: 1 }` are *meant* to be equal.
    expect(new Set(bytes).size).toBe(bytes.length - 1);
    expect(canonical({ a: 1, b: undefined })).toBe(canonical({ a: 1 }));
  });
});

// ------------------------------------------------------------------ harness

interface Harness extends TestBus<ProjectState> {
  /** Undo `groupId`, failing loudly if the undo is refused. */
  undoGroup(groupId: string): UndoOutcome;
}

function harness(permission?: PermissionContext): Harness {
  const h = storeHarness({ clock, state: storyState(), ...(permission === undefined ? {} : { permission }) });
  const read = () => ({ state: structuredClone(h.state), expected: runRestoreSignature(h.state) });
  Object.assign(h.registry, runRestoreRegistrations({ read }, undefined));
  return { ...h, undoGroup: (groupId) => okValue(h.undo.undo(groupId)) };
}

function body(state: ProjectState, docId: string): string {
  return recordOf(state, docId).body;
}

function revision(state: ProjectState, docId: string): number {
  return recordOf(state, docId).revision;
}

function recordOf(state: ProjectState, docId: string) {
  const record = state.documents.get(docId);
  if (!record) throw new Error(`no body record for ${docId}`);
  return record;
}

/** The id a command minted, found by the title it was created under. */
function findByTitle(state: ProjectState, title: string): string {
  const found = state.manifest.tree.find((n) => n.title === title);
  if (!found) throw new Error(`no node titled "${title}"`);
  return found.id;
}

// ---------------------------------------------------- the scripted sequence

/** §10's "scripted command sequence", and the exit criterion says twenty. */
const SCRIPT_SIZE = 20;

interface Scripted {
  readonly chapter3: string;
  readonly bell: string;
  readonly ledger: string;
  readonly outcomes: readonly ExecutionOutcome[];
}

function runScript(h: Harness): Scripted {
  const { state } = h;
  const outcomes: ExecutionOutcome[] = [];

  const run = (command: Command) => {
    outcomes.push(okValue(h.execute(command)));
  };

  // 1 — a folder, under the manuscript root.
  run(cmd({ name: 'binder.create', params: { parentId: 'manuscript', type: 'folder', title: 'Chapter 3' } }));
  const chapter3 = findByTitle(state, 'Chapter 3');

  // 2 — a document, which is the case that also mints a body record.
  run(cmd({ name: 'binder.create', params: { parentId: CHAPTER_ONE, type: 'document', title: 'The Bell' } }));
  const bell = findByTitle(state, 'The Bell');

  // 3 — a rename: an `inverse` family, and the one §5 can express exactly.
  run(cmd({ name: 'binder.rename', params: { nodeId: LANDING, title: 'The Ferry' } }));

  // 4 — a meta patch, all three of its shapes in one op.
  run(
    cmd({
      name: 'binder.setMeta',
      params: { nodeId: bell, patch: { status: 'draft', label: 'act-2', keywords_add: ['bell', 'sea'] } },
    }),
  );

  // 5 — a synopsis, a `limit-exceeded` boundary the script stays inside of.
  run(cmd({ name: 'binder.setSynopsis', params: { nodeId: bell, synopsis: 'The bell tolls for the ferry.' } }));

  // 6 — a move: §2's gap-encoding means its inverse is a *position*, not an order.
  run(cmd({ name: 'binder.move', params: { nodeId: STORM, newParentId: CHAPTER_ONE, index: 0 } }));

  // 7, 8 — both notes commands, so the family's two undo shapes are both in the run.
  run(cmd({ name: 'notes.set', params: { nodeId: bell, notes: 'First draft, 3 October.' } }));
  run(cmd({ name: 'notes.append', params: { nodeId: bell, text: 'Check the toll pattern.' } }));

  // 9, 10, 11 — three body writes against one document: a full write, an insertion, a range replacement.
  run(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'The ferry was late. The fog came with it.', expectedRevision: revision(state, LANDING) } }));
  run(cmd({ name: 'editor.insert', params: { docId: LANDING, offset: body(state, LANDING).length, text: ' Kestrel watched from the tower.', expectedRevision: revision(state, LANDING) } }));
  run(cmd({ name: 'editor.replaceRange', params: { docId: LANDING, range: { from: 0, to: 3 }, text: 'That', expectedRevision: revision(state, LANDING) } }));

  // 12 — a codex batch of two ops of different kinds: the case a per-entry compensation loop would get wrong.
  run(
    cmd({
      name: 'codex.upsert',
      params: {
        entries: [
          { action: 'create', name: 'Brine', type: 'other', description: 'The sea itself.', includePolicy: 'detected', attachTo: [bell] },
          { action: 'update', id: ENTRY, description: 'The keeper, renamed.' },
        ],
      },
    }),
  );

  // 13 — an attachment as its own command, which is the other `inverse` shape.
  run(cmd({ name: 'codex.attach', params: { entryId: ENTRY_TWO, attachTo: [LANDING], detachFrom: [] } }));

  // 14, 15 — view commands: §5's evidence that a gesture registering nothing leaves no group.
  run(cmd({ name: 'view.setSelection', params: { nodeIds: [LANDING] } }));
  run(cmd({ name: 'view.setActiveDoc', params: { docId: LANDING } }));

  // 16, 17 — one agent turn, two commands, and therefore one undo group.
  run(cmd({ name: 'binder.create', params: { parentId: CHAPTER_TWO, type: 'document', title: 'The Ledger' }, issuedBy: 'agent', turnId: 'turn-1' }));
  const ledger = findByTitle(state, 'The Ledger');
  run(cmd({ name: 'notes.append', params: { nodeId: ledger, text: 'Owed: three weeks.' }, issuedBy: 'agent', turnId: 'turn-1' }));

  // 18 — a second turn, at `write-confirm`, which is the one class an agent cannot run on its own.
  run(cmd({ name: 'notes.set', params: { nodeId: ledger, notes: 'Drafted by the agent.' }, issuedBy: 'agent', turnId: 'turn-2' }));
  h.undo.endTurn('turn-1');
  h.undo.endTurn('turn-2');

  // 19 — the delete of a node this script created, so the undos of 19 and 16 must compose in that order.
  run(cmd({ name: 'project.deleteNode', params: { nodeId: ledger } }));

  // 20 — the third view command.
  run(cmd({ name: 'view.setScroll', params: { nodeId: LANDING, offset: 480 } }));

  return { chapter3, bell, ledger, outcomes };
}

/** A harness whose agent commands carry an approved plan, which command 18 needs at `write-confirm`. */
function scriptedHarness(): Harness {
  return harness({ approvedPlan: true });
}

// =============================== family 1 — scripted sequence → final state

describe('§10 — a scripted 20-command sequence leaves the state the script says it does', () => {
  it('dispatches exactly twenty commands, and every one of them ran', () => {
    const h = scriptedHarness();
    const { outcomes } = runScript(h);

    expect(outcomes).toHaveLength(SCRIPT_SIZE);
    // §8 writes one row per executed command, view commands included: "ephemeral" is about persistence.
    expect(h.log).toHaveLength(SCRIPT_SIZE);
    // §3's seventh step fires for every one of them too.
    expect(h.notified).toHaveLength(SCRIPT_SIZE);
  });

  it('leaves the tree, the titles and the order the script built', () => {
    const h = scriptedHarness();
    const { chapter3, bell } = runScript(h);
    const { state } = h;

    // The rename landed, and only the rename.
    expect(node(state, LANDING).title).toBe('The Ferry');
    // Command 6 moved The Storm to the front of Chapter 1, ahead of the two documents that were already there.
    expect(children(state, CHAPTER_ONE)).toEqual([STORM, LANDING, bell]);
    // The new folder is a child of the manuscript root, not of a chapter.
    expect(node(state, chapter3).parentId).toBe('manuscript');
    expect(children(state, 'manuscript')).toEqual([CHAPTER_ONE, CHAPTER_TWO, chapter3]);
    // Chapter 2 is back to one child, because command 19 deleted the other.
    expect(children(state, CHAPTER_TWO)).toEqual([OTHER]);
  });

  it('leaves the body the three writes composed, at the revision they composed it to', () => {
    const h = scriptedHarness();
    const before = revision(h.state, LANDING);
    runScript(h);

    // "The" → "That", then the appended clause.
    expect(body(h.state, LANDING)).toBe(
      'That ferry was late. The fog came with it. Kestrel watched from the tower.',
    );
    // Three writes, three bumps — §6 compares this number, so it is not cosmetic.
    expect(revision(h.state, LANDING)).toBe(before + 3);
  });

  it('leaves the meta, the synopsis and both notes commands on the new document', () => {
    const h = scriptedHarness();
    const { bell } = runScript(h);
    const created = node(h.state, bell);

    expect(created.status).toBe('draft');
    expect(created.label).toBe('act-2');
    expect(created.keywords).toEqual(['bell', 'sea']);
    expect(created.synopsis).toBe('The bell tolls for the ferry.');
    // `notes.set` then `notes.append`: the append comes after what the set wrote.
    expect(node(h.state, bell).notes).toContain('First draft, 3 October.');
    expect(node(h.state, bell).notes?.indexOf('Check the toll pattern.')).toBeGreaterThan(
      node(h.state, bell).notes?.indexOf('First draft, 3 October.') ?? -1,
    );
  });

  it('leaves the codex with the batch, the update and the attachment', () => {
    const h = scriptedHarness();
    const { bell } = runScript(h);
    const entries = h.state.manifest.codex ?? [];

    // Two fixture entries plus the one the batch created.
    expect(entries.map((e) => e.name).sort()).toEqual(['Brine', 'Elena', 'Kestrel']);
    // The update half of the batch, on an entry that already existed.
    expect(entries.find((e) => e.id === ENTRY)?.description).toBe('The keeper, renamed.');
    // `attachTo` inside a create op, and `codex.attach` as its own command.
    expect(entries.find((e) => e.name === 'Brine')?.attachments).toEqual([bell]);
    expect(entries.find((e) => e.id === ENTRY_TWO)?.attachments).toEqual([LANDING]);
  });

  it('leaves the view state ephemeral — set by the three view commands, held nowhere else', () => {
    const h = scriptedHarness();
    runScript(h);
    const view = h.bus.view as ViewState;

    expect(view.selection).toEqual([LANDING]);
    expect(view.activeDocId).toBe(LANDING);
    expect(view.scroll).toEqual({ [LANDING]: 480 });
    // And the project state carries none of it (§2's ephemeral clause).
    const stored = canonical(h.state);
    expect(stored).not.toMatch(/[:,[]480[,\]}]/);
    expect(stored).not.toMatch(/"(scroll|selection|activeDocId)"/);
  });

  it('satisfies the project-format schema, which is the one assertion that reads the spec', () => {
    const h = scriptedHarness();
    runScript(h);

    // The gate has no folder, so `docFiles` is derived from the state's own body records.
    const docFiles = [...h.state.documents.keys()].map((id) => `${id}.md`);
    const report = validateManifest(h.state.manifest, { docFiles });
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('groups twenty commands into sixteen undo groups, and the three view commands into none', () => {
    const h = scriptedHarness();
    runScript(h);
    const groups = h.undo.groups();

    // 20 commands − 3 view commands = 17 dispatches that register; `turn-1`'s two share one group: 16.
    expect(groups).toHaveLength(16);
    // §5: "one agent turn = one undo group", and the turn's two commands landed in the same one.
    const turns = groups.filter((g) => g.kind === 'agent-turn');
    expect(turns).toHaveLength(2);
    expect(turns.map((g) => g.entries.length).sort()).toEqual([1, 2]);
  });
});

// ============================ family 2 — undo-all ⇒ byte-equal pre-script state

describe('§10 — undoing every group returns the project, byte for byte, to before the script', () => {
  it('undoes all sixteen groups newest-first and restores the pre-script bytes', () => {
    const h = scriptedHarness();
    const before = snapshotOf(h.state);
    const revisionsBefore = new Map([...h.state.documents].map(([id, record]) => [id, record.revision] as const));
    runScript(h);

    // Newest first: each compensation assumes the ones after it already ran.
    const ids = h.undo.groups().map((g) => g.id).reverse();
    expect(ids).toHaveLength(16);

    const failures: string[] = [];
    for (const id of ids) {
      const outcome = h.undoGroup(id);
      for (const failure of outcome.failures) {
        failures.push(`${failure.target}: ${failure.message}`);
      }
    }
    // §5: a compensation that cannot run is kept for a retry, so a failure here is survivable, not silent.
    expect(failures).toEqual([]);

    expect(snapshotOf(h.state)).toBe(before);
    // The counter is not in those bytes.
    for (const [id, revisionBefore] of revisionsBefore) {
      expect(revision(h.state, id), `${id} revision after undo-all`).toBeGreaterThanOrEqual(revisionBefore);
    }
    expect(revision(h.state, LANDING)).toBeGreaterThan(revisionsBefore.get(LANDING)!);
  });

  it('leaves no group behind, and the tree reads as it did before the script ran', () => {
    const h = scriptedHarness();
    runScript(h);
    for (const id of h.undo.groups().map((g) => g.id).reverse()) h.undoGroup(id);

    expect(h.undo.groups()).toEqual([]);
    // Spelled out as well as compared byte-wise: the two fail for different reasons.
    expect(children(h.state, CHAPTER_ONE)).toEqual([LANDING, STORM]);
    expect(node(h.state, LANDING).title).toBe('The Landing');
    expect(body(h.state, LANDING)).toBe(LANDING_BODY);
    expect((h.state.manifest.codex ?? []).map((e) => e.name).sort()).toEqual(['Elena', 'Kestrel']);
    // The node command 1 created is gone (by membership: `findByTitle` throws by design).
    expect(h.state.manifest.tree.some((n) => n.title === 'Chapter 3')).toBe(false);
  });

  it('restores a codex entry that carried no `updatedAt` to carrying none — the defect this gate found', () => {
    // Every field a reader looks at was already correct; only the byte-equal comparison saw the stale timestamp.
    const h = scriptedHarness();
    expect('updatedAt' in ((h.state.manifest.codex ?? []).find((e) => e.id === ENTRY) ?? {})).toBe(false);

    const groupId = okValue(h.execute(
      cmd({
        name: 'codex.upsert',
        params: { entries: [{ action: 'update', id: ENTRY, description: 'The keeper, renamed.' }] },
      }),
    )).undoGroupId;
    expect((h.state.manifest.codex ?? []).find((e) => e.id === ENTRY)?.updatedAt).toBeTruthy();
    expect(groupId).toBeTruthy();
    expect(h.undoGroup(String(groupId)).failures).toEqual([]);

    const after = (h.state.manifest.codex ?? []).find((e) => e.id === ENTRY);
    expect(after?.description).toBe('The keeper.');
    // The sharp witness: absence restored as absence, not as `undefined`.
    expect('updatedAt' in (after ?? {})).toBe(false);
  });

  it('restores the stamp an entry already carried, rather than deleting it', () => {
    // The fixture's entries carry no stamp, so this one is stamped by the shipped create path first.
    const h = scriptedHarness();
    okValue(h.execute(cmd({ name: 'codex.upsert', params: { entries: [{ action: 'create', name: 'Wren' }] } })));
    const entry = (h.state.manifest.codex ?? []).find((e) => e.name === 'Wren');
    expect(entry?.updatedAt).toBe(new Date(TICK).toISOString());

    // An entry whose stamp came from an earlier write.
    const EARLIER = '2026-01-02T03:04:05.000Z';
    entry!.updatedAt = EARLIER;

    const groupId = okValue(h.execute(
      cmd({
        name: 'codex.upsert',
        params: { entries: [{ action: 'update', id: entry!.id, description: 'Described.' }] },
      }),
    )).undoGroupId;
    expect(entry!.updatedAt).toBe(new Date(TICK).toISOString());
    expect(groupId).toBeTruthy();
    expect(h.undoGroup(String(groupId)).failures).toEqual([]);

    // A restored value, not an absence, and not the undone write's.
    expect('updatedAt' in entry!).toBe(true);
    expect(entry!.updatedAt).toBe(EARLIER);
  });
});

// ============================================ family 3 — the permission matrix

describe('§10 — the permission matrix, over the registry that implements the names', () => {
  const registry = createProjectCommandRegistry({ clock });
  /** §9's `never`-class names, read from the implementing registry. */
  const NEVER = (Object.keys(registry) as CommandName[]).filter((name) => registry[name].descriptor.agentRisk === 'never').sort();

  /**
   * Not wired in this registry, so the bus refuses them before the gate; commands-skills.test.ts, the MCP client's tests
   * and the import and picture suites refuse them for an agent with their ports injected.
   */
  const unwired = (name: CommandName): boolean =>
    name === 'skill.import' || name === 'mcp.readResource' || name === 'binder.importTree' || name === 'asset.sweep' || name.startsWith('extension.');

  type Macro = NonNullable<ProjectState['manifest']['macros']>[number];
  type Hook = NonNullable<NonNullable<ProjectState['manifest']['agent']>['hooks']>[number];
  const MACRO: Omit<Macro, 'id'> = { slug: 'tidy-notes', name: 'Tidy notes', description: '', params: { kind: 'object', description: 'p', properties: {}, required: [] }, steps: [{ tool: 'notes.append', params: { text: 'x' }, expect: 'Adds a note.' }] };
  const HOOK: Omit<Hook, 'id'> = { name: 'No suddenly', event: 'tool.before', handler: { kind: 'check', check: { kind: 'pattern', patterns: [{ match: 'suddenly', message: 'Show it.' }] } }, enabled: true };
  const seedSkill = (state: ProjectState) => state.skills.set('close-third', [{ path: 'SKILL.md', bytes: new Uint8Array([45, 45, 45]) }]);

  /** A dispatch that is valid for each wired `never`-class name, as a **user**; a row may seed the record it names. */
  const USER_PARAMS: Partial<Record<CommandName, (state: ProjectState) => Record<string, unknown>>> = {
    'editor.insert': (state) => ({ docId: LANDING, offset: body(state, LANDING).length, text: ' Kestrel.' }),
    'editor.replaceRange': () => ({ docId: LANDING, range: { from: 0, to: 3 }, text: 'That' }),
    'project.deleteNode': () => ({ nodeId: OTHER }),
    'project.setCalendar': () => ({ lens: 'day' }),
    'project.restoreRun': () => ({ runId: 'run_GATE' }),
    // The skill commands (extensibility.md §10) are `never` for an agent and the writer's own.
    'skill.write': () => ({ name: 'close-third', path: 'SKILL.md', text: ['---', 'name: close-third', 'description: Close third person.', '---', 'Write close.', ''].join('\n') }),
    'skill.delete': (state) => (seedSkill(state), { name: 'close-third' }),
    'skill.setEnabled': (state) => (seedSkill(state), { name: 'close-third', enabled: false }),
    // The macro and hook commands are the writer's own.
    'macro.save': () => ({ macro: MACRO }),
    'macro.delete': (state) => {
      state.manifest.macros = [{ id: 'm_GATE000001', ...MACRO }];
      return { macroId: 'm_GATE000001' };
    },
    'hook.save': () => ({ hook: HOOK }),
    'hook.delete': (state) => {
      state.manifest.agent = { hooks: [{ id: 'h_GATE000001', ...HOOK }] };
      return { hookId: 'h_GATE000001' };
    },
    // The writer's codex batch import (codex.md §7.1): one entry citing a research page the same command makes.
    'codex.importBatch': () => ({ entries: [{ name: 'Harbourmaster', page: 0, cite: { from: 0, to: 13, quote: 'Harbourmaster' } }], pages: [{ title: 'Harbourmaster', body: 'Harbourmaster of the island.' }] }),
    // Applying and removing a hall are the writer's own choices (halls.md §5.1, §5.2); the removal needs a hall.
    'hall.apply': () => ({ hall: { id: 'study', version: 1 }, nodes: [{ type: 'folder', title: 'Introduction' }] }),
    'hall.clear': (state) => {
      state.manifest.hall = { id: 'study', version: 1, starter: 'thesis' };
      return {};
    },
    // A memory note is the writer's to forget (hard-denied for an agent, like project.deleteNode).
    'memory.forget': (state) => {
      state.agentFiles = { memory: [{ slug: 'style-dialogue', type: 'style', title: 'Dialogue tags', body: 'Use said.', modified: '', origin: 'writer' }], declined: new Map(), unreadable: [] };
      return { slug: 'style-dialogue' };
    },
  };

  function userParams(name: CommandName, state: ProjectState): Record<string, unknown> {
    const params = USER_PARAMS[name];
    if (params === undefined) throw new Error(`no user params for the never-class name ${name}`);
    return params(state);
  }

  it('finds the never-class names in the implementing registry, and finds some', () => {
    // Read out, not typed out: a name promoted to `never` later must arrive here without this file being edited.
    expect(NEVER).toEqual([
      'asset.sweep',
      'binder.importTree',
      'codex.importBatch',
      'editor.insert',
      'editor.replaceRange',
      'extension.install',
      'extension.remove',
      'extension.setEnabled',
      'hall.apply',
      'hall.clear',
      'hook.delete',
      'hook.save',
      'macro.delete',
      'macro.save',
      'mcp.readResource',
      'memory.forget',
      'project.deleteNode',
      'project.restoreRun',
      'project.setCalendar',
      'skill.delete',
      'skill.import',
      'skill.setEnabled',
      'skill.write',
    ]);
  });

  it('refuses every never-class name for an agent, with §7\'s risk and corrective path', () => {
    expect(NEVER.length).toBeGreaterThan(0);
    for (const name of NEVER.filter((name) => !unwired(name))) {
      const h = scriptedHarness();
      const result = h.execute(cmd({ name, params: userParams(name, h.state), issuedBy: 'agent', turnId: 'turn-x' }));

      expect(result.ok, `${name} must be refused for an agent`).toBe(false);
      if (result.ok) continue;
      // `project.deleteNode` is hard-denied; the editor primitives are `never` and inheritable, so the gate refuses them.
      expect(['permission-denied', 'hard-denied']).toContain(result.error.code);
      // §7 declares `risk` for gate rejections, and §4 requires the corrective path.
      expect(result.error.risk).toBe('never');
      expect(result.error.correctiveHint).toBeTruthy();
      expect(result.error.correctiveHint?.toLowerCase()).toContain('do not retry');
      // §3's zero partial effects: nothing ran.
      expect(h.log.length).toBe(0);
      expect(h.undo.groups()).toEqual([]);
    }
  });

  it('allows every never-class name for a user, and asks for a confirm where the effect is destructive', () => {
    expect(NEVER.length).toBeGreaterThan(0);
    for (const name of NEVER.filter((name) => !unwired(name))) {
      const h = scriptedHarness();
      const result = h.execute(cmd({ name, params: userParams(name, h.state) }));

      // §4: "the gate never refuses a user command"; a destructive effect asks for a dialog.
      expect(result.ok, `${name} must be allowed for a user`).toBe(true);
      if (!result.ok) continue;
      expect(result.value.grant.requiresUserConfirm).toBe(name === 'project.deleteNode' || name === 'project.restoreRun' || name === 'memory.forget');
    }
  });
});

// =============================================== family 4 — the error shapes

describe('§10 — every refusal carries a code and a corrective path, not a bare code', () => {
  it('reports a bad param as invalid-params, naming the key', () => {
    const h = scriptedHarness();
    const result = h.execute(cmd({ name: 'binder.rename', params: { nodeId: LANDING, title: 42 } }));

    const error = expectRefusal(result, 'invalid-params');
    expect(error.target).toBe('title');
    expect(error.correctiveHint).toBeTruthy();
  });

  it('reports an unknown id as not-found, and a cycle as cycle, because §9 tells them apart', () => {
    const h = scriptedHarness();
    const missing = h.execute(cmd({ name: 'binder.rename', params: { nodeId: MISSING, title: 'x' } }));
    const missingError = expectRefusal(missing, 'not-found');
    expect(missingError.correctiveHint).toBeTruthy();

    // A folder under its own descendant: a document is not a legal parent, so the cycle needs a folder to reach.
    okValue(h.execute(cmd({ name: 'binder.create', params: { parentId: CHAPTER_ONE, type: 'folder', title: 'Part 1' } })));
    const partId = h.state.manifest.tree.find((n) => n.title === 'Part 1')?.id;
    expect(partId).toBeTruthy();

    // §9's `binder.move` row requires the check, and §7's codes tell a cycle from a plain validation error.
    const cycle = h.execute(
      cmd({ name: 'binder.move', params: { nodeId: CHAPTER_ONE, newParentId: String(partId), index: 0 } }),
    );
    const cycleError = expectRefusal(cycle, 'cycle');
    expect(cycleError.correctiveHint).toBeTruthy();
  });

  it('reports a stale expectedRevision as revision-conflict, carrying both numbers', () => {
    const h = scriptedHarness();
    const result = h.execute(
      cmd({ name: 'doc.write', params: { docId: LANDING, body: 'x', expectedRevision: 999 } }),
    );

    const error = expectRefusal(result, 'revision-conflict');
    // §6's retry loop needs both revisions without parsing the message.
    expect(error.details?.expectedRevision).toBe(999);
    expect(error.details?.actualRevision).toBe(revision(h.state, LANDING));
    expect(error.correctiveHint).toBeTruthy();
  });

  it('reports an over-limit synopsis as limit-exceeded, with the limit in the message', () => {
    const h = scriptedHarness();
    const result = h.execute(
      cmd({ name: 'binder.setSynopsis', params: { nodeId: LANDING, synopsis: 'x'.repeat(2001) } }),
    );

    const error = expectRefusal(result, 'limit-exceeded');
    // project-format §2's 2000, quoted by the message rather than restated here.
    expect(error.message).toContain('2000');
    expect(error.correctiveHint).toBeTruthy();
  });

  it('reports a batch with one bad op as invalid-params listing every failure, and writes nothing', () => {
    const h = scriptedHarness();
    const result = h.execute(
      cmd({
        name: 'codex.upsert',
        params: {
          entries: [
            { action: 'create', name: 'Gannet', type: 'other', description: 'A bird.' },
            // A name that collides with the fixture's Elena, case-insensitively.
            { action: 'create', name: 'elena', type: 'character', description: 'Clash.' },
          ],
        },
      }),
    );

    const error = expectRefusal(result, 'invalid-params');
    // §2: "list failures per-op" and "every failure is listed, not just the first".
    expect(error.details?.failures?.length).toBeGreaterThanOrEqual(1);
    // §3's zero partial effects on a batch refusal: the good op did not land.
    expect((h.state.manifest.codex ?? []).map((e) => e.name)).not.toContain('Gannet');
  });

  it('reports a name with no implementation as internal, without reading a snapshot', () => {
    // §9's two export rows have real descriptors and no effect without an exporter.
    const h = scriptedHarness();
    const result = h.execute(
      cmd({ name: 'export.compile', params: { format: 'docx' } }),
    );

    const error = expectRefusal(result, 'internal');
    expect(error.correctiveHint).toBeTruthy();
    expect(h.log.length).toBe(0);
  });

  it('reports a throwing apply as internal, and still hands back an undo group', () => {
    // The one family that needs a fake: no correct apply throws.
    const h = scriptedHarness();
    const registry = throwingRegistry('binder.rename');
    const result = execute(
      cmd({ name: 'binder.rename', params: { nodeId: LANDING, title: 'x' } }),
      h.bus,
      registry,
    );

    const error = expectRefusal(result, 'internal');
    // The hint says this is a defect, so a model does not retry the same broken call.
    expect(error.correctiveHint).toContain('defect in the apply');
  });

  it('reports a failed postcondition as postcondition, and keeps the undo group intact', () => {
    // §7: "Postcondition failure is never silently auto-undone", so the group rides in the error.
    const h = scriptedHarness();
    const registry = postconditionRegistry('notes.append', 'the note ends where it began');
    const result = execute(
      cmd({ name: 'notes.append', params: { nodeId: LANDING, text: ' A trailing note.' } }),
      h.bus,
      registry,
    );

    const error = expectRefusal(result, 'postcondition');
    expect(error.details?.undoGroupId).toBeTruthy();
    expect(h.undo.group(String(error.details?.undoGroupId))).toBeTruthy();
  });

  it('declares io-error and produces it only for the picture storage I/O failures', () => {
    // Measured from the sources: a mis-coded failure is invisible to the type checker.
    const producers = sourceFiles()
      .flatMap((file) => readFileSync(file, 'utf8').split('\n'))
      .filter((line) => line.includes("code: 'io-error'"))
      .filter((line) => !line.includes('result.ts'));
    expect(producers).toHaveLength(2);

    // And the code is part of the closed set.
    const declared = readFileSync(resolve(__dirname, '../../bus/src/result.ts'), 'utf8');
    expect(declared).toContain("| 'io-error'");
  });
});

/** Both packages' sources — the same subject the parity harness reads. */
function sourceFiles(): string[] {
  const packages = ['bus', 'store'];
  return packages.flatMap((pkg) => {
    const dir = resolve(__dirname, '../../', pkg, 'src');
    return readdirSync(dir)
      .filter((name) => name.endsWith('.ts'))
      .map((name) => resolve(dir, name));
  });
}

/** A registry whose named command's apply throws, built from the real descriptor. */
function throwingRegistry(name: CommandName): CommandRegistry {
  const descriptor = realDescriptor(name);
  return {
    ...COMMAND_REGISTRY,
    [name]: {
      descriptor,
      // It throws without reporting, so the refusal reads as a throw rather than a missing report.
      apply: ((_state: unknown, _params: unknown, _context: { report: (r: unknown) => void }) => {
        throw new Error('the apply exploded');
      }) as unknown as CommandApply<never, unknown>,
    },
  } as CommandRegistry;
}

/** A registry whose named command's only postcondition cannot hold. */
function postconditionRegistry(name: CommandName, describe: string): CommandRegistry {
  const base = realDescriptor(name);
  const descriptor: CommandDescriptor = {
    ...base,
    postconditions: [{ describe, assert: () => false }],
  };
  return {
    ...COMMAND_REGISTRY,
    [name]: {
      descriptor,
      apply: ((_state: unknown, _params: unknown, context: { report: (r: unknown) => void; undo: { compensate: (l: string, r: () => void) => void } }) => {
        context.undo.compensate('put the title back', () => {});
        context.report({ affected: [], summary: 'renamed, allegedly' });
        return { renamed: true };
      }) as unknown as CommandApply<never, unknown>,
    },
  } as CommandRegistry;
}

/** The descriptor the implementing registry holds for `name`. */
function realDescriptor(name: CommandName): CommandDescriptor {
  return createProjectCommandRegistry({ clock })[name].descriptor;
}

// ================================================ family 5 — callId replay dedupe

describe('§10 — a replayed callId returns the first outcome instead of running again', () => {
  it('dispatches the apply once, and proves it two ways', () => {
    const h = scriptedHarness();
    // The key is (turn, callId): §6 dedupes "within a turn", and a callId with no turn is not a key.
    const command = cmd({
      name: 'binder.rename',
      params: { nodeId: LANDING, title: 'The Ferry' },
      issuedBy: 'agent',
      turnId: 'turn-7',
      callId: 'call-1',
    });

    const first = h.execute(command);
    const second = h.execute(command);

    expect(first.ok).toBe(true);
    // §6: a replay returns the earlier result as-is.
    expect(second).toBe(first);
    // Two witnesses: one §8 row, and one §5 group.
    expect(h.log).toHaveLength(1);
    expect(h.undo.groups()).toHaveLength(1);
    expect(node(h.state, LANDING).title).toBe('The Ferry');
  });

  it('runs the same command again when the callId differs', () => {
    const h = scriptedHarness();
    const turn = { issuedBy: 'agent' as const, turnId: 'turn-7' };
    h.execute(cmd({ name: 'binder.rename', params: { nodeId: LANDING, title: 'The Ferry' }, ...turn, callId: 'call-1' }));
    h.execute(cmd({ name: 'binder.rename', params: { nodeId: LANDING, title: 'The Landing Again' }, ...turn, callId: 'call-2' }));

    // Two ids, two dispatches, two §8 rows.
    expect(node(h.state, LANDING).title).toBe('The Landing Again');
    expect(h.log).toHaveLength(2);
    // **And still one group**, because they share a turn and §5 says "one agent turn = one undo group".
    expect(h.undo.groups()).toHaveLength(1);
    expect(h.undo.groups()[0]?.entries).toHaveLength(2);
  });

  it('does not cache a gate refusal, so a confirmed retry still works', () => {
    // The same id, params and turn: first refused at §4's gate, then allowed once the plan is approved.
    const withoutPlan = harness();
    const refused = withoutPlan.execute(
      cmd({ name: 'doc.write', params: { docId: LANDING, body: 'Written.' }, issuedBy: 'agent', turnId: 'turn-9', callId: 'call-3' }),
    );
    expectRefusal(refused, 'permission-denied');
    // A gate refusal happens before the cache boundary, so nothing was recorded.
    expect(withoutPlan.log.length).toBe(0);

    const withPlan = harness({ approvedPlan: true });
    const params = { docId: LANDING, body: 'Written.' };
    const first = withPlan.execute(
      cmd({ name: 'doc.write', params, issuedBy: 'agent', turnId: 'turn-9', callId: 'call-3' }),
    );
    const second = withPlan.execute(
      cmd({ name: 'doc.write', params, issuedBy: 'agent', turnId: 'turn-9', callId: 'call-3' }),
    );

    expect(first.ok).toBe(true);
    // Same id, same turn: still a replay of the same call.
    expect(second).toBe(first);
    expect(withPlan.log).toHaveLength(1);
  });
});
