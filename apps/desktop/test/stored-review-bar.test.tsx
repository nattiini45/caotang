// @vitest-environment jsdom
/**
 * The review bar for a stored review in the default mode (apps/desktop/src/components/EditorPane.tsx, issue #439). A document whose manifest
 * holds a pending review shows its marks with no agent controller and no review mode, so the bar has to be there for them, and its name has
 * to be true of a redline's changes as well as an agent's.
 *
 * ## What is measured, and against what
 *
 * The pane is the app's own, mounted on a project state that holds the entry a redline left. The editor is a stand-in whose review calls
 * record what the bar asked of them, so "the controls resolve marks through `editor.review`" is read from the calls the editor received and
 * not from the bar's own state. No agent controller is passed and the mode is left at its default, which is what the writer has. One
 * case passes an agent controller in suggestions mode, where the bar's live region was on the page before anything was marked and still is.
 *
 * ## The controls
 *
 * - The fake's `showReview` puts two marks of no tool call on screen and tells its subscribers, as a landed review does.
 * - `Reject all` leaves the two projections alike, so the pane's own sync must clear the entry through `review.set`: the bar is the one
 *   path to the editor's review calls, and the manifest follows it.
 * - With an agent in suggestions mode and nothing marked, the region the count is announced in is already on the page while the bar's
 *   section is not; marks landing bring the section.
 */
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addDocument, createEmptyManifest, createProjectState } from '@caotang/store';
import type { ReviewApi, ReviewState } from '@caotang/editor';
import type { ReviewEntry } from '@caotang/review';

import type { StoredReviewSeam } from '../src/app/stored-review.js';
import { EditorPane, type EditorPaneProps } from '../src/components/EditorPane.js';
import { reportLanding } from '../src/components/ReviewSide.js';
import { findButton, setupView } from './support/dom.js';
import { setupEnglish } from './support/i18n.js';

const seam = vi.hoisted(() => ({ mount: vi.fn(), report: vi.fn() }));
vi.mock('@caotang/editor/tiptap', async (original) => ({ ...await original<object>(), createTiptapEditorApi: () => ({ mount: seam.mount }) }));
vi.mock('../src/components/shared.js', () => ({ useSession: () => undefined, useReport: () => seam.report, wordsLabel: () => '', EmptyState: () => null }));
vi.mock('../src/components/narrow.js', () => ({ useNarrow: () => false }));
vi.mock('../src/components/TargetQuickSet.js', () => ({ TargetQuickSet: () => null }));
vi.mock('../src/media/picture-hooks.js', () => ({ usePictureImporter: () => ({}), IMPORT_SOURCE: {}, PASTE_SOURCE: {} }));
vi.mock('../src/app/history-store.js', () => ({ loadHistoryJournal: async () => null, createHistorySaver: () => ({ onChange: () => undefined, dispose: async () => undefined }) }));
vi.mock('../src/app/review-notice.js', () => ({ takePending: async () => null, recordPending: async () => undefined }));
vi.mock('../src/app/app-db.js', () => ({ activeAppDb: () => null }));

/** The stored body: the all-accepted text, with two words a redline replaced. */
const ACCEPTED = 'The harbour was silent and the tide was late.\n';
/** What the document reads with both suggestions rejected. */
const REJECTED = 'The harbour was quiet and the tide was slow.\n';
const AUTHOR = 'A. Reviewer';
const DATE = '2026-01-05T09:00:00Z';
const docId = 'n_STORED0001';
const NOTHING: ReviewState = { pending: 0, byToolCall: [], current: null, selected: 0, position: 0 };

