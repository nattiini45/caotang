/**
 * [editor-engine.md] §4 — the Tiptap adapter: `EditorApi.mount` on a DOM element, and the live half of §6, §7, §8 and §9.
 *
 * It needs an engine, a DOM and a store, so it is exported from its own entry point (`@caotang/editor/tiptap`), never from the
 * headless barrel. Every rule that decides what a Markdown body *is* runs on the headless modules over a `caotangSchema` copy of the
 * live document (`instance/snapshot.ts`); the adapter adds only what needs a view. The parts of an instance live in `instance/`.
 *
 * - **Lanes are read from the transaction's meta.** {@link markLane} is the only writer of `addToHistory: false`, so a transaction
 *   carrying it is an agent apply or a restore, and anything else (an undo included) is the user's.
 * - **Autosave is the store's clock** (`instance/save-track.ts`): the editor forwards user edits and reads the status.
 * - **An agent apply never replaces unsaved user edits** (§8, §9): `setContent` refuses with {@link UnsavedEditsError} and leaves the
 *   document and the ghost as they were. A restore says it may discard them with `discardUnsaved` (§7 rule 3).
 * - **The primitives read their text as body Markdown** (`insertionOf`), and an agent edit that overlaps the span the user's undo can
 *   reach empties that undo (`undo-scope.ts`, §7 rule 1).
 */
import { Editor } from '@tiptap/core';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import type { Selection, Transaction } from '@tiptap/pm/state';
import type { Autosave } from '@caotang/store';
import { countBody } from '@caotang/store';
import { CONTEXT_CHARS, MAX_EXACT_CHARS } from '../edit-anchors.js';
import { laneOf, markLane } from '../lanes.js';
import type { LaneOptions } from '../lanes.js';
import { insertionOf, parseWithDiagnostics, serialize } from '../pipeline.js';
import type { ParseResult } from '../pipeline.js';
import { caotangSchema } from '../schema.js';
import { bodyOffsetFromPmPos, groupLossWarnings, textPositionFor } from '../seam.js';
import type {
  AgentEditInfo,
  AgentEditOutcome,
  EditorSelection,
  LoadDiagnostics,
  ReviewApi,
  ReviewState,
  TextAnchor,
} from '../seam.js';
import { footnoteTail } from '../footnotes.js';
import { caotangExtensions } from './extensions.js';
import { deleteOrphanNote, insertFootnote } from './footnotes.js';
import type { FootnoteNoteDeletion, FootnoteOrphan } from './footnotes.js';
import { createGhostPreview } from './ghost.js';
import { HISTORY_JOURNAL_VERSION } from './history-journal.js';
import { DEFAULT_EDITOR_LABELS, type EditorLabels } from './labels.js';
import { createPictureController } from './pictures.js';
import type { SuggestionLayer } from './suggestions.js';
import { editorSession, stepEditorSession, type EditorSessionEvent } from './session.js';
import { assertElement, currentSelection, mountRoot, restoreOnFocus, textPosition } from './instance/dom.js';
import { createLaneOneHistory } from './instance/history.js';
import { localTrack, storeTrack } from './instance/save-track.js';
import { createSnapshotCache } from './instance/snapshot.js';
import type {
  KeptCaret,
  LoadResult,
  SetContentOptions,
  TiptapEditorApi,
  TiptapEditorInstance,
  TiptapMountOptions,
} from './instance/types.js';

/**
 * The mount was refused because the store has moved the document past the body it was given and holds no unsaved body the editor
 * could show instead: a write was still in flight, or a write landed that this caller does not have. Nothing is mounted and the store
 * keeps its work. Reload the document from the store, then mount again with that body and revision.
 */
export class StaleMountError extends Error {
  constructor(readonly docId: string) {
    super(
      `"${docId}" has work in the store that the body given to mount does not have, so the editor ` +
        'will not mount over it; reload the document from the store and mount again',
    );
    this.name = 'StaleMountError';
  }
}

/**
 * The mount was refused because the store holds unsaved text it could not read (the producer of the editor's text failed). The store
 * has not moved on, but the editor cannot show a body it could not read. Nothing is mounted and the store keeps its text; mounting
 * again asks the producer once more.
 */
