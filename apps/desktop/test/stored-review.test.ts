/**
 * A stored review shown in place and kept true (apps/desktop/src/app/stored-review.ts, issue #439): what the pane asks when a document
 * that holds a pending review opens, and what it does while the writer resolves the marks.
 *
 * ## What is measured, and against what
 *
 * Every expectation about text is a body string this file wrote. `ACCEPTED` is what the store holds — the text with every pending change
 * kept — and `REJECTED` is what the document reads with both changes put back. The editor is a stand-in that answers the two projections
 * and records what the review asked of it, so a dispatch is seen as the call it is and a write is seen in the manifest the project holds.
 *
 * ## The controls
 *
 * - An entry's offsets are read from the text, never typed in: a stale entry is stale because the body moved, not because a number was wrong.
 * - The bar's review calls are the editor's behind a gate (`resolutionGate`): each resolution call is reported to the watch, which attaches
 *   to the gate when it starts. A notification of the review state is what every other change makes — the caret moving among the marks, a
 *   plain edit, the text replaced under the marks — and must write nothing.
 * - The store is modelled: a flush takes the body that is on screen when it is called and stores it when it answers, so its report names
 *   what the store holds. A held flush is a write that has not landed yet.
 * - The marks on screen are a generation. A resolution reports the generation it was made against, and a history transaction that changes
 *   a stored review's marks is told to the watch as the editor tells it (`onStoredHistory`).
 */
import { describe, expect, it, vi } from 'vitest';
import { REVIEW_CONTEXT_MAX, rejectedText, reviewEntryOf, type ReviewEntry } from '@caotang/review';
import type { ReviewApi, ReviewShowOutcome } from '@caotang/editor';

import {
  createStoredReviewQueue,
  openStoredReview,
  resolutionGate,
  reviewEntryFrom,
  samePendingReview,
  startStoredReview,
  type StoredReviewEditor,
  type StoredReviewFlushReport,
  type StoredReviewHistoryChange,
  type StoredReviewProject,
  type StoredReviewSeam,
  type StoredReviewWrite,
} from '../src/app/stored-review.js';

/** The stored body: the all-accepted text, with two words a redline replaced. */
const ACCEPTED = 'The harbour was silent and the tide was late.\n';
/** What the document reads with both suggestions rejected: the reviewer's own words. */
const REJECTED = 'The harbour was quiet and the tide was slow.\n';
const AUTHOR = 'A. Reviewer';
const DATE = '2026-01-05T09:00:00Z';

/** The entry a redline that reworded two words left against `ACCEPTED`: each replacement is a deletion and an insertion at one offset. */
function redline(): ReviewEntry {
  const silent = ACCEPTED.indexOf('silent');
  const late = ACCEPTED.indexOf('late');
  return {
    suggestions: [
      { id: 's1', kind: 'delete', at: silent, text: 'quiet', author: AUTHOR, date: DATE },
      { id: 's2', kind: 'insert', at: silent, text: 'silent', author: AUTHOR, date: DATE },
      { id: 's3', kind: 'delete', at: late, text: 'slow', author: AUTHOR, date: DATE },
      { id: 's4', kind: 'insert', at: late, text: 'late', author: AUTHOR, date: DATE },
    ],
    comments: [],
  };
}

/** The entry a redline that only added two words left against `ACCEPTED`. */
function inserted(): ReviewEntry {
  return {
    suggestions: [
      { id: 's1', kind: 'insert', at: ACCEPTED.indexOf('silent'), text: 'silent', author: AUTHOR, date: DATE },
      { id: 's2', kind: 'insert', at: ACCEPTED.indexOf('late'), text: 'late', author: AUTHOR, date: DATE },
    ],
    comments: [],
  };
}

/** The body text around a suggestion's place, as the review package keeps it: what stands before it, and what stands after it. */
function context(body: string, at: number, length: number): { before: string; after: string } {
  return { before: body.slice(Math.max(0, at - REVIEW_CONTEXT_MAX), at), after: body.slice(at + length, at + length + REVIEW_CONTEXT_MAX) };
}

/** What the stand-in editor holds: the two projections, how many marks are on screen, and what a call waits for. */
interface EditorState {
  accepted: string;
  rejected: string;
  pending: number;
  outcome?: ReviewShowOutcome;
  /** A call waits for this before it answers: nothing by default, a held promise where a test needs one to wait. */
  wait?: () => Promise<void>;
  /** The body the store holds for the document; a flush that lands makes it the body that was on screen when the flush was called. */
  stored?: string;
  /** How the store answers the next body write: it lands by default, and a write that does not land leaves the stored body as it was. */
  write?: 'saved' | 'unchanged' | 'skipped' | 'failed' | 'conflict';
  /** The generation of the stored review whose marks are on screen; 0 when none is. */
  generation?: number;
}

