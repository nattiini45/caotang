/**
 * Debounced autosave — [project-format.md §4](docs/architecture/project-format.md) and
 * [editor-engine.md §9](docs/architecture/editor-engine.md). Most claims are tested as absences: nothing at 799 ms, no second write
 * while one is held, no movement after a failed transaction. The clock is a seam, not vitest's fake timers, because
 * `MemoryIndexedDb` delivers requests on real `setTimeout(…, 0)`.
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { DocWriteParams } from '@caotang/bus';
import {
  AUTOSAVE_DEBOUNCE_MS,
  RevisionConflictError,
  countBody,
  createAutosave,
  createSessionTracker,
  domFlushSignals,
  getBody,
  getRevision,
  readProjectState,
  writeProjectState,
  type AutosaveOptions,
  type AutosaveState,
  type BodySource,
  type DocumentWriteRequest,
  type WriteDocumentResult,
} from '../src/index.js';
import { MemoryIndexedDb } from '../src/runtime/memory-idb.js';
import { closeOpenedStores, ManualClock, openTestStore, projectWith, settle } from '../src/testing.js';

const OPENED = new Date('2026-09-30T03:00:00.000Z');
const DB = 'caotang-autosave-test';
const PROJECT = 'p_9XK2M4Q7RZ';
const DOC = 'n_7K2QX9M4A1';
const DEBOUNCE = AUTOSAVE_DEBOUNCE_MS;

type Step =
  | { kind: 'ok'; revision?: number; changed?: boolean }
  | { kind: 'fail'; error: unknown }
  | { kind: 'hold' };

const HOLD: Step = { kind: 'hold' };
const fail = (error: unknown): Step => ({ kind: 'fail', error });

/** A `DocumentWriter` that records requests and answers from a script; a held write waits for `settleHeld` or `rejectHeld`. */
class FakeWriter {
  readonly calls: DocumentWriteRequest[] = [];
  /** The most writes ever running at once — the one-per-document invariant. */
  peakConcurrency = 0;
  private readonly held: { resolve: (result: WriteDocumentResult) => void; reject: (error: unknown) => void }[] = [];
  private inFlight = 0;

  constructor(private readonly steps: Step[] = []) {}

  get bodies(): string[] {
    return this.calls.map((call) => call.body);
  }

  readonly write = (request: DocumentWriteRequest): Promise<WriteDocumentResult> => {
    this.calls.push(request);
    this.inFlight += 1;
    this.peakConcurrency = Math.max(this.peakConcurrency, this.inFlight);
    const step = this.steps[this.calls.length - 1] ?? { kind: 'ok' as const };
    const answer = step.kind === 'fail'
      ? Promise.reject(step.error)
      : step.kind === 'hold'
        ? new Promise<WriteDocumentResult>((resolve, reject) => this.held.push({ resolve, reject }))
        : Promise.resolve({ revision: step.revision ?? request.expectedRevision + 1, changed: step.changed ?? true });
    return answer.finally(() => {
      this.inFlight -= 1;
    });
  };

  settleHeld(index: number, result: WriteDocumentResult): void {
    this.heldAt(index).resolve(result);
  }

  /** Fail a held write after the fact: the only way to fail a write with an edit already waiting in the slot. */
  rejectHeld(index: number, error: unknown): void {
    this.heldAt(index).reject(error);
  }

  private heldAt(index: number): (typeof this.held)[number] {
    const held = this.held[index];
    if (!held) throw new Error(`no write is held at index ${index}`);
    return held;
  }
}

type HarnessOptions = Partial<Pick<AutosaveOptions, 'sessions' | 'dispatch' | 'write'>>;

function harness(steps: Step[] = [], options: HarnessOptions = {}) {
  const clock = new ManualClock();
  const writer = new FakeWriter(steps);
  const visibility = new EventTarget();
  const page = new EventTarget();
  const autosave = createAutosave({
    projectId: PROJECT,
    source: 'write',
    write: writer.write,
    clock,
    signals: domFlushSignals({ visibility, page }),
    ...options,
  });
  return {
    autosave,
    clock,
    writer,
    page,
    /** Fire a §4 lifecycle signal and let the flush it starts finish. */
    async signal(type: 'visibilitychange' | 'pagehide' | 'beforeunload' = 'visibilitychange') {
      (type === 'visibilitychange' ? visibility : page).dispatchEvent(new Event(type));
      await settle();
    },
    /** Open `DOC` at body `a` and `revision`, then edit it to `body`. */
    typed(body: BodySource = 'b', revision = 0) {
      autosave.open(DOC, { body: 'a', revision });
      autosave.noteEdit(DOC, body);
    },
  };
}

/** A producer that fails its first `failures` calls with `message`, then answers `text`; `calls()` counts them. */
function flakyProducer(failures: number, text = 'typed text', message = 'the editor is mid-teardown') {
  let calls = 0;
  return {
    calls: () => calls,
    produce: (): string => {
      calls += 1;
      if (calls <= failures) throw new Error(message);
      return text;
    },
  };
}

afterEach(closeOpenedStores);

describe('§4 — flush ≥ 800 ms after the last edit', () => {
  it('writes nothing at 799 ms and the body at 800 ms', async () => {
    const { clock, writer, typed } = harness();
    typed();

    await clock.advance(DEBOUNCE - 1);
    expect(writer.calls).toHaveLength(0);

    await clock.advance(1);
    expect(writer.bodies).toEqual(['b']);
  });

  it('re-arms on every edit, so the window runs from the last keystroke', async () => {
    const { autosave, clock, writer, typed } = harness();
    typed();
    await clock.advance(300);
    autosave.noteEdit(DOC, 'c');
    await clock.advance(300);
    autosave.noteEdit(DOC, 'd');

    // The last edit landed at t=600, so the window closes at t=1400, not 800 ms after typing began.
    await clock.advance(DEBOUNCE - 1);
    expect(writer.calls).toHaveLength(0);

    await clock.advance(1);
    expect(writer.bodies).toEqual(['d']);
  });

  it('coalesces a burst of keystrokes into exactly one write of the newest body', async () => {
    const { autosave, clock, writer } = harness();
    autosave.open(DOC, { body: 'a', revision: 0 });

    for (let i = 0; i < 12; i += 1) {
      autosave.noteEdit(DOC, `keystroke ${i}`);
      await clock.advance(50);
    }
    await clock.advance(DEBOUNCE);

    expect(writer.bodies).toEqual(['keystroke 11']);
  });

  it('opens no transaction at all for an edit that changes nothing', async () => {
    // A body identical to what is stored is not a mutation, which is also what makes the unconditional `pagehide` flush free.
    const { autosave, clock, writer } = harness();
    autosave.open(DOC, { body: 'unchanged', revision: 3 });

    autosave.noteEdit(DOC, 'unchanged');
    await clock.advance(DEBOUNCE);

    expect(writer.calls).toHaveLength(0);
    expect(autosave.status(DOC).state).toBe('clean');
  });
});

