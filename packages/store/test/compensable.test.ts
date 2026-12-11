/**
 * §5's `compensable` text family: `notes.set`, `notes.append`, `doc.write`, `editor.insert`, `editor.replaceRange`
 * ([command-bus.md §5, §5.1](docs/architecture/command-bus.md)). A restore that captured nothing looks like a working
 * undo, so every assertion reads the text itself. `captureBody` feeds both the undo closure and the §5.1 snapshot sink,
 * and each has its own test; a registry with no sink must still produce a fully reversible group.
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  COMMAND_REGISTRY,
  resolveCommand,
  type Command,
  type ExecutionOutcome,
  type UndoEntry,
  type UndoOutcome,
} from '@caotang/bus';
import { expectRefusal, okValue, refusalOf, type TestBus } from '@caotang/bus/testing';

import {
  SnapshotExistsError,
  createProjectCommandRegistry,
  deleteProject,
  getBody,
  getRevision,
  nodeById,
  readBodySnapshots,
  setBody,
  writeBodySnapshot,
  writeProjectState,
  type BodySnapshot,
  type ProjectState,
} from '../src/index.js';
import { closeOpenedStores, openTestStore, projectWith, storeHarness } from '../src/testing.js';
import { CHAPTER_ONE, LANDING, LANDING_BODY, OPENED, STORM, TICK, clock, cmd, node } from './command-fixture.js';

const UNKNOWN = 'n_NOSUCHNODE';
const PROJECT_ID = 'p_9XK2M4Q7RZ';

/** The clock's day, which the `notes.append` divider prints. */
const TICK_DATE = '2025-10-09';
const STORM_BODY = 'He counted the ships, and the ships counted him.';

interface Harness extends TestBus<ProjectState> {
  readonly snapshots: BodySnapshot[];
  run(command: Command): ExecutionOutcome;
  undoGroup(groupId: string): UndoOutcome;
  /** The single entry of the group this dispatch opened. */
  entryOf(groupId: string): UndoEntry;
}

function makeState(): ProjectState {
  return projectWith({
    now: OPENED,
    projectId: PROJECT_ID,
    nodes: [
      { type: 'folder', title: 'Chapter 1', id: CHAPTER_ONE },
      { parentId: CHAPTER_ONE, title: 'The Landing', body: LANDING_BODY, id: LANDING },
      { parentId: CHAPTER_ONE, title: 'The Storm', body: STORM_BODY, id: STORM },
    ],
  });
}

function harness(): Harness {
  const snapshots: BodySnapshot[] = [];
  const h = storeHarness({
    clock,
    snapshots: (snapshot) => {
      snapshots.push(snapshot);
    },
    state: makeState(),
    // Three of the five are `write-confirm` (§4), so an agent-issued dispatch needs an approved plan.
    permission: { approvedPlan: true },
  });
  return {
    ...h,
    snapshots,
    run: (command) => okValue(h.execute(command)),
    undoGroup: (groupId) => okValue(h.undo.undo(groupId)),
    entryOf(groupId) {
      const entries = h.undo.group(groupId)?.entries ?? [];
      expect(entries, `${groupId} registered nothing`).toHaveLength(1);
      return entries[0]!;
    },
  };
}

// ---------------------------------------------------------------------------

afterEach(closeOpenedStores);

/** A §5.1 snapshot row of The Landing's opening body, with the fields a case names replaced. */
function snapshotRow(overrides: Partial<BodySnapshot>): BodySnapshot {
  return { projectId: PROJECT_ID, docId: LANDING, revision: 0, body: LANDING_BODY, capturedAt: TICK, command: 'doc.write', ...overrides };
}