export class UnreadablePendingBodyError extends Error {
  constructor(
    readonly docId: string,
    readonly error: unknown,
  ) {
    super(
      `"${docId}" holds unsaved text the editor could not read (${describeFailure(error)}), so the editor ` +
        'will not mount over it; the store keeps the text, and mounting again reads it again',
    );
    this.name = 'UnreadablePendingBodyError';
  }
}

const describeFailure = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** An agent apply was refused because the user has unsaved edits. The document is unchanged, so the edits and the ghost survive. */
export class UnsavedEditsError extends Error {
  constructor(readonly docId: string) {
    super(
      `"${docId}" has unsaved edits, so an agent apply cannot replace the document; the edits are kept`,
    );
    this.name = 'UnsavedEditsError';
  }
}

export class LoadSupersededError extends Error {
  constructor(readonly docId: string) {
    super(`The load for "${docId}" was superseded or its editor was destroyed`);
    this.name = 'LoadSupersededError';
  }
}

/** The review calls of an editor that is not in review mode: nothing is ever pending. */
const IDLE: ReviewState = { pending: 0, byToolCall: [], current: null, selected: 0, position: 0 };
const none = (): number => 0;
const INERT_REVIEW: ReviewApi = {
  state: () => IDLE,
  subscribe: () => () => {},
  accept: none,
  reject: none,
  acceptToolCall: none,
  rejectToolCall: none,
  acceptAll: none,
  rejectAll: none,
  next: () => false,
  previous: () => false,
};

/** The meta an accept carries, so its update is not mistaken for the writer's edit. Spelled here too: importing it would load the layer. */
const REVIEW_ACCEPT = 'caotangReviewAccept';

/** The body a mount shows, and the revision that body is based on. Without a store the revision is the caller's to report. */
interface MountSeed {
  readonly body: string;
  readonly revision: number | undefined;
}

/**
 * Settles the store's outstanding work before a mount takes its body, so the mount shows the body the store holds. A mount that took
 * the given body while the store held a keystroke not in it would replace the store's work on the next keystroke. `flush` waits out a
 * write in flight and sends a pending body; then:
 *
 * - unsaved keystrokes the store still holds are what the editor shows, at the store's revision (none is lost);
 * - unsaved text the store could not read is refused with {@link UnreadablePendingBodyError};
 * - a flush that stored the unsaved body leaves it as the store's body, shown at the revision the flush produced;
 * - a write still running, or a revision that moved without an unsaved body, is refused with {@link StaleMountError}.
 */
const settleStoreWork = async (
  autosave: Autosave,
  docId: string,
  loaded: { readonly body: string; readonly revision: number },
): Promise<{ readonly body: string; readonly revision: number }> => {
  // Read before the flush can store it: if the flush stores this body, it is the one the store holds after.
  const unsaved = autosave.pendingBodyOf(docId);
  const before = autosave.status(docId);
  if (!before.dirty) return loaded;
  await autosave.flush(docId);
  const after = autosave.status(docId);
  const pending = autosave.pendingBodyOf(docId);
  if (pending !== null) return { body: pending, revision: after.revision };
  if (after.dirty) {
    // A body the store cannot show: the producer failed, and the store recorded why.
    if (after.lastError !== null) throw new UnreadablePendingBodyError(docId, after.lastError);
    throw new StaleMountError(docId);
  }
  if (after.revision === before.revision) return loaded;
  if (unsaved !== null) return { body: unsaved, revision: after.revision };
  throw new StaleMountError(docId);
};

