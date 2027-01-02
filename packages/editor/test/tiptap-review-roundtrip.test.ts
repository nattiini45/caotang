// @vitest-environment jsdom
/**
 * #439 — a stored review shown in place: `showReview` marks the difference from the rejected text to the accepted text as suggestions
 * that belong to no tool call, and `review.rejectedBody()` reads the all-rejected projection back out of the live document.
 *
 * ## What is measured, and against what
 *
 * Every expectation about text is a body string this file wrote. The pair is the one the app holds: a document's stored body is the
 * all-accepted text, and the rejected text is what that document reads with every pending change refused. The marks are read out of the
 * DOM the view renders, and the review state through the instance's own `review` calls.
 *
 * ## The controls
 *
 * - The mounts here never ask for the review layer, so an on-demand load is the only thing that can put marks on screen; one mount is in
 *   review mode already, where no view is built again.
 * - A layer that cannot load, and a stand-in diff engine that calls two different texts equal, are both seen to leave the accepted text.
 * - A review that is not shown leaves the document, the view and the store as they were: the dirty editor, the failed layer, the
 *   superseded load and the refused marks are each read back as the same document node, the same view and the same pending write.
 * - Every document state the view passes through is recorded (`onChange`), so the rejected text is seen never to be in the editable
 *   view unmarked.
 */
import { describe, expect, it, vi } from 'vitest';
import { REVIEW_ACCEPT } from '../src/tiptap/extensions.js';
import type { TiptapMountOptions } from '../src/tiptap/index.js';
import { loadSuggestionLayer } from '../src/tiptap/suggestions.js';
import type { DiffEngine } from '../src/tiptap/suggestions.js';
import { focusDom, mountInto, mountStored } from './tiptap-harness.js';

/** The stored body: the all-accepted text, with the second paragraph reworded. */
const ACCEPTED =
  'The rain kept falling on the harbour.\n\n' +
  'The clerk counted the crates slowly, and nobody trusted the manifest.\n\n' +
  'The ship had already gone.\n';

/** What the document reads with every pending suggestion rejected: the counterparty's own words. */
const REJECTED =
  'The rain kept falling on the harbour.\n\n' +
  'The clerk counted the crates twice, and nobody believed the manifest.\n\n' +
  'The ship had already gone.\n';

/** The accepted text with the writer's keystroke at its start: what the editor shows once `Typed. ` is typed into it. */
const TYPED = ACCEPTED.replace('The rain', 'Typed. The rain');

/** A diff engine that calls two different texts equal: the marks it makes cannot add up to the accepted text. */
const blind: DiffEngine = { diff_main: (text) => [[0, text]], diff_cleanupSemantic: () => {} };

const marks = (host: HTMLElement): number => focusDom(host).querySelectorAll('ins.suggestion-insertion, del.suggestion-deletion').length;

