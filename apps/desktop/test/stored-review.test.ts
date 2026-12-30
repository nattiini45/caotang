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
 */
import { describe, expect, it, vi } from 'vitest';
import { rejectedText, type ReviewEntry } from '@caotang/review';
import type { ReviewApi, ReviewShowOutcome } from '@caotang/editor';

import {
  openStoredReview,
  resolutionGate,
  reviewEntryFrom,
  samePendingReview,
  startStoredReview,
  type StoredReviewEditor,
  type StoredReviewProject,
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

/** What the stand-in editor holds: the two projections, how many marks are on screen, and what a call waits for. */
interface EditorState {
  accepted: string;
  rejected: string;
  pending: number;
  outcome?: ReviewShowOutcome;
  /** A call waits for this before it answers: nothing by default, a held promise where a test needs one to wait. */
  wait?: () => Promise<void>;
}

function makeEditor(state: EditorState) {
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  const show = vi.fn(async (rejectedBody: string, acceptedBody: string): Promise<ReviewShowOutcome> => {
    calls.push(`show ${rejectedBody} | ${acceptedBody}`);
    await state.wait?.();
    return state.outcome ?? { landed: 'suggestions', suggestions: state.pending };
  });
  const flush = vi.fn(async (): Promise<void> => {
    calls.push('flush');
    await state.wait?.();
  });
  /** A resolution call: it settles what the test set up in `state`, and answers how many suggestions that was. */
  const settle = (call: string, count: number): number => {
    calls.push(call);
    return count;
  };
  const review: ReviewApi = {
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
  };
}

/** A project that holds one document's entry, and records every write to it. */
function makeProject(stored: ReviewEntry | null) {
  let entry = stored;
  const set = vi.fn((next: ReviewEntry | null): void => {
    entry = next;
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
        { id: 's1', kind: 'insert', at: body.indexOf('silent'), text: 'silent', author: AUTHOR, date: DATE },
        { id: 's2', kind: 'insert', at: body.indexOf('late'), text: 'late', author: AUTHOR, date: DATE },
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

  it('clears the entry when everything is accepted, and ends the watch', async () => {
    const { editor, project, review } = await openReview();

    editor.state.rejected = ACCEPTED;
    editor.state.pending = 0;
    review.acceptAll();
    await settle();

    expect(project.set).toHaveBeenCalledExactlyOnceWith(null);
    expect(project.held()).toBeNull();
    // Nothing is left on screen, so the watch has ended: a later resolution call is not answered with a write either.
    review.rejectAll();
    await settle();
    expect(editor.flush).toHaveBeenCalledTimes(1);
    expect(project.set).toHaveBeenCalledTimes(1);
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

  it('coalesces a burst of resolutions: one sync in flight, one waiting, and a single write for what the burst left', async () => {
    const { editor, project, review } = await openReview();
    const writing = gate();
    editor.state.wait = () => writing.promise;

    review.reject();
    await settle();
    expect(editor.flush).toHaveBeenCalledTimes(1);
    // Two more resolutions arrive while the first sync waits for the store, and the last one leaves a resolution behind.
    editor.state.accepted = REJECTED.replace('slow', 'late');
    editor.state.pending = 1;
    review.reject();
    review.reject();

    writing.release();
    await settle();
    await settle();

    expect(editor.flush).toHaveBeenCalledTimes(2);
    expect(project.set).toHaveBeenCalledTimes(1);
    expect((project.set.mock.calls[0]?.[0] as ReviewEntry).suggestions).toHaveLength(2);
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

describe('an agent edit that replaces the text under a stored review', () => {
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

  it('places each suggestion of the pair and keeps the previous author and date', () => {
    expect(reviewEntryFrom(ACCEPTED, REJECTED, redline())).toEqual(redline());
  });

  it('holds the same pending changes whatever the offsets are', () => {
    const moved = openStoredReview(`It was dusk.\n\n${ACCEPTED}`, inserted());
    expect(moved.write).toBe(true);
    expect(samePendingReview(inserted(), moved.entry)).toBe(true);
    expect(samePendingReview(inserted(), null)).toBe(false);
    expect(samePendingReview(inserted(), redline())).toBe(false);
  });
});