function makeEditor(initial: EditorState) {
  const state: EditorState = { stored: initial.accepted, generation: 1, ...initial };
  const listeners = new Set<() => void>();
  const heard = new Set<(change: StoredReviewHistoryChange) => void>();
  const calls: string[] = [];
  const show = vi.fn(async (rejectedBody: string, acceptedBody: string): Promise<ReviewShowOutcome> => {
    calls.push(`show ${rejectedBody} | ${acceptedBody}`);
    await state.wait?.();
    return state.outcome ?? { landed: 'suggestions', suggestions: state.pending };
  });
  // The body belongs to the write: it is taken when the flush is called and stored when the flush answers, as the store's scheduler does.
  const flush = vi.fn(async (): Promise<StoredReviewFlushReport[]> => {
    calls.push('flush');
    const body = state.accepted;
    await state.wait?.();
    const outcome = state.write ?? 'saved';
    if (outcome === 'saved') state.stored = body;
    return [{ docId: 'n_STORED0001', outcome, body: state.stored }];
  });
  /** A resolution call: it settles what the test set up in `state`, and answers how many suggestions that was. */
  const settle = (call: string, count: number): number => {
    calls.push(call);
    // The last mark leaves the screen, and the stored review they belonged to with it.
    if (state.pending === 0) state.generation = 0;
    return count;
  };
  const review: ReviewApi & StoredReviewSeam = {
    state: () => ({ pending: state.pending, byToolCall: [], current: null, selected: 0, position: 0 }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    accept: () => settle('accept', 1),
    reject: () => settle('reject', 1),
    acceptToolCall: () => settle('acceptToolCall', 0),
    rejectToolCall: () => settle('rejectToolCall', 0),
    acceptAll: () => settle('acceptAll', state.pending),
    rejectAll: () => settle('rejectAll', state.pending),
    next: () => {
      calls.push('next');
      return true;
    },
    previous: () => {
      calls.push('previous');
      return true;
    },
    rejectedBody: () => state.rejected,
    storedGeneration: () => state.generation ?? 0,
    onStoredHistory: (listener) => {
      heard.add(listener);
      return () => {
        heard.delete(listener);
      };
    },
  };
  const editor: StoredReviewEditor = { getContent: () => state.accepted, showReview: show, review, flush };
  return {
    editor,
    state,
    calls,
    show,
    flush,
    review,
    /** The review state changed, as the editor tells its subscribers. */
    notify: (): void => {
      for (const listener of [...listeners]) listener();
    },
    /** How many subscribers the review state holds. */
    watching: (): number => listeners.size,
    /** A history transaction changed a stored review's marks: the marks come back or go again, and the editor says so. */
    history: (direction: 'undo' | 'redo', next: { accepted: string; rejected: string; pending: number }): void => {
      const before = state.generation ?? 0;
      state.accepted = next.accepted;
      state.rejected = next.rejected;
      state.pending = next.pending;
      state.generation = next.pending > 0 ? 1 : 0;
      for (const listener of [...heard]) listener({ direction, before, after: state.generation });
    },
  };
}

/** A project that holds one document's entry, and records every write to it. */
function makeProject(stored: ReviewEntry | null) {
  let entry = stored;
  const set = vi.fn((next: ReviewEntry | null): StoredReviewWrite => {
    entry = next;
    return { ok: true };
  });
  const project: StoredReviewProject = { entry: () => entry, set };
  return { project, set, held: (): ReviewEntry | null => entry };
}

/** Lets everything the review started run to its end. */
const settle = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

/** A promise a test releases. */
function gate(): { readonly promise: Promise<void>; release: () => void } {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release: () => release() };
}

/** The sample document open with its redline on screen, and the review calls the pane hands the bar. */
async function openReview() {
  const editor = makeEditor({ accepted: ACCEPTED, rejected: REJECTED, pending: 2 });
  const stored = redline();
  const project = makeProject(stored);
  const gate = resolutionGate(editor.review);
  const watch = startStoredReview(editor.editor, project.project, ACCEPTED, gate);
  const review = gate.review;
  await settle();
  return { editor, project, stored, watch, review };
}

