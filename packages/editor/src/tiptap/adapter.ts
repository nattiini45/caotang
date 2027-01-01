/**
 * [editor-engine.md] §4 — the Tiptap adapter: `EditorApi.mount` on a DOM element,
 * and the live half of §6, §7, §8 and §9 that the headless seam could not exercise.
 *
 * ## Where this sits
 *
 * `src/index.ts` is the headless surface and must stay importable without an engine,
 * a DOM or a store. This module is the one that needs all three, so it is exported
 * from its own entry point (`@caotang/editor/tiptap`) and not from the barrel. Nothing
 * in the headless modules imports it. The parts of an instance live in `instance/`
 * (the DOM, Lane 1's history, the save track, the derived snapshot, the public types),
 * and `instance/types.ts` holds the option and instance shapes this file used to declare.
 *
 * ## What the adapter is built on, and what it is not allowed to decide
 *
 * The document is a `@tiptap/core` editor whose schema is §3's
 * ({@link caotangExtensions} is the proof). Every rule that decides what a Markdown
 * body *is* — parsing, serializing, the projection map, the lanes, the dialect
 * notices — runs on the headless modules, on a `caotangSchema` copy of the live
 * document (`instance/snapshot.ts`). The adapter adds only what needs a view: the
 * DOM, the selection the view reports, and the transactions the view receives.
 *
 * ## The decisions that are not obvious from the spec
 *
 * 1. **Serialization runs on a `caotangSchema` copy, transactions run on the live
 *    schema.** `remark-prosemirror` compares node types by identity against the
 *    node's own schema, and the live schema is a different instance. The copy is
 *    made from the document's JSON, which has §3's names by construction, so the
 *    headless code sees exactly what the headless tests see.
 * 2. **The body is derived on demand; the offset map only when an offset is asked
 *    for.** A flush or a keystroke needs the body string and nothing else, so `body()`
 *    serializes and stops. The projection map is built only by the members that take or
 *    return offsets (`getSelection`, `captureAnchor`, `revealRange`, and the primitives).
 *    Both are cached per document state. Before this split a flush built the map, which
 *    is the quadratic step.
 * 3. **Lane 1 and Lane 2 are told apart by the transaction's own meta, not by which
 *    method was called.** {@link markLane} is the only writer of `addToHistory: false`,
 *    and every lane decision in this file reads that meta back from the transaction. So
 *    a transaction carrying it is an agent apply or a restore, and anything else is the
 *    user's. That is what makes the autosave pipeline's "user edits only" rule hold for
 *    undo as well: an undo is the user's.
 * 4. **Autosave is the store's clock, not a second one.** The caller creates the
 *    store's `createAutosave` and passes it in. The store owns the 800 ms debounce, the
 *    one write in flight, the failure and conflict states, the dirty flag and the
 *    revision a write is based on. This file forwards every user edit to `noteEdit`,
 *    reads `status`, and has no timer, no flush and no constant of its own. Without a
 *    store there is no acknowledgement, so the editor keeps its own dirty flag
 *    (`instance/save-track.ts`).
 * 5. **An agent apply never replaces unsaved user edits.** §8 and §9 say an apply over
 *    the user's mid-keystroke body is a conflict with the ghost preserved, and that a
 *    conflict is not data loss. So `setContent` refuses with
 *    {@link UnsavedEditsError} while edits are unsaved, and leaves the document and the
 *    ghost as they were. A restore is the one replacement that may discard them, and it
 *    says so with `discardUnsaved`, which is §7 rule 3's explicit confirmation.
 * 6. **The primitives read their text as body Markdown, and an agent edit cannot reach
 *    the user's undo.** `replaceRange` and `insertAtSelection` parse their text with
 *    `insertionOf`, so `*x*` saves as `_x_`. An agent edit that overlaps
 *    the span the user's undo can reach empties that undo (`undo-scope.ts`, §7 rule 1),
 *    because `prosemirror-history` would otherwise rebase the user's inverse steps over
 *    the agent's text.
 */
