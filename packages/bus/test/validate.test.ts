/**
 * The §9 validators.
 *
 * Every refusal asserted here is a refusal some spec *names*: §9's Notes column,
 * project-format §2's field limits, agent-harness §3's tool contracts, codex.md
 * §2/§7. The limit boundaries are tested on **both** sides (2000 accepted /
 * 2001 refused), because a limit tested only from the refusing side passes
 * whether the comparison is `>` or `>=` — it does not prove where the edge is.
 *
 * §2's load-bearing invariant is that `validate` is **pure and total**, and
 * purity is asserted at the bottom of this file against a real snapshot.
 */
import { describe, expect, it } from 'vitest';

import {
  COMMAND_REGISTRY,
  DEFAULT_RECIPE_NAME,
  EXPORT_FORMATS,
  KEYWORDS_MAX,
  KEYWORD_CHARS_MAX,
  SYNOPSIS_MAX,
  type CommandError,
  type CommandName,
  type Result,
  type ValidationSnapshot,
} from '../src/index.js';
import { okValue, refusalOf } from '../src/testing.js';
import {
  BODY,
  CHAPTER_ONE,
  CHAPTER_TWO,
  CODEX_ENTRY,
  MANUSCRIPT,
  REVISION,
  RESEARCH,
  ROOT,
  THE_LANDING,
  UNKNOWN_ID,
  makeSnapshot,
  nodeWithKeywords,
} from './fixtures.js';

const snapshot = makeSnapshot();

function validate(name: CommandName, params: unknown, against: ValidationSnapshot = snapshot): Result<unknown, CommandError> {
  return COMMAND_REGISTRY[name].descriptor.validate(params, against);
}

const accepts = (name: CommandName, params: unknown, against?: ValidationSnapshot): boolean => validate(name, params, against).ok;

/** What a refusal must say: `message` and `hint` are substrings, `hintIs` the whole hint. */
interface Expected {
  readonly code?: CommandError['code'];
  readonly message?: string | readonly string[];
  readonly hint?: string;
  readonly hintIs?: string;
  readonly target?: string;
}

function refuses(name: CommandName, params: unknown, expected: Expected = {}, against: ValidationSnapshot = snapshot): CommandError {
  const e = refusalOf(validate(name, params, against));
  if (expected.code !== undefined) expect(e.code).toBe(expected.code);
  for (const part of [expected.message ?? []].flat()) expect(e.message).toContain(part);
  if (expected.hint !== undefined) expect(e.correctiveHint).toContain(expected.hint);
  if (expected.hintIs !== undefined) expect(e.correctiveHint).toBe(expected.hintIs);
  if (expected.target !== undefined) expect(e.target).toBe(expected.target);
  return e;
}

/** The position a validated `binder.move` carries — the helper's type is the refusal half. */
const indexOf = (params: unknown): number => (okValue(validate('binder.move', params)) as { readonly index: number }).index;

const repeat = (char: string, n: number): string => char.repeat(n);

const BOARD = 'n_BOARD00001';
const SHOT = 'n_SHOT0000001';
// A storyboard under chapter one with one shot in it: the two ends of every placement the storyboard rows check.
const withBoard = makeSnapshot({
  extraNodes: [
    { id: BOARD, parentId: CHAPTER_ONE, type: 'folder', kind: 'storyboard', title: 'Board' },
    { id: SHOT, parentId: BOARD, type: 'shot', title: 'Shot 1' },
  ],
});

describe('binder.create', () => {
  it.each<[string, unknown, ValidationSnapshot?]>([
    ['a document under a folder', { parentId: CHAPTER_ONE, type: 'document', title: 'The Storm' }],
    ['a screenplay document', { parentId: CHAPTER_ONE, type: 'document', title: 'Scene', kind: 'screenplay' }],
    ['a storyboard folder', { parentId: CHAPTER_ONE, type: 'folder', title: 'Board', kind: 'storyboard' }],
    ['a shot inside a storyboard folder', { parentId: BOARD, type: 'shot', title: 'Shot 1' }, withBoard],
  ])('accepts %s', (_, params, against) => {
    expect(accepts('binder.create', params, against)).toBe(true);
  });

  it.each<[string, unknown, Expected]>([
    [
      'a type outside the five node types the binder creates',
      { parentId: CHAPTER_ONE, type: 'script', title: 'X' },
      { code: 'invalid-params', message: 'type must be "folder", "document", "shot", "dialogue" or "comic-page"', target: 'type' },
    ],
    // gap root-parent-invisible-nodes: the root passed `isContainer`, so a document under it was created and then
    // vanished from the binder's rows. The refusal names the two places a node can go.
    [
      'the project root as the parent, because the binder would never show the node',
      { parentId: ROOT, type: 'document', title: 'Lost' },
      { code: 'invalid-params', message: 'project root', hint: '"manuscript" or "research"', target: 'parentId' },
    ],
    [
      'a kind that does not go with its type',
      { parentId: CHAPTER_ONE, type: 'folder', title: 'Board', kind: 'screenplay' },
      { code: 'invalid-params', message: 'does not go with type "folder"', target: 'kind' },
    ],
    [
      'a shot outside a storyboard folder',
      { parentId: CHAPTER_ONE, type: 'shot', title: 'Shot 1' },
      { code: 'invalid-params', message: 'must sit in a storyboard folder', target: 'parentId' },
    ],
    [
      'a kind on a shot, because a shot is already its own kind',
      { parentId: CHAPTER_ONE, type: 'shot', title: 'S', kind: 'storyboard' },
      { message: 'kind "storyboard" does not go with type "shot"', hint: 'a shot takes no kind', target: 'kind' },
    ],
    [
      "an unknown parent with §7's own corrective hint",
      { parentId: UNKNOWN_ID, type: 'folder', title: 'X' },
      { code: 'not-found', hintIs: 'use binder.read_tree to list valid ids', target: UNKNOWN_ID },
    ],
    [
      'a document as the parent — only the root and folders hold children',
      { parentId: THE_LANDING, type: 'folder', title: 'X' },
      { code: 'invalid-params', message: 'cannot hold children' },
    ],
    ['a blank title', { parentId: CHAPTER_ONE, type: 'folder', title: '   ' }, { message: 'must not be blank' }],
    ['a non-object params', 'nope', { message: 'params must be an object' }],
  ])('refuses %s', (_, params, expected) => {
    refuses('binder.create', params, expected);
  });

  it('gives a dialogue container its branching kind when none is named, and returns the normalized params', () => {
    expect(validate('binder.create', { parentId: CHAPTER_ONE, type: 'dialogue', title: 'Duel' })).toMatchObject({
      ok: true,
      value: { parentId: CHAPTER_ONE, type: 'dialogue', title: 'Duel', kind: 'branching' },
    });
  });
});