describe('opening a document that holds a review entry', () => {
  it('shows an entry that still matches the stored body, and writes nothing', async () => {
    const editor = makeEditor({ accepted: ACCEPTED, rejected: REJECTED, pending: 2 });
    const project = makeProject(redline());

    const watch = startStoredReview(editor.editor, project.project, ACCEPTED);
    await settle();

    expect(editor.show).toHaveBeenCalledExactlyOnceWith(REJECTED, ACCEPTED);
    expect(project.set).not.toHaveBeenCalled();
    // The watch holds no subscription to the review state: only a resolution call can make it write.
    expect(editor.watching()).toBe(0);
    watch.stop();
  });

  it('re-anchors an entry whose text moved, writes it back, and shows the review from where the text stands now', async () => {
    // A paragraph was written above the redline's words, so every offset behind it is wrong.
    const body = `It was dusk.\n\n${ACCEPTED}`;
    const editor = makeEditor({ accepted: body, rejected: 'It was dusk.\n\nThe harbour was  and the tide was .\n', pending: 2 });
    const project = makeProject(inserted());

    startStoredReview(editor.editor, project.project, body);
    await settle();

    expect(project.set).toHaveBeenCalledTimes(1);
    expect(project.set.mock.calls[0]?.[0]).toEqual({
      suggestions: [
        { id: 's1', kind: 'insert', at: body.indexOf('silent'), text: 'silent', ...context(body, body.indexOf('silent'), 'silent'.length), author: AUTHOR, date: DATE },
        { id: 's2', kind: 'insert', at: body.indexOf('late'), text: 'late', ...context(body, body.indexOf('late'), 'late'.length), author: AUTHOR, date: DATE },
      ],
      comments: [],
    });
    expect(editor.show).toHaveBeenCalledExactlyOnceWith('It was dusk.\n\nThe harbour was  and the tide was .\n', body);
  });

  it('drops an entry whose text is gone, and shows nothing', async () => {
    const body = 'The harbour was calm and the tide was early.\n';
    const editor = makeEditor({ accepted: body, rejected: body, pending: 0 });
    const project = makeProject(inserted());

    startStoredReview(editor.editor, project.project, body);
    await settle();

    expect(project.set).toHaveBeenCalledExactlyOnceWith(null);
    expect(editor.show).not.toHaveBeenCalled();
    expect(editor.watching()).toBe(0);
  });

  it('says what the entry could not place in the body, instead of dropping it in silence', async () => {
    // The scene was edited under the review: one suggestion's words are gone, and one comment's passage reads the same in two places.
    const body = 'The tide was late and the tide was early.\n';
    const editor = makeEditor({ accepted: body, rejected: body, pending: 0 });
    const project = makeProject({
      suggestions: [{ id: 's1', kind: 'insert', at: 0, text: 'silent', author: AUTHOR, date: DATE }],
      comments: [{ id: 'c1', at: 0, anchor: 'tide was', text: 'Is this the right word?', author: AUTHOR, date: DATE }],
    });
    const dropped = vi.fn();

    startStoredReview(editor.editor, project.project, body, null, createStoredReviewQueue(), dropped);
    await settle();

    expect(dropped).toHaveBeenCalledExactlyOnceWith({ suggestions: 1, comments: 1 });
    // Nothing is left to mark, so the entry is cleared and nothing is shown.
    expect(project.set).toHaveBeenCalledExactlyOnceWith(null);
    expect(editor.show).not.toHaveBeenCalled();
  });

  it('leaves the stored entry alone when the marks do not land, and starts nothing', async () => {
    const editor = makeEditor({ accepted: ACCEPTED, rejected: REJECTED, pending: 2, outcome: { landed: 'replaced', reason: 'no-layer' } });
    const project = makeProject(redline());

    startStoredReview(editor.editor, project.project, ACCEPTED);
    await settle();
    editor.notify();
    await settle();

    expect(editor.show).toHaveBeenCalledExactlyOnceWith(REJECTED, ACCEPTED);
    expect(project.set).not.toHaveBeenCalled();
    expect(editor.flush).not.toHaveBeenCalled();
    expect(editor.watching()).toBe(0);
  });

  it('does not show an entry that holds only comments: there is nothing to mark', async () => {
    const editor = makeEditor({ accepted: ACCEPTED, rejected: ACCEPTED, pending: 0 });
    const project = makeProject({ suggestions: [], comments: [{ id: 'c1', at: 0, anchor: 'The harbour', text: 'Is this the right port?', author: AUTHOR, date: DATE }] });

    startStoredReview(editor.editor, project.project, ACCEPTED);
    await settle();

    expect(editor.show).not.toHaveBeenCalled();
    expect(project.set).not.toHaveBeenCalled();
    expect(editor.watching()).toBe(0);
  });

  it('starts nothing for a document that holds no entry: the review layer is never asked for', async () => {
    const editor = makeEditor({ accepted: ACCEPTED, rejected: ACCEPTED, pending: 0 });
    const project = makeProject(null);

    const watch = startStoredReview(editor.editor, project.project, ACCEPTED);
    await settle();
    editor.notify();
    await settle();
    watch.stop();

    expect(editor.show).not.toHaveBeenCalled();
    expect(editor.flush).not.toHaveBeenCalled();
    expect(project.set).not.toHaveBeenCalled();
    expect(editor.watching()).toBe(0);
  });

  it('starts nothing when the document goes before the review lands', async () => {
    const landing = gate();
    const editor = makeEditor({ accepted: ACCEPTED, rejected: REJECTED, pending: 2, wait: () => landing.promise });
    const project = makeProject(redline());

    const watch = startStoredReview(editor.editor, project.project, ACCEPTED);
    watch.stop();
    landing.release();
    await settle();

    expect(project.set).not.toHaveBeenCalled();
    expect(editor.watching()).toBe(0);
  });
});