describe('a stored review shown in place (#439)', () => {
  it('lands the difference as suggestions of no tool call, on a mount that never asked for the review layer', async () => {
    const { host, instance } = await mountInto(ACCEPTED);
    expect(await instance.showReview(REJECTED, ACCEPTED)).toEqual({ landed: 'suggestions', suggestions: 2 });
    const state = instance.review.state();
    expect(state.pending).toBe(2);
    // No turn made these marks, so there is no per-turn row to show and none to resolve by tool call.
    expect(state.byToolCall).toEqual([]);
    expect(instance.review.acceptToolCall('call-1')).toBe(0);
    expect(instance.review.rejectToolCall('call-1')).toBe(0);
    expect(instance.review.next()).toBe(true);
    expect(instance.review.state().current?.toolCallId).toBeNull();
    expect(instance.review.previous()).toBe(true);
    expect(instance.review.state().pending).toBe(2);
    // The marks are in the view the writer sees, and one view is all there is.
    expect(marks(host)).toBeGreaterThan(0);
    expect(host.querySelectorAll('.caotang-editor-focus .ProseMirror')).toHaveLength(1);
  });

  it('reads the two projections back with nothing resolved: the rejected text, and the accepted text', async () => {
    const { instance } = await mountInto(ACCEPTED);
    await instance.showReview(REJECTED, ACCEPTED);
    expect(instance.review.rejectedBody()).toBe(REJECTED);
    expect(instance.getContent()).toBe(ACCEPTED);
  });

  it('reads the same body from both projections once every suggestion is accepted', async () => {
    const { instance } = await mountInto(ACCEPTED);
    await instance.showReview(REJECTED, ACCEPTED);
    expect(instance.review.acceptAll()).toBe(2);
    expect(instance.review.rejectedBody()).toBe(instance.getContent());
    expect(instance.getContent()).toBe(ACCEPTED);
  });

  it('reads the rejected text from both projections once every suggestion is rejected', async () => {
    const { instance } = await mountInto(ACCEPTED);
    await instance.showReview(REJECTED, ACCEPTED);
    expect(instance.review.rejectAll()).toBe(2);
    expect(instance.review.rejectedBody()).toBe(REJECTED);
    expect(instance.getContent()).toBe(REJECTED);
  });

  it('follows a resolution: the rejected projection moves with the marks', async () => {
    const { instance } = await mountInto(ACCEPTED);
    await instance.showReview(REJECTED, ACCEPTED);
    instance.review.next();
    expect(instance.review.accept()).toBe(1);
    expect(instance.review.state().pending).toBe(1);
    expect(instance.getContent()).toBe(ACCEPTED);
    expect(instance.review.rejectedBody()).toBe(REJECTED.replace('twice', 'slowly'));
    instance.review.next();
    expect(instance.review.reject()).toBe(1);
    // The span that was accepted keeps its new words and the one rejected keeps its old ones; with no mark left, both projections are one text.
    expect(instance.getContent()).toBe(REJECTED.replace('twice', 'slowly'));
    expect(instance.review.rejectedBody()).toBe(REJECTED.replace('twice', 'slowly'));
  });

  it('shows a stored review in an editor already in review mode, in the view it mounted', async () => {
    const { host, instance } = await mountInto(ACCEPTED, { agentEditMode: 'suggestions' });
    const view = focusDom(host);
    expect(await instance.showReview(REJECTED, ACCEPTED)).toEqual({ landed: 'suggestions', suggestions: 2 });
    expect(focusDom(host)).toBe(view);
    expect(instance.review.state().byToolCall).toEqual([]);
    expect(instance.review.rejectedBody()).toBe(REJECTED);
  });

  it('keeps the name the app put on the surface when the layer arrives and the view is built again', async () => {
    const { host, instance } = await mountInto(ACCEPTED);
    const surface = focusDom(host);
    surface.setAttribute('aria-label', 'Document text');
    surface.setAttribute('aria-multiline', 'true');
    expect(await instance.showReview(REJECTED, ACCEPTED)).toEqual({ landed: 'suggestions', suggestions: 2 });
    // The view was built again, so the surface is a new element; what the app named is still named.
    expect(focusDom(host)).not.toBe(surface);
    expect(focusDom(host).getAttribute('aria-label')).toBe('Document text');
    expect(focusDom(host).getAttribute('aria-multiline')).toBe('true');
  });
});