describe('§4 — a mid-flight edit waits out its own window', () => {
  it('writes an edit made during a write 800 ms after that edit, not when the write settles', async () => {
    const { autosave, clock, writer, typed } = harness([HOLD, { kind: 'ok' }]);
    typed();
    await clock.advance(DEBOUNCE);
    expect(writer.calls).toHaveLength(1);

    await clock.advance(200);
    autosave.noteEdit(DOC, 'c');
    writer.settleHeld(0, { revision: 1, changed: true });
    await clock.advance(0);
    expect(writer.calls).toHaveLength(1);

    await clock.advance(DEBOUNCE - 1);
    expect(writer.calls).toHaveLength(1);
    await clock.advance(1);
    expect(writer.calls).toHaveLength(2);
    expect(writer.calls[1]).toMatchObject({ body: 'c', expectedRevision: 1 });
  });

  it('writes an edit whose window ran out while the write was in flight as soon as it settles', async () => {
    const { autosave, clock, writer, typed } = harness([HOLD, { kind: 'ok' }]);
    typed();
    await clock.advance(DEBOUNCE);
    autosave.noteEdit(DOC, 'c');
    await clock.advance(DEBOUNCE);
    expect(writer.calls).toHaveLength(1);

    writer.settleHeld(0, { revision: 1, changed: true });
    await clock.advance(0);
    expect(writer.bodies).toEqual(['b', 'c']);
  });

  it('keeps the full window of an edit made by a settle subscriber', async () => {
    const { autosave, clock, writer, typed } = harness([HOLD, { kind: 'ok' }]);
    typed();
    await clock.advance(DEBOUNCE);
    autosave.noteEdit(DOC, 'c');
    await clock.advance(DEBOUNCE);
    let edited = false;
    autosave.subscribe((event) => {
      if (!edited && event.status.state === 'pending' && event.status.revision === 1) {
        edited = true;
        autosave.noteEdit(DOC, 'd');
      }
    });
    writer.settleHeld(0, { revision: 1, changed: true });
    await clock.advance(0);
    expect(writer.calls).toHaveLength(1);
    await clock.advance(DEBOUNCE - 1);
    expect(writer.calls).toHaveLength(1);
    await clock.advance(1);
    expect(writer.bodies).toEqual(['b', 'd']);
    expect(writer.calls[1]?.expectedRevision).toBe(1);
  });
});

describe('§4 — a saved write is a document write for the session tracker', () => {
  const tracked = () => {
    const sessions = createSessionTracker({ projectId: PROJECT, append: () => Promise.resolve() });
    return { sessions, ...harness([], { sessions }) };
  };

  it('counts each saved write into the open session, and counts nothing outside one', async () => {
    const { autosave, clock, writer, sessions } = tracked();
    autosave.open(DOC, { body: 'one two three four', revision: 0 });

    autosave.noteEdit(DOC, 'one two three four five');
    await clock.advance(DEBOUNCE);
    expect(writer.calls).toHaveLength(1);
    expect(sessions.pending()).toBeNull();

    sessions.beginSession();
    autosave.noteEdit(DOC, 'one two three four five six');
    await clock.advance(DEBOUNCE);

    // The session's own net: 6 words now against 5 when it began.
    expect(sessions.pending()?.wordsWritten).toBe(1);
    expect(sessions.pending()?.docIds).toEqual([DOC]);
  });

  it('counts a CJK document by the word rule of the store, so the session delta is not the whitespace token count', async () => {
    const { autosave, clock, sessions } = tracked();
    const before = '我喜欢写作';
    const after = '我喜欢在海边的灯塔里写作';
    autosave.open(DOC, { body: before, revision: 0 });
    sessions.beginSession();

    autosave.noteEdit(DOC, after);
    await clock.advance(DEBOUNCE);

    const delta = countBody(after).words - countBody(before).words;
    expect(delta).toBeGreaterThan(0);
    expect(sessions.pending()?.wordsWritten).toBe(delta);
  });

  it('does not count a flush that stored nothing new', async () => {
    const { autosave, clock, writer, sessions } = tracked();
    autosave.open(DOC, { body: 'steady', revision: 0 });
    sessions.beginSession();

    autosave.noteEdit(DOC, 'steady');
    await clock.advance(DEBOUNCE);

    expect(writer.calls).toHaveLength(0);
    expect(sessions.pending()?.docIds).toEqual([]);
  });
});

describe('§4 — the dispatch option routes a flush through doc.write', () => {
  // command-bus.md §9: each flush goes to the caller as `doc.write` params, always with the revision it is based on.
  it('hands each flush to the dispatcher as doc.write params, carrying expectedRevision', async () => {
    const dispatched: DocWriteParams[] = [];
    const { autosave, clock, writer, typed } = harness([], {
      dispatch: (params) => {
        dispatched.push(params);
        return Promise.resolve({ revision: (params.expectedRevision ?? 0) + 1, changed: true });
      },
    });
    typed('b', 4);
    await clock.advance(DEBOUNCE);

    expect(dispatched).toEqual([{ docId: DOC, body: 'b', expectedRevision: 4 }]);
    expect(writer.calls).toHaveLength(0);
    expect(autosave.status(DOC).revision).toBe(5);
  });

  it('keeps the write port unchanged when the option is absent', async () => {
    const { clock, writer, typed } = harness();
    typed('b', 2);
    await clock.advance(DEBOUNCE);

    expect(writer.calls).toEqual([{ projectId: PROJECT, docId: DOC, body: 'b', expectedRevision: 2 }]);
  });
});

describe('§4 — flush on visibilitychange / pagehide / beforeunload', () => {
  // A loop rather than it.each: vitest cuts an interpolated title at 40 characters.
  for (const [type, title] of [
    ['visibilitychange', 'flushes on visibilitychange without waiting out the debounce'],
    ['pagehide', 'flushes on pagehide too'],
    ['beforeunload', 'flushes on beforeunload, the earliest teardown event of a reload'],
  ] as const) it(title, async () => {
    const { writer, typed, signal } = harness();
    typed();

    await signal(type);
    expect(writer.bodies).toEqual(['b']);
  });

  it('a lifecycle signal with nothing pending opens no transaction', async () => {
    const { autosave, writer, signal } = harness();
    autosave.open(DOC, { body: 'a', revision: 0 });

    await signal();
    expect(writer.calls).toHaveLength(0);
    expect(autosave.dirtyDocIds()).toEqual([]);
  });

  it('the DOM binding listens on document and window, and detaches on unsubscribe', () => {
    // Unfiltered both ways: a document with nothing pending flushes nothing, while a wrong filter is a lost edit.
    const visibility = new EventTarget();
    const page = new EventTarget();
    const seen: string[] = [];
    visibility.addEventListener('visibilitychange', () => seen.push('visibility'));
    page.addEventListener('pagehide', () => seen.push('pagehide'));
    page.addEventListener('beforeunload', () => seen.push('beforeunload'));

    const stop = domFlushSignals({ visibility, page }).subscribe(() => seen.push('flush'));
    visibility.dispatchEvent(new Event('visibilitychange'));
    page.dispatchEvent(new Event('pagehide'));
    page.dispatchEvent(new Event('beforeunload'));
    expect(seen).toEqual(['visibility', 'flush', 'pagehide', 'flush', 'beforeunload', 'flush']);

    stop();
    visibility.dispatchEvent(new Event('visibilitychange'));
    page.dispatchEvent(new Event('beforeunload'));
    expect(seen.filter((entry) => entry === 'flush')).toHaveLength(3);
  });
});