describe('keeping a stored entry true while the review is resolved', () => {
  it('recomputes the entry from the two projections after a resolution, and keeps who made each change', async () => {
    const { editor, project, review } = await openReview();

    // The first replacement is rejected: its old word is now the accepted text, and the second is still pending.
    const accepted = REJECTED.replace('slow', 'late');
    editor.state.accepted = accepted;
    editor.state.pending = 1;
    review.reject();
    await settle();

    expect(editor.calls).toEqual([`show ${REJECTED} | ${ACCEPTED}`, 'reject', 'flush']);
    expect(project.set).toHaveBeenCalledTimes(1);
    const written = project.set.mock.calls[0]?.[0] as ReviewEntry;
    expect(written.suggestions.map((suggestion) => [suggestion.kind, suggestion.text, suggestion.author, suggestion.date])).toEqual([
      ['delete', 'slow', AUTHOR, DATE],
      ['insert', 'late', AUTHOR, DATE],
    ]);
    expect(rejectedText(accepted, written)).toBe(REJECTED);
  });

  it('derives the entry only once the store holds the accepted text', async () => {
    const { editor, project, review } = await openReview();
    const writing = gate();
    editor.state.wait = () => writing.promise;
    editor.state.accepted = REJECTED.replace('slow', 'late');
    editor.state.pending = 1;

    review.reject();
    await settle();
    expect(editor.flush).toHaveBeenCalledTimes(1);
    expect(project.set).not.toHaveBeenCalled();

    writing.release();
    await settle();
    expect(project.set).toHaveBeenCalledTimes(1);
  });

  it('clears the entry when everything is accepted', async () => {
    const { editor, project, review } = await openReview();

    editor.state.rejected = ACCEPTED;
    editor.state.pending = 0;
    review.acceptAll();
    await settle();

    expect(project.set).toHaveBeenCalledExactlyOnceWith(null);
    expect(project.held()).toBeNull();
  });

  it('writes nothing for a change of the review state that no resolution made', async () => {
    // This one asks for no review call, so it holds with or without the gate the other cases resolve through.
    const editor = makeEditor({ accepted: ACCEPTED, rejected: REJECTED, pending: 2 });
    const stored = redline();
    const project = makeProject(stored);
    startStoredReview(editor.editor, project.project, ACCEPTED);
    await settle();

    // The text was replaced under the marks — an agent edit in the default mode, a rebase, a teardown: the marks are gone, and nothing was settled.
    const replaced = 'The harbour was calm and the tide was early.\n';
    editor.state.accepted = replaced;
    editor.state.rejected = replaced;
    editor.state.pending = 0;
    editor.notify();
    await settle();

    expect(editor.flush).not.toHaveBeenCalled();
    expect(project.set).not.toHaveBeenCalled();
    expect(project.held()).toBe(stored);
  });

  it('dispatches nothing for a plain edit that touches no suggestion, and leaves the entry to be re-anchored', async () => {
    const { editor, project, review } = await openReview();

    // A sentence typed above the redline moves every offset behind it, in both projections alike.
    editor.state.accepted = `It was dusk.\n\n${ACCEPTED}`;
    editor.state.rejected = `It was dusk.\n\n${REJECTED}`;
    editor.notify();
    // The caret moves from one suggestion to the other, and a resolution call settles none of them.
    review.next();
    review.acceptToolCall('turn-1');
    await settle();

    // The entry derived after that resolution holds the same pending changes at other offsets, so nothing is written.
    expect(editor.flush).toHaveBeenCalledTimes(1);
    expect(project.set).not.toHaveBeenCalled();
    expect(project.held()).toEqual(redline());
  });

  it('does not record a second resolution before its own body is stored: the newest revision is flushed first', async () => {
    const { editor, project, review } = await openReview();
    const first = gate();
    const second = gate();
    let writes = 0;
    editor.state.wait = () => (writes++ === 0 ? first.promise : second.promise);

    // The first suggestion is rejected, and the store has not answered yet.
    editor.state.accepted = REJECTED.replace('slow', 'late');
    editor.state.pending = 1;
    review.reject();
    await settle();
    expect(editor.flush).toHaveBeenCalledTimes(1);

    // The second is rejected while the first write is in flight, so the store still holds the first rejection only.
    editor.state.accepted = REJECTED;
    editor.state.rejected = REJECTED;
    editor.state.pending = 0;
    review.reject();
    expect(editor.flush).toHaveBeenCalledTimes(2);

    first.release();
    await settle();
    // The first write landed with the first rejection alone, so the manifest must still say that nothing was settled.
    expect(editor.state.stored).toBe(REJECTED.replace('slow', 'late'));
    expect(project.set).not.toHaveBeenCalled();

    second.release();
    await settle();
    await settle();
    expect(editor.state.stored).toBe(REJECTED);
    expect(project.set).toHaveBeenCalledExactlyOnceWith(null);
    expect(project.held()).toBeNull();
  });

  it('leaves the stored entry alone when the two projections cannot be read as a review', async () => {
    const editor = makeEditor({ accepted: ACCEPTED, rejected: ACCEPTED, pending: 0 });
    // More comments than a review may hold: the pair is refused, which is not an answer about the document.
    const comments = Array.from({ length: 501 }, (_, index) => ({ id: `c${index + 1}`, at: 0, anchor: '', text: `Note ${index + 1}.` }));
    const project = makeProject({ suggestions: [], comments });
    startStoredReview(editor.editor, project.project, ACCEPTED);
    await settle();
    // The entry holds no suggestion, so nothing was shown; the refusal is measured through the derivation itself.
    expect(reviewEntryFrom(ACCEPTED, ACCEPTED, project.held())).toBeUndefined();
    expect(editor.show).not.toHaveBeenCalled();
    expect(project.set).not.toHaveBeenCalled();
  });
});