/** The entry a redline that reworded two words left against `ACCEPTED`. */
function redline(): { suggestions: readonly object[]; comments: readonly object[] } {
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

/** The editor's review calls over a stand-in document: what is on screen, the two projections, and what the bar asked for. */
function makeReview() {
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  let state: ReviewState = NOTHING;
  let accepted = ACCEPTED;
  let rejected = ACCEPTED;
  // The generation of the stored review whose marks are on screen; 0 while none is.
  let generation = 0;
  const publish = (next: ReviewState): void => {
    state = next;
    for (const listener of [...listeners]) listener();
  };
  const suggestion = { id: '1.1', toolCallId: null, kind: 'replace' as const, added: 'silent', removed: 'quiet' };
  const api: ReviewApi & StoredReviewSeam = {
    state: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    accept: () => {
      calls.push('accept');
      return 1;
    },
    reject: () => {
      calls.push('reject');
      return 1;
    },
    acceptToolCall: () => 0,
    rejectToolCall: () => 0,
    acceptAll: () => {
      calls.push('acceptAll');
      rejected = accepted;
      generation = 0;
      publish(NOTHING);
      return 2;
    },
    rejectAll: () => {
      calls.push('rejectAll');
      accepted = rejected;
      generation = 0;
      publish(NOTHING);
      return 2;
    },
    next: () => {
      calls.push('next');
      publish({ ...state, current: suggestion, selected: 1, position: 1 });
      return true;
    },
    previous: () => {
      calls.push('previous');
      return true;
    },
    rejectedBody: () => rejected,
    storedGeneration: () => generation,
    onStoredHistory: () => () => undefined,
  };
  return {
    api,
    calls,
    /** The review landed: two marks of no tool call are on screen. */
    show: (): void => {
      rejected = REJECTED;
      generation = 1;
      publish({ ...NOTHING, pending: 2 });
    },
    content: (): string => accepted,
  };
}

/** The part of the agent controller the pane and the agent side of the review read: nothing waiting, no ghosts, no turn to name. */
function makeAgent(): EditorPaneProps['agent'] {
  const snapshot = { ghosts: [], pending: null, approvable: false };
  return {
    subscribe: () => () => undefined,
    snapshot: () => snapshot,
    attachGhost: () => undefined,
    detachGhost: () => undefined,
    setEditorVisible: () => undefined,
    turnOf: () => null,
    setReview: () => undefined,
  } as unknown as EditorPaneProps['agent'];
}

const view = setupView();
setupEnglish();

let review: ReturnType<typeof makeReview>;
let dispatch: ReturnType<typeof vi.fn>;
let props: EditorPaneProps;

/** The editor the pane mounts: the review stand-in's own calls, and a flush that answers what the store holds for the document. */
function makeMount(flush: () => Promise<readonly { docId: string; outcome: 'saved'; body: string }[]>) {
  return {
    ghost: {},
    getContent: review.content,
    setRevision: () => undefined,
    setContent: async () => undefined,
    loadResult: () => ({ groups: [], dialect: [] }),
    setLabels: () => undefined,
    hasUnsavedEdits: () => false,
    getSelection: () => null,
    destroy: () => undefined,
    flush,
    showReview: async () => {
      review.calls.push('showReview');
      review.show();
      return { landed: 'suggestions' as const, suggestions: 2 };
    },
    review: review.api,
  };
}

/** A promise a case releases. */
function gate(): { readonly promise: Promise<void>; release: () => void } {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release: () => release() };
}

/**
 * Lets the editor mount, the review land and the lazily loaded bar arrive. The bar's chunk is fetched on demand, so a cold
 * one under a busy runner can take more turns of the event loop than a fixed count allows: the wait ends when the bar
 * stands and gives up after two seconds. A case that expects no bar does not come here.
 */
async function settle(): Promise<void> {
  const deadline = Date.now() + 2000;
  while (view.host.querySelector('[data-testid="review-bar"]') === null && Date.now() < deadline) {
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
  }
}

/** Lets the editor mount and a lazily loaded module arrive. */
async function ticks(count: number): Promise<void> {
  for (let tick = 0; tick < count; tick += 1) {
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
  }
}

function bar(): HTMLElement | null {
  return view.host.querySelector<HTMLElement>('[data-testid="review-bar"]');
}

beforeEach(() => {
  review = makeReview();
  dispatch = vi.fn();
  seam.report.mockClear();
  // The store's own answer: the body it holds for the document after the write, which is what the pane's watch reads.
  seam.mount.mockResolvedValue(makeMount(async () => [{ docId, outcome: 'saved' as const, body: review.content() }]));
  const state = createProjectState(createEmptyManifest('Stored review', new Date(), { locale: 'en-US' }));
  addDocument(state, { id: docId, parentId: 'manuscript', title: 'Scene', body: ACCEPTED, now: new Date() });
  state.manifest.review = { [docId]: redline() };
  props = {
    session: {
      state,
      projectId: 'stored-review',
      dispatch,
      lastWritten: () => null,
      autosave: { status: () => ({ state: 'clean', dirty: false, lastError: null, revisionConflict: false }) },
    } as unknown as EditorPaneProps['session'],
    docId,
    visible: true,
    focusDocId: null,
    onFocusHandled: () => undefined,
    onNewDocument: () => undefined,
    agent: null,
    target: {} as EditorPaneProps['target'],
    onSetTarget: () => undefined,
  };
});