describe('§9 — the dirty flag and the non-blocking indicator', () => {
  it('walks clean → pending → saving → clean', async () => {
    const { autosave, clock, typed } = harness();
    const seen: AutosaveState[] = [];
    autosave.subscribe((event) => {
      if (event.docId === DOC) seen.push(event.status.state);
    });

    typed();
    await clock.advance(DEBOUNCE);

    expect(seen).toEqual(['clean', 'pending', 'saving', 'clean']);
    expect(autosave.status(DOC).dirty).toBe(false);
  });

  it('a failed flush stays dirty and surfaces the error', async () => {
    const boom = new Error('quota exceeded');
    const { autosave, clock, typed } = harness([fail(boom)]);
    typed();

    await clock.advance(DEBOUNCE);

    expect(autosave.status(DOC)).toMatchObject({ state: 'error', dirty: true, lastError: boom });
    expect(autosave.dirtyDocIds()).toEqual([DOC]);
  });

  it('a failed flush is written by the next flush and the indicator clears', async () => {
    const { autosave, clock, writer, typed } = harness([fail(new Error('nope'))]);
    typed('b', 2);
    await clock.advance(DEBOUNCE);
    expect(writer.calls).toHaveLength(1);

    const reports = await autosave.flush(DOC);

    expect(reports[0]?.outcome).toBe('saved');
    expect(writer.bodies).toEqual(['b', 'b']);
    // The failed write never moved the revision, so the retry is based on the same one.
    expect(writer.calls[1]?.expectedRevision).toBe(2);
    expect(autosave.status(DOC)).toMatchObject({ dirty: false, lastError: null });
  });

  it('a failed flush arms no retry of its own', async () => {
    // §9 says the *next* flush retries and names no interval; arming one here would loop against a full store.
    const { autosave, clock, writer, typed } = harness([fail(new Error('nope'))]);
    typed();
    await clock.advance(DEBOUNCE);
    expect(writer.calls).toHaveLength(1);

    await clock.advance(60_000);

    expect(writer.calls).toHaveLength(1);
    expect(clock.armed).toBe(0);
    expect(autosave.status(DOC).dirty).toBe(true);
  });
});

describe('§4 — a failed write keeps the newest body, not the one that failed', () => {
  // These hold the write open, edit under it, and only then fail it: a scripted `fail` fires before the caller gets control back.
  it('does not discard a body typed while the write was in flight', async () => {
    const boom = new Error('quota exceeded');
    const { autosave, clock, writer, typed } = harness([HOLD]);
    typed();
    await clock.advance(DEBOUNCE);
    expect(writer.bodies).toEqual(['b']);

    autosave.noteEdit(DOC, 'c');
    writer.rejectHeld(0, boom);
    await settle();

    // Not 'error': that state means "no retry is armed", and the mid-flight edit armed its own window.
    expect(autosave.status(DOC)).toMatchObject({ state: 'pending', dirty: true, lastError: boom });
    expect(clock.armed).toBe(1);

    await clock.advance(DEBOUNCE);

    expect(writer.bodies).toEqual(['b', 'c']);
    // Revision 0, the one the failed write carried too: storage did not move, so there is nothing to rebase onto.
    expect(writer.calls[1]?.expectedRevision).toBe(0);
    expect(autosave.status(DOC).dirty).toBe(false);
  });

  it('does not discard it on the conflict path either', async () => {
    // Both writes conflict, so the one that carries `c` is what tells the two rules apart.
    const conflict = new RevisionConflictError(DOC, 0, 9);
    const { autosave, writer, typed } = harness([HOLD, fail(conflict), fail(conflict)]);
    typed();

    const first = autosave.flush(DOC);
    await settle();
    expect(writer.bodies).toEqual(['b']);

    autosave.noteEdit(DOC, 'c');
    writer.rejectHeld(0, conflict);
    const [failed] = await first;

    expect(failed?.outcome).toBe('conflict');
    expect(autosave.status(DOC)).toMatchObject({ state: 'conflict', dirty: true, lastError: conflict });

    const [again] = await autosave.flush(DOC);
    expect(again?.outcome).toBe('conflict');
    expect(writer.bodies).toEqual(['b', 'c']);
    expect(writer.calls.map((call) => call.expectedRevision)).toEqual([0, 0]);
    expect(autosave.status(DOC)).toMatchObject({ state: 'conflict', dirty: true });
  });

  it('restores the failed body when nothing newer arrived, and arms nothing', async () => {
    // The restore is conditional: a keystroke-free failure still puts its own body back and still says 'error'.
    const { autosave, clock, writer, typed } = harness([fail(new Error('quota exceeded'))]);
    typed();

    await clock.advance(DEBOUNCE);
    await settle();

    expect(autosave.status(DOC)).toMatchObject({ state: 'error', dirty: true });
    expect(clock.armed).toBe(0);

    await autosave.flush(DOC);

    expect(writer.bodies).toEqual(['b', 'b']);
  });

  it('keeps a mid-flight edit that undid the failed write, which contains none of it', async () => {
    // The rule is recency, not containment: only this shrinking edit tells the two rules apart.
    const boom = new Error('quota exceeded');
    const { autosave, clock, writer, typed } = harness([HOLD]);
    typed('bbbb');
    await clock.advance(DEBOUNCE);
    expect(writer.bodies).toEqual(['bbbb']);

    // The undo: back to exactly what storage holds.
    autosave.noteEdit(DOC, 'a');
    writer.rejectHeld(0, boom);
    await settle();

    expect(autosave.status(DOC)).toMatchObject({ state: 'pending', dirty: true, lastError: boom });

    await clock.advance(DEBOUNCE);

    // No second transaction: the document is back to what is stored, so `bbbb` is never sent, and `clean` sits beside `lastError`.
    expect(writer.bodies).toEqual(['bbbb']);
    expect(autosave.status(DOC)).toMatchObject({ state: 'clean', dirty: false, lastError: boom });
  });
});