describe('binder.move — §9: "Cycle check + manuscript-root invariant in validate"', () => {
  it('accepts a move between siblings', () => {
    expect(accepts('binder.move', { nodeId: CHAPTER_TWO, newParentId: CHAPTER_ONE, index: 0 })).toBe(true);
  });

  it('refuses a move into the node itself, as a cycle', () => {
    refuses(
      'binder.move',
      { nodeId: CHAPTER_ONE, newParentId: CHAPTER_ONE, index: 0 },
      { code: 'cycle', message: 'which is itself or a descendant of it' },
    );
  });

  it('refuses a move into a descendant of the node, as a cycle', () => {
    const nested = makeSnapshot({ extraNodes: [{ id: 'n_SUBFOLDER001', parentId: CHAPTER_ONE, type: 'folder', title: 'Sub' }] });
    refuses('binder.move', { nodeId: CHAPTER_ONE, newParentId: 'n_SUBFOLDER001', index: 0 }, { code: 'cycle' }, nested);
  });

  it.each([ROOT, MANUSCRIPT, RESEARCH])('refuses to move the fixed root %s — the manuscript-root invariant', (id) => {
    refuses('binder.move', { nodeId: id, newParentId: CHAPTER_ONE, index: 0 }, {
      code: 'invalid-params',
      message: ['fixed root and cannot be moved', 'manuscript stays root'],
      hint: 'reserved',
    });
  });

  it.each<[string, unknown, Expected]>([
    [
      'the project root as the new parent, for the same reason binder.create does',
      { nodeId: CHAPTER_ONE, newParentId: ROOT, index: 0 },
      { code: 'invalid-params', message: 'project root', target: 'newParentId' },
    ],
    ['a document as the new parent', { nodeId: CHAPTER_ONE, newParentId: THE_LANDING, index: 0 }, { message: 'cannot hold children' }],
    ['a negative index', { nodeId: CHAPTER_ONE, newParentId: MANUSCRIPT, index: -1 }, { message: 'must be ≥ 0' }],
  ])('refuses %s', (_, params, expected) => {
    refuses('binder.move', params, expected);
  });

  // The index counts the siblings of the new parent *without* the moved node, the
  // count the store's `siblingOrderAt` takes. A position past the last sibling is
  // not refused — the store appends there — so the bus resolves the position
  // against the same count and hands the apply the position the node lands at.
  it.each<[string, string, number, number]>([
    // Chapter one holds one child, so the positions among its children are 0 and 1.
    ['resolves an index past the last sibling to the position the node lands at', CHAPTER_TWO, 9, 1],
    ['keeps an index that names a position', CHAPTER_TWO, 0, 0],
    ['accepts the append the binder sends', CHAPTER_TWO, 1, 1],
    // The Landing is the only child of chapter one, so the only position among
    // its siblings is 0: the count is the siblings without the moved node.
    ['counts the moved node out of the siblings it is placed among', THE_LANDING, 4, 0],
  ])('%s', (_, nodeId, index, landsAt) => {
    expect(indexOf({ nodeId, newParentId: CHAPTER_ONE, index })).toBe(landsAt);
  });
});

describe('the placement rule for shots and storyboards (storyboard.md §2.1)', () => {
  const ONLY_SHOTS = 'a storyboard holds only shots';

  it.each<[string, CommandName, unknown, Expected]>([
    [
      'a shot moved into a plain folder, because a shot lives in a storyboard only',
      'binder.move',
      { nodeId: SHOT, newParentId: CHAPTER_ONE, index: 0 },
      { code: 'invalid-params', message: 'must sit in a storyboard folder', target: 'newParentId' },
    ],
    [
      'a scene moved into a storyboard, because a storyboard holds only shots',
      'binder.move',
      { nodeId: THE_LANDING, newParentId: BOARD, index: 0 },
      { code: 'invalid-params', message: ONLY_SHOTS, target: 'newParentId' },
    ],
    [
      'a folder moved into a storyboard, as the same rule for any node that is not a shot',
      'binder.move',
      { nodeId: CHAPTER_TWO, newParentId: BOARD, index: 0 },
      { message: ONLY_SHOTS },
    ],
    [
      'a scene made inside a storyboard',
      'binder.create',
      { parentId: BOARD, type: 'document', title: 'X', kind: 'screenplay' },
      { message: ONLY_SHOTS },
    ],
    ['a folder made inside a storyboard', 'binder.create', { parentId: BOARD, type: 'folder', title: 'X' }, { message: ONLY_SHOTS }],
    ['a dialogue made inside a storyboard', 'binder.create', { parentId: BOARD, type: 'dialogue', title: 'X' }, { message: ONLY_SHOTS }],
  ])('refuses %s', (_, name, params, expected) => {
    refuses(name, params, expected, withBoard);
  });

  it('accepts a shot moved within its board, which is the reorder the card buttons send, and a shot made there', () => {
    expect(accepts('binder.move', { nodeId: SHOT, newParentId: BOARD, index: 0 }, withBoard)).toBe(true);
    expect(accepts('binder.create', { parentId: BOARD, type: 'shot', title: 'X' }, withBoard)).toBe(true);
  });
});

describe('binder.rename', () => {
  it('accepts a rename and refuses a blank title or an unknown node', () => {
    expect(accepts('binder.rename', { nodeId: THE_LANDING, title: 'The Landing (revised)' })).toBe(true);
    refuses('binder.rename', { nodeId: THE_LANDING, title: '' }, { message: 'must not be blank' });
    refuses('binder.rename', { nodeId: UNKNOWN_ID, title: 'X' }, { code: 'not-found' });
  });

  // gap fixed-section-roots-renamable-on-bus: ui-modules §2.3 forbids it, and the binder shows the two names.
  it.each([MANUSCRIPT, RESEARCH])('refuses to rename the section root %s', (id) => {
    refuses(
      'binder.rename',
      { nodeId: id, title: 'Book' },
      { code: 'invalid-params', message: 'section root and cannot be renamed', target: 'nodeId' },
    );
  });

  // ui-modules §2.3 names the manuscript and research roots, and the root is the project, not a section. Refusing
  // its rename would be a rule the spec does not state, so this pins that the new refusal does not widen to it.
  it.each([CHAPTER_ONE, ROOT])('renames %s, which is not a section root', (nodeId) => {
    expect(accepts('binder.rename', { nodeId, title: 'Part One' })).toBe(true);
  });
});