describe('a resolution the store does not confirm', () => {
  it('keeps the entry when the body write conflicts, and finishes the resolution when a later write lands', async () => {
    const { editor, project, review, watch } = await openReview();
    editor.state.write = 'conflict';

    // The last suggestion is rejected while the store refuses the body: the store still holds the accepted text.
    editor.state.accepted = REJECTED;
    editor.state.rejected = REJECTED;
    editor.state.pending = 0;
    review.reject();
    await settle();

    expect(editor.state.stored).toBe(ACCEPTED);
    expect(project.set).not.toHaveBeenCalled();
    expect(project.held()).toEqual(redline());

    // The conflict is gone and the save is clean: the pane asks again, and the resolution finishes.
    editor.state.write = 'saved';
    watch.retry();
    await settle();

    expect(editor.flush).toHaveBeenCalledTimes(2);
    expect(project.set).toHaveBeenCalledExactlyOnceWith(null);
    expect(project.held()).toBeNull();
  });

  it('writes nothing when the store holds another body than the resolution left', async () => {
    const { editor, project, review } = await openReview();

    // A write this editor did not make holds the document: the flush answers, and what the store holds is not this resolution's body.
    editor.state.stored = 'The harbour was calm and the tide was early.\n';
    editor.state.write = 'unchanged';
    editor.state.accepted = REJECTED.replace('slow', 'late');
    editor.state.pending = 1;
    review.reject();
    await settle();

    expect(project.set).not.toHaveBeenCalled();
    expect(project.held()).toEqual(redline());
  });

  it('keeps a refused review.set for another try', async () => {
    const { editor, project, review, watch } = await openReview();
    project.set.mockReturnValueOnce({ ok: false, error: { code: 'io-error', message: 'The manifest could not be written.' } });

    editor.state.accepted = REJECTED.replace('slow', 'late');
    editor.state.pending = 1;
    review.reject();
    await settle();

    // The body is stored, but the manifest refused the write: the entry is still the old one.
    expect(project.set).toHaveBeenCalledTimes(1);
    expect(project.held()).toEqual(redline());

    watch.retry();
    await settle();

    expect(editor.flush).toHaveBeenCalledTimes(2);
    expect(project.set).toHaveBeenCalledTimes(2);
    expect(project.held()?.suggestions.map((suggestion) => suggestion.text)).toEqual(['slow', 'late']);
  });

  it('asks again though the writer typed since the resolution was captured', async () => {
    const { editor, project, review, watch } = await openReview();
    editor.state.write = 'conflict';

    // The first replacement is rejected while the store refuses the body.
    const settled = REJECTED.replace('slow', 'late');
    editor.state.accepted = settled;
    editor.state.pending = 1;
    review.reject();
    await settle();
    expect(project.set).not.toHaveBeenCalled();

    // The writer types a line above the review before the save is clean: the choice is still in the text, and it is asked for again.
    const typed = 'It was dusk.\n\n';
    editor.state.accepted = `${typed}${settled}`;
    editor.state.rejected = `${typed}${REJECTED}`;
    editor.state.write = 'saved';
    watch.retry();
    await settle();

    expect(editor.flush).toHaveBeenCalledTimes(2);
    expect(project.set).toHaveBeenCalledTimes(1);
    expect(project.held()?.suggestions.map((suggestion) => [suggestion.kind, suggestion.text, suggestion.author])).toEqual([
      ['delete', 'slow', AUTHOR],
      ['insert', 'late', AUTHOR],
    ]);
  });
});