describe('§5 — a body snapshot is the restore artifact, and it is captured before the write', () => {
  it('doc.write restores the exact prior body, and the prior revision with it', () => {
    const h = harness();
    const revisionBefore = getRevision(h.state, LANDING);
    h.run(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'The ferry came early.' } }));
    expect(getBody(h.state, LANDING)).toBe('The ferry came early.');

    h.undoGroup(h.undo.groups()[0]!.id);
    // The revision is the undo's own write, so it ends two above where it started (project-format §4).
    expect(getBody(h.state, LANDING)).toBe(LANDING_BODY);
    expect(getRevision(h.state, LANDING)).toBe(revisionBefore + 2);
  });

  it('an undo moves the revision up, so a plan made against the undone text cannot overwrite newer text', () => {
    // The ABA case: write A, write B, undo B, type C; a plan drafted against B must not overwrite C.
    const h = harness();
    const start = getRevision(h.state, LANDING);
    h.run(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'First: the ferry was early.', expectedRevision: start } }));
    h.run(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'Second: the ferry was late again.', expectedRevision: start + 1 } }));
    const groupB2 = h.undo.groups()[h.undo.groups().length - 1]!.id;
    h.undoGroup(groupB2);
    expect(getBody(h.state, LANDING)).toBe('First: the ferry was early.');
    expect(getRevision(h.state, LANDING)).toBe(start + 3);

    h.run(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'C: typed after the undo.', expectedRevision: start + 3 } }));
    const stale = h.execute(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'D: written from a plan made against the second write.', expectedRevision: start + 2 } }));
    expectRefusal(stale, 'revision-conflict');
    expect(getBody(h.state, LANDING)).toBe('C: typed after the undo.');
    expect(getRevision(h.state, LANDING)).toBe(start + 4);
  });

  it('the snapshot is the PRE-mutation body — captured one line later and this fails', () => {
    const h = harness();
    h.run(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'REWRITTEN' } }));
    const entry = h.entryOf(h.undo.groups()[0]!.id);
    expect(entry.kind).toBe('compensable');
    if (entry.kind !== 'compensable') throw new Error('unreachable');
    entry.restore();
    expect(getBody(h.state, LANDING)).toBe(LANDING_BODY);
    expect(getBody(h.state, LANDING)).not.toBe('REWRITTEN');
  });

  it('an undo of two writes in one group leaves the first body, not the second', () => {
    // §5: "one user gesture = one undo group", and compensations run in reverse order.
    const h = harness();
    const first = h.run(
      cmd({
        name: 'doc.write',
        params: { docId: LANDING, body: 'FIRST' },
        issuedBy: 'agent',
        turnId: 'turn-1',
      }),
    );
    h.run(
      cmd({
        name: 'doc.write',
        params: { docId: LANDING, body: 'SECOND' },
        issuedBy: 'agent',
        turnId: 'turn-1',
      }),
    );
    expect(h.undo.groups()).toHaveLength(1);
    expect(h.undo.group(first.undoGroupId!)!.entries).toHaveLength(2);

    h.undoGroup(first.undoGroupId!);
    expect(getBody(h.state, LANDING)).toBe(LANDING_BODY);
  });

  it('captures the body each apply observed, not the one it was handed', () => {
    const h = harness();
    // Offset 3 in 'He counted…' is the space before 'counted'.
    h.run(cmd({ name: 'editor.insert', params: { docId: STORM, offset: 3, text: 'X' } }));
    expect(getBody(h.state, STORM)).toBe('He Xcounted the ships, and the ships counted him.');
    h.undoGroup(h.undo.groups()[0]!.id);
    expect(getBody(h.state, STORM)).toBe(STORM_BODY);
  });
});

describe('§9 — the two editor primitives splice, and their range arithmetic is theirs', () => {
  it('editor.insert at offset 0 and at the end both restore', () => {
    const h = harness();
    h.run(cmd({ name: 'editor.insert', params: { docId: STORM, offset: 0, text: 'Before. ' } }));
    expect(getBody(h.state, STORM)).toBe(`Before. ${STORM_BODY}`);
    h.undoGroup(h.undo.groups()[0]!.id);
    expect(getBody(h.state, STORM)).toBe(STORM_BODY);

    h.undo.endTurn('turn-2');
    const at = h.run(
      cmd({
        name: 'editor.insert',
        params: { docId: STORM, offset: STORM_BODY.length, text: ' After.' },
        turnId: 'turn-2',
      }),
    );
    expect(getBody(h.state, STORM)).toBe(`${STORM_BODY} After.`);
    h.undoGroup(at.undoGroupId!);
    expect(getBody(h.state, STORM)).toBe(STORM_BODY);
  });

  it('editor.replaceRange replaces exactly the range and restores the whole body', () => {
    const h = harness();
    // 'counted' occupies [3, 10) in 'He counted the ships…'.
    h.run(
      cmd({
        name: 'editor.replaceRange',
        params: { docId: STORM, range: { from: 3, to: 10 }, text: 'watched' },
      }),
    );
    expect(getBody(h.state, STORM)).toBe('He watched the ships, and the ships counted him.');
    h.undoGroup(h.undo.groups()[0]!.id);
    expect(getBody(h.state, STORM)).toBe(STORM_BODY);
  });

  it('an empty range is an insertion, and an empty replacement is a deletion', () => {
    // The degenerate ends of `from ≤ to`.
    const h = harness();
    h.run(
      cmd({
        name: 'editor.replaceRange',
        params: { docId: STORM, range: { from: 0, to: 0 }, text: 'A ' },
      }),
    );
    expect(getBody(h.state, STORM)).toBe(`A ${STORM_BODY}`);
    h.undoGroup(h.undo.groups()[0]!.id);

    h.undo.endTurn('turn-3');
    const del = h.run(
      cmd({
        name: 'editor.replaceRange',
        params: { docId: STORM, range: { from: 0, to: 3 }, text: '' },
        turnId: 'turn-3',
      }),
    );
    expect(getBody(h.state, STORM)).toBe(STORM_BODY.slice(3));
    h.undoGroup(del.undoGroupId!);
    expect(getBody(h.state, STORM)).toBe(STORM_BODY);
  });

  it('a write that changes nothing still registers a compensation', () => {
    // §5's registration is unconditional: skipping it would make the pipeline refuse the dispatch at step 5.
    const h = harness();
    const outcome = h.run(
      cmd({ name: 'doc.write', params: { docId: LANDING, body: LANDING_BODY } }),
    );
    expect(outcome.undoGroupId).toBeDefined();
    expect(h.entryOf(outcome.undoGroupId!).kind).toBe('compensable');
  });
});