describe('binder.setMeta — §9: "Vocabulary-validated"', () => {
  const setMeta = (patch: unknown) => ({ nodeId: THE_LANDING, patch });
  const full = makeSnapshot({ tree: [nodeWithKeywords(Array.from({ length: 32 }, (_, i) => `k${i}`))] });

  it.each<[string, Record<string, unknown>]>([
    ['a status from the vocabulary', { status: 'revised' }],
    ['a label from the vocabulary', { label: 'act-2' }],
    ['a scene style on a document', { style: 'section' }],
    ['the normal scene style', { style: 'normal' }],
    ['null to clear the scene style', { style: null }],
    // agent-harness §3 makes meta.set "idempotent by design", and params.ts keeps
    // `keywords_add: []` a legitimate "nothing to do" payload: a patch whose
    // fields all match what the node holds is accepted, and the store's apply
    // stamps nothing and reports "left ... unchanged" for it.
    ['the removal of an absent keyword', { keywords_remove: ['not-there'] }],
    ['the addition of a present keyword, which does not duplicate', { keywords_add: ['SEA'] }],
    ['an empty keyword addition', { keywords_add: [] }],
    ['the status the node already holds', { status: 'draft' }],
  ])('accepts %s', (_, patch) => {
    expect(accepts('binder.setMeta', setMeta(patch))).toBe(true);
  });

  it.each<[string, unknown, Expected]>([
    ['an unknown scene style, with the valid styles', { style: 'verse' }, { code: 'invalid-params', hint: 'normal, section' }],
    // agent-harness §3 row 5: "Invalid status/label → lists vocabulary".
    ['an unknown status, listing the valid ids', { status: 'polished' }, { code: 'invalid-params', hint: 'draft, revised, final' }],
    ['an unknown label, listing the valid ones', { label: 'act-9' }, { message: 'is not a label', hint: 'act-1, act-2' }],
    ['a patch that is not an object', 'draft', { message: 'params.patch must be an object' }],
    ['a patch field that is not one', { keyword_add: ['x'] }, { message: 'params.patch.keyword_add is not a patch field', hint: 'keywords_add' }],
    // project-format §2: "Max 32 per node, each ≤ 64 chars".
    ['a keyword over 64 chars', { keywords_add: [repeat('a', 65)] }, { code: 'limit-exceeded' }],
    [
      'a non-string, non-null status — null widened the value, not the type',
      { status: 42 },
      { code: 'invalid-params', message: 'must be a string' },
    ],
  ])('refuses %s', (_, patch, expected) => {
    refuses('binder.setMeta', setMeta(patch), expected);
  });

  it('refuses a node that would exceed 32 keywords', () => {
    refuses('binder.setMeta', setMeta({ keywords_add: ['one-more'] }), { code: 'limit-exceeded', message: 'would hold 33 keywords' }, full);
  });

  it('refuses a scene style on a folder, which is not exported as a scene', () => {
    refuses('binder.setMeta', { nodeId: CHAPTER_ONE, patch: { style: 'section' } }, { message: 'only a document has a scene style' });
  });

  it('refuses an empty patch — it names no field, and the two sibling patch commands refuse one too', () => {
    // `dialogue.setMeta` and `project.setMetadata` both refuse a patch that
    // carries no field. The refusal is the shape's: a patch with a field that
    // matches what the node holds is the documented idempotent path below, and
    // the store stamps nothing for a dispatch that writes no value.
    const e = refuses('binder.setMeta', setMeta({}), { code: 'invalid-params', message: 'names no field', hint: 'status', target: 'patch' });
    expect(e.details?.changesNothing).toBe(true);
  });

  // The case-insensitive dedupe is what makes the 32-keyword
  // cap mean *"32 distinct tags"* rather than *"32 strings"*, and the cap is the only
  // place the rule is observable: at two keywords the count is the same either way.
  // This was unpinned — `resultingKeywords` made case-sensitive leaves **all 500
  // tests green**, and the pair above cannot see it, because it asserts `.ok` on a
  // node nowhere near the limit. Its subject is the *rule*, not the limit: both
  // sides are asserted here so the edge is tested from acceptance and refusal,
  // which is what a comparison-only rule needs.
  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    // Accepted: 'K0' is the keyword `k0`, so the node still holds 32. A rule that
    // compared the strings exactly would count 33 and refuse a legitimate command;
    // a genuinely new tag really is the 33rd.
    ['counts a case-variant of a present keyword as present, at the 32 limit', { keywords_add: ['K0'] }, { keywords_add: ['new'] }],
    // The other half of the same rule, and it needed its own test: making
    // `resultingKeywords`' *removal* case-sensitive also leaves all 500 green,
    // because the add side was doing the work in the first test. Both halves are
    // one rule in the code and two in the suite, which is how one of them goes
    // unpinned while the other looks covered. 'K0' is `k0`, so removing it and
    // adding a new tag is a swap at 32 — accepted; removing a tag that is not there
    // frees nothing, so the addition really is the 33rd.
    [
      'frees the slot when a removal names a case-variant of a present keyword',
      { keywords_remove: ['K0'], keywords_add: ['new'] },
      { keywords_remove: ['absent'], keywords_add: ['new'] },
    ],
  ])('%s', (_, accepted, refused) => {
    const ok = validate('binder.setMeta', setMeta(accepted), full);
    expect(ok.ok, ok.ok ? '' : ok.error.message).toBe(true);
    refuses('binder.setMeta', setMeta(refused), { code: 'limit-exceeded', message: 'would hold 33 keywords' }, full);
  });

  // Project-format §2 types the node fields as "vocabulary id **or null**",
  // and §5 asks this command for the *exact* inverse — so `null` has to be a
  // value the patch can carry, or the first status a node is ever given has an
  // inverse the command family cannot express.
  it('accepts null as a clear, and normalizes it through as null rather than dropping it', () => {
    const cleared = okValue(COMMAND_REGISTRY['binder.setMeta'].descriptor.validate(setMeta({ status: null }), snapshot));
    // A validator that accepted the clear and returned `{ patch: {} }` would pass
    // an acceptance-only test and make the clear unreachable at apply time.
    expect(cleared.patch.status).toBeNull();
    expect(Object.keys(cleared.patch)).toEqual(['status']);
    expect(accepts('binder.setMeta', setMeta({ label: null }))).toBe(true);
  });

  it('keeps absence distinct from a clear: an untouched field is absent, not null', () => {
    const labelOnly = okValue(COMMAND_REGISTRY['binder.setMeta'].descriptor.validate(setMeta({ label: 'act-2' }), snapshot));
    // If absence normalized to null, every inverse patch would clear the fields it
    // never touched, and one undo would wipe a sibling's status.
    expect(Object.keys(labelOnly.patch)).toEqual(['label']);
    expect('status' in labelOnly.patch).toBe(false);
  });
});

describe('binder.setSynopsis, notes.set, notes.append — the format and tool limits', () => {
  it.each<[CommandName, string, number, Expected]>([
    ['binder.setSynopsis', 'synopsis', 2000, { code: 'limit-exceeded', message: 'is 2001 characters, limit 2000' }],
    ['notes.set', 'notes', 50_000, { code: 'limit-exceeded' }],
    // agent-harness §3 row 6: "note overflow → suggests notes.replace (confirm-class)".
    ['notes.append', 'text', 2000, { code: 'limit-exceeded', hintIs: 'use notes.replace (write-confirm) for content over 2k characters' }],
  ])('%s holds its %s edge at exactly %d characters', (name, key, max, expected) => {
    expect(accepts(name, { nodeId: THE_LANDING, [key]: repeat('x', max) })).toBe(true);
    refuses(name, { nodeId: THE_LANDING, [key]: repeat('x', max + 1) }, expected);
  });

  it('accepts the divider flag and refuses a non-boolean one', () => {
    expect(accepts('notes.append', { nodeId: THE_LANDING, text: 'x', divider: false })).toBe(true);
    refuses('notes.append', { nodeId: THE_LANDING, text: 'x', divider: 'yes' }, { message: 'must be a boolean' });
  });
});

describe('doc.write and the editor primitives', () => {
  const unloaded = makeSnapshot({ bodies: {} });

  it('accepts a full-body write to a document and refuses a folder', () => {
    expect(accepts('doc.write', { docId: THE_LANDING, body: 'new text' })).toBe(true);
    refuses(
      'doc.write',
      { docId: CHAPTER_ONE, body: 'new text' },
      { code: 'invalid-params', message: 'is a folder, not a document', hint: 'binder.create' },
    );
  });

  it('accepts a body write to a dialogue container, because its Ink body is written the same way', () => {
    // The Ink editor saves through session.autosave, which is doc.write.
    const withDialogue = makeSnapshot({
      extraNodes: [{ id: 'n_DIALOGUE01', parentId: CHAPTER_ONE, type: 'dialogue', kind: 'branching', title: 'Duel' }],
      bodies: { n_DIALOGUE01: '=== start ===\nHello.\n-> END\n' },
    });
    expect(accepts('doc.write', { docId: 'n_DIALOGUE01', body: '=== start ===\nHi.\n-> END\n' }, withDialogue)).toBe(true);
  });

  it('does NOT compare expectedRevision here — §6 landed in the pipeline, and this pins that boundary', () => {
    // The comparison is in `pipeline.ts`, between the §4 gate and `apply` — so
    // this assertion is a *standing* claim about where the rule does NOT live. A `validate` that started comparing would
    // give §6 two implementations of "which commands guard a revision", and this
    // is the test that would say so.
    expect(accepts('doc.write', { docId: THE_LANDING, body: 'x', expectedRevision: 999 })).toBe(true);
    refuses('doc.write', { docId: THE_LANDING, body: 'x', expectedRevision: 1.5 }, { message: 'must be an integer' });
  });

  it('bounds an insert offset by the loaded body, on both edges', () => {
    expect(accepts('editor.insert', { docId: THE_LANDING, offset: 0, text: 'A' })).toBe(true);
    expect(accepts('editor.insert', { docId: THE_LANDING, offset: BODY.length, text: 'A' })).toBe(true);
    refuses(
      'editor.insert',
      { docId: THE_LANDING, offset: BODY.length + 1, text: 'A' },
      { code: 'invalid-params', message: `must be ≤ ${BODY.length}` },
    );
  });

  // A document file that is not UTF-8 opens with no body record while its node
  // stays in the tree: the write would reach the apply and fail there as an
  // internal defect instead of as the refusal the loader had already promised.
  // The id already resolved in requireDocumentNode, so "list valid ids" would
  // send the caller in circles: the hint names the file, the surface that fixes it.
  it.each<[CommandName, unknown]>([
    ['editor.insert', { docId: THE_LANDING, offset: 0, text: 'A' }],
    ['doc.write', { docId: THE_LANDING, body: 'new text' }],
  ])('%s refuses a document with no loaded body, rather than guessing', (name, params) => {
    const e = refuses(name, params, { code: 'not-found', message: 'no body loaded', hint: 'file' }, unloaded);
    expect(e.correctiveHint).not.toContain('binder.read_tree to list');
  });

  // The loaded-body refusal is a state refusal; a body of the wrong type is a
  // defect in the params the caller must fix. The param check runs first, so a
  // write that is both malformed and to an unloaded document is not reduced to
  // the state half alone.
  it('reports the param defect of a malformed write even when the document has no loaded body', () => {
    refuses('doc.write', { docId: THE_LANDING, body: 42 }, { code: 'invalid-params', target: 'body' }, unloaded);
  });

  it('requires a forward range inside the body', () => {
    const replace = (range: unknown) => ({ docId: THE_LANDING, range, text: 'x' });
    expect(accepts('editor.replaceRange', replace({ from: 0, to: 5 }))).toBe(true);
    refuses('editor.replaceRange', replace({ from: 6, to: 2 }), { message: 'is past params.range.to' });
    refuses('editor.replaceRange', replace({ from: 0, to: BODY.length + 1 }), { code: 'invalid-params' });
    refuses('editor.replaceRange', replace(5), { message: 'params.range must be an object' });
  });
});