describe('a stored review that cannot be shown as marks', () => {
  it('leaves the accepted text on screen when the review layer cannot be loaded', async () => {
    const failure = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { host, instance } = await mountInto(ACCEPTED, {
      loadReviewLayer: async () => {
        throw new Error('chunk failed');
      },
    });
    expect(await instance.showReview(REJECTED, ACCEPTED)).toEqual({ landed: 'replaced', reason: 'no-layer' });
    expect(instance.getContent()).toBe(ACCEPTED);
    expect(marks(host)).toBe(0);
    // The layer is not loaded, so the rejected projection is the plain body.
    expect(instance.review.rejectedBody()).toBe(ACCEPTED);
    failure.mockRestore();
  });

  it('leaves the accepted text on screen when the marks would not project back to it', async () => {
    const { host, instance } = await mountInto(ACCEPTED, { loadReviewLayer: () => loadSuggestionLayer(blind) });
    expect(await instance.showReview(REJECTED, ACCEPTED)).toEqual({ landed: 'replaced', reason: 'mismatch' });
    expect(instance.getContent()).toBe(ACCEPTED);
    expect(marks(host)).toBe(0);
  });

  it('reports typing that arrives while the review layer loads as unsaved, and keeps the typing', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { instance, editor } = await mountInto(ACCEPTED, {
      loadReviewLayer: async () => {
        await gate;
        return loadSuggestionLayer();
      },
    });
    const landing = instance.showReview(REJECTED, ACCEPTED);
    // The loader is already waiting when `showReview` returns, so this is typing that arrives during the load.
    editor.view.dispatch(editor.state.tr.insertText('Typed. ', 1));
    expect(instance.hasUnsavedEdits()).toBe(true);
    release();
    expect(await landing).toEqual({ landed: 'replaced', reason: 'unsaved' });
    expect(instance.getContent()).toBe(TYPED);
    expect(instance.hasUnsavedEdits()).toBe(true);
  });

  it('leaves the text and the unsaved edit alone, and says so, when the writer has unsaved edits', async () => {
    const { instance, editor } = await mountInto(ACCEPTED);
    editor.view.dispatch(editor.state.tr.insertText('Typed. ', 1));
    expect(instance.hasUnsavedEdits()).toBe(true);
    expect(await instance.showReview(REJECTED, ACCEPTED)).toEqual({ landed: 'replaced', reason: 'unsaved' });
    expect(instance.getContent()).toBe(TYPED);
    expect(instance.hasUnsavedEdits()).toBe(true);
  });
});

describe('a document with no review', () => {
  it('never loads the review layer, and its rejected projection is its plain body', async () => {
    const load = vi.fn(async () => {
      throw new Error('the review layer must not load');
    });
    const { host, instance } = await mountInto(ACCEPTED, { loadReviewLayer: load });
    expect(await instance.showAgentEdit(REJECTED, { toolCallId: 'call-1', revision: 2 })).toEqual({ landed: 'replaced', reason: 'off' });
    expect(load).not.toHaveBeenCalled();
    expect(instance.review.state().pending).toBe(0);
    expect(instance.review.rejectedBody()).toBe(instance.getContent());
    expect(marks(host)).toBe(0);
  });
});

/** The next body an agent turn brings: the accepted text with its last sentence reworded. */
const NEXT = ACCEPTED.replace('already gone', 'long since sailed');

/** The edit an agent turn carries, as the pane hands it over. */
const agentTurn = (toolCallId = 'call-1', revision = 2) => ({ toolCallId, revision });

