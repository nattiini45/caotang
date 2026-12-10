/**
 * [edit-anchors.md] §4 — the apply path, driven through the real bus and the real store.
 *
 * The bus primitive, the write-ahead snapshot and the one-turn undo group live outside this package,
 * and a fixture re-implementing them would prove the fixture. So `@caotang/bus` and `@caotang/store`
 * are devDependencies only (`src/` imports neither). The body change is asserted on the store's real
 * splice, the capture through its `snapshots` sink with the pre-mutation body, the group on
 * `undo.targetFor` over two dispatches, and the ask-back on all four surfaces.
 */
import { describe, expect, it } from 'vitest';
import {
  createActivityLog,
  createIdempotencyCache,
  createUndoStore,
  createViewState,
  execute,
  type Command,
  type EditorReplaceRangeParams,
} from '@caotang/bus';
import {
  addDocument,
  addFolder,
  createEmptyManifest,
  createProjectCommandRegistry,
  createProjectState,
  getBody,
  type BodySnapshot,
  type ProjectState,
} from '@caotang/store';

import {
  ASK_BACK_OPTIONS,
  applyAnchoredEdit,
  resolveAnchor,
  type AnchoredEditCommand,
  type AnchoredEditDispatch,
  type TextAnchor,
} from '../src/index.js';

const OPENED = new Date('2026-10-06T05:00:00.000Z');
const TICK = 1_789_000_000_000;
const clock = { now: () => TICK };

const CHAPTER = 'n_CHAPTERONE0';
const SCENE = 'n_LANDING00000';

const BEFORE = 'The harbour master kept the log by hand, and the wind kept the rest. ';
const SENTENCE = 'The ferry was late, as always.';
const AFTER = ' She counted the boats twice, because the first count was always the hopeful one.';
const BODY = `${BEFORE}${SENTENCE}${AFTER}`;
const INSERTED = 'A gull settled on the rail and watched them do nothing at all. ';

interface Harness {
  readonly state: ProjectState;
  readonly dispatch: AnchoredEditDispatch;
  readonly undo: ReturnType<typeof createUndoStore>;
  readonly snapshots: BodySnapshot[];
  readonly activity: string[];
  /** The document's revision as the store currently holds it (§9's number). */
  revision(): number;
  body(): string;
}

function harness(initialBody: string): Harness {
  const state = createProjectState(createEmptyManifest('The Lighthouse Keeper', OPENED));
  addFolder(state, { parentId: 'manuscript', title: 'Chapter 1', now: OPENED, id: CHAPTER });
  addDocument(state, {
    parentId: CHAPTER,
    title: 'The Landing',
    body: initialBody,
    now: OPENED,
    id: SCENE,
  });

  const snapshots: BodySnapshot[] = [];
  const registry = createProjectCommandRegistry({
    clock,
    snapshots: (snapshot) => {
      snapshots.push(snapshot);
    },
  });
  const activity: string[] = [];
  const undo = createUndoStore({ dispatch: (command) => execute(command, bus, registry) });
  const log = createActivityLog();
  const bus = {
    state,
    view: createViewState(),
    read: () => state,
    // `editor.replaceRange` is agent-risk `never` and inheritable: edit-anchors §4 dispatches it inside a
    // compound tool's apply, so without this grant every test fails with `permission-denied`.
    permission: { inheritedGrant: 'never' as const },
    undo,
    log,
    idempotency: createIdempotencyCache(),
    notify: () => {},
  };
  // The activity log's entries: the fourth surface of §3's zero partial effects.
  const originalAppend = log.append.bind(log);
  log.append = (entry) => {
    activity.push(`${entry.command}:${entry.undoGroupId ?? 'none'}`);
    return originalAppend(entry);
  };

  return {
    state,
    undo,
    snapshots,
    activity,
    dispatch: (command) => execute(command, bus, registry),
    revision: () => state.documents.get(SCENE)?.revision ?? -1,
    body: () => getBody(state, SCENE),
  };
}