describe('a resolution that is still on its way when the pane goes', () => {
  it('finishes the commit of a resolution made before the pane was stopped', async () => {
    const { editor, project, review, watch } = await openReview();
    const writing = gate();
    editor.state.wait = () => writing.promise;

    editor.state.rejected = ACCEPTED;
    editor.state.pending = 0;
    review.acceptAll();
    await settle();
    expect(editor.flush).toHaveBeenCalledTimes(1);

    // The writer moves to another document while the store is still answering.
    watch.stop();
    writing.release();
    await settle();

    expect(project.set).toHaveBeenCalledExactlyOnceWith(null);
    expect(project.held()).toBeNull();
  });

  it('abandons the commit when the reviewed content was replaced before the store answered', async () => {
    const { editor, project, stored, review, watch } = await openReview();
    const writing = gate();
    editor.state.wait = () => writing.promise;

    editor.state.accepted = REJECTED.replace('slow', 'late');
    editor.state.pending = 1;
    review.reject();
    await settle();

    // A rebase puts another body in the document while the write is in flight.
    watch.replaced();
    writing.release();
    await settle();

    expect(project.set).not.toHaveBeenCalled();
    expect(project.held()).toBe(stored);
  });

  it('opens behind a commit that is still on its way for the same document', async () => {
    const queue = createStoredReviewQueue();
    const editor = makeEditor({ accepted: ACCEPTED, rejected: REJECTED, pending: 2 });
    const project = makeProject(redline());
    const bar = resolutionGate(editor.review);
    const watch = startStoredReview(editor.editor, project.project, ACCEPTED, bar, queue);
    await settle();
    const writing = gate();
    editor.state.wait = () => writing.promise;

    // Everything is accepted and the writer leaves at once, while the store has not answered yet.
    editor.state.rejected = ACCEPTED;
    editor.state.pending = 0;
    bar.review.acceptAll();
    await settle();
    watch.stop();

    // The document is reopened on a new editor while the first pane's commit is still to be made.
    const next = makeEditor({ accepted: ACCEPTED, rejected: ACCEPTED, pending: 0 });
    const reopened = startStoredReview(next.editor, project.project, ACCEPTED, null, queue);
    writing.release();
    await settle();
    await settle();

    expect(project.set).toHaveBeenCalledExactlyOnceWith(null);
    // The entry is gone by the time the reopened document starts, so there is no review to put on screen.
    expect(next.show).not.toHaveBeenCalled();
    reopened.stop();
  });
});

describe('undo and redo of a resolution', () => {
  it('brings the entry back with the marks an undo restores, and clears it again on redo', async () => {
    const { editor, project, review } = await openReview();

    editor.state.rejected = ACCEPTED;
    editor.state.pending = 0;
    review.acceptAll();
    await settle();
    expect(project.held()).toBeNull();

    // Ctrl+Z: the accepted suggestions are marks again, and the editor says that a stored review's marks changed.
    editor.history('undo', { accepted: ACCEPTED, rejected: REJECTED, pending: 2 });
    await settle();

    expect(project.set).toHaveBeenCalledTimes(2);
    const restored = project.held();
    expect(restored?.suggestions.map((suggestion) => [suggestion.kind, suggestion.text, suggestion.author, suggestion.date])).toEqual([
      ['delete', 'quiet', AUTHOR, DATE],
      ['insert', 'silent', AUTHOR, DATE],
      ['delete', 'slow', AUTHOR, DATE],
      ['insert', 'late', AUTHOR, DATE],
    ]);
    expect(rejectedText(ACCEPTED, restored as ReviewEntry)).toBe(REJECTED);

    // Ctrl+Y: the marks go again, and so does the entry.
    editor.history('redo', { accepted: ACCEPTED, rejected: ACCEPTED, pending: 0 });
    await settle();

    expect(project.set).toHaveBeenCalledTimes(3);
    expect(project.held()).toBeNull();
  });

  it('takes a resolution made on the marks an undo brought back', async () => {
    const { editor, project, review } = await openReview();

    editor.state.rejected = ACCEPTED;
    editor.state.pending = 0;
    review.acceptAll();
    await settle();
    editor.history('undo', { accepted: ACCEPTED, rejected: REJECTED, pending: 2 });
    await settle();
    expect(project.set).toHaveBeenCalledTimes(2);

    // The first suggestion is rejected again, on the marks that came back.
    editor.state.accepted = REJECTED.replace('slow', 'late');
    editor.state.pending = 1;
    review.reject();
    await settle();

    expect(editor.flush).toHaveBeenCalledTimes(3);
    expect(project.set).toHaveBeenCalledTimes(3);
    expect(project.held()?.suggestions.map((suggestion) => suggestion.text)).toEqual(['slow', 'late']);
  });

  it('keeps the surviving reviewer when an undo restores one of two identical insertions', async () => {
    // Two reviewers each inserted the same word; one is rejected and the other accepted, each in its own commit.
    const body = 'one the two the three';
    const rejected = 'one two three';
    const stored: ReviewEntry = {
      suggestions: [
        { id: 's1', kind: 'insert', at: 4, text: 'the ', author: 'A. Reviewer', date: '2026-01-05T09:00:00Z' },
        { id: 's2', kind: 'insert', at: 12, text: 'the ', author: 'B. Reviewer', date: '2026-01-06T09:00:00Z' },
      ],
      comments: [],
    };
    const editor = makeEditor({ accepted: body, rejected, pending: 2 });
    const project = makeProject(stored);
    const gate = resolutionGate(editor.review);
    startStoredReview(editor.editor, project.project, body, gate);
    const review = gate.review;
    await settle();

    // The first word is rejected: it leaves the text, and the second is still to be settled.
    editor.state.accepted = 'one two the three';
    editor.state.pending = 1;
    review.reject();
    await settle();

    // The second is accepted in a commit of its own, so nothing is pending any more.
    editor.state.rejected = 'one two the three';
    editor.state.pending = 0;
    review.accept();
    await settle();
    expect(project.held()).toBeNull();

    // Ctrl+Z: the accepted word is a mark again, and it must come back as the second reviewer's change.
    editor.history('undo', { accepted: 'one two the three', rejected, pending: 1 });
    await settle();

    expect(project.held()?.suggestions.map((suggestion) => [suggestion.id, suggestion.text, suggestion.author, suggestion.date])).toEqual([
      ['s2', 'the ', 'B. Reviewer', '2026-01-06T09:00:00Z'],
    ]);
  });

  it('keeps the reviewer of a suggestion that a second undo brings back', async () => {
    // Two reviewers each added a word, and each is accepted in its own commit, so each undo brings one of them back.
    const body = ACCEPTED;
    const rejected = 'The harbour was and the tide was .\n';
    const stored: ReviewEntry = {
      suggestions: [
        { id: 's1', kind: 'insert', at: body.indexOf('silent'), text: 'silent ', author: 'A. Reviewer', date: '2026-01-05T09:00:00Z' },
        { id: 's2', kind: 'insert', at: body.indexOf('late'), text: 'late', author: 'B. Reviewer', date: '2026-01-06T09:00:00Z' },
      ],
      comments: [],
    };
    const editor = makeEditor({ accepted: body, rejected, pending: 2 });
    const project = makeProject(stored);
    const gate = resolutionGate(editor.review);
    startStoredReview(editor.editor, project.project, body, gate);
    const review = gate.review;
    await settle();

    // The first word is accepted: it stays, and only the second is still to be rejected.
    editor.state.rejected = 'The harbour was silent and the tide was .\n';
    editor.state.pending = 1;
    review.accept();
    await settle();

    // The second is accepted in a commit of its own, so nothing is pending any more.
    editor.state.rejected = body;
    editor.state.pending = 0;
    review.accept();
    await settle();
    expect(project.held()).toBeNull();

    // Ctrl+Z twice: each undo brings one suggestion back, and both must come back with the reviewer who made them.
    editor.history('undo', { accepted: body, rejected: 'The harbour was silent and the tide was .\n', pending: 1 });
    await settle();
    editor.history('undo', { accepted: body, rejected, pending: 2 });
    await settle();

    expect(project.held()?.suggestions.map((suggestion) => [suggestion.id, suggestion.text, suggestion.author, suggestion.date])).toEqual([
      ['s1', 'silent ', 'A. Reviewer', '2026-01-05T09:00:00Z'],
      ['s2', 'late', 'B. Reviewer', '2026-01-06T09:00:00Z'],
    ]);
  });
});