describe('an agent edit while a stored review is on screen (#439)', () => {
  it('on a mount that never asked for the layer: the agent body goes in by replacement, and the outcome counts the stored marks', async () => {
    const { host, instance } = await mountInto(ACCEPTED);
    expect(await instance.showReview(REJECTED, ACCEPTED)).toEqual({ landed: 'suggestions', suggestions: 2 });
    expect(await instance.showAgentEdit(NEXT, agentTurn())).toEqual({ landed: 'replaced', reason: 'review', unsettled: 2 });
    expect(instance.getContent()).toBe(NEXT);
    expect(instance.review.rejectedBody()).toBe(NEXT);
    expect(instance.review.state().pending).toBe(0);
    expect(instance.review.state().byToolCall).toEqual([]);
    expect(marks(host)).toBe(0);
  });

  it('on a mount already in review mode: the same replacement, and no accept is committed for the stored marks', async () => {
    const { host, instance, editor } = await mountInto(ACCEPTED, { agentEditMode: 'suggestions' });
    await instance.showReview(REJECTED, ACCEPTED);
    const accepts: unknown[] = [];
    editor.on('transaction', ({ transaction }) => accepts.push(transaction.getMeta(REVIEW_ACCEPT)));
    expect(await instance.showAgentEdit(NEXT, agentTurn())).toEqual({ landed: 'replaced', reason: 'review', unsettled: 2 });
    expect(accepts).not.toContain(true);
    expect(instance.getContent()).toBe(NEXT);
    expect(instance.review.state().byToolCall).toEqual([]);
    expect(instance.review.rejectedBody()).toBe(NEXT);
    expect(marks(host)).toBe(0);
  });

  it('counts the marks of no tool call that were still on screen, not the ones the writer settled', async () => {
    const { instance } = await mountInto(ACCEPTED, { agentEditMode: 'suggestions' });
    await instance.showReview(REJECTED, ACCEPTED);
    instance.review.next();
    expect(instance.review.accept()).toBe(1);
    expect(await instance.showAgentEdit(NEXT, agentTurn())).toEqual({ landed: 'replaced', reason: 'review', unsettled: 1 });
  });

  it('leaves nothing that reads as a resolution: no resolution call settles one, and showing the review again puts marks of no tool call back', async () => {
    const { instance } = await mountInto(ACCEPTED, { agentEditMode: 'suggestions' });
    await instance.showReview(REJECTED, ACCEPTED);
    await instance.showAgentEdit(NEXT, agentTurn());
    expect(instance.review.accept()).toBe(0);
    expect(instance.review.reject()).toBe(0);
    expect(instance.review.acceptAll()).toBe(0);
    expect(instance.review.rejectAll()).toBe(0);
    expect(instance.review.acceptToolCall('call-1')).toBe(0);
    expect(instance.review.rejectToolCall('call-1')).toBe(0);
    // The entry is the app's to keep: shown again against the new body it is marks of no tool call, and no per-turn row.
    expect((await instance.showReview(REJECTED, NEXT)).landed).toBe('suggestions');
    expect(instance.review.state().pending).toBeGreaterThan(0);
    expect(instance.review.state().byToolCall).toEqual([]);
  });

  it('leaves a document with no stored review alone: review mode still lands the agent marks, and the earlier turn is still accepted', async () => {
    const { instance } = await mountInto(ACCEPTED, { agentEditMode: 'suggestions' });
    expect((await instance.showAgentEdit(NEXT, agentTurn())).landed).toBe('suggestions');
    expect(instance.review.state().byToolCall.map((entry) => entry.toolCallId)).toEqual(['call-1']);
    const later = NEXT.replace('long since sailed', 'long since left');
    expect((await instance.showAgentEdit(later, agentTurn('call-2', 3))).landed).toBe('suggestions');
    expect(instance.review.state().byToolCall.map((entry) => entry.toolCallId)).toEqual(['call-2']);
    expect(instance.getContent()).toBe(later);
  });

  it('answers as it did before once the stored review is resolved: a ghost mount replaces, a review-mode mount lands marks', async () => {
    const ghost = await mountInto(ACCEPTED);
    await ghost.instance.showReview(REJECTED, ACCEPTED);
    expect(ghost.instance.review.acceptAll()).toBe(2);
    expect(await ghost.instance.showAgentEdit(NEXT, agentTurn())).toEqual({ landed: 'replaced', reason: 'off' });
    const review = await mountInto(ACCEPTED, { agentEditMode: 'suggestions' });
    await review.instance.showReview(REJECTED, ACCEPTED);
    // Accepting settles the stored marks without changing the body, so the agent turn finds a clean document.
    expect(review.instance.review.acceptAll()).toBe(2);
    expect((await review.instance.showAgentEdit(NEXT, agentTurn())).landed).toBe('suggestions');
  });

  it('rebases the store onto the agent body, and never onto the rejected text', async () => {
    const { instance, autosave, editor, write } = await mountStored(ACCEPTED, { revision: 1, agentEditMode: 'suggestions' });
    await instance.showReview(REJECTED, ACCEPTED);
    expect(await instance.showAgentEdit(NEXT, agentTurn())).toEqual({ landed: 'replaced', reason: 'review', unsettled: 2 });
    expect(instance.hasUnsavedEdits()).toBe(false);
    await instance.flush();
    expect(write).not.toHaveBeenCalled();
    expect(autosave.status('doc-under-test').revision).toBe(2);
    // The writer's next edit is written against the agent's revision, from the agent's text.
    editor.view.dispatch(editor.state.tr.insertText('Typed. ', 1));
    await instance.flush();
    const sent = write.mock.calls[0]?.[0];
    expect(sent?.expectedRevision).toBe(2);
    expect(sent?.body).toContain('long since sailed');
    expect(sent?.body).not.toContain('twice');
  });
});