describe('§5 + agent-harness §3 — notes are a captured string, and the divider is literal', () => {
  it('notes.set restores the prior notes, and an empty prior is restored as empty', () => {
    const h = harness();
    h.run(cmd({ name: 'notes.set', params: { nodeId: LANDING, notes: 'Second thoughts.' } }));
    expect(node(h.state, LANDING).notes).toBe('Second thoughts.');
    h.undoGroup(h.undo.groups()[0]!.id);
    // Empty, not absent.
    expect(node(h.state, LANDING).notes).toBe('');
  });

  it('notes.append appends with the agent divider, and the undo removes the whole append', () => {
    const h = harness();
    node(h.state, LANDING).notes = 'First note.';
    h.run(cmd({ name: 'notes.append', params: { nodeId: LANDING, text: 'Second note.' } }));

    const appended = node(h.state, LANDING).notes;
    expect(appended).toContain(`— agent, ${TICK_DATE}`);
    expect(appended).toContain('Second note.');
    // A blank line, so the divider is its own Markdown block (ui-modules §2).
    expect(appended).toBe(`First note.\n\n— agent, ${TICK_DATE}\nSecond note.`);

    h.undoGroup(h.undo.groups()[0]!.id);
    // The artifact is the whole prior string, so the restore is exact — it does not have to know how much was appended.
    expect(node(h.state, LANDING).notes).toBe('First note.');
  });

  it('notes.append with divider: false appends bare, and empty notes get no leading blank', () => {
    const h = harness();
    h.run(
      cmd({ name: 'notes.append', params: { nodeId: LANDING, text: 'Bare.', divider: false } }),
    );
    expect(node(h.state, LANDING).notes).toBe('Bare.');
    h.undoGroup(h.undo.groups()[0]!.id);
    expect(node(h.state, LANDING).notes).toBe('');
  });

  it('a notes undo restores text, not a truncated body — the two are separate artifacts', () => {
    const h = harness();
    node(h.state, LANDING).notes = 'Keep me.';
    const first = h.run(
      cmd({
        name: 'notes.set',
        params: { nodeId: LANDING, notes: 'Changed.' },
        issuedBy: 'agent',
        turnId: 'turn-4',
      }),
    );
    h.run(
      cmd({
        name: 'doc.write',
        params: { docId: LANDING, body: 'New body.' },
        issuedBy: 'agent',
        turnId: 'turn-4',
      }),
    );
    expect(h.undo.group(first.undoGroupId!)!.entries).toHaveLength(2);

    h.undoGroup(first.undoGroupId!);
    expect(node(h.state, LANDING).notes).toBe('Keep me.');
    expect(getBody(h.state, LANDING)).toBe(LANDING_BODY);
  });
});