import { Editor } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { EditorState, NodeSelection, TextSelection } from '@tiptap/pm/state';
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
  ReviewShowOutcome,
  ReviewState,
  TextAnchor,
} from '../seam.js';
import { footnoteTail } from '../footnotes.js';
import { caotangExtensions, REVIEW_ACCEPT } from './extensions.js';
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
import { historyKindOf } from './history-journal.js';
import type { StoredReviewHistoryChange } from '../seam.js';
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
 * The mount was refused because the store has moved the document past the body it was given, and holds
 * no unsaved body the editor could show instead: a write was still in flight, or a write
 * landed that this caller does not have. Taking the body would show a state the store has moved past,
 * and the next keystroke would replace the store's work with it. Nothing is mounted, and the store keeps
 * its work. Reload the document from the store, then mount again with that body and revision.
 *
 * An unsaved keystroke is not a reason to refuse: the mount shows it (see `settleStoreWork`).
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
 * The mount was refused because the store holds unsaved text it could not read:
 * the producer that yields the editor's own text failed.
 *
 * This is not the refusal {@link StaleMountError} names. The store has not moved
 * on, and it does hold unsaved work — the editor's text — but the editor cannot
 * show a body it could not read, and mounting over it would replace the store's
 * work with a body that does not have it. Nothing is mounted, and the store keeps
 * its text.
 *
 * The remedy is a mount again, because the flush a mount makes asks a failed
 * producer once more: a text that can be read now is stored, and the document is
 * then at a new revision — so reload it from the store and mount again, as
 * {@link StaleMountError} says. A text that still cannot be read is still the
 * store's to keep, and the failure is named here so the writer is told why.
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

/** A failure in words, for a message that names it. */
const describeFailure = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * An agent apply was refused because the user has unsaved edits in the document. The
 * document is unchanged, so the edits and the ghost survive (§8, §9).
 */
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