describe('typing that arrives while a stored review is being shown (#439)', () => {
  it('never stores the rejected text: an edit and a flush that arrive while the review is prepared write the writer\'s text', async () => {
    const { instance, editor, write } = await mountStored(ACCEPTED, { revision: 1, agentEditMode: 'suggestions' });
    const landing = instance.showReview(REJECTED, ACCEPTED);
    // The rejected text is never put in the view, so this runs its course; it is here to reach the point a flush could once have
    // read the rejected text out of the document, where a keystroke and a flush must still write the writer's text.
    for (let tick = 0; tick < 20 && instance.getContent() !== REJECTED; tick += 1) {
      await Promise.resolve();
    }
    editor.view.dispatch(editor.state.tr.insertText('Typed. ', 1));
    await instance.flush();
    await landing;
    const bodies = write.mock.calls.map((call) => call[0].body);
    expect(bodies.some((body) => body.includes('twice') || body.includes('believed'))).toBe(false);
    expect(write).toHaveBeenCalledTimes(1);
    expect(bodies[0]).toContain('Typed. ');
  });

  it('keeps a keystroke typed while the review is prepared: it is still stored as the writer edit, and the review does not land', async () => {
    const { instance, editor, write } = await mountStored(ACCEPTED, { revision: 1, agentEditMode: 'suggestions' });
    const landing = instance.showReview(REJECTED, ACCEPTED);
    editor.view.dispatch(editor.state.tr.insertText('Typed. ', 1));
    expect(await landing).toEqual({ landed: 'replaced', reason: 'unsaved' });
    await instance.flush();
    expect(write).toHaveBeenCalledTimes(1);
    const sent = write.mock.calls[0]?.[0];
    expect(sent?.body).toBe(TYPED);
    expect(sent?.body).not.toContain('twice');
  });
});

describe('a stored review that is not shown (#439)', () => {
  it('leaves the document, the view and the pending write alone when the writer has unsaved edits', async () => {
    const { host, instance, editor, write, autosave } = await mountStored(ACCEPTED, { revision: 1 });
    const view = focusDom(host);
    editor.view.dispatch(editor.state.tr.insertText('Typed. ', 1));
    const doc = editor.state.doc;
    const transactions = vi.fn();
    editor.on('transaction', transactions);
    expect(await instance.showReview(REJECTED, ACCEPTED)).toEqual({ landed: 'replaced', reason: 'unsaved' });
    // Nothing was replaced, so no transaction reached the view, the document is the writer's own, and the store still holds the keystroke.
    expect(transactions).not.toHaveBeenCalled();
    expect(editor.state.doc).toBe(doc);
    expect(focusDom(host)).toBe(view);
    expect(instance.getContent()).toBe(TYPED);
    expect(instance.hasUnsavedEdits()).toBe(true);
    await instance.flush();
    expect(write).toHaveBeenCalledTimes(1);
    const sent = write.mock.calls[0]?.[0];
    expect(sent?.body).toBe(TYPED);
    expect(sent?.expectedRevision).toBe(1);
    expect(autosave.status('doc-under-test').revision).toBe(2);
  });

  it('leaves the document, the view and the store alone when the review layer cannot be loaded', async () => {
    const failure = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { host, instance, editor, write, autosave } = await mountStored(ACCEPTED, {
      revision: 1,
      loadReviewLayer: async () => {
        throw new Error('chunk failed');
      },
    });
    const view = focusDom(host);
    const doc = editor.state.doc;
    const transactions = vi.fn();
    editor.on('transaction', transactions);
    expect(await instance.showReview(REJECTED, ACCEPTED)).toEqual({ landed: 'replaced', reason: 'no-layer' });
    // The document already holds the accepted text: no replacement, no re-seat of the store, no write.
    expect(transactions).not.toHaveBeenCalled();
    expect(editor.state.doc).toBe(doc);
    expect(focusDom(host)).toBe(view);
    expect(instance.getContent()).toBe(ACCEPTED);
    expect(instance.hasUnsavedEdits()).toBe(false);
    await instance.flush();
    expect(write).not.toHaveBeenCalled();
    expect(autosave.status('doc-under-test').revision).toBe(1);
    failure.mockRestore();
  });
});