/** The Tiptap implementation of §4's `EditorApi`. Parsing is async (§5), so `mount` is too; after it only `setContent` is. */
export const createTiptapEditorApi = (): TiptapEditorApi => ({
  async mount(host: HTMLElement, opts: TiptapMountOptions): Promise<TiptapEditorInstance> {
    const element = assertElement(host);
    if (opts.autosave !== undefined && opts.revision === undefined) {
      throw new TypeError(
        'EditorApi.mount: autosave needs the revision the body was loaded at (programmer error, §9)',
      );
    }
    const seed: MountSeed =
      opts.autosave !== undefined && opts.revision !== undefined
        ? await settleStoreWork(opts.autosave, opts.docId, { body: opts.initialBody, revision: opts.revision })
        : { body: opts.initialBody, revision: opts.revision };
    const loaded = await parseWithDiagnostics(seed.body);
    // The document the kept history started at, parsed here because the parse is asynchronous and the instance is built synchronously.
    const journal = opts.history?.journal;
    const historyBase =
      journal !== undefined && journal.version === HISTORY_JOURNAL_VERSION && journal.entries.length > 0
        ? await parseWithDiagnostics(journal.baseBody).catch(() => null)
        : null;
    // §15: the review layer is a separate chunk. One that cannot load leaves the editor in ghost mode.
    const layer =
      opts.agentEditMode === 'suggestions'
        ? await (opts.loadReviewLayer ?? (() => import('./suggestions.js').then((module) => module.loadSuggestionLayer())))().catch((error: unknown) => {
            console.error('The review layer could not be loaded:', error);
            return null;
          })
        : null;
    return createInstance(element, opts, loaded, seed, historyBase, layer);
  },
});