/** The review calls of an editor that is not in review mode: nothing is ever pending, and its rejected body is its plain body. */
const IDLE: ReviewState = { pending: 0, byToolCall: [], current: null, selected: 0, position: 0 };
const none = (): number => 0;
const INERT_REVIEW: Omit<ReviewApi, 'rejectedBody' | 'storedGeneration' | 'onStoredHistory'> = {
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

/** The body a mount shows, and the revision that body is based on. Without a store the revision is the caller's to report. */
interface MountSeed {
  readonly body: string;
  readonly revision: number | undefined;
}

/**
 * Before a mount takes its body, the store's outstanding work for the
 * document is settled, and the mount shows the body the store holds rather than the one it was given.
 *
 * A mount that took the body it was given would show a stored body while the store held a keystroke
 * that was not in it, and the next keystroke would replace the store's work with the stored body. So
 * the work is settled first. `flush` waits out a write in flight and sends a pending body, which leaves
 * the store clean, failed, or holding a body the flush could not send. Then:
 *
 * - **Unsaved keystrokes the store still holds** (a failed flush, or an edit that arrived while flushing)
 *   are what the editor shows, at the store's revision. The mount is not refused: the store keeps the
 *   keystrokes, so none is lost, and the editor shows them rather than an older body.
 * - **Unsaved text the store could not read** (a producer that failed) is refused with
 *   {@link UnreadablePendingBodyError}: the editor cannot show a body it could not read, and mounting
 *   over it would replace the store's work with a body that does not have it.
 * - **A flush that stored the unsaved body** leaves that body as the one the store holds, so the editor
 *   shows it at the revision the flush produced.
 * - **A write still running** has a body this caller cannot know yet, so the mount is refused.
 * - **A revision that moved without an unsaved body** was stored by a write the caller does not have,
 *   so the mount is refused rather than guessed at. The app reloads the document and mounts again.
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
    // The store still holds a body, and it is not one it can show: the producer
    // that yields the editor's text failed, and the failure is what the store
    // recorded. That is not the refusal `StaleMountError` names — the store has
    // not moved on, and it does hold unsaved work — so the cause is named
    // instead, and the store keeps the text.
    if (after.lastError !== null) throw new UnreadablePendingBodyError(docId, after.lastError);
    throw new StaleMountError(docId);
  }
  if (after.revision === before.revision) return loaded;
  if (unsaved !== null) return { body: unsaved, revision: after.revision };
  throw new StaleMountError(docId);
};

/** §15's review layer as its own chunk: what a mount in review mode fetches, and what `showReview` fetches when the mount did not. */
const fetchReviewLayer = (opts: TiptapMountOptions): Promise<SuggestionLayer> =>
  (opts.loadReviewLayer ?? (() => import('./suggestions.js').then((module) => module.loadSuggestionLayer())))();

/**
 * The Tiptap implementation of §4's `EditorApi`. Parsing is async, as §5 says, so
 * `mount` is too; everything after it is synchronous except `setContent`.
 */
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
    // The document the kept history started at, parsed here because the parse is asynchronous (§5) and the instance is built synchronously.
    const journal = opts.history?.journal;
    const historyBase =
      journal !== undefined && journal.version === HISTORY_JOURNAL_VERSION && journal.entries.length > 0
        ? await parseWithDiagnostics(journal.baseBody).catch(() => null)
        : null;
    // §15: the review layer is a separate chunk, fetched only by an editor that asks for it. A chunk that cannot load leaves the
    // editor in ghost mode, where `showAgentEdit` replaces the text.
    const layer =
      opts.agentEditMode === 'suggestions'
        ? await fetchReviewLayer(opts).catch((error: unknown) => {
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
  initialLayer: SuggestionLayer | null,
): TiptapEditorInstance => {
  const docId = opts.docId;
  const { root, focusEl, ghostEl } = mountRoot(host, docId);
  /** The review layer, as the mount left it; {@link attachLayer} sets it when a stored review loads it on demand (#439). */
  let layer: SuggestionLayer | null = initialLayer;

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
  /** The focus view over `doc`. {@link attachLayer} builds it again, because the review marks are part of the schema it is built with. */
  const buildView = (doc: PmNode): Editor =>
    new Editor({
      element: focusEl,
      extensions: layer === null ? caotangExtensions(extensionOptions) : layer.extensions(extensionOptions),
      content: doc.toJSON(),
      editable: opts.readOnly !== true,
      injectCSS: opts.injectCSS ?? true,
      enableContentCheck: false,
      // D9: off unless the app turns it on, and set explicitly so the attribute says what the editor does.
      editorProps: { attributes: { spellcheck: opts.spellcheck === true ? 'true' : 'false' } },
    });
  let editor = buildView(loaded.doc);
  let history = createLaneOneHistory(editor, { layer, port: opts.history, base: historyBase, destroyed: isDestroyed });
  let snapshot = createSnapshotCache(editor, layer);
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
  let restore = restoreOnFocus(editor.view);

  /** A selection's body offsets. The end takes the earlier run at a markup boundary, so the range stops before the markup
 *  that closes the run it selected (seam.ts, PmAssoc). */
  const offsetsOf = (selection: Selection): EditorSelection => {
    const map = snapshot.projection();
    const from = bodyOffsetFromPmPos(map, snapshot.toProjected(selection.from, 1), 'start');
    return { from, to: selection.empty ? from : bodyOffsetFromPmPos(map, snapshot.toProjected(selection.to, -1), 'end') };
  };

  /** Body offsets as live positions, in order: found in the projection, then mapped past any review marks on screen.
   *  While marks are on screen the range is found in the live document (`toLive`). */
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
   * user's pending body first, while the document still holds it (§9), and one that reaches the user's undo scope empties that undo
   * after it lands, so the user's Ctrl+Z cannot rebase its inverse over the agent's text (§7 rule 1).
   */
  const commit = (tr: Transaction): void => {
    if (isDestroyed()) return;
    if (tr.getMeta('addToHistory') === false && tr.docChanged) track.capturePending();
    const collide = history.reaches(tr);
    editor.view.dispatch(tr);
    if (collide) history.reset();
  };

  /**
   * #439: what a stored review is prepared under. `loads` counts the loads this editor has begun and the revisions it was told of,
   * `userEdits` the writer's own transactions. A review reserves both before it fetches anything and commits only while both are what
   * it reserved: a newer load owns the document, and the writer's typing is never replaced by a review.
   */
  let loads = 0;
  let userEdits = 0;
  /**
   * #439: which stored review is on screen. Each landed `showReview` mints a generation no other takes and remembers the turn its
   * marks carry, so the generation follows those marks through undo and redo; a turn this editor minted no review for is none.
   */
  let storedMinted = 0;
  const storedGenerations = new Map<number, number>();
  const storedHistory = new Set<(change: StoredReviewHistoryChange) => void>();
  /** The generation of the stored review whose marks `turns` name: the newest, or 0 when none of them is a review's. */
  const generationOf = (turns: readonly number[]): number => {
    let newest = 0;
    for (const turn of turns) newest = Math.max(newest, storedGenerations.get(turn) ?? 0);
    return newest;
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

  /** The view's own listeners, on whichever view is current. */
  const wireView = (): void => {
    editor.on('update', ({ transaction }) => {
      if (isDestroyed()) return;
      // Lane 2 is an agent apply or a restore. The store already holds it, so it is not
      // a user edit and schedules nothing. Everything else is the user's, undo included.
      // An accept removes marks and changes no text the store holds (§15), so it is not an edit to save.
      if (transaction.getMeta('addToHistory') !== false && transaction.getMeta(REVIEW_ACCEPT) !== true) {
        userEdits += 1;
        track.noteEdit();
      }
      opts.onChange?.();
    });
    editor.on('selectionUpdate', announce);
    // #439: an undo or redo that changed a stored review's marks is told to the app after the transaction, with the generation before
    // and after, so the entry follows the marks. A plain edit, a resolution and a replacement report nothing.
    let lastState = editor.state;
    editor.on('transaction', ({ transaction }) => {
      const before = lastState;
      lastState = editor.state;
      if (isDestroyed() || storedHistory.size === 0 || desk === null) return;
      const direction = historyKindOf(before, editor.state, transaction);
      if (direction === null) return;
      const beforeIds = desk.storedIdsOf(before.doc);
      const afterIds = desk.storedIdsOf(editor.state.doc);
      if (beforeIds.length === afterIds.length && beforeIds.every((id, index) => id === afterIds[index])) return;
      const change: StoredReviewHistoryChange = {
        direction,
        before: generationOf(desk.storedTurnsOf(before.doc)),
        after: generationOf(desk.storedTurnsOf(editor.state.doc)),
      };
      for (const listener of [...storedHistory]) listener(change);
    });
  };
  wireView();

  const ghost = createGhostPreview(ghostEl, opts.ghost, { ...DEFAULT_EDITOR_LABELS, ...opts.labels });

  // §4's carrier: the diagnostics of the load, by reference, once the editor exists.
  opts.onLoadDiagnostics?.(load);

  /** The body the editor now shows came from `next`: its diagnostics are the load's. */
  const noteLoad = (next: ParseResult): void => {
    load = { warnings: next.warnings, dialect: next.dialect };
    opts.onLoadDiagnostics?.(load);
    announce();
  };

  /** Puts `replacement`, a document on the live schema, in the place of the whole document, and reports the parse the body came from. */
  const install = (replacement: PmNode, loaded: ParseResult, setOpts?: SetContentOptions): void => {
    // The replacement's source provenance replaces the old one in the same transaction (source-provenance.ts).
    const tr = markLane(
      editor.state.tr
        .replaceWith(0, editor.state.doc.content.size, replacement.content)
        .setDocAttribute('provenance', replacement.attrs['provenance']),
      setOpts,
    );
    // The replacement puts the store's body in the editor, so the user's unsaved edits, if
    // any were discarded, are no longer unsaved. Cleared before the commit, because a user
    // replacement is itself an edit and the update event must be the one that sets the flag.
    if (laneOf(setOpts) === 'agent') track.clearLocal();
    commit(tr);
    noteLoad(loaded);
  };

  /** Puts a parsed body in the place of the whole document: `setContent`'s last step, and the fallback of `showAgentEdit`. */
  const landReplacement = (next: ParseResult, setOpts?: SetContentOptions): void =>
    install(editor.schema.nodeFromJSON(next.doc.toJSON()), next, setOpts);

  // §15: the review marks and the calls that resolve them (the lazily loaded layer's).
  /** The body `doc`, on the live schema, serializes to: the one reader of a projected document, for the match and for the rejected body. */
  const bodyOf = (doc: PmNode): string => serialize(caotangSchema.nodeFromJSON(doc.toJSON()));
  /** Whether `doc`, on the live schema, serializes to exactly the body `next` serializes to: the check a landing makes before it commits. */
  const matches = (doc: PmNode, next: ParseResult): boolean => bodyOf(doc) === serialize(next.doc);
  const makeDesk = () =>
    layer?.createReview({
      editor,
      commit,
      destroyed: isDestroyed,
      replace: (next) => landReplacement(next, { historyExcluded: true }),
      markAgent: (tr) => markLane(tr, { historyExcluded: true }),
      matches,
      bodyOf,
      loaded: noteLoad,
    }) ?? null;
  let desk = makeDesk();

  /**
   * The instance's review calls, whichever desk answers them now: the mount's, or the one {@link attachLayer} made. It is one object
   * a caller may hold for the life of the editor, so a review that arrives after the mount is still answered by the desk that holds
   * its marks; the listeners are this instance's own and are bound to whichever desk is current.
   */
  const reviewListeners = new Set<() => void>();
  let deskSubscription: (() => void) | null = null;
  const bindDesk = (): void => {
    deskSubscription?.();
    deskSubscription =
      desk === null
        ? null
        : desk.api.subscribe(() => {
            for (const listener of [...reviewListeners]) listener();
          });
  };
  const current = (): Omit<ReviewApi, 'rejectedBody' | 'storedGeneration' | 'onStoredHistory'> => desk?.api ?? INERT_REVIEW;
  const review: ReviewApi = {
    state: () => current().state(),
    subscribe: (listener) => {
      reviewListeners.add(listener);
      if (deskSubscription === null) bindDesk();
      return () => {
        reviewListeners.delete(listener);
        if (reviewListeners.size === 0) {
          deskSubscription?.();
          deskSubscription = null;
        }
      };
    },
    accept: () => current().accept(),
    reject: () => current().reject(),
    acceptToolCall: (toolCallId) => current().acceptToolCall(toolCallId),
    rejectToolCall: (toolCallId) => current().rejectToolCall(toolCallId),
    acceptAll: () => current().acceptAll(),
    rejectAll: () => current().rejectAll(),
    next: () => current().next(),
    previous: () => current().previous(),
    // With no layer there are no marks to reject, and after teardown the last body is all that is left: both are the plain body.
    rejectedBody: () => (desk === null || isDestroyed() ? body() : desk.api.rejectedBody()),
    // The two #439 members are the instance's own: they answer for whichever desk holds the marks, and for a history transaction
    // whichever view it ran on.
    storedGeneration: () => (desk === null || isDestroyed() ? 0 : generationOf(desk.storedTurnsOf(editor.state.doc))),
    onStoredHistory: (listener) => {
      storedHistory.add(listener);
      return () => {
        storedHistory.delete(listener);
      };
    },
  };

  /**
   * #439: the review layer arrives after the mount, and the marks are part of the schema the view is built with, so the view is built
   * again with them, over the document it holds now. Lane 1 starts empty on the new view and the port is told: the kept journal is not
   * replayed, which is what a Lane 2 replacement of the whole document does to the history anyway.
   */
  const attachLayer = (next: SuggestionLayer): void => {
    const doc = editor.state.doc;
    // The app names the surface it can see (`aria-label`, `aria-multiline`): the rebuilt view is a new element, so the `aria-*`
    // attributes the old one carried are put on the new one, or the editor's own rebuild would take the document's name away.
    const named = new Map<string, string>();
    for (const name of editor.view.dom.getAttributeNames()) {
      if (name.startsWith('aria-')) named.set(name, editor.view.dom.getAttribute(name) ?? '');
    }
    restore.dispose();
    editor.destroy();
    focusEl.replaceChildren();
    layer = next;
    editor = buildView(doc);
    for (const [name, value] of named) editor.view.dom.setAttribute(name, value);
    history = createLaneOneHistory(editor, { layer: next, port: opts.history, base: null, destroyed: isDestroyed });
    snapshot = createSnapshotCache(editor, next);
    restore = restoreOnFocus(editor.view);
    wireView();
    desk = makeDesk();
    if (reviewListeners.size > 0) bindDesk();
  };

  /** `setContent`'s road: parses `text`, rebases the store on it in the agent lane, and hands the parse to `land`. */
  const loadBody = async <T>(text: string, setOpts: SetContentOptions | undefined, land: (next: ParseResult) => T): Promise<T> => {
    if (isDestroyed()) throw new LoadSupersededError(docId);
    // #439: a stored review still being prepared is superseded by this load, whatever lane it is in.
    loads += 1;
    send({ type: 'load', lane: laneOf(setOpts) });
    const token = session.token;
    const checkCurrent = (): void => {
      if (session.kind !== 'loading' || session.token !== token) throw new LoadSupersededError(docId);
    };
    try {
      const next = await parseWithDiagnostics(text);
      checkCurrent();
      // The lane is read from the options by the one reader there is (`laneOf`), the same one `markLane` uses.
      const agent = session.kind === 'loading' && session.lane === 'agent';
      // §8 and §9: an apply over the user's mid-keystroke body is a conflict. Nothing is
      // replaced, so the keystrokes and the ghost both survive, and the apply can be made
      // again once the edits are stored or the writer confirms the restore.
      if (agent && track.unsaved() && setOpts?.discardUnsaved !== true) throw new UnsavedEditsError(docId);
      if (agent && track.reseat !== undefined) {
        // The store is rebased onto the body this apply puts in the editor, so the two agree. The
        // rebase drops unsaved edits. A plain apply has none left to drop (the check above refused
        // them), so only a restore with `discardUnsaved` changes anything here. It is awaited before
        // the replacement, so an edit typed during the wait is replaced along with the rest. The base
        // moves with the body when the caller names its revision. Without one, the base read here is
        // the one the store reported when the replacement was made; a write in flight that settles during
        // the wait has a newer revision, and `reseat` keeps that one, since it never moves the base back.
        // A later load, or a teardown, that began during the wait supersedes this one.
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
   * §15's entry path. The store already holds `text`, so this only shows the difference. It falls back to `setContent` whenever
   * the marks could be wrong: the projection of the marked document must serialize to exactly the body the store holds. #439: while
   * marks of no tool call are on screen — a stored review — it always falls back, and none of them is settled.
   */
  const showAgentEdit = async (text: string, info: AgentEditInfo): Promise<AgentEditOutcome> => {
    const replaceOpts: SetContentOptions = { historyExcluded: true, discardUnsaved: true, revision: info.revision };
    // Read before the replacement: its reseat drops the unsaved typing, so afterwards the store reads clean. Typing that is
    // dropped is reported as `unsaved` even when the layer is also missing, so the writer is told about the loss.
    const dirty = track.unsaved();
    // Read before the replacement too: marks of no tool call are a stored review, which an agent edit never settles. The store holds
    // `text`, so it goes on screen the way a ghost-mode agent edit puts it there, and the outcome says how many stored marks were on
    // screen so the app keeps its entry.
    const unsettled = desk?.unsettled() ?? 0;
    try {
      if (unsettled > 0) {
        await setContent(text, replaceOpts);
        return { landed: 'replaced', reason: 'review', unsettled };
      }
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

  /**
   * #439's entry path: a stored review. Both bodies are parsed and the marked document is prepared off-screen — over a state of the
   * rejected text that is never put in the view — and only the verified result is committed, in one step, under the generation the
   * review reserved before it fetched anything. Marks that would not project back to `acceptedBody` exactly put the accepted text
   * there instead, and the outcome says why (`diff`, `mismatch`). A review that is not shown leaves the document, the view and the
   * store exactly as they are: the app keeps the entry, and the next open shows it. The store is never re-seated on the rejected
   * text — the body it holds stays the accepted one, which is what `getContent()` reads.
   */
  const showReview = async (rejectedBody: string, acceptedBody: string): Promise<ReviewShowOutcome> => {
    // Read before anything is fetched: an editor that holds unsaved edits is left alone, and the review waits for the next open.
    if (track.unsaved()) return { landed: 'replaced', reason: 'unsaved' };
    // Reserved before the fetch: a load or an edit that arrives while the chunk loads, or while the bodies parse, moves it on, and
    // this review then lands nothing. A newer load owns the document, and the writer's typing is never replaced by a review.
    loads += 1;
    const reserved = { loads, edits: userEdits };
    const stale = (): 'superseded' | 'unsaved' | null => {
      if (isDestroyed() || loads !== reserved.loads) return 'superseded';
      return userEdits !== reserved.edits ? 'unsaved' : null;
    };
    const arrived =
      layer ??
      (await fetchReviewLayer(opts).catch((error: unknown) => {
        console.error('The review layer could not be loaded:', error);
        return null;
      }));
    // A layer that cannot load leaves the editor as it is: the document already holds the accepted text, and the app keeps the entry.
    if (arrived === null) return { landed: 'replaced', reason: 'no-layer' };
    const afterFetch = stale();
    if (afterFetch !== null) return { landed: 'replaced', reason: afterFetch };
    const [rejected, accepted] = await Promise.all([parseWithDiagnostics(rejectedBody), parseWithDiagnostics(acceptedBody)]);
    // The last gate. Nothing below yields, so the generation cannot move between this check and the commit.
    const beforeLanding = stale();
    if (beforeLanding !== null) return { landed: 'replaced', reason: beforeLanding };
    // The marks are part of the schema the view is built with, so a layer that arrived on demand is attached here — after the gates that leave
    // the editor as it is, so a review that answers `unsaved`, `superseded` or `no-layer` never rebuilds the view. One that answers `diff` or
    // `mismatch` has the layer attached and then puts the accepted text in by replacement.
    if (layer === null) attachLayer(arrived);
    // Off-screen: the marks are made over the rejected text on a state of its own, so the rejected text is never the editable document
    // and no body the store must not hold can be read from it. The turn is the desk's and is not recorded as a tool call's, so the
    // marks count as pending and make no per-turn row.
    const turn = desk!.nextTurn();
    let counter = 0;
    const tracked = arrived.trackAgentEdit(
      EditorState.create({ doc: editor.schema.nodeFromJSON(rejected.doc.toJSON()) }),
      editor.schema.nodeFromJSON(accepted.doc.toJSON()),
      () => `${turn}.${(counter += 1)}`,
      (tr) => markLane(tr, { historyExcluded: true }),
    );
    if (tracked === null || !matches(arrived.project(tracked.doc)?.doc ?? tracked.doc, accepted)) {
      landReplacement(accepted, { historyExcluded: true });
      return { landed: 'replaced', reason: tracked === null ? 'diff' : 'mismatch' };
    }
    // The review that lands is the one this generation names from here on: its marks carry `turn`, and undo and redo bring them back.
    storedGenerations.set(turn, (storedMinted += 1));
    // One commit, in Lane 2: the marked document replaces the whole document, so nothing of the writer's undo reaches it and no
    // intermediate body was ever the editor's.
    install(tracked.doc, accepted, { historyExcluded: true });
    return { landed: 'suggestions', suggestions: desk!.api.state().pending };
  };

  return {
    getContent: () => body(),
    setContent,
    showAgentEdit,
    showReview,
    review,
    getSelection,

    captureAnchor: (): TextAnchor | null => {
      const selection = getSelection();
      // A target longer than the bound is not captured, because edit-anchors §2 bounds `exact` and
      // the resolver refuses a longer one, so the anchor could never resolve. The caller splits the
      // target into anchored steps.
      if (selection === null || selection.to - selection.from > MAX_EXACT_CHARS) return null;
      // `exact` is read from the body, so the anchor must describe the body its revision
      // names. While the user's keystrokes are unsaved the body is not that body, and an
      // anchor would quote text the stored document does not contain. The capture waits for
      // the write (edit-anchors §2).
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
      // The store moved on, as it does for a newer load: a stored review still being prepared lands nothing (#439).
      loads += 1;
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
      // The teardown's own store writes are not this editor's to report, so the listener goes first.
      // §9: a pending edit is not lost by teardown. The store starts the write now, and keeps
      // the body if the write fails, so the edit is still the store's to retry.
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