describe('§9 — the revision the flush carries', () => {
  it('sends the revision the document was opened at', async () => {
    const { clock, writer, typed } = harness();
    typed('b', 4);

    await clock.advance(DEBOUNCE);
    expect(writer.calls[0]?.expectedRevision).toBe(4);
  });

  it('takes the next revision from the store and never counts for itself', async () => {
    const { autosave, clock, writer, typed } = harness([{ kind: 'ok', revision: 41 }]);
    typed('b', 4);
    await clock.advance(DEBOUNCE);

    expect(autosave.status(DOC).revision).toBe(41);

    autosave.noteEdit(DOC, 'c');
    await clock.advance(DEBOUNCE);
    expect(writer.calls[1]?.expectedRevision).toBe(41);
  });

  it('refuses to save a document that was never opened', () => {
    const { autosave } = harness();
    expect(() => autosave.noteEdit('n_not_open', 'x')).toThrow(/never opened/);
  });

  it.each(['write', 'reseat', 'open'] as const)('publishes the retained revision conflict until %s clears it', async (resolution) => {
    const conflict = new RevisionConflictError(DOC, 3, 9);
    const { autosave, typed } = harness([fail(conflict), { kind: 'ok', revision: 10 }]);
    const causes: unknown[] = [];
    const conflicts: boolean[] = [];
    autosave.subscribe((event) => { causes.push(event.status.lastError); });
    autosave.subscribe((event) => { conflicts.push(event.status.revisionConflict); });
    expect(autosave.status(DOC).revisionConflict).toBe(false);
    typed('b', 3);
    await autosave.flush(DOC);
    expect(autosave.status(DOC)).toMatchObject({ state: 'conflict', lastError: conflict, revisionConflict: true });
    autosave.noteEdit(DOC, 'a');
    expect(autosave.status(DOC)).toMatchObject({ state: 'pending', lastError: conflict });
    expect(causes.at(-1)).toBe(conflict);
    expect((await autosave.flush(DOC))[0]?.outcome).toBe('unchanged');
    expect(autosave.status(DOC)).toMatchObject({ state: 'clean', dirty: false, lastError: conflict, revisionConflict: true });
    expect(conflicts.at(-1)).toBe(true);
    expect(autosave.status(DOC).lastError).toBeInstanceOf(RevisionConflictError);
    expect(causes.at(-1)).toBe(conflict);
    const resolve = {
      write: async () => {
        autosave.noteEdit(DOC, 'resolved');
        await autosave.flush(DOC);
      },
      reseat: () => autosave.reseat(DOC, { body: 'resolved', revision: 9 }),
      open: () => autosave.open(DOC, { body: 'resolved', revision: 9 }),
    };
    await resolve[resolution]();
    expect(autosave.status(DOC)).toMatchObject({ state: 'clean', dirty: false, lastError: null, revisionConflict: false });
    expect(causes.at(-1)).toBe(null);
    expect(conflicts.at(-1)).toBe(false);
  });

  it('reports a conflict as a conflict, keeps the body, and retries nothing', async () => {
    // Re-sending the same expectedRevision can only conflict again: both attempts below carry the same number.
    const conflict = new RevisionConflictError(DOC, 3, 9);
    const { autosave, clock, writer, typed } = harness([fail(conflict), fail(conflict)]);
    typed('b', 3);
    await clock.advance(DEBOUNCE);

    const first = await autosave.flush(DOC);
    expect(first[0]?.outcome).toBe('conflict');
    expect(writer.calls.map((call) => call.expectedRevision)).toEqual([3, 3]);
    // The text is still only in memory, and nothing is scheduled to lose it.
    expect(autosave.status(DOC).dirty).toBe(true);
    expect(autosave.dirtyDocIds()).toEqual([DOC]);
    expect(clock.armed).toBe(0);
  });
});

describe('§4 — re-opening a document is an editor remount, not a re-seed', () => {
  const FOREIGN = { body: 'someone else got here first', revision: 7 };

  it('keeps a pending body, and the revision it is based on, across a remount', async () => {
    // A re-seed under a pending body would guard the next flush against a revision the document was never loaded at.
    const { autosave, clock, writer, typed } = harness();
    typed();

    autosave.open(DOC, FOREIGN);

    expect(autosave.status(DOC).dirty).toBe(true);
    await clock.advance(DEBOUNCE);

    expect(writer.calls.map((call) => [call.body, call.expectedRevision])).toEqual([['b', 0]]);
    expect(autosave.status(DOC).revision).toBe(1);
  });

  it('ignores a re-open while a write is in flight', async () => {
    const { autosave, clock, writer, typed } = harness([HOLD]);
    typed();
    await clock.advance(DEBOUNCE);
    expect(autosave.status(DOC).state).toBe('saving');

    autosave.open(DOC, FOREIGN);

    expect(autosave.status(DOC)).toMatchObject({ state: 'saving', revision: 0, dirty: true });

    writer.settleHeld(0, { revision: 1, changed: true });
    await settle();

    expect(autosave.status(DOC)).toMatchObject({ state: 'clean', revision: 1, dirty: false });
  });

  it('a write that fails after a refused re-open cannot write its body over the new revision', async () => {
    // Without the guard the next flush would write old text against somebody else's write: `expectedRevision` is the assertion.
    const { autosave, clock, writer, typed } = harness([HOLD]);
    typed();
    await clock.advance(DEBOUNCE);

    autosave.open(DOC, FOREIGN);
    writer.rejectHeld(0, new Error('quota exceeded'));
    await settle();

    expect(autosave.status(DOC)).toMatchObject({ revision: 0, state: 'error', dirty: true });

    const [report] = await autosave.flush(DOC);

    // The retry succeeds only because the fake store is happy; a real store answers with the conflict instead of claiming 7.
    expect(report?.outcome).toBe('saved');
    expect(writer.calls.map((call) => [call.body, call.expectedRevision])).toEqual([['b', 0], ['b', 0]]);
  });

  it('re-seeds a document that has nothing outstanding, body included', async () => {
    const { autosave, clock, writer } = harness();
    autosave.open(DOC, { body: 'a', revision: 0 });
    await clock.advance(DEBOUNCE);
    expect(autosave.status(DOC).revision).toBe(0);

    autosave.open(DOC, { body: 'restored from a snapshot', revision: 5 });
    expect(autosave.status(DOC)).toMatchObject({ state: 'clean', dirty: false, revision: 5, lastError: null });

    // Typing back exactly what the re-open says is stored is not a mutation.
    autosave.noteEdit(DOC, 'restored from a snapshot');
    await clock.advance(DEBOUNCE);
    expect(writer.calls).toHaveLength(0);
  });
});