describe('text replaced under a stored review', () => {
  it('answers no resolution made on marks of another generation', async () => {
    const { editor, project, review } = await openReview();

    // The text was replaced and an agent's edit is on screen as marks: they belong to no stored review.
    editor.state.accepted = 'The harbour was calm and the tide was early.\n';
    editor.state.rejected = 'The harbour was still and the tide was early.\n';
    editor.state.pending = 1;
    editor.state.generation = 0;
    review.reject();
    await settle();

    expect(editor.flush).not.toHaveBeenCalled();
    expect(project.set).not.toHaveBeenCalled();
  });

  it('writes nothing for a resolution made after the content was replaced', async () => {
    const { editor, project, stored, review, watch } = await openReview();

    watch.replaced();
    review.rejectAll();
    await settle();

    expect(editor.flush).not.toHaveBeenCalled();
    expect(project.set).not.toHaveBeenCalled();
    expect(project.held()).toBe(stored);
  });
});describe('an agent edit that replaces the text under a stored review', () => {
  it('leaves the stored entry exactly as it is, ends the watch, and the next open shows the review from where the text stands now', async () => {
    const { editor, project, stored, watch, review } = await openReview();

    // The agent's edit put its own text on screen, after the redline's words: the marks left it, and the editor says why.
    const agentText = `${ACCEPTED}The ferry left at dawn.\n`;
    editor.state.accepted = agentText;
    editor.state.rejected = agentText;
    editor.state.pending = 0;
    editor.notify();
    watch.agentEdit({ landed: 'replaced', reason: 'review', unsettled: 2 });
    await settle();

    // The redline was not settled, only replaced: the manifest still holds the very entry it held.
    expect(project.set).not.toHaveBeenCalled();
    expect(project.held()).toBe(stored);
    expect(editor.flush).not.toHaveBeenCalled();

    // The watch has ended: a resolution call writes nothing for text that holds no review.
    editor.state.pending = 2;
    editor.state.rejected = `${REJECTED}The ferry left at dawn.\n`;
    review.rejectAll();
    await settle();
    expect(editor.flush).not.toHaveBeenCalled();
    expect(project.set).not.toHaveBeenCalled();

    // The next open shows the review again, over the text the agent left: its words still stand where the entry says, so nothing is written.
    const next = makeEditor({ accepted: agentText, rejected: `${REJECTED}The ferry left at dawn.\n`, pending: 2 });
    startStoredReview(next.editor, project.project, agentText);
    await settle();

    expect(project.set).not.toHaveBeenCalled();
    expect(next.show).toHaveBeenCalledExactlyOnceWith(`${REJECTED}The ferry left at dawn.\n`, agentText);
  });

  it('ends the watch even while a sync waits for the store: nothing is written for what the replaced text left', async () => {
    const { editor, project, stored, watch, review } = await openReview();
    const writing = gate();
    editor.state.wait = () => writing.promise;

    // A resolution, whose sync waits for the store.
    review.reject();
    await settle();
    expect(editor.flush).toHaveBeenCalledTimes(1);

    // The agent's edit replaces the text before the store answers.
    const agentText = 'The harbour was calm and the tide was early.\n';
    editor.state.accepted = agentText;
    editor.state.rejected = agentText;
    editor.state.pending = 0;
    watch.agentEdit({ landed: 'replaced', reason: 'review', unsettled: 2 });
    writing.release();
    await settle();

    expect(project.set).not.toHaveBeenCalled();
    expect(project.held()).toBe(stored);
  });
});