describe('a newer load while a stored review is being shown (#439)', () => {
  it('never rolls a completed replacement back: a layer that arrives after it is not attached, and nothing lands', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, instance, editor, write, autosave } = await mountStored(ACCEPTED, {
      revision: 1,
      loadReviewLayer: async () => {
        await gate;
        return loadSuggestionLayer();
      },
    });
    const view = focusDom(host);
    const landing = instance.showReview(REJECTED, ACCEPTED);
    // The agent's turn takes over and completes while the chunk is still loading.
    expect(await instance.showAgentEdit(NEXT, agentTurn())).toEqual({ landed: 'replaced', reason: 'off' });
    expect(instance.getContent()).toBe(NEXT);
    release();
    expect(await landing).toEqual({ landed: 'replaced', reason: 'superseded' });
    expect(instance.getContent()).toBe(NEXT);
    expect(instance.review.state().pending).toBe(0);
    expect(focusDom(host)).toBe(view);
    await instance.flush();
    expect(write).not.toHaveBeenCalled();
    expect(autosave.status('doc-under-test').revision).toBe(2);
    // The writer's next keystroke is written against the agent's revision, from the agent's text.
    editor.view.dispatch(editor.state.tr.insertText('Typed. ', 1));
    await instance.flush();
    const sent = write.mock.calls[0]?.[0];
    expect(sent?.expectedRevision).toBe(2);
    expect(sent?.body).toContain('long since sailed');
    expect(sent?.body).not.toContain('twice');
  });
});

describe('the rejected text in the editable view (#439)', () => {
  it('is never there: the marked review is committed in one step, on a mount with the layer and on one that loads it', async () => {
    const mounts: Array<Partial<TiptapMountOptions>> = [{}, { agentEditMode: 'suggestions' }];
    for (const opts of mounts) {
      const seen: Array<{ content: string; pending: number }> = [];
      const mounted = await mountInto(ACCEPTED, {
        ...opts,
        onChange: () => seen.push({ content: mounted.instance.getContent(), pending: mounted.instance.review.state().pending }),
      });
      expect(await mounted.instance.showReview(REJECTED, ACCEPTED)).toEqual({ landed: 'suggestions', suggestions: 2 });
      // One document state, and it is the accepted text with its marks: the rejected text was never the editable document.
      expect(seen).toEqual([{ content: ACCEPTED, pending: 2 }]);
      expect(mounted.instance.review.rejectedBody()).toBe(REJECTED);
      expect(marks(mounted.host)).toBeGreaterThan(0);
    }
  });

  it('is never there when the marks are refused: every document the view passes through is the accepted text', async () => {
    // The editor holds the accepted text, and then another body: the refused marks put the accepted text there, in one step, and
    // the rejected text is never the document in between.
    for (const initial of [ACCEPTED, NEXT]) {
      const seen: string[] = [];
      const mounted = await mountInto(initial, {
        loadReviewLayer: () => loadSuggestionLayer(blind),
        onChange: () => seen.push(mounted.instance.getContent()),
      });
      expect(await mounted.instance.showReview(REJECTED, ACCEPTED)).toEqual({ landed: 'replaced', reason: 'mismatch' });
      expect(seen.filter((body) => body !== ACCEPTED)).toEqual([]);
      expect(mounted.instance.getContent()).toBe(ACCEPTED);
      expect(marks(mounted.host)).toBe(0);
    }
  });
});