describe('§9 — one write in flight per document', () => {
  it('never starts a second write while one is running', async () => {
    // A second write would carry the revision the first is about to replace, and conflict with itself.
    const { autosave, clock, writer, typed } = harness([HOLD]);
    typed();
    await clock.advance(DEBOUNCE);
    expect(writer.calls).toHaveLength(1);

    autosave.noteEdit(DOC, 'c');
    await clock.advance(DEBOUNCE);

    expect(writer.calls).toHaveLength(1);
    expect(writer.peakConcurrency).toBe(1);
  });

  it('writes a mid-flight edit against the revision the running write produced', async () => {
    const { autosave, clock, writer, typed } = harness([HOLD]);
    typed();
    await clock.advance(DEBOUNCE);

    autosave.noteEdit(DOC, 'c');
    await clock.advance(DEBOUNCE);
    writer.settleHeld(0, { revision: 1, changed: true });
    await settle();

    expect(writer.calls).toHaveLength(2);
    // Revision 1, not 0: the pending body was typed on top of a write that has now committed.
    expect(writer.calls[1]).toMatchObject({ body: 'c', expectedRevision: 1 });
    expect(autosave.status(DOC).dirty).toBe(false);
  });

  it('still writes a body whose debounce expired during a slow write', async () => {
    // The window closed while the store was busy, so the body must go out when the running write settles.
    const { autosave, clock, writer, typed } = harness([HOLD]);
    typed();
    await clock.advance(DEBOUNCE);

    autosave.noteEdit(DOC, 'c');
    await clock.advance(DEBOUNCE);
    expect(writer.calls).toHaveLength(1);

    writer.settleHeld(0, { revision: 1, changed: true });
    await settle();

    expect(writer.bodies).toEqual(['b', 'c']);
    expect(autosave.dirtyDocIds()).toEqual([]);
  });

  it('a pagehide during a slow write neither starts a second one nor drops the edit', async () => {
    // The lifecycle flush waits for the write in flight, then writes against the revision it produced.
    const { autosave, clock, writer, typed, signal } = harness([HOLD, HOLD]);
    typed();
    await clock.advance(DEBOUNCE);
    expect(writer.calls).toHaveLength(1);

    autosave.noteEdit(DOC, 'c');
    await signal('pagehide');

    expect(writer.peakConcurrency).toBe(1);
    expect(writer.bodies).toEqual(['b']);
    expect(autosave.status(DOC).dirty).toBe(true);

    writer.settleHeld(0, { revision: 1, changed: true });
    await settle();
    expect(writer.bodies).toEqual(['b', 'c']);
    expect(writer.calls[1]?.expectedRevision).toBe(1);
    expect(autosave.status(DOC).dirty).toBe(true);

    writer.settleHeld(1, { revision: 2, changed: true });
    await settle();

    expect(autosave.status(DOC)).toMatchObject({ revision: 2, dirty: false });
    expect(autosave.dirtyDocIds()).toEqual([]);
  });

  it('a lifecycle flush waits for the write already in flight', async () => {
    // `flush()` is what a close-if-dirty check awaits, so it must not resolve while an edit is still only in memory.
    const { autosave, clock, writer, typed } = harness([HOLD]);
    typed();
    await clock.advance(DEBOUNCE);
    expect(writer.calls).toHaveLength(1);

    let settled = false;
    const flushing = autosave.flush().then(() => {
      settled = true;
    });
    await settle();
    expect(settled).toBe(false);
    expect(autosave.status(DOC).dirty).toBe(true);

    writer.settleHeld(0, { revision: 1, changed: true });
    await flushing;

    expect(settled).toBe(true);
    expect(autosave.status(DOC)).toMatchObject({ revision: 1, dirty: false });
  });
});

describe('§4 — the debounce over the real runtime store', () => {
  const STORED = 'The ferry was late, as always.';
  const EDITED = 'The ferry was three hours early.';

  /** A project in the runtime store with one scene, and an autosave over the store. */
  async function storedProject(signals?: AutosaveOptions['signals']) {
    const factory = new MemoryIndexedDb();
    const store = await openTestStore(factory, DB);
    const state = projectWith({ now: OPENED, projectId: PROJECT, nodes: [{ id: DOC, title: 'The Landing', body: STORED }] });
    await writeProjectState(store, state, { now: OPENED });
    const clock = new ManualClock();
    const autosave = createAutosave({ projectId: PROJECT, source: 'store', store, clock, signals });
    const stored = async () => readProjectState(store, PROJECT);
    return { factory, clock, autosave, stored };
  }

  it('a debounced edit lands in the store with a bumped revision', async () => {
    // Read through the store's own path and off the raw rows, so a read-path bug cannot hide a write that did not land.
    const { factory, clock, autosave, stored } = await storedProject();
    autosave.open(DOC, { body: STORED, revision: 0 });
    autosave.noteEdit(DOC, EDITED);

    await clock.advance(DEBOUNCE - 1);
    expect(getBody(await stored(), DOC)).toBe(STORED);

    await clock.advance(1);
    await settle();

    const reloaded = await stored();
    expect(getBody(reloaded, DOC)).toBe(EDITED);
    expect(getRevision(reloaded, DOC)).toBe(1);
    expect(autosave.status(DOC).revision).toBe(1);
    expect(factory.rawRecords(DB, 'documents')).toHaveLength(1);
  });

  it('a flush that fails part-way leaves the stored body and revision untouched', async () => {
    // §9: "IndexedDB atomicity makes partial writes impossible", and the body is still in memory afterwards.
    const { factory, clock, autosave, stored } = await storedProject();
    const before = factory.rawRecords(DB, 'documents');

    autosave.open(DOC, { body: STORED, revision: 0 });
    autosave.noteEdit(DOC, EDITED);
    factory.abortAfterWrites(0);
    await clock.advance(DEBOUNCE);
    await settle();

    const reloaded = await stored();
    expect(getBody(reloaded, DOC)).toBe(STORED);
    expect(getRevision(reloaded, DOC)).toBe(0);
    expect(factory.rawRecords(DB, 'documents')).toEqual(before);
    expect(autosave.status(DOC).dirty).toBe(true);
    expect(autosave.dirtyDocIds()).toEqual([DOC]);
  });

  it('dispose cancels the pending window and detaches the lifecycle listeners', async () => {
    const visibility = new EventTarget();
    const page = new EventTarget();
    const { clock, autosave, stored } = await storedProject(domFlushSignals({ visibility, page }));

    autosave.open(DOC, { body: 'a', revision: 0 });
    autosave.noteEdit(DOC, 'b');
    autosave.dispose();

    await clock.advance(60_000);
    visibility.dispatchEvent(new Event('visibilitychange'));
    page.dispatchEvent(new Event('pagehide'));
    await settle();

    expect(getBody(await stored(), DOC)).toBe(STORED);
    expect(clock.armed).toBe(0);
  });
});