/** §2's capture, with the revision taken from the store the way §6's says. */
const capture = (body: string, revision: number): TextAnchor => {
  const from = body.indexOf(SENTENCE);
  return {
    from,
    to: from + SENTENCE.length,
    exact: SENTENCE,
    prefix: body.slice(Math.max(0, from - 32), from),
    suffix: body.slice(from + SENTENCE.length, from + SENTENCE.length + 32),
    capturedRevision: revision,
  };
};

const request = (over: Partial<Parameters<typeof applyAnchoredEdit>[0]> = {}) => ({
  anchor: capture(BODY, 1),
  docId: SCENE,
  body: BODY,
  applyRevision: 1,
  text: 'The ferry came in on the second bell.',
  turnId: 'turn_one',
  id: 'cmd_0000000001',
  createdAt: TICK,
  ...over,
});

/** §3's zero partial effects: body, snapshots, undo groups and activity all untouched. */
const expectNothingWritten = (test: Harness): void => {
  expect(test.body()).toBe(BODY);
  expect(test.snapshots).toHaveLength(0);
  expect(test.undo.groups()).toHaveLength(0);
  expect(test.activity).toEqual([]);
};

describe('edit-anchors §4 — the apply path, over the real bus and store', () => {
  it('the command it builds is a bus `Command` for `editor.replaceRange`, checked by the compiler', () => {
    // Pinned against the bus's own types: widening to `Command<EditorReplaceRangeParams>` must compile.
    const widen = (command: AnchoredEditCommand): Command<EditorReplaceRangeParams> => command;
    const built: AnchoredEditCommand = {
      id: 'cmd_0000000001',
      name: 'editor.replaceRange',
      params: { docId: SCENE, range: { from: 1, to: 2 }, text: 'x', expectedRevision: 3 },
      issuedBy: 'agent',
      turnId: 'turn_one',
      createdAt: TICK,
    };
    const asBus: Command<EditorReplaceRangeParams> = widen(built);
    expect(asBus.name).toBe('editor.replaceRange');
    expect(asBus.issuedBy).toBe('agent');
    // The resolved range, never the anchor's own offsets.
    expect(Object.keys(asBus.params).sort()).toEqual(['docId', 'expectedRevision', 'range', 'text']);
  });

  it('applies at the resolved range, snapshots the prior body first, and joins one turn group', async () => {
    const test = harness(BODY);
    const anchor = capture(BODY, test.revision());
    // The user edited above the target while the card was open.
    const drifted = `${INSERTED}${BODY}`;
    test.state.documents.get(SCENE)!.body = drifted;
    const applyRevision = test.revision();

    const outcome = await applyAnchoredEdit(
      request({ anchor, body: drifted, applyRevision }),
      test.dispatch,
    );

    expect(outcome.status).toBe('applied');
    if (outcome.status !== 'applied') return;
    expect(outcome.method).toBe('near-offset');
    expect(outcome.range.from).toBe(drifted.indexOf(SENTENCE));
    expect(outcome.revisionDrift).toBe(0);
    expect(outcome.command.turnId).toBe('turn_one');

    // The visible change, over the store's own splice.
    const expected = drifted.replace(SENTENCE, 'The ferry came in on the second bell.');
    expect(test.body()).toBe(expected);
    expect(test.body()).toContain(INSERTED);
    expect(test.body()).not.toContain(SENTENCE);

    // **The write-ahead capture**, before the mutation, with the revision it had.
    expect(test.snapshots).toHaveLength(1);
    expect(test.snapshots[0]!.body).toBe(drifted);
    expect(test.snapshots[0]!.revision).toBe(applyRevision);
    expect(test.snapshots[0]!.command).toBe('editor.replaceRange');

    // **One agent turn, one undo group**, and §5's own framing for it.
    const groups = test.undo.groups();
    expect(groups).toHaveLength(1);
    expect(groups[0]!.kind).toBe('agent-turn');
    expect(groups[0]!.label).toBe('restore to before this turn');
    expect(groups[0]!.entries).toHaveLength(1);
    expect(test.activity).toEqual([`editor.replaceRange:${groups[0]!.id}`]);
  });

  it('two anchored edits in one turn share a group; a second turn does not', async () => {
    const test = harness(BODY);
    const firstRevision = test.revision();

    const first = await applyAnchoredEdit(
      request({
        anchor: capture(BODY, firstRevision),
        applyRevision: firstRevision,
        turnId: 'turn_one',
        id: 'cmd_0000000001',
      }),
      test.dispatch,
    );
    expect(first.status).toBe('applied');

    // Captured against the current body, so this one resolves on step 1 and the test is about grouping.
    const current = test.body();
    const secondAnchor: TextAnchor = {
      from: current.indexOf('log by hand'),
      to: current.indexOf('log by hand') + 'log by hand'.length,
      exact: 'log by hand',
      prefix: '',
      suffix: '',
      capturedRevision: test.revision(),
    };
    const second = await applyAnchoredEdit(
      request({
        anchor: secondAnchor,
        body: current,
        applyRevision: test.revision(),
        turnId: 'turn_one',
        id: 'cmd_0000000002',
        text: 'ledger by hand',
      }),
      test.dispatch,
    );
    expect(second.status).toBe('applied');
    expect(test.undo.groups()).toHaveLength(1);
    expect(test.undo.groups()[0]!.entries).toHaveLength(2);
    expect(test.body()).toContain('ledger by hand');

    const third = await applyAnchoredEdit(
      request({
        turnId: 'turn_two',
        id: 'cmd_0000000003',
        applyRevision: test.revision(),
        text: 'the wind kept the rest',
      }),
      test.dispatch,
    );
    expect(third.status).toBe('applied');
    expect(test.undo.groups()).toHaveLength(2);
    expect(test.undo.groups().map((group) => group.kind)).toEqual(['agent-turn', 'agent-turn']);
  });

  it('an unresolvable anchor dispatches nothing at all — the ask-back, not a guess', async () => {
    const test = harness(BODY);
    // The anchored text is gone from the document entirely.
    const gone = 'Nothing here resembles the sentence the plan was written against.';
    const anchor = capture(BODY, test.revision());

    const outcome = await applyAnchoredEdit(
      request({ anchor, body: gone, applyRevision: test.revision() }),
      test.dispatch,
    );

    expect(outcome.status).toBe('ask-back');
    if (outcome.status !== 'ask-back') return;
    expect(outcome.reason).toMatch(/no longer appears anywhere/);
    // §3's three options, which agent-harness §3 tool 8's error column names.
    expect(ASK_BACK_OPTIONS).toHaveLength(3);
    expect(ASK_BACK_OPTIONS[0]).toMatch(/re-select/);

    // The drifted text existed only in the resolution input: nothing is written anywhere.
    expectNothingWritten(test);
  });

  it('a stale apply revision is refused by the shipped guard, and the refusal is returned', async () => {
    const test = harness(BODY);
    const anchor = capture(BODY, test.revision());

    // The anchor resolves but the revision does not match (§6): the refusal reaches the caller.
    const outcome = await applyAnchoredEdit(
      request({ anchor, applyRevision: test.revision() + 41 }),
      test.dispatch,
    );

    expect(outcome.status).toBe('refused');
    if (outcome.status !== 'refused') return;
    expect(outcome.error.code).toBe('revision-conflict');
    expect(outcome.error.details).toEqual({
      expectedRevision: test.revision() + 41,
      actualRevision: test.revision(),
    });
    expect(outcome.command.name).toBe('editor.replaceRange');
    // And nothing was written on the way to the refusal.
    expectNothingWritten(test);
  });

  it('the path awaits the fuzzy library itself, so §3 step 3 is available without a caller', async () => {
    // The only production caller preloads, so a case needing step 3 applies with no locator bound here.
    const test = harness(BODY);
    const drifted = BODY.replace(SENTENCE, 'The ferry ran late, as always.');
    const anchor = capture(BODY, test.revision());

    const outcome = await applyAnchoredEdit(
      request({ anchor, body: drifted, applyRevision: test.revision() }),
      test.dispatch,
    );

    expect(outcome.status).toBe('applied');
    if (outcome.status !== 'applied') return;
    expect(outcome.method).toBe('context-fuzzy');
    // The same document through the bare ladder, for contrast.
    const bare = resolveAnchor(anchor, drifted, test.revision());
    expect(bare.status).toBe('ok');
  });
});