const createInstance = (
  host: HTMLElement,
  opts: TiptapMountOptions,
  loaded: ParseResult,
  seed: MountSeed,
  historyBase: ParseResult | null,
  layer: SuggestionLayer | null,
): TiptapEditorInstance => {
  const docId = opts.docId;
  const { root, focusEl, ghostEl } = mountRoot(host, docId);

  let session = editorSession(opts.agentEditMode === 'suggestions' ? layer === null ? 'unavailable' : 'suggestions' : 'ghost', opts.autosave !== undefined);
  const send = (event: EditorSessionEvent): void => {
    const next = stepEditorSession(session, event);
    if (next.kind !== session.kind) root.dataset['state'] = next.kind;
    session = next;
  };
  const isDestroyed = (): boolean => session.kind === 'destroyed';
  /** A member that does nothing once the editor is torn down, and answers `dead` then. */
  const live = <A extends unknown[], R>(dead: R, fn: (...args: A) => R) => (...args: A): R => (isDestroyed() ? dead : fn(...args));
  root.dataset['state'] = session.kind;
  let load: LoadDiagnostics = { warnings: loaded.warnings, dialect: loaded.dialect };
  let lastBody = '';

  const pictures = opts.pictures === undefined ? null : createPictureController(opts.pictures);
  // The labels as the app last gave them: the mount's, then each `setLabels`.
  let liveLabels: Partial<EditorLabels> = opts.labels ?? {};
  const extensionOptions = {
    role: 'focus' as const,
    placeholder: opts.placeholder,
    ...(opts.labels === undefined ? {} : { labels: opts.labels }),
    ...(pictures === null ? {} : { pictures }),
    ...(opts.onFootnoteOrphaned !== undefined ? { onFootnoteOrphaned: opts.onFootnoteOrphaned } : {}),
    currentLabels: () => liveLabels,
  };
  const editor = new Editor({
    element: focusEl,
    extensions: layer === null ? caotangExtensions(extensionOptions) : layer.extensions(extensionOptions),
    content: loaded.doc.toJSON(),
    editable: opts.readOnly !== true,
    injectCSS: opts.injectCSS ?? true,
    enableContentCheck: false,
    // D9: off unless the app turns it on, and set explicitly so the attribute says what the editor does.
    editorProps: { attributes: { spellcheck: opts.spellcheck === true ? 'true' : 'false' } },
  });

  const history = createLaneOneHistory(editor, { layer, port: opts.history, base: historyBase, destroyed: isDestroyed });
  const snapshot = createSnapshotCache(editor, layer);
  const body = (): string => (isDestroyed() ? lastBody : snapshot.body());
  const track =
    opts.autosave !== undefined && seed.revision !== undefined
      ? storeTrack(opts.autosave, docId, { body: seed.body, revision: seed.revision }, body, opts.onSaveStatusChange)
      : localTrack(
          seed.revision,
          () => session.source.kind === 'local' && session.source.dirty,
          (dirty) => {
            const before = session;
            send({ type: 'local-edit', dirty });
            return before !== session;
          },
          opts.onSaveStatusChange,
        );
  const restore = restoreOnFocus(editor.view);

  /** A selection's body offsets. The end takes the earlier run at a markup boundary, so a range stops before the markup closing it. */
  const offsetsOf = (selection: Selection): EditorSelection => {
    const map = snapshot.projection();
    const from = bodyOffsetFromPmPos(map, snapshot.toProjected(selection.from, 1), 'start');
    return { from, to: selection.empty ? from : bodyOffsetFromPmPos(map, snapshot.toProjected(selection.to, -1), 'end') };
  };

  /** Body offsets as live positions, in order: found in the projection, then mapped past any review marks on screen. */
  const liveRange = (sel: EditorSelection): readonly [number, number] | null => {
    const map = snapshot.projection();
    const from = textPositionFor(map, sel.from);
    const to = textPositionFor(map, sel.to);
    if (from === null || to === null) return null;
    const [low, high] = from <= to ? [from, to] : [to, from];
    return [snapshot.toLive(low, 1), snapshot.toLive(high, -1)];
  };

  /** §4's `getSelection`: body offsets, `null` when collapsed or when the range maps to nothing. */
  const getSelection = live(null, (): EditorSelection | null => {
    const selection = currentSelection(editor.view);
    if (selection.empty) return null;
    const { from, to } = offsetsOf(selection);
    return from === to ? null : { from, to };
  });

  const announce = (): void => {
    if (!isDestroyed()) opts.onSelectionChange?.(getSelection());
  };

  /**
   * Every transaction the adapter makes goes through here, after its lane is marked. A change that is not the user's takes the
   * user's pending body first, while the document still holds it (§9), and one that reaches the user's undo scope empties that undo.
   */
  const commit = (tr: Transaction): void => {
    if (isDestroyed()) return;
    if (tr.getMeta('addToHistory') === false && tr.docChanged) track.capturePending();
    const collide = history.reaches(tr);
    editor.view.dispatch(tr);
    if (collide) history.reset();
  };

  const dispatch = (tr: Transaction, laneOpts?: LaneOptions): void => {
    commit(markLane(tr, laneOpts));
  };

  /** §4's primitive on the real view, shared by `replaceRange` and `insertAtSelection`. The text is body Markdown (`insertionOf`). */
  const replaceAt = live(undefined, (sel: EditorSelection, text: string, laneOpts?: LaneOptions): void => {
    const range = liveRange(sel);
    if (range === null) return;
    const doc = editor.state.doc;
    const at = textPosition(doc, Math.min(...range));
    const until = textPosition(doc, Math.max(...range));
    const tr = editor.state.tr;
    if (text.length === 0) {
      dispatch(tr.delete(at, until), laneOpts);
      return;
    }
    // ProseMirror's fitting joins the blocks around a range that crosses a block boundary. #270: the text is read against the notes
    // this document defines, so a `[^1]` the agent kept stays a marker.
    const labels = footnoteTail(doc).defs.map((def) => def.attrs.label as string);
    dispatch(tr.replace(at, until, insertionOf(text, editor.schema, labels)), laneOpts);
  });

  editor.on('update', ({ transaction }) => {
    if (isDestroyed()) return;
    // Lane 2 is already the store's, and an accept removes marks without changing stored text (§15); everything else is the user's.
    if (transaction.getMeta('addToHistory') !== false && transaction.getMeta(REVIEW_ACCEPT) !== true) track.noteEdit();
    opts.onChange?.();
  });
  editor.on('selectionUpdate', announce);

  const ghost = createGhostPreview(ghostEl, opts.ghost, { ...DEFAULT_EDITOR_LABELS, ...opts.labels });

  // §4's carrier: the diagnostics of the load, by reference, once the editor exists.
  opts.onLoadDiagnostics?.(load);

  /** The body the editor now shows came from `next`: its diagnostics are the load's. */
  const noteLoad = (next: ParseResult): void => {
    load = { warnings: next.warnings, dialect: next.dialect };
    opts.onLoadDiagnostics?.(load);
    announce();
  };

  /** Puts a parsed body in the place of the whole document: `setContent`'s last step, and the fallback of `showAgentEdit`. */
  const landReplacement = (next: ParseResult, setOpts?: SetContentOptions): void => {
    const replacement = editor.schema.nodeFromJSON(next.doc.toJSON());
    // The replacement's source provenance replaces the old one in the same transaction (source-provenance.ts).
    const tr = markLane(
      editor.state.tr
        .replaceWith(0, editor.state.doc.content.size, replacement.content)
        .setDocAttribute('provenance', replacement.attrs['provenance']),
      setOpts,
    );
    // The store's body is in the editor, so discarded edits are no longer unsaved. Cleared before the commit, because a user
    // replacement is itself an edit and its update must be the one that sets the flag.
    if (laneOf(setOpts) === 'agent') track.clearLocal();
    commit(tr);
    noteLoad(next);
  };

  // §15: the review marks and the calls that resolve them (the lazily loaded layer's).
  const desk = layer?.createReview({
    editor,
    commit,
    destroyed: isDestroyed,
    replace: (next) => landReplacement(next, { historyExcluded: true }),
    markAgent: (tr) => markLane(tr, { historyExcluded: true }),
    matches: (doc, next) => serialize(caotangSchema.nodeFromJSON(doc.toJSON())) === serialize(next.doc),
    loaded: noteLoad,
  });

  /** `setContent`'s road: parses `text`, rebases the store on it in the agent lane, and hands the parse to `land`. */
  const loadBody = async <T>(text: string, setOpts: SetContentOptions | undefined, land: (next: ParseResult) => T): Promise<T> => {
    if (isDestroyed()) throw new LoadSupersededError(docId);
    send({ type: 'load', lane: laneOf(setOpts) });
    const token = session.token;
    const checkCurrent = (): void => {
      if (session.kind !== 'loading' || session.token !== token) throw new LoadSupersededError(docId);
    };
    try {
      const next = await parseWithDiagnostics(text);
      checkCurrent();
      const agent = session.kind === 'loading' && session.lane === 'agent';
      // §8 and §9: an apply over the user's mid-keystroke body is a conflict, and nothing is replaced.
      if (agent && track.unsaved() && setOpts?.discardUnsaved !== true) throw new UnsavedEditsError(docId);
      if (agent && track.reseat !== undefined) {
        // Awaited before the replacement, so an edit typed during the wait is replaced along with the rest; a later load or a
        // teardown that began during the wait supersedes this one.
        await track.reseat(serialize(next.doc), setOpts?.revision);
        checkCurrent();
      }
      return land(next);
    } finally {
      send({ type: 'settled', token });
    }
  };

  const setContent = async (text: string, setOpts?: SetContentOptions): Promise<void> => {
    await loadBody(text, setOpts, (next) => landReplacement(next, setOpts));
  };

  /**
   * §15's entry path. The store already holds `text`, so this only shows the difference, and falls back to `setContent` whenever the
   * marks could be wrong. Unsaved typing is read first, because the replacement's reseat drops it; it is reported as `unsaved` even
   * when the layer is also missing, so the writer is told about the loss.
   */
  const showAgentEdit = async (text: string, info: AgentEditInfo): Promise<AgentEditOutcome> => {
    const replaceOpts: SetContentOptions = { historyExcluded: true, discardUnsaved: true, revision: info.revision };
    const dirty = track.unsaved();
    try {
      if (session.mode !== 'suggestions' || dirty) {
        await setContent(text, replaceOpts);
        return { landed: 'replaced', reason: dirty && session.mode !== 'ghost' ? 'unsaved' : session.mode === 'unavailable' ? 'no-layer' : 'off' };
      }
      return await loadBody(text, replaceOpts, (next) => desk!.land(next, info.toolCallId));
    } catch (error) {
      if (error instanceof LoadSupersededError) return { landed: 'replaced', reason: 'superseded' };
      throw error;
    }
  };

  return {
    getContent: () => body(),
    setContent,
    showAgentEdit,
    review: desk?.api ?? INERT_REVIEW,
    getSelection,

    captureAnchor: (): TextAnchor | null => {
      const selection = getSelection();
      // edit-anchors §2 bounds `exact`, so a longer target could never resolve; the caller splits it into anchored steps.
      if (selection === null || selection.to - selection.from > MAX_EXACT_CHARS) return null;
      // While keystrokes are unsaved the body is not the one the revision names, so the capture waits for the write.
      if (track.unsaved()) return null;
      const captured = track.revision();
      if (captured === undefined) return null;
      const text = body();
      return {
        from: selection.from,
        to: selection.to,
        exact: text.slice(selection.from, selection.to),
        prefix: text.slice(Math.max(0, selection.from - CONTEXT_CHARS), selection.from),
        suffix: text.slice(selection.to, Math.min(text.length, selection.to + CONTEXT_CHARS)),
        capturedRevision: captured,
      };
    },

    getCaret: live(null, (): KeptCaret | null => {
      const selection = currentSelection(editor.view);
      const offsets = offsetsOf(selection);
      const from = offsets.from;
      const to = Math.max(from, offsets.to);
      if (selection instanceof NodeSelection) return { from, to, node: true };
      return selection.anchor > selection.head && to > from ? { from, to, backward: true } : { from, to };
    }),

    revealRange: live(undefined, (sel: KeptCaret, revealOpts?: { restore?: boolean }): void => {
      const range = liveRange(sel);
      if (range === null) return;
      const [start, end] = range;
      const doc = editor.state.doc;
      if (sel.node === true) {
        const at = textPosition(doc, start);
        const picture = doc.resolve(at).nodeAfter;
        if (picture?.isInline === true && NodeSelection.isSelectable(picture)) {
          dispatch(editor.state.tr.setSelection(NodeSelection.create(doc, at)).scrollIntoView());
          return;
        }
      }
      const [anchor, head] = sel.backward === true ? [end, start] : [start, end];
      dispatch(
        editor.state.tr
          .setSelection(TextSelection.create(doc, textPosition(doc, anchor), textPosition(doc, head)))
          .scrollIntoView(),
      );
      if (revealOpts?.restore === true) restore.arm();
    }),

    insertAtSelection: live(undefined, (text: string, laneOpts?: LaneOptions): void => {
      // The caret, or the end of a selection: a primitive inserts, it does not replace.
      const at = bodyOffsetFromPmPos(snapshot.projection(), snapshot.toProjected(editor.state.selection.to));
      replaceAt({ from: at, to: at }, text, laneOpts);
    }),

    replaceRange: replaceAt,
    ghost,
    wordCount: () => countBody(body()),
    focus: live(undefined, () => editor.view.focus()),

    setRevision: live(undefined, (next: number): void => {
      send({ type: 'acknowledged' });
      track.setRevision(next);
    }),

    hasUnsavedEdits: live(false, () => track.unsaved()),
    // After teardown the store still owns the state, because `destroy` has handed it the last write.
    saveStatus: () => track.status(),
    flush: async () => (isDestroyed() ? [] : track.flush()),
    historyJournal: history.journal,

    choosePictures: (): Promise<number> =>
      isDestroyed() || pictures === null ? Promise.resolve(0) : pictures.choose(editor.view),

    insertPictures: (files: readonly File[]): Promise<number> =>
      isDestroyed() || pictures === null ? Promise.resolve(0) : pictures.insertFiles(editor.view, files, 'choose'),

    insertFootnote: live(false, (): boolean => {
      if (!editor.isEditable) return false;
      const done = insertFootnote(editor.state, (tr) => dispatch(tr));
      if (done) editor.view.focus();
      return done;
    }),

    deleteFootnoteNote: live<[FootnoteOrphan], FootnoteNoteDeletion>('gone', (orphan) => deleteOrphanNote(editor.state, (tr) => dispatch(tr), orphan)),

    setLabels: live(undefined, (labels: Partial<EditorLabels>): void => {
      liveLabels = labels;
      // A transaction that changes nothing, so the view redraws its decorations with the new words. Nothing is saved or undone.
      editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false));
    }),

    undo: live(false, () => editor.commands.undo()),
    redo: live(false, () => editor.commands.redo()),

    destroy: live(undefined, (): void => {
      // §9: a pending edit is not lost by teardown; the store starts the write now and keeps the body if it fails.
      track.close();
      // Read while the view still exists, so `getContent` answers after teardown with what the document held.
      lastBody = body();
      send({ type: 'destroy' });
      ghost.destroy();
      restore.dispose();
      editor.destroy();
      root.remove();
    }),

    loadResult: (): LoadResult => ({
      // Copies, so a caller that sorts or trims its banner cannot reorder §3.3's array.
      warnings: [...load.warnings],
      dialect: [...load.dialect],
      groups: groupLossWarnings(load.warnings),
    }),
  };
};