describe('§9 — a rebase onto the stored body is not a write (reseat)', () => {
  it('drops the unsaved body, and writes nothing for it even after its window would have run out', async () => {
    const { autosave, clock, writer, typed } = harness();
    typed();

    await autosave.reseat(DOC, { body: 'c', revision: 0 });
    await clock.advance(DEBOUNCE * 2);

    expect(writer.calls).toHaveLength(0);
    expect(autosave.pendingBodyOf(DOC)).toBeNull();
    expect(autosave.status(DOC)).toMatchObject({ state: 'clean', dirty: false, revision: 0 });
    expect(clock.armed).toBe(0);
  });

  it('rebases to the revision it is given, so the next edit is written against that revision', async () => {
    const { autosave, clock, writer, typed } = harness();
    typed('b', 4);

    await autosave.reseat(DOC, { body: 'c', revision: 9 });
    autosave.noteEdit(DOC, 'd');
    await clock.advance(DEBOUNCE);

    expect(writer.calls).toEqual([expect.objectContaining({ body: 'd', expectedRevision: 9 })]);
  });

  it('a revision older than the one the wait settled on does not move the base back, and the rebased body is the stored one', async () => {
    // The caller's 4 is stale: the held write settles at 5, the store's number. Afterwards typing `c` again is no change.
    const { autosave, clock, writer, typed } = harness([HOLD]);
    typed('b', 4);
    await clock.advance(DEBOUNCE);
    expect(writer.calls).toHaveLength(1);

    const rebase = autosave.reseat(DOC, { body: 'c', revision: 4 });
    writer.settleHeld(0, { revision: 5, changed: true });
    await rebase;

    expect(autosave.status(DOC)).toMatchObject({ dirty: false, revision: 5 });
    autosave.noteEdit(DOC, 'c');
    await clock.advance(DEBOUNCE);
    expect(writer.calls).toHaveLength(1);
  });

  it('names the revision in its type, so a rebase cannot leave the base behind the store', () => {
    const { autosave } = harness();
    // The compile-time half of the contract: `tsc` fails here if `revision` ever becomes optional again.
    const withoutRevision = (): Promise<void> =>
      // @ts-expect-error a rebase names the revision the store holds for the body it is given
      autosave.reseat(DOC, { body: 'c' });
    expect(typeof withoutRevision).toBe('function');
  });

  it('waits out a write in flight, and the settle of that write does not undo the rebase', async () => {
    // A rebase that landed before the settle would be undone, and the next edit written against 5 rather than 7.
    const { autosave, clock, writer, typed } = harness([HOLD]);
    typed('b', 4);
    await clock.advance(DEBOUNCE);

    const rebase = autosave.reseat(DOC, { body: 'c', revision: 7 });
    writer.settleHeld(0, { revision: 5, changed: true });
    await rebase;

    expect(autosave.status(DOC)).toMatchObject({ dirty: false, revision: 7 });
    autosave.noteEdit(DOC, 'e');
    await clock.advance(DEBOUNCE);
    expect(writer.calls.at(-1)).toEqual(expect.objectContaining({ body: 'e', expectedRevision: 7 }));
  });

  it('discards an edit typed during the wait, even when its window ran out before the write settled', async () => {
    // Without the flush guard the settle would start a write of the very body the rebase is discarding.
    const { autosave, clock, writer, typed } = harness([HOLD]);
    typed('b', 4);
    await clock.advance(DEBOUNCE);

    const rebase = autosave.reseat(DOC, { body: 'c', revision: 7 });
    autosave.noteEdit(DOC, 'x');
    await clock.advance(DEBOUNCE);
    writer.settleHeld(0, { revision: 5, changed: true });
    await rebase;

    expect(writer.calls).toHaveLength(1);
    expect(autosave.pendingBodyOf(DOC)).toBeNull();
    expect(autosave.status(DOC)).toMatchObject({ dirty: false, revision: 7 });
  });

  it('clears the failure of a write whose body the rebase replaces, since nothing is left to retry', async () => {
    const boom = new Error('quota exceeded');
    const { autosave, clock, typed } = harness([fail(boom)]);
    typed();
    await clock.advance(DEBOUNCE);
    expect(autosave.status(DOC)).toMatchObject({ state: 'error', dirty: true, lastError: boom });

    await autosave.reseat(DOC, { body: 'c', revision: 0 });

    expect(autosave.status(DOC)).toMatchObject({ state: 'clean', dirty: false, lastError: null });
  });

  it('refuses a document it was never told about, because it has no stored state to rebase', async () => {
    const { autosave } = harness();
    await expect(autosave.reseat(DOC, { body: 'c', revision: 1 })).rejects.toThrow(/never opened/);
  });
});

describe('§9 — the unsaved body, and the body a notice carries', () => {
  it('pendingBodyOf names the body waiting for a write, and nothing once that body is being stored', async () => {
    const { autosave, clock, writer } = harness([HOLD]);
    autosave.open(DOC, { body: 'a', revision: 0 });
    expect(autosave.pendingBodyOf(DOC)).toBeNull();

    autosave.noteEdit(DOC, 'b');
    expect(autosave.pendingBodyOf(DOC)).toBe('b');

    await clock.advance(DEBOUNCE);
    // Taken by the write in flight: it is being stored, so it is no longer waiting.
    expect(writer.calls).toHaveLength(1);
    expect(autosave.pendingBodyOf(DOC)).toBeNull();

    writer.settleHeld(0, { revision: 1, changed: true });
    await settle();
    expect(autosave.pendingBodyOf(DOC)).toBeNull();
  });

  it('names the body back after a failed write, which kept it', async () => {
    const { autosave, clock, typed } = harness([fail(new Error('nope'))]);
    typed();
    await clock.advance(DEBOUNCE);

    expect(autosave.pendingBodyOf(DOC)).toBe('b');
  });

  it('carries the body on every notice: the seed, the edit, the write, and the rebase', async () => {
    const { autosave, clock, typed } = harness();
    const bodies: string[] = [];
    autosave.subscribe((event) => bodies.push(event.body));

    typed();
    await clock.advance(DEBOUNCE);
    await autosave.reseat(DOC, { body: 'c', revision: 1 });

    // seed, edit, saving, saved, rebase: the body each notice reports is the one the scheduler holds then.
    expect(bodies).toEqual(['a', 'b', 'b', 'b', 'c']);
  });

  it('a notice during a write carries the newer edit, not the body being written', async () => {
    const { autosave, clock, writer, typed } = harness([HOLD]);
    const bodies: string[] = [];
    autosave.subscribe((event) => bodies.push(event.body));
    typed();
    await clock.advance(DEBOUNCE);

    autosave.noteEdit(DOC, 'c');
    expect(bodies.at(-1)).toBe('c');

    writer.settleHeld(0, { revision: 1, changed: true });
    await settle();
    expect(bodies.at(-1)).toBe('c');
  });
});