describe('codex.upsert — codex.md §7, validated as a whole before execution', () => {
  const create = (fields: Record<string, unknown> = {}) => [
    { action: 'create', name: 'Kestrel', type: 'character', description: 'The lighthouse keeper.', ...fields },
  ];
  const upsertOk = (entries: unknown, against?: ValidationSnapshot) => accepts('codex.upsert', { entries }, against);
  /** The first per-op failure of a refused batch. */
  const failureOf = (entries: unknown, against?: ValidationSnapshot) =>
    refusalOf(validate('codex.upsert', { entries }, against)).details?.failures?.[0];

  it('accepts a well-formed create', () => {
    expect(upsertOk(create())).toBe(true);
  });

  it('refuses a batch over 20 ops', () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ action: 'create', name: `Entry ${i}` }));
    refuses('codex.upsert', { entries: many }, { code: 'limit-exceeded', message: '21 ops, limit 20' });
  });

  it('refuses an update whose id does not resolve, naming codex.read', () => {
    // codex.md §7: "unknown id → 'use codex.read with query'".
    const e = refuses('codex.upsert', { entries: [{ action: 'update', id: 'c_NOPE' }] }, { code: 'invalid-params' });
    expect(e.details?.failures?.[0]).toMatchObject({
      code: 'not-found',
      correctiveHint: 'use codex.read with a query to find the entry',
      target: 'entries[0]',
    });
  });

  it('lists EVERY failing op, not just the first — §2: "list failures per-op"', () => {
    const entries = [
      { action: 'create', name: 'Fine', type: 'character' },
      { action: 'create', name: 'Bad', type: 'not-a-type' },
      { action: 'update', id: 'c_MISSING' },
      { action: 'create', name: 'Also fine', type: 'object' },
    ];
    const e = refuses('codex.upsert', { entries }, { message: '2 of the submitted ops failed', hint: 'nothing was written' });
    const failures = e.details?.failures ?? [];
    expect(failures).toHaveLength(2);
    expect(failures.map((f) => f.target)).toEqual(['entries[1]', 'entries[2]']);
  });

  it('refuses a case-insensitive name collision, inside the batch and against the project', () => {
    expect(failureOf([{ action: 'create', name: 'Kestrel' }, { action: 'create', name: 'kestrel' }])?.message).toContain('collides');
    // The fixture's project codex already holds "Elena".
    expect(failureOf(create({ name: 'eLeNa' }))?.message).toContain('collides with the existing entry "Elena"');
  });

  it('holds the codex field limits on both edges', () => {
    expect(upsertOk(create({ name: repeat('n', 120) }))).toBe(true);
    expect(failureOf(create({ name: repeat('n', 121) }))?.code).toBe('limit-exceeded');
    expect(upsertOk(create({ description: repeat('d', 2000) }))).toBe(true);
    expect(failureOf(create({ description: repeat('d', 2001) }))?.message).toContain('limit 2000');
    // The alias **lower** edge is carried by the blank rule. The 1–64 ceiling
    // still holds on the upper edge, and the empty string is still refused — but
    // it is now refused as the blank it is, by `requireStringArray`, with a
    // message naming the index. Both edges stay tested, because a limit tested
    // only from the refusing side passes whether the comparison is `>` or `>=`.
    expect(failureOf(create({ aliases: [repeat('a', 65)] }))?.message).toContain('must be 1–64');
    expect(upsertOk(create({ aliases: [repeat('a', 64)] }))).toBe(true);
    const blankAlias = failureOf(create({ aliases: [''] }));
    expect(blankAlias?.code).toBe('invalid-params');
    expect(blankAlias?.message).toContain('must not be blank');
  });

  it('refuses a node id in attachTo that does not resolve', () => {
    const failure = failureOf(create({ attachTo: [UNKNOWN_ID] }));
    expect(failure?.code).toBe('not-found');
    expect(failure?.correctiveHint).toBe('use binder.read_tree to list valid ids');
  });

  it('requires action, and an id on every update', () => {
    expect(failureOf([{ name: 'No action' }])?.message).toContain('action must be "create" or "update"');
    expect(failureOf([{ action: 'update' }])?.message).toContain('an update needs the id');
  });

  // A create must carry a name.
  // codex.md §2 says a name is "Required, non-empty after trim", and a create
  // with no name would write `name: ''`, which the next load would refuse. The apply
  // is still total, so a refusal here is the only thing standing between a
  // nameless op and a nameless entry.
  it('refuses a create with no name, and a blank one, and says which op', () => {
    const missing = refuses('codex.upsert', { entries: [{ action: 'create', type: 'character' }] }, { code: 'invalid-params' });
    expect(missing.details?.failures?.[0]?.target).toBe('entries[0]');
    expect(missing.details?.failures?.[0]?.message).toContain('name is required on create');
    expect(failureOf([{ action: 'create', name: '   ' }])?.message).toContain('name must not be blank');
  });

  it('leaves a name alone on an update that omits it', () => {
    expect(upsertOk([{ action: 'update', id: CODEX_ENTRY, description: 'Renamed nothing.' }])).toBe(true);
  });

  // A create that names an id is refused whether or not the id is taken. The
  // store mints every new id, so an id the caller sends on a create was being
  // accepted and then dropped — the silent drop the closed params surface refuses for every other
  // field. Refusing it is the one answer that does not lie about what was written.
  it('refuses a create that carries an id, naming the entry when the id is taken', () => {
    const taken = failureOf([{ action: 'create', id: CODEX_ENTRY, name: 'Fresh' }]);
    expect(taken?.message).toContain('already taken by "Elena"');
    expect(taken?.correctiveHint).toContain('action "update"');
    expect(failureOf([{ action: 'create', id: 'c_FRESH00000', name: 'Fresh' }])?.message).toContain('a create mints its own id');
  });

  // A citation is a real document's verbatim slice (codex.md §2,
  // `EntrySource`). The op carries them, the command checks each, and an update's
  // citations are counted against the entry's own so the cap is on the entry.
  // The quote is the fixture body's own text, at offsets that name it.
  it('holds each provenance citation to the EntrySource contract, and caps the entry at five', () => {
    const good = { docId: THE_LANDING, quote: BODY, from: 0, to: BODY.length, extractedAt: '2026-10-01T00:00:00.000Z' };
    const cite = (source: Record<string, unknown>) => create({ sources: [{ ...good, ...source }] });
    expect(upsertOk(create({ sources: [good] }))).toBe(true);
    expect(failureOf(cite({ docId: UNKNOWN_ID }))?.message).toContain('is not a document in this project');
    expect(failureOf(cite({ quote: repeat('q', 301) }))?.message).toContain('limit 300');
    // The limit is inclusive: a body holding exactly 300 characters, quoted in full, is accepted.
    const atLimit = makeSnapshot({ bodies: { [THE_LANDING]: repeat('q', 300) } });
    expect(upsertOk(cite({ quote: repeat('q', 300), from: 0, to: 300 }), atLimit)).toBe(true);
    expect(failureOf(cite({ from: 9, to: 3 }))?.message).toContain('to must be a whole offset ≥ from');

    // codex.md §2 defines the quote as a verbatim slice of the body at the offsets it
    // gives. Text the document does not hold there is refused, and the refusal names
    // the mismatch and the way out. "returns" sits at [6, 13) of the fixture body.
    const fabricated = failureOf(cite({ quote: 'A ship sank at dawn.', from: 0, to: 20 }));
    expect(fabricated?.message).toContain('is not the text at [0, 20)');
    expect(fabricated?.message).toContain('re-extract');
    expect(failureOf(cite({ quote: 'returns', from: 0, to: 7 }))?.message).toContain('is not the text at [0, 7)');
    expect(upsertOk(cite({ quote: 'returns', from: 6, to: 13 }))).toBe(true);

    const six = Array.from({ length: 6 }, () => good);
    expect(failureOf(create({ sources: six }))?.message).toContain('limit 5');
    // The fixture entry holds none; five new ones on an update are the most it takes.
    expect(upsertOk([{ action: 'update', id: CODEX_ENTRY, sources: six.slice(0, 5) }])).toBe(true);
    expect(failureOf([{ action: 'update', id: CODEX_ENTRY, sources: six }])?.message).toContain('limit 5');
  });

  // codex.md §2: exclude ≤ 20 phrases, each ≤ 64 chars. The limits were on the
  // manifest validator only, so an over-long exclude phrase was accepted by the
  // command and refused on the next load. Both edges, as the other limits are.
  it('holds the exclude limits on both edges, on the command side', () => {
    const phrases = (n: number, len: number) => Array.from({ length: n }, (_, i) => `${i}`.padEnd(len, 'x'));
    expect(upsertOk(create({ exclude: phrases(20, 5) }))).toBe(true);
    expect(failureOf(create({ exclude: phrases(21, 5) }))?.message).toContain('21 entries, limit 20');
    expect(upsertOk(create({ exclude: [repeat('e', 64)] }))).toBe(true);
    expect(failureOf(create({ exclude: [repeat('e', 65)] }))?.message).toContain('must be 1–64');
    expect(failureOf(create({ exclude: ['  '] }))?.message).toContain('must not be blank');
  });

  // validate is pure and total (command-bus §2). JSON.stringify throws on a
  // BigInt and on a cycle, and three of this descriptor's refusal messages were
  // built with it, so a model sending `type: 1n` got a raw TypeError instead of
  // the refusal the field deserves. The message names what it got, without
  // serialising it.
  const loop: Record<string, unknown> = {};
  loop['self'] = loop;
  it.each<Record<string, unknown>>([
    { action: 1n },
    { action: 'create', name: 'X', type: 1n },
    { action: 'create', name: 'X', type: loop },
    { action: 'create', name: 'X', includePolicy: 2n },
    { action: 'create', name: 'X', includePolicy: loop },
    { action: 'create', name: 'X', aliases: [loop] },
    { action: 'create', name: 'X', exclude: [3n] },
    { action: 'update', id: 5n },
  ])('is total over BigInt and circular values: a refusal, never a TypeError (%#)', (op) => {
    let result: Result<unknown, CommandError> | undefined;
    expect(() => {
      result = validate('codex.upsert', { entries: [op] });
    }).not.toThrow();
    expect(refusalOf(result as Result<unknown, CommandError>).code).toBe('invalid-params');
  });

  it('names the type it got in a bigint refusal', () => {
    expect(failureOf([{ action: 1n }])?.message).toContain('got a bigint');
  });

  /** The keys of the first op an accepted upsert returns. */
  const firstOpKeys = (entries: unknown): string[] =>
    Object.keys((okValue(validate('codex.upsert', { entries })) as { entries: Record<string, unknown>[] }).entries[0]!).sort();

  // `codex.upsert` used to return the caller's array behind an
  // `as CodexUpsertOp[]` cast, so an op that *passed* validation came back
  // carrying `origin`, `sources` and `updatedAt` — fields CodexUpsertOp does not
  // declare and no check reads. Asserted on both sides, like the limit edges
  // above: the undeclared keys must be gone AND every declared key must survive,
  // so a narrowing that dropped real data would fail here too.
  it('returns ops narrowed to CodexUpsertOp, so an unvalidated field cannot cross the boundary', () => {
    const allFields = {
      // An update, not a create: the all-fields op has to carry `id`, and a
      // create that names one is refused (see "refuses a create that carries
      // an id"). The fixture entry is the one it updates.
      action: 'update',
      id: CODEX_ENTRY,
      name: 'Wren',
      aliases: ['Wrennie'],
      type: 'character',
      description: 'The bird.',
      includePolicy: 'detected',
      caseSensitive: false,
      exclude: ['pigeon'],
      attachTo: [THE_LANDING],
      detachFrom: [],
      keywords: ['sea'],
    };
    expect(firstOpKeys([allFields])).toEqual(Object.keys(allFields).sort());

    // codex.md §2: provenance is harness-owned. Naming the field must not smuggle it
    // through a `validate` that never read it.
    //
    // **This is a refusal, not a drop.** The test used to assert that
    // the three fields came back absent — which is true of a drop and equally
    // true of a refusal, so it could not tell the two apart. The narrowing above
    // still holds for an op that validates; what changed is that an op carrying
    // these keys no longer validates at all, so the op that *could* have carried
    // a forged `origin` never reaches an apply.
    const refused = validate('codex.upsert', {
      entries: [
        {
          action: 'create',
          name: 'Wren',
          type: 'character',
          origin: 'agent',
          sources: [{ kind: 'book', ref: 'p.1' }],
          updatedAt: '2026-10-01T00:00:00.000Z',
        },
      ],
    });
    expect(refused.ok, 'an op carrying origin/updatedAt must be refused, not narrowed').toBe(false);
    const failure = refusalOf(refused).details?.failures?.[0];
    // **`sources` is no longer among the undeclared keys.** It is a
    // declared field now — the extraction's citations, which the harness supplies —
    // so its own check refuses this shape instead: `kind`/`ref` is not an
    // EntrySource, and the failure says so. `origin` stays refused as undeclared.
    expect(failure?.message).not.toContain('"sources"');
    // Every forbidden field named in one round trip, addressed per-op.
    for (const undeclared of ['origin', 'updatedAt']) expect(failure?.message, undeclared).toContain(`"${undeclared}"`);
    expect(failure?.target).toBe('entries[0].origin');

    // The narrowing is still real for an op that *does* validate — asserted
    // separately above, on the all-fields op, so this pair brackets the change:
    // declared keys pass through narrowed, undeclared keys are refused.
    expect(firstOpKeys([{ action: 'create', name: 'Wren', type: 'character' }])).toEqual(['action', 'name', 'type']);
  });
});