describe('which stored review is on screen (#439)', () => {
  it('mints one generation per landed review, and answers none while no stored review is on screen', async () => {
    const { instance } = await mountInto(ACCEPTED);
    expect(instance.review.storedGeneration()).toBe(0);
    expect(await instance.showReview(REJECTED, ACCEPTED)).toEqual({ landed: 'suggestions', suggestions: 2 });
    const first = instance.review.storedGeneration();
    expect(first).toBeGreaterThan(0);
    // Every suggestion accepted: nothing of a stored review is on screen any more, and accepting is not an edit to save.
    expect(instance.review.acceptAll()).toBe(2);
    expect(instance.review.storedGeneration()).toBe(0);
    // The same editor shows the same pair again, and it is another review: a generation is never reused.
    expect(await instance.showReview(REJECTED, ACCEPTED)).toEqual({ landed: 'suggestions', suggestions: 2 });
    expect(instance.review.storedGeneration()).toBeGreaterThan(first);
  });

  it('answers none for the marks of an agent edit', async () => {
    const { instance } = await mountInto(ACCEPTED, { agentEditMode: 'suggestions' });
    expect((await instance.showAgentEdit(NEXT, agentTurn())).landed).toBe('suggestions');
    expect(instance.review.state().pending).toBeGreaterThan(0);
    expect(instance.review.storedGeneration()).toBe(0);
  });

  it('tells of an undo or redo that changed a stored review\'s marks, with the generation before and after', async () => {
    const { instance } = await mountInto(ACCEPTED);
    await instance.showReview(REJECTED, ACCEPTED);
    const generation = instance.review.storedGeneration();
    const changes: Array<{ direction: string; before: number; after: number }> = [];
    const off = instance.review.onStoredHistory((change) => changes.push(change));
    // A resolution is not a history transaction: it settles the marks and reports nothing.
    expect(instance.review.rejectAll()).toBe(2);
    expect(changes).toEqual([]);
    expect(instance.undo()).toBe(true);
    expect(changes).toEqual([{ direction: 'undo', before: 0, after: generation }]);
    expect(instance.review.storedGeneration()).toBe(generation);
    expect(instance.redo()).toBe(true);
    expect(changes).toEqual([
      { direction: 'undo', before: 0, after: generation },
      { direction: 'redo', before: generation, after: 0 },
    ]);
    // The listener is let go of, and a later undo reports nothing.
    off();
    expect(instance.undo()).toBe(true);
    expect(changes).toHaveLength(2);
  });

  it('reports nothing for a plain edit and its undo, which leave the marks as they are', async () => {
    // The mount asks for the review layer, so the view is not built again and `editor` is the one the review landed in.
    const { instance, editor } = await mountInto(ACCEPTED, { agentEditMode: 'suggestions' });
    await instance.showReview(REJECTED, ACCEPTED);
    const changes: unknown[] = [];
    const off = instance.review.onStoredHistory((change) => changes.push(change));
    editor.view.dispatch(editor.state.tr.insertText('Typed. ', 1));
    expect(instance.undo()).toBe(true);
    // The keystroke is gone, the marks are as they were, and nothing was reported.
    expect(instance.getContent()).toBe(ACCEPTED);
    expect(instance.review.state().pending).toBe(2);
    expect(changes).toEqual([]);
    off();
  });
});