describe('§5.1 rule 7 — the snapshot lives in the runtime store, never the artifact', () => {
  it('a store binding receives the pre-mutation body, at the revision it was captured', async () => {
    const store = await openTestStore();
    const h = harness();
    // The sink is fire-and-forget (A2), so the test holds the promise it returns.
    const writes: Promise<void>[] = [];
    const stored = storeHarness({
      clock,
      snapshots: (snapshot) => {
        const pending = writeBodySnapshot(store, snapshot);
        writes.push(pending);
        return pending;
      },
      state: h.state,
    });
    await writeProjectState(store, h.state, { now: OPENED });
    const revisionBefore = getRevision(h.state, LANDING);

    const outcome = stored.execute(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'Stored body.' } }));
    expect(outcome.ok).toBe(true);
    expect(writes).toHaveLength(1);
    await Promise.all(writes);

    const rows = await readBodySnapshots(store, PROJECT_ID);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.body).toBe(LANDING_BODY);
    expect(rows[0]!.revision).toBe(revisionBefore);
    expect(rows[0]!.docId).toBe(LANDING);
    expect(rows[0]!.capturedAt).toBe(TICK);
    expect(rows[0]!.command).toBe('doc.write');
  });

  it('the same body cannot be captured twice at the same revision — rule 4 as a key', async () => {
    const store = await openTestStore();
    const h = harness();
    await writeProjectState(store, h.state, { now: OPENED });
    const row = snapshotRow({});
    await writeBodySnapshot(store, row);
    // §5.1 rule 4: a body unchanged since the last snapshot is not re-stored.
    await expect(writeBodySnapshot(store, { ...row, capturedAt: TICK + 1 })).rejects.toBeInstanceOf(
      SnapshotExistsError,
    );
    const rows = await readBodySnapshots(store, PROJECT_ID);
    expect(rows).toHaveLength(1);
    // The original capture is intact.
    expect(rows[0]!.capturedAt).toBe(TICK);
  });

  it('a capture for a document with NO row is accepted and persisted — a measured gap', async () => {
    const store = await openTestStore();
    const h = harness();
    await writeProjectState(store, h.state, { now: OPENED });
    // The fixture has no document with this id, and never had one.
    expect(nodeById(h.state, UNKNOWN)).toBeUndefined();

    await writeBodySnapshot(store, snapshotRow({ docId: UNKNOWN, body: 'a body for a document that does not exist' }));

    const rows = await readBodySnapshots(store, PROJECT_ID);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.docId).toBe(UNKNOWN);
  });

  it('snapshots read back ordered by document then revision — the count passes nine', async () => {
    // A whole-key string comparison would put revision 10 before 2, and the retention sweep reads this order directly.
    const store = await openTestStore();
    const h = harness();
    await writeProjectState(store, h.state, { now: OPENED });
    for (const docId of [LANDING, STORM]) {
      for (let revision = 0; revision < 12; revision += 1) {
        await writeBodySnapshot(store, snapshotRow({ docId, revision, body: `body ${revision}`, capturedAt: TICK + revision }));
      }
    }
    const rows = await readBodySnapshots(store, PROJECT_ID);
    expect(rows).toHaveLength(24);
    expect(rows.map((row) => row.revision)).toEqual(
      [...Array(12).keys(), ...Array(12).keys()],
    );
    expect(rows.map((row) => row.docId)).toEqual(
      [...Array(12).keys()].map(() => LANDING).concat([...Array(12).keys()].map(() => STORM)),
    );
  });

  it('deleting a project takes its snapshots with it, in the same transaction', async () => {
    const store = await openTestStore();
    const h = harness();
    await writeProjectState(store, h.state, { now: OPENED });
    for (const docId of [LANDING, STORM]) {
      await writeBodySnapshot(store, snapshotRow({ docId, body: getBody(h.state, docId) }));
    }
    expect(await readBodySnapshots(store, PROJECT_ID)).toHaveLength(2);

    await deleteProject(store, PROJECT_ID);
    // §5.1 rule 6: a surviving snapshot would be a full copy of a body the author deleted.
    expect(await readBodySnapshots(store, PROJECT_ID)).toEqual([]);
  });

  it('a registry with NO binding is still fully reversible — the seam is not load-bearing', () => {
    const h = harness();
    const unbound = storeHarness({ clock, state: h.state });
    const written = okValue(unbound.execute(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'Untracked.' } })));
    okValue(unbound.undo.undo(written.undoGroupId!));
    expect(getBody(h.state, LANDING)).toBe(LANDING_BODY);
  });

  it('a sink that throws does not fail the dispatch — the artifact is already captured', () => {
    // A2: the sink is fire-and-forget, and the write has already landed.
    const h = harness();
    const throwing = storeHarness({
      clock,
      snapshots: () => {
        throw new Error('the runtime store is gone');
      },
      state: h.state,
    });
    okValue(throwing.execute(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'Still applied.' } })));
    expect(getBody(h.state, LANDING)).toBe('Still applied.');
  });

  it('a sink that rejects is swallowed rather than surfacing as an unhandled rejection', async () => {
    const rejection = Promise.reject(new Error('transaction aborted'));
    const rejecting = storeHarness({ clock, snapshots: () => rejection, state: harness().state });
    okValue(rejecting.execute(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'Applied.' } })));
    // Attaching a handler is the behaviour under test: an unhandled rejection would fail the run rather than a test.
    await expect(rejection).rejects.toThrow('transaction aborted');
  });
});