describe('codex.attach', () => {
  const attach = (attachTo: string[], detachFrom: string[], entryId = CODEX_ENTRY) => ({ entryId, attachTo, detachFrom });

  it('accepts a valid attach and refuses an unknown entry or node', () => {
    expect(accepts('codex.attach', attach([THE_LANDING], []))).toBe(true);
    refuses('codex.attach', attach([], [], 'c_NOPE'), { code: 'not-found', hintIs: 'use codex.read with a query to find the entry' });
    refuses('codex.attach', attach([UNKNOWN_ID], []), { message: 'attachTo[0]' });
  });

  // §5 asks for the *exact* inverse, and an id in both lists would have its
  // effect decided by an apply-side order the caller never wrote.
  it('refuses a node named in both lists, and says which node and how to fix it', () => {
    refuses('codex.attach', attach([CHAPTER_ONE, THE_LANDING], [THE_LANDING]), {
      code: 'invalid-params',
      message: `"${THE_LANDING}" is in both attachTo and detachFrom`,
      hint: 'not both',
    });
    // The disjoint half of the same command is still accepted — a refusal that
    // caught the whole shape rather than the overlap would be over-correction.
    expect(accepts('codex.attach', attach([CHAPTER_ONE], [THE_LANDING]))).toBe(true);
  });
});