describe('§9 — the body is produced when the write needs it, not when the keystroke arrives', () => {
  it('calls the producer once for a window of edits, and writes the newest text', async () => {
    const { autosave, clock, writer } = harness();
    autosave.open(DOC, { body: 'a', revision: 0 });

    let renders = 0;
    let text = 'a';
    for (let i = 0; i < 12; i += 1) {
      text = `keystroke ${i}`;
      autosave.noteEdit(DOC, () => {
        renders += 1;
        return text;
      });
      await clock.advance(50);
    }
    await clock.advance(DEBOUNCE);

    expect(renders).toBe(1);
    expect(writer.bodies).toEqual(['keystroke 11']);
  });

  it('writes the text as it is when the window closes, not the text of the first keystroke', async () => {
    const { clock, writer, typed } = harness();
    let text = 'a';
    typed(() => text);
    text = 'typed after the edit';

    await clock.advance(DEBOUNCE);

    expect(writer.calls[0]?.body).toBe('typed after the edit');
  });

  it('gives each document the body of its own editor, so switching documents does not cross them', async () => {
    const { autosave, clock, writer } = harness();
    const second = 'n_2KD4RP8X1W6';
    autosave.open(DOC, { body: 'a', revision: 0 });
    autosave.open(second, { body: 'x', revision: 0 });

    // Two editors, one on screen at a time: each producer reads its own, not "the editor on screen".
    const scene = { text: 'scene text' };
    const chapter = { text: 'chapter text' };
    autosave.noteEdit(DOC, () => scene.text);
    autosave.noteEdit(second, () => chapter.text);

    await clock.advance(DEBOUNCE);

    const written = new Map(writer.calls.map((call) => [call.docId, call.body]));
    expect(written.get(DOC)).toBe('scene text');
    expect(written.get(second)).toBe('chapter text');
  });

  it('writes the last text the editor had, when the editor is gone before the window closes', async () => {
    const { clock, writer, typed } = harness();
    // An editor torn down before the window closes hands over the last text it had.
    let live = 'first';
    let captured = 'first';
    let alive = true;
    typed(() => (alive ? live : captured));

    live = 'second';
    captured = live;
    alive = false;

    await clock.advance(DEBOUNCE);

    expect(writer.calls[0]?.body).toBe('second');
  });

  it('flushes a producer on a lifecycle signal, without waiting out the debounce', async () => {
    const { signal, writer, typed } = harness();
    typed(() => 'typed text');

    await signal();

    expect(writer.bodies).toEqual(['typed text']);
  });

  it('names the pending body back, and the flush writes that same text', async () => {
    const { autosave, clock, writer, typed } = harness();
    let renders = 0;
    typed(() => {
      renders += 1;
      return 'produced body';
    });

    expect(autosave.pendingBodyOf(DOC)).toBe('produced body');
    expect(renders).toBe(1);

    await clock.advance(DEBOUNCE);
    expect(writer.calls[0]?.body).toBe('produced body');
    // Not asked again: the flush writes what was already produced.
    expect(renders).toBe(1);
  });

  it('a producer that fails writes nothing, and the edit stays where it is', async () => {
    const { autosave, clock, writer, typed } = harness();
    typed(flakyProducer(Infinity, '', 'the editor is gone').produce);

    await clock.advance(DEBOUNCE);

    expect(writer.calls).toHaveLength(0);
    // The one retry is armed, so a flush *is* scheduled, and the failure is on `lastError`.
    expect(autosave.status(DOC)).toMatchObject({ state: 'pending', dirty: true });
    expect(autosave.status(DOC).lastError).toBeInstanceOf(Error);
  });

  it('a body asked for before the text moves is the body the write sends', async () => {
    // The editor reads the pending body before a foreign change lands, so the write sends what the user typed.
    const { autosave, clock, writer, typed } = harness();
    const editor = { text: 'the user’s text' };
    typed(() => editor.text);

    expect(autosave.pendingBodyOf(DOC)).toBe('the user’s text');
    editor.text = 'the agent’s text';

    await clock.advance(DEBOUNCE);

    expect(writer.bodies).toEqual(['the user’s text']);
  });

  it('a producer that fails is retried once, and the retry sends the text', async () => {
    // A failed producer is the editor's text failing to be read, and the next attempt may well succeed.
    const { autosave, clock, writer, typed } = harness();
    typed(flakyProducer(1).produce);

    await clock.advance(DEBOUNCE);

    expect(writer.calls).toHaveLength(0);
    // `pending`, not `error`: the retry is armed, and the failure is on `lastError`.
    expect(autosave.status(DOC)).toMatchObject({ state: 'pending', dirty: true });
    expect(autosave.status(DOC).lastError).toBeInstanceOf(Error);

    await clock.advance(DEBOUNCE);

    expect(writer.bodies).toEqual(['typed text']);
    expect(autosave.status(DOC)).toMatchObject({ state: 'clean', dirty: false, lastError: null });
  });

  it('a producer that keeps failing is not retried forever', async () => {
    const { autosave, clock, writer, typed } = harness();
    const producer = flakyProducer(Infinity, '', 'the editor is gone');
    typed(producer.produce);

    await clock.advance(DEBOUNCE * 10);

    expect(producer.calls()).toBe(2);
    expect(writer.calls).toHaveLength(0);
    expect(clock.armed).toBe(0);
    // The retry is spent, so nothing is scheduled and the failure stands.
    expect(autosave.status(DOC)).toMatchObject({ state: 'error', dirty: true });
  });

  it('an explicit flush asks a failed producer again, once the budget is spent', async () => {
    // The budget bounds the window's own retry; a flush a caller asked for is §4's last chance to store the text.
    const { autosave, clock, writer, typed } = harness();
    const producer = flakyProducer(2);
    typed(producer.produce);

    await clock.advance(DEBOUNCE * 2);

    expect(producer.calls()).toBe(2);
    expect(writer.calls).toHaveLength(0);
    expect(clock.armed).toBe(0);
    expect(autosave.status(DOC)).toMatchObject({ state: 'error', dirty: true });

    const reports = await autosave.flush(DOC);

    expect(producer.calls()).toBe(3);
    expect(reports[0]).toMatchObject({ outcome: 'saved', revision: 1 });
    expect(writer.bodies).toEqual(['typed text']);
    expect(autosave.status(DOC)).toMatchObject({ state: 'clean', dirty: false, lastError: null });
  });

  it('a lifecycle flush asks a failed producer again too', async () => {
    const { clock, signal, writer, typed } = harness();
    const producer = flakyProducer(2);
    typed(producer.produce);

    await clock.advance(DEBOUNCE * 2);
    expect(producer.calls()).toBe(2);
    expect(writer.calls).toHaveLength(0);

    await signal();

    expect(producer.calls()).toBe(3);
    expect(writer.bodies).toEqual(['typed text']);
  });

  it('a new edit gives a failed producer its one retry again', async () => {
    const { autosave, clock, writer, typed } = harness();
    const failing = flakyProducer(Infinity, '', 'the editor is gone');
    typed(failing.produce);
    await clock.advance(DEBOUNCE * 2);
    expect(failing.calls()).toBe(2);

    // A new edit is a new chance; its producer fails once too, so what writes the text is the new edit's own retry.
    const again = flakyProducer(1, 'typed text', 'the editor is gone');
    autosave.noteEdit(DOC, again.produce);
    await clock.advance(DEBOUNCE);

    expect(writer.calls).toHaveLength(0);
    expect(failing.calls() + again.calls()).toBe(3);

    await clock.advance(DEBOUNCE);

    expect(writer.bodies).toEqual(['typed text']);
  });

  it('a read of a producer that fails records the failure, and does not ask again', async () => {
    const { autosave, clock, writer, typed } = harness();
    const producer = flakyProducer(Infinity, '', 'the editor is gone');
    typed(producer.produce);

    const noticed: AutosaveState[] = [];
    autosave.subscribe((event) => noticed.push(event.status.state));

    // A read produces the body or answers null; a failure is recorded, but the *state* is the flush's.
    expect(autosave.pendingBodyOf(DOC)).toBeNull();
    expect(producer.calls()).toBe(1);
    expect(autosave.status(DOC).lastError).toBeInstanceOf(Error);
    expect(autosave.status(DOC)).toMatchObject({ state: 'pending', dirty: true });
    expect(noticed).toEqual(['pending']);

    // Not asked again by a read, and not told again: a notice per read would be a notice per keystroke.
    expect(autosave.pendingBodyOf(DOC)).toBeNull();
    expect(producer.calls()).toBe(1);
    expect(noticed).toEqual(['pending']);

    // The flush reports the failure in its own report, and arms the one retry.
    const reports = await autosave.flush(DOC);
    expect(reports[0]?.outcome).toBe('failed');
    expect(reports[0]?.error).toBeInstanceOf(Error);
    expect(clock.armed).toBe(1);
    expect(autosave.status(DOC)).toMatchObject({ state: 'pending', dirty: true });
    expect(writer.calls).toHaveLength(0);
    expect(autosave.status(DOC).lastError).toBeInstanceOf(Error);
  });

  it('a read during a write in flight does not say error over saving', async () => {
    const { autosave, clock, writer, typed } = harness([HOLD]);
    typed();
    await clock.advance(DEBOUNCE);
    expect(writer.calls).toHaveLength(1);

    autosave.noteEdit(DOC, flakyProducer(Infinity, '', 'the editor is gone').produce);
    expect(autosave.pendingBodyOf(DOC)).toBeNull();

    // `error` would say that no retry is armed, over a write that is running.
    expect(autosave.status(DOC).state).toBe('saving');
    expect(autosave.status(DOC).lastError).toBeInstanceOf(Error);
  });

  it('the notice of a failed producer is emitted with its retry already armed', async () => {
    const { autosave, clock, typed } = harness();
    typed(flakyProducer(Infinity, '', 'the editor is gone').produce);

    const noticed: { state: AutosaveState; armed: number }[] = [];
    autosave.subscribe((event) => noticed.push({ state: event.status.state, armed: clock.armed }));

    await clock.advance(DEBOUNCE);

    expect(noticed.at(-1)).toEqual({ state: 'pending', armed: 1 });
  });

  it('a producer that edits the document again does not lose that edit', async () => {
    const { autosave, clock, writer, typed } = harness();
    typed(() => {
      autosave.noteEdit(DOC, 'the newer edit');
      return 'the first edit';
    });

    await clock.advance(DEBOUNCE);

    // The write is about the edit the flush started with; the newer edit waits, and is written after it.
    expect(writer.bodies).toEqual(['the first edit']);
    expect(autosave.pendingBodyOf(DOC)).toBe('the newer edit');

    await clock.advance(DEBOUNCE);

    expect(writer.bodies).toEqual(['the first edit', 'the newer edit']);
  });

  it('a producer that flushes joins the flush that is running', async () => {
    const { autosave, clock, writer, typed } = harness();
    let asked = 0;
    typed(() => {
      asked += 1;
      void autosave.flush(DOC);
      return 'typed text';
    });

    await clock.advance(DEBOUNCE);

    expect(asked).toBe(1);
    expect(writer.bodies).toEqual(['typed text']);
    expect(writer.peakConcurrency).toBe(1);
  });

  it('a producer that edits the document and then fails does not fail the newer edit', async () => {
    // The failure belongs to the edit the producer was made for, not to the healthy edit that replaced it.
    const { autosave, clock, writer, typed } = harness();
    const newer = flakyProducer(0, 'the newer edit');
    typed(() => {
      autosave.noteEdit(DOC, newer.produce);
      throw new Error('the editor is mid-teardown');
    });

    await clock.advance(DEBOUNCE);

    expect(writer.calls).toHaveLength(0);
    expect(autosave.pendingBodyOf(DOC)).toBe('the newer edit');
    expect(newer.calls()).toBe(1);

    await clock.advance(DEBOUNCE);

    expect(writer.bodies).toEqual(['the newer edit']);
  });

  it('a producer that reseats the document writes nothing over the rebase', async () => {
    // A reseat is not a newer edit: the slot is the rebase's now, clean at the body it named.
    const { autosave, clock, writer, typed } = harness();
    typed(() => {
      void autosave.reseat(DOC, { body: 'the rebased body', revision: 1 });
      return 'the produced body';
    });

    await clock.advance(DEBOUNCE);

    expect(writer.calls).toHaveLength(0);
    expect(clock.armed).toBe(0);
    expect(autosave.status(DOC)).toMatchObject({ state: 'clean', dirty: false, revision: 1 });
    expect(autosave.pendingBodyOf(DOC)).toBeNull();
  });

  it('a producer that asks for the pending body does not run itself twice', async () => {
    const { autosave, clock, writer, typed } = harness();
    let renders = 0;
    let read: string | null = 'not read';
    typed(() => {
      renders += 1;
      read = autosave.pendingBodyOf(DOC);
      return 'typed text';
    });

    await clock.advance(DEBOUNCE);

    expect(renders).toBe(1);
    expect(read).toBeNull();
    expect(writer.bodies).toEqual(['typed text']);
    expect(writer.peakConcurrency).toBe(1);
  });

  it('a notice after a write carries the body that was written, when a newer edit replaced the producer', async () => {
    // A newer edit whose producer has not run yet has no body, so the written one is the newest the scheduler knows.
    const { autosave, clock, writer } = harness();
    autosave.open(DOC, { body: 'a', revision: 0 });
    const bodies: string[] = [];
    autosave.subscribe((event) => bodies.push(event.body));

    autosave.noteEdit(DOC, () => {
      autosave.noteEdit(DOC, () => 'the newer edit');
      return 'the first edit';
    });

    await clock.advance(DEBOUNCE);

    expect(writer.bodies).toEqual(['the first edit']);
    expect(bodies.at(-1)).toBe('the first edit');
  });

  it('a string body still works exactly as it did', async () => {
    const { clock, writer, typed } = harness();
    typed();

    await clock.advance(DEBOUNCE);

    expect(writer.bodies).toEqual(['b']);
  });
});