describe('a stored review shown in the default mode', () => {
  it('has the review bar, whatever put the marks on screen, and its name does not call them the agent’s', async () => {
    await view.render(<EditorPane {...props} />);
    await settle();

    expect(review.calls).toEqual(['showReview']);
    expect(bar()).not.toBeNull();
    expect(bar()?.getAttribute('aria-label')).toBe('Review the suggested changes');
    expect(bar()?.getAttribute('aria-label')).not.toMatch(/agent/iu);
    expect(bar()?.textContent).toContain('2 suggestions pending review');
    // All six controls are there, and none of them needs an agent: each is a button of the bar calling the editor's review.
    for (const name of ['Previous', 'Next', 'Accept', 'Reject', 'Accept all', 'Reject all']) expect(findButton(view.host, name)).toBeDefined();
  });

  it('settles the marks through the editor’s own review calls, and the manifest follows', async () => {
    await view.render(<EditorPane {...props} />);
    await settle();

    await act(async () => findButton(view.host, 'Next').click());
    expect(review.calls).toEqual(['showReview', 'next']);
    expect(bar()?.textContent).toContain('1 of 2');

    await act(async () => findButton(view.host, 'Reject all').click());
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
    expect(review.calls).toEqual(['showReview', 'next', 'rejectAll']);
    // Nothing is pending, so the bar is gone and the manifest holds no entry for the document.
    expect(bar()).toBeNull();
    expect(dispatch).toHaveBeenCalledExactlyOnceWith('review.set', { docId, entry: null });
  });

  it('shows no bar for a document with no entry: nothing is asked of the review layer', async () => {
    delete props.session.state.manifest.review;
    await view.render(<EditorPane {...props} />);
    for (let tick = 0; tick < 20; tick += 1) {
      await act(async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
      });
    }

    expect(bar()).toBeNull();
    expect(review.calls).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('keeps the bar’s live region on the page for a document opened in suggestions mode with an agent, before anything is marked', async () => {
    delete props.session.state.manifest.review;
    props = { ...props, agent: makeAgent(), agentEditMode: 'suggestions' };
    await view.render(<EditorPane {...props} />);
    await ticks(20);

    // Nothing is marked, so there is no bar to see, but the region the count is announced in is on the page before the marks land.
    expect(review.calls).toEqual([]);
    expect(bar()).toBeNull();
    expect(view.host.querySelector('[data-testid="review-live"]')).not.toBeNull();

    await act(async () => {
      review.show();
    });
    await settle();
    expect(bar()).not.toBeNull();
  });

  it('opens a document behind a commit that is still on its way for it, because the queue belongs to the session', async () => {
    // The store answers the first body write only when the case releases it.
    const writing = gate();
    let flushes = 0;
    seam.mount.mockResolvedValue(makeMount(async () => {
      flushes += 1;
      if (flushes === 1) await writing.promise;
      return [{ docId, outcome: 'saved' as const, body: review.content() }];
    }));
    // The manifest follows the pane's command, as the store's does.
    dispatch.mockImplementation((name: string, params: { docId: string; entry: ReviewEntry | null }) => {
      const entries = props.session.state.manifest.review ?? (props.session.state.manifest.review = {});
      if (name === 'review.set') {
        if (params.entry === null) delete entries[params.docId];
        else entries[params.docId] = params.entry;
      }
      return { ok: true };
    });

    await view.render(<EditorPane {...props} />);
    await settle();
    expect(review.calls).toEqual(['showReview']);

    // Everything is rejected and the writer leaves the document at once, while the store has not answered yet.
    await act(async () => findButton(view.host, 'Reject all').click());
    await ticks(4);
    expect(flushes).toBe(1);

    // The document is opened again in the same session: it starts behind that commit, so it never shows a review that was settled.
    await view.render(<EditorPane {...props} docId={null} />);
    await ticks(4);
    await view.render(<EditorPane {...props} />);
    await ticks(6);
    expect(review.calls.filter((call) => call === 'showReview')).toHaveLength(1);

    writing.release();
    await ticks(10);
    expect(review.calls.filter((call) => call === 'showReview')).toHaveLength(1);
    expect(dispatch).toHaveBeenCalledExactlyOnceWith('review.set', { docId, entry: null });
  });
});

describe('what the writer is told when an agent edit replaced the text under a stored review', () => {
  it('says that the redline is still pending and comes back when the document is reopened', () => {
    const report = vi.fn();
    reportLanding({ landed: 'replaced', reason: 'review', unsettled: 2 }, report);
    expect(report).toHaveBeenCalledExactlyOnceWith({
      text: 'The agent’s edit replaced the text, because 2 suggestions from a redline were on screen. Those suggestions are still pending and come back when this document is reopened.',
      tone: 'info',
    });
  });

  it('says it of one suggestion', () => {
    const report = vi.fn();
    reportLanding({ landed: 'replaced', reason: 'review', unsettled: 1 }, report);
    expect(report).toHaveBeenCalledExactlyOnceWith({
      text: 'The agent’s edit replaced the text, because a suggestion from a redline was on screen. That suggestion is still pending and comes back when this document is reopened.',
      tone: 'info',
    });
  });
});