describe('export.compile, export.compileSelection and project.deleteNode', () => {
  const NAMES = ['export.compile', 'export.compileSelection'] as const;
  /** Each name's params: a selection names a root. */
  const exportParams = (name: (typeof NAMES)[number], fields: Record<string, unknown>) =>
    name === 'export.compile' ? fields : { includeRootIds: ['n1'], ...fields };
  const withRecipe = (name: string) => makeSnapshot({ recipes: [{ name }] });

  // The limits the store's manifest validator quotes are exported from here, so one
  // constant is the record of each. The numbers are project-format §2's
  // and exporter.md §2's, and a change to either is a change to the spec first.
  it('exports the synopsis, keyword and format limits the spec states', () => {
    expect(SYNOPSIS_MAX).toBe(2000);
    expect(KEYWORDS_MAX).toBe(32);
    expect(KEYWORD_CHARS_MAX).toBe(64);
    expect(EXPORT_FORMATS).toEqual([
      'md',
      'txt',
      'docx',
      'epub',
      'fountain',
      'fdx',
      'ink-json',
      'dialogue-csv',
      'shot-list-csv',
      'promptpack',
      // The coherence report, as Markdown and JSON. Ten formats before it.
      'coherence-md',
      'coherence-json',
      // The dialogue table and the shot list as spreadsheets. Then the screenplay PDF: fifteen.
      'dialogue-xlsx',
      'shot-list-xlsx',
      'pdf',
      // The storyboard contact sheet (storyboard.md §6), the sixteenth.
      'contact-sheet-pdf',
      // The comic PDF (comics.md §5), the seventeenth.
      'comic-pdf',
      // The timeline's exports (timeline.md §8), the eighteenth to twenty-first.
      'timeline-csv',
      'timeline-xlsx',
      'timeline-svg',
      'timeline-pdf',
      // The comic's raster formats (comics.md §5), the twenty-second and twenty-third.
      'cbz',
      'comic-epub',
      // The AV script's VO script (av-script.md §5), the twenty-fourth and twenty-fifth.
      'vo-script-csv',
      'vo-script-xlsx',
      'show-notes',
      'transcript-md',
      'teleprompter',
      'vtt',
      'chapters-json',
      // The web publish targets (web-publishing.md §3): the HTML article and the two feeds, the last three.
      'html',
      'rss',
      'atom',
      // The AV script's podcast feed (av-script.md §5), last.
      'podcast-rss',
      // The manuscript's prose PDF (exporter.md §3), appended after it.
      'prose-pdf',
    ]);
  });

  // The format enum is the exporter's, but the bus holds a copy of the exporter's list, and every value in
  // it has a renderer, so a format none of them ships is refused at validate — before an
  // apply is asked to write a file it cannot compile. The copy is checked against the
  // exporter's list in packages/exporter/test/export-formats.test.ts, which imports this
  // one. The list is closed, and the two names share it. `rtf` is the probe for a
  // format nothing ships, and `docx-pdf` for a name that only looks like one.
  it.each(NAMES)('%s accepts every format the bus lists, and refuses any other', (name) => {
    for (const format of EXPORT_FORMATS) {
      // A prompt pack names its vendor template (the refusal without one is its own test, below).
      const template = format === 'promptpack' ? { templateId: 'a-vendor' } : {};
      expect(accepts(name, exportParams(name, { format, ...template })), format).toBe(true);
    }
    const formats = EXPORT_FORMATS.join(', ');
    for (const unshipped of ['rtf', 'docx-pdf']) {
      refuses(name, exportParams(name, { format: unshipped }), {
        code: 'invalid-params',
        target: 'format',
        message: `"${unshipped}" is not an export format in this build. The formats are ${formats}.`,
        hintIs: `pass one of ${formats}`,
      });
    }
  });

  // The shape half of the whole/part split. Every call here passes only
  // declared keys, so this asserts the payload is *built* — and it cannot see
  // the narrowing being removed, which is what the next test is for.
  it('export.compile returns exactly its declared keys, built from named fields', () => {
    expect(Object.keys(okValue(validate('export.compile', { format: 'docx' })) as object)).toEqual(['format']);
    // A recipe name is checked against the project's recipes, so the snapshot has to hold the one the call names.
    const named = okValue(validate('export.compile', { format: 'docx', recipeName: 'paperback draft' }, withRecipe('paperback draft')));
    expect(Object.keys(named as object).sort()).toEqual(['format', 'recipeName']);
  });

  // The bus cannot list the installed templates, and its snapshot holds no recipe template, so it refuses the shape it can see: no
  // template and no recipe. The harness checks an id against the list, with the recipe's template, before the card.
  it.each(NAMES)('%s refuses a prompt pack that names neither a vendor template nor a recipe, at validate', (name) => {
    refuses(name, exportParams(name, { format: 'promptpack' }), { code: 'invalid-params', target: 'templateId', message: 'vendor template' });
    expect(accepts(name, exportParams(name, { format: 'promptpack', templateId: 'a-vendor' }))).toBe(true);
    expect(accepts(name, exportParams(name, { format: 'promptpack', recipeName: 'pack' }), withRecipe('pack'))).toBe(true);
  });

  it.each(NAMES)('%s refuses a recipe name the project does not hold as not-found, and a blank one, before any apply', (name) => {
    refuses(name, exportParams(name, { format: 'docx', recipeName: 'Ghost' }), {
      code: 'not-found',
      target: 'recipeName',
      message: 'there is no saved recipe named "Ghost"',
    });
    // A blank recipe name is a refusal, not a silent trim to ''.
    refuses(name, exportParams(name, { format: 'docx', recipeName: '  ' }), { code: 'invalid-params' });
  });

  it('an export names the default recipe of a project that stores no recipes array, because the exporter offers it (exporter.md §4)', () => {
    // makeSnapshot() stores no recipes array, which is a project that predates recipes: the default is the one it holds.
    expect(snapshot.manifest.recipes).toBeUndefined();
    for (const name of NAMES) expect(accepts(name, exportParams(name, { format: 'docx', recipeName: DEFAULT_RECIPE_NAME }))).toBe(true);
  });

  // The same shape check as export.compile's (above): a part's pack with no template and no recipe is refused here, not at apply.
  it("export.compileSelection takes a recipe for the part's options", () => {
    const params = exportParams('export.compileSelection', { format: 'docx', recipeName: 'beta read' });
    const named = okValue(validate('export.compileSelection', params, withRecipe('beta read')));
    expect(Object.keys(named as object).sort()).toEqual(['format', 'includeRootIds', 'recipeName']);
  });

  // The narrowing IS the split's guarantee, and the mutation that removes it is
  // The own finding replayed one command over: `ok(p.value as
  // ExportCompileParams)` — the caller's object behind a cast, which is how
  // `codex.upsert` let `origin`/`sources`/`updatedAt` through. That mutant was
  // invisible to every other case in this file, because each of them passes no
  // key the narrowing could drop.
  //
  // Deliberately written to hold under BOTH accepted outcomes rather than to
  // pin one: the refuse-vs-drop fork for an undeclared key is the decision,
  // so a refusal satisfies this trivially and a payload with no scope field in
  // it satisfies it substantively. Reverting the narrowing to a cast fails
  // exactly here and leaves the rest of the suite green.
  it.each<Record<string, unknown>>([{ includeRootIds: ['n1', 'n2'] }, { selection: 'manuscript' }, { docFilter: 'nope' }])(
    "no scope field can come back on export.compile's payload: %o",
    (extra) => {
      const r = validate('export.compile', { format: 'docx', ...extra });
      if (r.ok) {
        for (const field of ['includeRootIds', 'selection', 'docFilter']) expect(Object.keys(r.value as object), field).not.toContain(field);
      } else {
        // The other half of "either answer is acceptable": a refusal is a
        // structured refusal, not a throw and not a success.
        expect(r.error.code).toBe('invalid-params');
      }
    },
  );

  it('export.compileSelection is a part, and an empty selection points back at the sibling', () => {
    expect(Object.keys(okValue(validate('export.compileSelection', { includeRootIds: ['n1', 'n2'], format: 'md' })) as object).sort()).toEqual([
      'format',
      'includeRootIds',
    ]);
    // Empty is the dangerous case: it would otherwise compile nothing and call it
    // success, so the hint names the command that does mean "the whole thing".
    refuses(
      'export.compileSelection',
      { includeRootIds: [], format: 'md' },
      { code: 'invalid-params', message: 'must name at least one node', hint: 'export.compile' },
    );
    refuses('export.compileSelection', { includeRootIds: 'manuscript', format: 'md' }, { code: 'invalid-params' });
    refuses('export.compileSelection', { includeRootIds: [42], format: 'md' }, { target: 'includeRootIds[0]' });
  });

  it('deletes a document', () => {
    expect(accepts('project.deleteNode', { nodeId: THE_LANDING })).toBe(true);
  });

  it.each([ROOT, MANUSCRIPT, RESEARCH])('refuses to delete the fixed root %s — project-format §2', (id) => {
    refuses('project.deleteNode', { nodeId: id }, { code: 'invalid-params', message: 'fixed root and cannot be deleted' });
  });
});

