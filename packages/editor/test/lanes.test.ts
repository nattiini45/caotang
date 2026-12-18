/**
 * [editor-engine.md] §7 — the two-lane undo, measured.
 *
 * With no history plugin the absence of a lane and its enforcement look identical, so every claim is
 * a number in both directions (Lane 1 rising, Lane 2 not moving it), each with a control that shows
 * the fixture able to fail: rule 1 (`undoDepth`, and the same call without the option), rule 2 (the
 * restore), rule 3 (the asymmetry, asserted), rule 4a–c (PM's sharp edges), and the option read in
 * one place. Rule 5 (cross-doc undo) is parked for v0.2, so nothing here asserts it.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { history, isHistoryTransaction, redo, redoDepth, undo, undoDepth } from '@tiptap/pm/history';
import { EditorState } from '@tiptap/pm/state';
import type { Transaction } from '@tiptap/pm/state';
import type { Node as PmNode } from '@tiptap/pm/model';
import { laneOf, markLane, caotangSchema, serialize } from '../src/index.js';
import type { EditorInstance } from '../src/index.js';
import { createMemoryEditorApi, driverFor } from './memory-api.js';
import type { MemoryDriver } from './memory-api.js';

const repoRoot = resolve(__dirname, '../../..');

/** §7's own number, read off a live state (`undoDepth` is `any` in the library's d.ts). */
const depthOf = (state: EditorState): number => undoDepth(state) as number;
const redoableOf = (state: EditorState): number => redoDepth(state) as number;
const depth = (driver: MemoryDriver): number => depthOf(driver.state());

const mount = async (initialBody: string): Promise<{ instance: EditorInstance; driver: MemoryDriver }> => {
  const instance = await createMemoryEditorApi().mount({} as HTMLElement, {
    docId: 'doc-1',
    initialBody,
  });
  return { instance, driver: driverFor(instance) };
};

/** The transaction a history command would dispatch, so a test can apply it by hand. */
const commandTr = (command: typeof undo, state: EditorState): Transaction => {
  let out!: Transaction;
  command(state, (tr) => {
    out = tr;
  });
  return out;
};

describe('§7 — two-lane undo: the separation as a number in both directions', () => {
  it('a user keystroke raises Lane 1, an excluded agent apply does not, and the same apply without the option does', async () => {
    const { instance, driver } = await mount('one\n\ntwo');

    expect(depth(driver)).toBe(0);

    // Lane 1 — engine-native, untouched by the policy.
    driver.keystroke('X', 1);
    expect(instance.getContent()).toContain('Xone');
    expect(depth(driver)).toBe(1);

    // Lane 2 — §4's parameter, read by the one place that reads it.
    instance.replaceRange({ from: 5, to: 8 }, 'TWO', { historyExcluded: true });
    expect(instance.getContent()).toContain('TWO');
    expect(depth(driver)).toBe(1);

    // The control: the identical call without the option raises the depth.
    instance.replaceRange({ from: 5, to: 8 }, 'TWO', { historyExcluded: false });
    expect(depth(driver)).toBe(2);
    // A third apply in a different block, so the library's own coalescing cannot merge it.
    instance.replaceRange({ from: 0, to: 3 }, 'ONE', {});
    expect(instance.getContent()).toContain('ONE');
    expect(depth(driver)).toBe(3);
  });

  it('the excluded transaction carries the meta the library reads, and the user half is left untouched', async () => {
    // The policy is a pure function over a `Transaction`. `closeHistory` is stamped under a private
    // `PluginKey`, so it is asserted by its effect in rule 4a's control instead.
    const { driver } = await mount('one');
    const tr = driver.state().tr.insertText('Z', 1);
    markLane(tr, { historyExcluded: true });
    expect(tr.getMeta('addToHistory')).toBe(false);

    // Lane 1 is left untouched: the same transaction object, nothing stamped.
    const user = driver.state().tr.insertText('Z', 1);
    expect(markLane(user, undefined)).toBe(user);
    expect(user.getMeta('addToHistory')).toBeUndefined();
    expect(markLane(user, { historyExcluded: false })).toBe(user);
    expect(user.getMeta('addToHistory')).toBeUndefined();
    // And that transaction is in Lane 1.
    expect(depthOf(driver.state().apply(user))).toBe(1);
  });

  it('`laneOf` is the single read, and it is strict', () => {
    expect(laneOf(undefined)).toBe('user');
    expect(laneOf({})).toBe('user');
    expect(laneOf({ historyExcluded: false })).toBe('user');
    expect(laneOf({ historyExcluded: true })).toBe('agent');
  });
});