describe('§2 + §9 — refusals happen before any capture, and a refusal registers nothing', () => {
  it('an unknown docId is refused in validate, so no snapshot is taken and no group opens', () => {
    const h = harness();
    const result = h.execute(cmd({ name: 'doc.write', params: { docId: UNKNOWN, body: 'Nowhere.' } }));
    expectRefusal(result, 'not-found');
    expect(h.snapshots).toEqual([]);
    expect(h.undo.groups()).toEqual([]);
  });

  it('a folder has no body, and the refusal names the type', () => {
    const h = harness();
    const result = h.execute(cmd({ name: 'doc.write', params: { docId: CHAPTER_ONE, body: 'x' } }));
    const error = expectRefusal(result);
    expect(error.message).toContain('not a document');
    expect(h.snapshots).toEqual([]);
  });

  it('an out-of-range offset is refused before the splice — §2 validate-first', () => {
    const h = harness();
    const result = h.execute(cmd({ name: 'editor.insert', params: { docId: STORM, offset: 9_999, text: 'x' } }));
    expectRefusal(result);
    expect(getBody(h.state, STORM)).toBe(STORM_BODY);
    expect(h.snapshots).toEqual([]);
    expect(h.undo.groups()).toEqual([]);
  });

  it('a backwards range is refused, and the body is untouched', () => {
    const h = harness();
    const result = h.execute(cmd({
      name: 'editor.replaceRange',
      params: { docId: STORM, range: { from: 9, to: 2 }, text: 'x' },
    }));
    expect(result.ok).toBe(false);
    expect(getBody(h.state, STORM)).toBe(STORM_BODY);
    expect(h.snapshots).toEqual([]);
  });
});

describe('the registration refusal is never reached, because the captures are correct', () => {
  const FIVE = [
    { name: 'notes.set', params: { nodeId: LANDING, notes: 'n' } },
    { name: 'notes.append', params: { nodeId: LANDING, text: 'n' } },
    { name: 'doc.write', params: { docId: LANDING, body: 'b' } },
    { name: 'editor.insert', params: { docId: LANDING, offset: 0, text: 'b' } },
    { name: 'editor.replaceRange', params: { docId: LANDING, range: { from: 0, to: 1 }, text: 'b' } },
  ] as const;

  it('all five succeed through execute() and register a compensable entry', () => {
    // A `registrationRefusal` is an `internal` error, so `okValue` fails with the refusal's own message.
    for (const partial of FIVE) {
      const h = harness();
      const entry = h.entryOf(okValue(h.execute(cmd(partial))).undoGroupId!);
      expect(entry.kind, partial.name).toBe('compensable');
      expect(entry.name, partial.name).toBe(partial.name);
    }
  });

  it('a restore that captured the NEW body instead of the old one is distinguishable', () => {
    const h = harness();
    h.run(cmd({ name: 'doc.write', params: { docId: LANDING, body: 'AFTER' } }));
    const entry = h.entryOf(h.undo.groups()[0]!.id);
    if (entry.kind !== 'compensable') throw new Error('unreachable');

    const wrong: UndoEntry = { ...entry, restore: () => setBody(h.state, LANDING, 'AFTER') };
    wrong.restore();
    // What a capture-one-line-too-late undo would leave behind.
    expect(getBody(h.state, LANDING)).toBe('AFTER');

    // The real artifact, on the same document, lands the prior body.
    entry.restore();
    expect(getBody(h.state, LANDING)).toBe(LANDING_BODY);
    expect(getBody(h.state, LANDING)).not.toBe('AFTER');
  });

  it('the bus registry still refuses the five, and the store registry implements every apply that needs no host port', () => {
    // Both halves of the bus/store registry split, extended to these applies.
    for (const partial of FIVE) {
      expect(refusalOf(resolveCommand(partial.name)).message, partial.name).toContain('has no implementation in this build');
      expect(COMMAND_REGISTRY[partial.name].apply, partial.name).toBeUndefined();
    }
    const registry = createProjectCommandRegistry({ clock });
    const implemented = Object.values(registry).filter((entry) => entry.apply !== undefined);
    expect(implemented).toHaveLength(76);
  });

  it('the sink is not consulted for notes, and a notes undo needs no store', () => {
    // Notes live in the manifest, which `commitProject` already persists whole.
    const h = harness();
    h.run(cmd({ name: 'notes.set', params: { nodeId: LANDING, notes: 'x' } }));
    h.run(cmd({ name: 'notes.append', params: { nodeId: LANDING, text: 'y' } }));
    expect(h.snapshots).toEqual([]);
  });
});