describe('the derivation of an entry', () => {
  it('answers null for two texts with nothing pending between them', () => {
    expect(reviewEntryFrom(ACCEPTED, ACCEPTED, null)).toBeNull();
  });

  it('places each suggestion of the pair, keeps the previous author and date, and keeps the words around each', () => {
    const derived = reviewEntryFrom(ACCEPTED, REJECTED, redline());
    const kept = (entry: ReviewEntry | null | undefined): unknown =>
      entry?.suggestions.map((suggestion) => [suggestion.id, suggestion.kind, suggestion.at, suggestion.text, suggestion.author, suggestion.date]);
    expect(kept(derived)).toEqual(kept(redline()));
    // The words around each place are read from the body, so a deletion can be found again after an edit.
    for (const suggestion of derived?.suggestions ?? []) {
      const end = suggestion.kind === 'insert' ? suggestion.at + suggestion.text.length : suggestion.at;
      expect(suggestion).toMatchObject(context(ACCEPTED, suggestion.at, end - suggestion.at));
    }
  });

  it('lets a comment go when the passage it was anchored to left the accepted text', () => {
    const at = ACCEPTED.indexOf('silent');
    const entry: ReviewEntry = {
      suggestions: [{ id: 's1', kind: 'insert', at, text: 'silent', author: AUTHOR, date: DATE }],
      comments: [{ id: 'c1', at, anchor: 'silent', text: 'Is this the right word?', author: AUTHOR, date: DATE }],
    };
    // The insertion is rejected: its words leave the body, and the comment was about them.
    const both = 'The harbour was  and the tide was late.\n';
    expect(reviewEntryFrom(both, both, entry)).toBeNull();
  });

  it('holds the same pending changes whatever the offsets are', () => {
    const moved = openStoredReview(`It was dusk.\n\n${ACCEPTED}`, inserted());
    expect(moved.write).toBe(true);
    expect(samePendingReview(inserted(), moved.entry)).toBe(true);
    expect(samePendingReview(inserted(), null)).toBe(false);
    expect(samePendingReview(inserted(), redline())).toBe(false);
  });
});

describe('a source list whose offsets stand in an earlier body', () => {
  it('keeps each suggestion with the reviewer who made it, though the scene was edited above it', async () => {
    // Two reviewers inserted words that read the same, and the entry was written against the body before the writer typed above both.
    const earlier = 'one two the three the four';
    const rejectedEarlier = 'one two three four';
    const stored = reviewEntryOf(earlier, rejectedEarlier, [
      { id: 's2', kind: 'insert', at: 8, text: 'the ', author: 'A' },
      { id: 's3', kind: 'insert', at: 17, text: ' the', author: 'B' },
    ])!;
    const editor = makeEditor({ accepted: earlier, rejected: rejectedEarlier, pending: 2 });
    const project = makeProject(stored);
    const gate = resolutionGate(editor.review);
    startStoredReview(editor.editor, project.project, earlier, gate);
    await settle();
    expect(editor.show).toHaveBeenCalledExactlyOnceWith(rejectedEarlier, earlier);

    // The offsets the entry carries stand in the body before the typing: a derivation that compared them with this pair's would credit each
    // suggestion to the other reviewer, and write that.
    const typed = 'xxxxxxxxx ';
    editor.state.accepted = `${typed}${earlier}`;
    editor.state.rejected = `${typed}${rejectedEarlier}`;
    editor.notify();
    gate.review.acceptToolCall('turn-1');
    await settle();

    expect(project.set).not.toHaveBeenCalled();
    expect(project.held()?.suggestions.map((suggestion) => [suggestion.id, suggestion.author])).toEqual([['s2', 'A'], ['s3', 'B']]);
  });
});