describe('§7 rule 1 — agent edits are never replayed by Ctrl+Z', () => {
  it('undo reverts the user\'s own keystroke, leaves the agent\'s text alone, and returns the depth to its pre-agent value', async () => {
    const { instance, driver } = await mount('one\n\ntwo');
    const beforeAgent = depth(driver);

    driver.keystroke('X', 1);
    expect(depth(driver)).toBe(beforeAgent + 1);

    instance.replaceRange({ from: 5, to: 8 }, 'TWO', { historyExcluded: true });
    expect(instance.getContent()).toContain('TWO');
    // The depth is back where the agent turn found it.
    expect(depth(driver)).toBe(beforeAgent + 1);

    expect(driver.undo()).toBe(true);
    expect(depth(driver)).toBe(beforeAgent);
    // The keystroke is gone and the agent's text, never on the stack, is untouched.
    expect(instance.getContent()).not.toContain('Xone');
    expect(instance.getContent()).toContain('TWO');
  });

  it('CONTROL — the identical script without the option puts the agent\'s text on the stack, and undo takes it off', async () => {
    const { instance, driver } = await mount('one\n\ntwo');

    driver.keystroke('X', 1);
    expect(depth(driver)).toBe(1);

    instance.replaceRange({ from: 5, to: 8 }, 'TWO');
    expect(instance.getContent()).toContain('TWO');
    // Without the option the agent's apply is a second undoable event.
    expect(depth(driver)).toBe(2);

    expect(driver.undo()).toBe(true);
    expect(depth(driver)).toBe(1);
    expect(instance.getContent()).not.toContain('TWO');
    expect(instance.getContent()).toContain('Xone');
  });
});

describe('§7 rule 2 — "restore to before this turn" never travels through Lane 1', () => {
  it('the restore puts the body back, leaves the depth alone, and a user undo afterwards acts on the user\'s event', async () => {
    const { instance, driver } = await mount('one\n\ntwo');
    const beforeRestore = depth(driver);

    driver.keystroke('X', 1);
    expect(depth(driver)).toBe(beforeRestore + 1);

    await instance.setContent('restored body', { historyExcluded: true });
    expect(instance.getContent()).toContain('restored body');
    expect(depth(driver)).toBe(beforeRestore + 1);

    expect(driver.undo()).toBe(true);
    expect(depth(driver)).toBe(beforeRestore);
    // The snapshot is not what the undo toggled.
    expect(instance.getContent()).toContain('restored body');
  });

  it('CONTROL — the same restore without the option is itself an undoable event, and one undo reverts it', async () => {
    const { instance, driver } = await mount('one\n\ntwo');

    driver.keystroke('X', 1);
    expect(depth(driver)).toBe(1);

    await instance.setContent('restored body');
    expect(instance.getContent()).toContain('restored body');
    // Not 2: the full-content replace overlaps the keystroke inside `newGroupDelay`, so the library
    // appends it to that event. The restore is on the stack either way, as the body shows below.
    expect(depth(driver)).toBe(1);

    expect(driver.undo()).toBe(true);
    expect(depth(driver)).toBe(0);
    // The restore is gone: the behaviour rule 2 forbids.
    expect(instance.getContent()).not.toContain('restored body');
    expect(instance.getContent()).toContain('one');
  });
});

describe('§7 rule 3 — the asymmetry, asserted rather than smoothed over', () => {
  it('a restore to before the turn discards the user\'s own later keystroke, and says so in the spec\'s own words', async () => {
    const { instance, driver } = await mount('one\n\ntwo');
    const snapshot = instance.getContent();

    driver.keystroke('X', 1);
    instance.replaceRange({ from: 5, to: 8 }, 'TWO', { historyExcluded: true });
    driver.keystroke('Z', 1);
    expect(instance.getContent()).toContain('ZXone');
    expect(depth(driver)).toBe(2);

    // §7 rule 3: "edits after an agent turn, then restore-to-before-turn, discard the user's own
    // keystrokes too." The confirm text is a UI string with no DOM here; the asymmetry is what can fail.
    await instance.setContent(snapshot, { historyExcluded: true });
    expect(instance.getContent()).toBe(snapshot);
    expect(instance.getContent()).not.toContain('ZXone');
    expect(instance.getContent()).not.toContain('TWO');
    // The depth holds the two pre-restore events, and the first undo has nothing left to reverse.
    expect(depth(driver)).toBe(2);
    expect(driver.undo()).toBe(true);
    expect(instance.getContent()).toBe(snapshot);
    expect(depth(driver)).toBe(1);
  });
});