describe('§9 — a writer that throws is a failed write, not a save that never ends', () => {
  /** A writer that throws synchronously on its first call, then succeeds. */
  function throwingOnce(error: unknown) {
    let calls = 0;
    const write = (request: DocumentWriteRequest): Promise<WriteDocumentResult> => {
      calls += 1;
      if (calls === 1) throw error;
      return Promise.resolve({ revision: request.expectedRevision + 1, changed: true });
    };
    return { calls: () => calls, ...harness([], { write }) };
  }

  it('leaves the document failed with its body kept, rather than saving forever', async () => {
    const boom = new Error('connection closed');
    const { autosave, clock, typed } = throwingOnce(boom);
    typed();

    await clock.advance(DEBOUNCE);

    expect(autosave.status(DOC)).toMatchObject({ state: 'error', dirty: true, lastError: boom });
    expect(autosave.pendingBodyOf(DOC)).toBe('b');
    // The next flush stores the body the throw kept, against the revision that was never moved.
    const reports = await autosave.flush(DOC);
    expect(reports[0]).toMatchObject({ outcome: 'saved', revision: 1 });
    expect(autosave.status(DOC)).toMatchObject({ state: 'clean', dirty: false, lastError: null });
  });

  it('reports the throw as the failure of the flush that made it', async () => {
    const boom = new Error('connection closed');
    const { autosave, typed, calls } = throwingOnce(boom);
    typed();

    const reports = await autosave.flush(DOC);

    expect(reports[0]).toMatchObject({ outcome: 'failed', error: boom });
    expect(calls()).toBe(1);
  });
});