describe('the three view commands validate shape only', () => {
  it.each<[CommandName, unknown]>([
    ['view.setSelection', { nodeIds: [THE_LANDING, UNKNOWN_ID] }],
    ['view.setActiveDoc', { docId: UNKNOWN_ID }],
    ['view.setScroll', { nodeId: UNKNOWN_ID, offset: 900 }],
  ])('%s accepts a stale id — a validator that refused it would be the bug', (name, params) => {
    expect(accepts(name, params)).toBe(true);
  });

  it.each<[CommandName, unknown, Expected]>([
    ['view.setSelection', { nodeIds: THE_LANDING }, { message: 'must be an array of strings' }],
    ['view.setScroll', { nodeId: THE_LANDING, offset: -1 }, { message: 'must be ≥ 0' }],
    // This message is deliberate: a `length === 0` check would say
    // "must not be empty" while `'   '` passed. Both are "must not
    // be blank" now, and the case below is the one that says so.
    ['view.setActiveDoc', { docId: '' }, { code: 'invalid-params', message: 'must not be blank', target: 'docId', hint: 'the id of the document' }],
    ['view.setActiveDoc', { docId: '   ' }, { code: 'invalid-params', target: 'docId', hint: 'the id of the document' }],
    // A scroll that names no node writes a junk key into the scroll map and an
    // audit row that reads "scrolled to offset 0" for nothing.
    ['view.setScroll', { nodeId: '', offset: 0 }, { code: 'invalid-params', target: 'nodeId', hint: 'the id of the node' }],
    ['view.setScroll', { nodeId: '   ', offset: 0 }, { code: 'invalid-params', target: 'nodeId', hint: 'the id of the node' }],
  ])('%s refuses the malformed %o', (name, params, expected) => {
    refuses(name, params, expected);
  });
});

// The title is scoped to what this block demonstrates: the parent, id and shot
// state a plan names. `storyboard.create`'s scene anchor is only shape-checked
// here — a scene that changed or moved since the plan is refused by the apply
// (`scene-changed`/`scene-moved`, storyboard's commands.ts), not at validate.
describe('the three storyboard commands read the snapshot, so a plan whose target is gone cannot pass validate', () => {
  const NEW_BOARD = 'n_NB00000001';
  const NEW_SHOT = 'n_NS00000001';
  const scene = { id: THE_LANDING, parentId: CHAPTER_ONE, revision: REVISION };
  const board = (fields: Record<string, unknown>) => ({ id: NEW_BOARD, parentId: CHAPTER_ONE, title: 'Shots', scene, ...fields });
  const shot = (fields: Record<string, unknown>) => ({ id: NEW_SHOT, parentId: BOARD, title: 'Shot 2', stored: {}, ...fields });
  const shotMeta = (nodeId: string) => ({ nodeId, stored: { shotSize: 'CU' }, expect: null });

  it.each<[string, CommandName, unknown, Expected]>([
    // The bus names the node that is missing, not the key it was named by.
    [
      'a storyboard whose parent is gone',
      'storyboard.create',
      board({ parentId: UNKNOWN_ID }),
      { code: 'not-found', target: UNKNOWN_ID, message: 'no node with id' },
    ],
    ['a storyboard whose id is already in the tree', 'storyboard.create', board({ id: THE_LANDING }), { code: 'invalid-params', target: 'id' }],
    // The placement rules binder.create enforces, enforced here too: a board
    // under the project root is a node the binder never shows, a document
    // cannot hold children, and a storyboard folder holds only shots.
    [
      'a storyboard under the project root',
      'storyboard.create',
      board({ parentId: ROOT }),
      { code: 'invalid-params', target: 'parentId', message: 'never appear' },
    ],
    [
      'a storyboard under a document',
      'storyboard.create',
      board({ parentId: THE_LANDING }),
      { code: 'invalid-params', target: 'parentId', message: 'cannot hold children' },
    ],
    [
      'a storyboard inside a storyboard',
      'storyboard.create',
      board({ parentId: BOARD }),
      { code: 'invalid-params', target: 'parentId', message: 'holds only shots' },
    ],
    // A node id is also a filename (project-format §2), so the shape is a
    // load-time contract and the store refuses such a manifest on the next open.
    ['a minted id that is not a node id', 'storyboard.create', board({ id: 'board-1' }), { code: 'invalid-params', target: 'id' }],
    ['a shot whose parent is gone', 'shot.create', shot({ parentId: UNKNOWN_ID }), { code: 'not-found', target: UNKNOWN_ID }],
    [
      'a shot whose parent is not a storyboard folder',
      'shot.create',
      shot({ parentId: CHAPTER_ONE }),
      { code: 'invalid-params', target: 'parentId' },
    ],
    ['a shot whose id is already in the tree', 'shot.create', shot({ id: SHOT }), { code: 'invalid-params', target: 'id' }],
    ['a shot.setMeta for a shot that is gone', 'shot.setMeta', shotMeta(UNKNOWN_ID), { code: 'not-found' }],
    ['a shot.setMeta for a node that is not a shot', 'shot.setMeta', shotMeta(THE_LANDING), { code: 'invalid-params', target: 'nodeId' }],
  ])('refuses %s', (_, name, params, expected) => {
    refuses(name, params, expected, withBoard);
  });

  it('still accepts the three commands with a live parent and a fresh id', () => {
    expect(accepts('storyboard.create', board({}))).toBe(true);
    expect(accepts('shot.create', shot({}), withBoard)).toBe(true);
    expect(accepts('shot.setMeta', shotMeta(SHOT), withBoard)).toBe(true);
  });

  // The manifest is a required field of the snapshot, so a snapshot without one
  // is a broken read seam — a partial projection or an adapter defect — and not
  // "no project state". These three commands dereference `manifest.tree` the way
  // `binder.move` and `doc.write` do, so the defect surfaces loudly instead of
  // silently standing every existence check down and letting a validated command
  // fail mid-apply — the §2 hole these checks exist to close.
  it.each<[CommandName, unknown]>([
    ['storyboard.create', board({ parentId: UNKNOWN_ID })],
    ['shot.create', shot({ parentId: UNKNOWN_ID })],
    ['shot.setMeta', shotMeta(UNKNOWN_ID)],
    ['binder.move', { nodeId: THE_LANDING, newParentId: CHAPTER_ONE, index: 0 }],
  ])('%s fails closed on a malformed snapshot, exactly like the rest of the module', (name, params) => {
    expect(() => validate(name, params, {} as unknown as ValidationSnapshot)).toThrow();
  });
});