describe('§7 rule 4a — an excluded transaction between two user edits', () => {
  it('breaks neither the bookkeeping nor those two edits\' undoability, and one undo is not one undo too many', async () => {
    const { instance, driver } = await mount('one');

    driver.keystroke('A', 1);
    expect(depth(driver)).toBe(1);

    // §4's parameter, through the fixture, so the policy is what decides the lane.
    instance.replaceRange({ from: 1, to: 1 }, 'M', { historyExcluded: true });
    expect(instance.getContent()).toBe('AMone\n');
    // The agent's step is out of the stack…
    expect(depth(driver)).toBe(1);

    driver.keystroke('C', 1);
    expect(instance.getContent()).toBe('CAMone\n');
    // …and it did not swallow the user's open event: `closeHistory` makes this a second event.
    expect(depth(driver)).toBe(2);

    // "Undo once → history empty" must not be reachable.
    expect(driver.undo()).toBe(true);
    expect(depth(driver)).toBe(1);
    expect(instance.getContent()).toBe('AMone\n');

    expect(driver.undo()).toBe(true);
    expect(depth(driver)).toBe(0);
    // Both keystrokes are gone and the agent's `M` survives: rule 1 as a body.
    expect(instance.getContent()).toBe('Mone\n');
  });

  it('CONTROL — one variable: the same transactions, marked by the policy or not', () => {
    // Driven against the library, since the fixture's `apply` is private. Both arms run the same three
    // transactions, the second at the adjacent position the library coalesces on, so they differ by
    // `markLane` alone.
    const docOf = (text: string): PmNode =>
      caotangSchema.topNodeType.create(null, [
        caotangSchema.nodes.paragraph!.create(null, [caotangSchema.text(text)]),
      ]) as PmNode;

    const run = (mark: (tr: Transaction) => Transaction): EditorState => {
      let s = EditorState.create({ doc: docOf('one'), plugins: [history()] });
      s = s.apply(s.tr.insertText('A', 1));
      s = s.apply(mark(s.tr.insertText('M', 2)));
      s = s.apply(s.tr.insertText('C', 1));
      return s;
    };

    // Arm 1 — the policy. Two user events.
    const withPolicy = run((tr) => markLane(tr, { historyExcluded: true }));
    expect(depthOf(withPolicy)).toBe(2);
    expect(serialize(withPolicy.doc)).toBe('CAMone\n');

    // Arm 2 — one meta and no close: the next keystroke is appended to the open event, and the two
    // user edits become one.
    const withoutPolicy = run((tr) => {
      tr.setMeta('addToHistory', false);
      return tr;
    });
    expect(depthOf(withoutPolicy)).toBe(1);
    expect(serialize(withoutPolicy.doc)).toBe('CAMone\n');

    // And the consequence, which is the reason `closeHistory` is in the policy.
    const collapsed = withoutPolicy.apply(commandTr(undo, withoutPolicy));
    expect(depthOf(collapsed)).toBe(0);
    expect(serialize(collapsed.doc)).toBe('Mone\n');
  });
});

describe('§7 rule 4b — a transaction appended during an undo is not lost', () => {
  it('joins the undone branch, is undoable, and leaves the redo branch coherent', async () => {
    // Driven below the seam: a transaction appended to an undo has no §4 member and no headless view
    // to produce it, so the library's own state is the instrument (§7 rule 4's "PM sharp edges").
    const { driver } = await mount('one');
    driver.keystroke('A', 1);
    driver.keystroke('B', 2);

    const pre = driver.state();
    const undoTr = commandTr(undo, pre);
    expect(isHistoryTransaction(undoTr)).toBe(true);
    const undone = pre.apply(undoTr);
    expect(depthOf(undone)).toBe(0);
    expect(redoableOf(undone)).toBe(1);

    // The appended keystroke: `appendedTransaction` pointing at the undo.
    const appended = undone.tr.insertText('Q', 1).setMeta('appendedTransaction', undoTr);
    const afterAppend = undone.apply(appended);
    // Not lost: an appended transaction goes onto the undone branch, folded into the undone event, so
    // it is redoable and both depths hold.
    expect(depthOf(afterAppend)).toBe(0);
    expect(redoableOf(afterAppend)).toBe(1);
    // The keystroke the undo removed is still removed, and the appended one is in the document.
    expect(afterAppend.doc.textContent).not.toContain('A');
    expect(afterAppend.doc.textContent).toContain('Q');

    // One redo replays the whole undone event, appended step included.
    let replayed = commandTr(redo, afterAppend);
    const redone = afterAppend.apply(replayed);
    expect(redone.doc.textContent).toContain('ABone');
    expect(redone.doc.textContent).not.toContain('Q');
    expect(depthOf(redone)).toBe(1);
    expect(redoableOf(redone)).toBe(0);

    // And the next undo brings the appended keystroke back, so it was not swallowed.
    expect(undo(redone, (tr) => (replayed = tr))).toBe(true);
    const final = redone.apply(replayed);
    expect(depthOf(final)).toBe(0);
    expect(redoableOf(final)).toBe(1);
    expect(final.doc.textContent).toContain('Q');
    expect(final.doc.textContent).not.toContain('A');
  });
});

describe('§7 rule 4c — redo after an undo does not lose the bookkeeping', () => {
  it('the replay is identifiable, the content returns, and the app-meta loss is pinned', async () => {
    const { instance, driver } = await mount('one');

    driver.keystroke('A', 1);
    expect(instance.getContent()).toContain('Aone');
    expect(depth(driver)).toBe(1);

    // The app's own meta, asserted present first: a loss needs something to lose.
    const marked = driver.state().tr.insertText('B', 1);
    marked.setMeta('caotangLane', 'user');
    expect(marked.getMeta('caotangLane'), 'the premise of the loss assertion').toBe('user');
    const withMeta = driver.state().apply(marked);
    expect(withMeta.doc.textContent).toContain('BAone');

    const undone = commandTr(undo, withMeta);
    expect(isHistoryTransaction(undone)).toBe(true);
    const undoneState = withMeta.apply(undone);
    expect(depthOf(undoneState)).toBe(0);
    expect(redoableOf(undoneState)).toBe(1);

    const replayed = commandTr(redo, undoneState);
    // The measured loss, pinned: the library replays steps, not app meta, so a redo is recognisable only
    // as a replay, and §7's policy reads state rather than a replayed transaction's meta.
    expect(isHistoryTransaction(replayed)).toBe(true);
    expect(replayed.getMeta('caotangLane')).toBeUndefined();

    // The bookkeeping survives the round trip, and the content is back.
    const redone = undoneState.apply(replayed);
    expect(redone.doc.textContent).toContain('BAone');
    expect(depthOf(redone)).toBe(1);
    expect(redoableOf(redone)).toBe(0);
  });
});

describe('the lane policy adds no dependency and still runs headless', () => {
  it('`packages/editor` gained no entry, and the environment is still `node`', () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'packages/editor/package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const declared = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    // `@tiptap/pm/history` is already declared; a direct entry would skip the Tiptap preflight.
    expect(declared).not.toContain('prosemirror-history');
    expect(declared).not.toContain('prosemirror-state');
    expect(pkg.dependencies['@tiptap/pm']).toBe('3.31.4');

    const config = readFileSync(join(repoRoot, 'vitest.config.ts'), 'utf8');
    expect(config).toMatch(/environment:\s*'node'/);
  });
});

describe('the parameter is read, in exactly one place', () => {
  it('no second writer of `addToHistory` and no second reader of `historyExcluded`', () => {
    const read = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8');
    const lanes = read('packages/editor/src/lanes.ts');
    const fixture = read('packages/editor/test/memory-api.ts');
    const seam = read('packages/editor/src/seam.ts');
    // `src/lanes.ts` is the only writer of the meta and the only reader of the option. The pattern
    // matches the call, so prose naming the meta is not a second writer.
    const writesMeta = /setMeta\(\s*['"]addToHistory/;
    expect(lanes).toMatch(writesMeta);
    expect(fixture).not.toMatch(writesMeta);
    expect(seam).not.toMatch(writesMeta);

    // Every source file, with a count that fails if the directory read returns nothing.
    const srcDir = join(repoRoot, 'packages/editor/src');
    const srcFiles = readdirSync(srcDir).filter((f) => f.endsWith('.ts'));
    expect(srcFiles.length, 'no source files found — the scan matched nothing').toBeGreaterThan(5);
    const writers = srcFiles.filter((f) => writesMeta.test(readFileSync(join(srcDir, f), 'utf8')));
    expect(writers, 'a second file writes addToHistory — §7 has a second definition').toEqual([
      'lanes.ts',
    ]);

    // The interface names the policy's type, so a fourth `historyExcluded?: boolean` in `seam.ts` is drift.
    expect(seam).toMatch(/import type \{ LaneOptions \} from '\.\/lanes\.js'/);
    expect(seam).toMatch(/opts\?: LaneOptions/);
    expect(lanes).toMatch(/historyExcluded\?: boolean/);
    // The fixture carries the option all the way to the one dispatch point.
    expect(fixture).toMatch(/markLane\(tr, laneOpts\)/);
  });
});