describe('§2: validate is pure', () => {
  it('leaves the snapshot byte-identical after a full pass over every command', () => {
    const live = makeSnapshot();
    const before = structuredClone(live);
    validate('binder.create', { parentId: CHAPTER_ONE, type: 'document', title: 'New' }, live);
    validate('binder.move', { nodeId: CHAPTER_TWO, newParentId: CHAPTER_ONE, index: 0 }, live);
    validate('binder.setMeta', { nodeId: THE_LANDING, patch: { status: 'final', keywords_add: ['new-tag'] } }, live);
    validate('binder.setSynopsis', { nodeId: THE_LANDING, synopsis: 'x' }, live);
    validate('notes.append', { nodeId: THE_LANDING, text: 'x' }, live);
    validate('doc.write', { docId: THE_LANDING, body: 'x' }, live);
    validate('editor.insert', { docId: THE_LANDING, offset: 2, text: 'x' }, live);
    validate('editor.replaceRange', { docId: THE_LANDING, range: { from: 0, to: 2 }, text: 'x' }, live);
    validate('codex.upsert', { entries: [{ action: 'create', name: 'Temp', type: 'lore' }] }, live);
    validate('codex.attach', { entryId: CODEX_ENTRY, attachTo: [THE_LANDING], detachFrom: [] }, live);
    expect(live).toEqual(before);
  });

  it.each(Object.keys(COMMAND_REGISTRY) as CommandName[])('%s never throws, whatever it is handed', (name) => {
    for (const params of [undefined, null, 42, 'string', [], { nodeId: {} }, { patch: { status: 7 } }]) {
      expect(() => validate(name, params), `${name} with ${JSON.stringify(params) ?? 'undefined'}`).not.toThrow();
    }
  });

  it.each<[CommandName, unknown]>([
    ['binder.create', { parentId: UNKNOWN_ID, type: 'folder', title: 'x' }],
    ['binder.move', { nodeId: CHAPTER_ONE, newParentId: CHAPTER_ONE, index: 0 }],
    ['binder.setMeta', { nodeId: THE_LANDING, patch: { status: 'nope' } }],
    ['binder.setSynopsis', { nodeId: THE_LANDING, synopsis: repeat('s', 2001) }],
    ['notes.append', { nodeId: THE_LANDING, text: repeat('t', 2001) }],
    ['doc.write', { docId: CHAPTER_ONE, body: 'x' }],
    ['editor.insert', { docId: THE_LANDING, offset: 999, text: 'x' }],
    ['codex.upsert', { entries: [{ action: 'update', id: 'c_NOPE' }] }],
    ['codex.attach', { entryId: 'c_NOPE', attachTo: [], detachFrom: [] }],
    ['project.deleteNode', { nodeId: MANUSCRIPT }],
  ])('a %s refusal is prose, never a bare code — §7', (name, params) => {
    const e = refuses(name, params);
    expect(e.message).not.toBe(e.code);
    expect(e.message.length).toBeGreaterThan(20);
    expect(e.correctiveHint).toBeTruthy();
  });

  it('reads the revision counter the runtime store keeps, per project-format §4', () => {
    expect(snapshot.documents.get(THE_LANDING)?.revision).toBe(REVISION);
  });
});

/**
 * **A blank string is refused wherever it names nothing.**
 *
 * `includeRootIds: ['']` was once **accepted**, because
 * `requireStringArray` had no blank check. The rule lives in the helper, so these cases are not one command's tests — they are the
 * helper's, and the first case in each group is the one that was accepted.
 *
 * **Every case here failed before this slice and each is asserted from the
 * refusing side and the accepting side**, because the shape of the bug was a
 * check that existed and was too narrow: `''` refused, `'   '` accepted. A test
 * written only for `''` would have been green before the fix.
 */
describe('a blank string names nothing, so it is a refusal', () => {
  // The reason `[]` is refused is that it compiles nothing and calls it
  // success. `['']` reaches the same outcome one token over.
  it.each(['', '   ', '\t', '\n'])("includeRootIds holding the one blank id %j is the empty list's own twin", (blank) => {
    const e = refuses(
      'export.compileSelection',
      { includeRootIds: [blank], format: 'md' },
      { code: 'invalid-params', target: 'includeRootIds[0]', message: 'must not be blank' },
    );
    expect(e.correctiveHint).toBeTruthy();
  });

  it('the blank is refused at its own index, so the payload never comes back shorter than it went in', () => {
    refuses('export.compileSelection', { includeRootIds: ['n1', '  '], format: 'md' }, { target: 'includeRootIds[1]' });
    // And the accepted neighbour is untouched — a refusal that caught the whole
    // list would be over-correction.
    expect(accepts('export.compileSelection', { includeRootIds: ['n1', 'n2'], format: 'md' })).toBe(true);
  });

  it.each<[CommandName, unknown]>([
    ['codex.attach', { entryId: CODEX_ENTRY, attachTo: ['  '], detachFrom: [] }],
    ['codex.attach', { entryId: CODEX_ENTRY, attachTo: [], detachFrom: [''] }],
    ['codex.upsert', { entries: [{ action: 'create', name: 'X', type: 'lore', aliases: ['   '] }] }],
    ['codex.upsert', { entries: [{ action: 'create', name: 'X', type: 'lore', keywords: [''] }] }],
    ['codex.upsert', { entries: [{ action: 'create', name: 'X', type: 'lore', exclude: [''] }] }],
    ['binder.setMeta', { nodeId: THE_LANDING, patch: { keywords_add: [''] } }],
    ['binder.setMeta', { nodeId: THE_LANDING, patch: { keywords_remove: ['   '] } }],
    ['view.setSelection', { nodeIds: [''] }],
  ])('%s refuses a blank list item %o, by the shared helper', (name, params) => {
    const e = refuses(name, params, { code: 'invalid-params', message: 'must not be blank' });
    expect(e.correctiveHint).toBeTruthy();
  });

  it('an empty list is still accepted — "nothing to do" is an instruction, and only includeRootIds forbids it', () => {
    expect(accepts('codex.attach', { entryId: CODEX_ENTRY, attachTo: [], detachFrom: [] })).toBe(true);
    expect(accepts('binder.setMeta', { nodeId: THE_LANDING, patch: { keywords_add: [] } })).toBe(true);
  });

  it.each<[CommandName, unknown]>([
    ['export.compile', { format: '   ' }],
    ['export.compileSelection', { includeRootIds: ['n1'], format: '' }],
  ])('%s refuses a blank format, where the sibling recipeName already refused one', (name, params) => {
    refuses(name, params, { code: 'invalid-params', target: 'format', message: 'must not be blank' });
  });

  // A *named* format that is not one of the four is refused, as the test above
  // states; the blank refusal is the same check's first half.
  it('a named format that is not one the exporter declared is refused by the same check, and a real one passes', () => {
    expect(accepts('export.compile', { format: 'a-format-the-exporter-has-not-declared' })).toBe(false);
    expect(accepts('export.compileSelection', { includeRootIds: ['n1'], format: 'md' })).toBe(true);
  });

  it("codex.upsert's name is refused blank, because codex.md §2 states it", () => {
    for (const blank of ['', '   ']) {
      const e = refuses('codex.upsert', { entries: [{ action: 'create', name: blank, type: 'lore' }] }, { code: 'invalid-params' });
      expect(JSON.stringify(e.details), JSON.stringify(blank)).toContain('must not be blank');
      expect(JSON.stringify(e.details), JSON.stringify(blank)).toContain('codex.md');
    }
    expect(accepts('codex.upsert', { entries: [{ action: 'create', name: 'The Salt Road', type: 'lore' }] })).toBe(true);
  });

  // The counterweight, and the reason the rule is per-field and not a blanket
  // one in `requireString`: "clear this field" is an instruction, and a blanket
  // blank rule would make it uncallable. If this case ever fails, the blank rule has
  // become a rule about strings rather than about names.
  it.each<[CommandName, unknown]>([
    ['notes.set', { nodeId: THE_LANDING, notes: '' }],
    ['binder.setSynopsis', { nodeId: THE_LANDING, synopsis: '' }],
    ['doc.write', { docId: THE_LANDING, body: '' }],
    ['notes.append', { nodeId: THE_LANDING, text: '' }],
  ])('%s takes an empty string where the spec calls it a legitimate value', (name, params) => {
    expect(accepts(name, params)).toBe(true);
  });
});
