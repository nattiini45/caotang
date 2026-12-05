/**
 * [editor-engine.md] §4 — the Tiptap adapter: `EditorApi.mount` on a DOM element,
 * and the live half of §6, §7, §8 and §9 that the headless seam could not exercise.
 *
 * ## Where this sits
 *
 * `src/index.ts` is the headless surface and must stay importable without an engine,
 * a DOM or a store. This module is the one that needs all three, so it is exported
 * from its own entry point (`@caotang/editor/tiptap`) and not from the barrel. Nothing
 * in the headless modules imports it.
 *
 * ## What the adapter is built on, and what it is not allowed to decide
 *
 * The document is a `@tiptap/core` editor whose schema is §3's
 * ({@link caotangExtensions} is the proof). Every rule that decides what a Markdown
 * body *is* — parsing, serializing, the projection map, the lanes, the dialect
 * notices — runs on the headless modules, on a `caotangSchema` copy of the live
 * document. The adapter adds only what needs a view: the DOM, the selection the view
 * reports, and the transactions the view receives.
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
 *    store there is no acknowledgement, so the editor keeps its own dirty flag.
 * 5. **An agent apply never replaces unsaved user edits.** §8 and §9 say an apply over
 *    the user's mid-keystroke body is a conflict with the ghost preserved, and that a
 *    conflict is not data loss. So {@link TiptapEditorInstance.setContent} refuses with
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
import type { EditorView } from '@tiptap/pm/view';
import type { Node as PmNode } from '@tiptap/pm/model';
import type { Mapping } from '@tiptap/pm/transform';
import { EditorState, NodeSelection, Selection, TextSelection } from '@tiptap/pm/state';
import type { Transaction } from '@tiptap/pm/state';
import type { Autosave, AutosaveState, AutosaveStatus, FlushReport } from '@caotang/store';
import { countBody } from '@caotang/store';
import { CONTEXT_CHARS, MAX_EXACT_CHARS } from '../edit-anchors.js';
import { laneOf, markLane } from '../lanes.js';
import type { LaneOptions } from '../lanes.js';
import { insertionOf, parseWithDiagnostics, serialize } from '../pipeline.js';
import type { ParseResult } from '../pipeline.js';
import { caotangSchema } from '../schema.js';
import {
  bodyOffsetFromPmPos,
  buildProjectionMap,
  groupLossWarnings,
  textPositionFor,
} from '../seam.js';
import type {
  AgentEditInfo,
  AgentEditOutcome,
  EditorApi,
  EditorMountOptions,
  EditorSelection,
  LoadDiagnostics,
  LossWarningGroup,
  ProjectionMap,
  ReviewApi,
  ReviewableEditorInstance,
  ReviewState,
  TextAnchor,
} from '../seam.js';
import { caotangExtensions } from './extensions.js';
import { deleteOrphanNote, insertFootnote } from './footnotes.js';
import type { FootnoteNoteDeletion, FootnoteOrphan } from './footnotes.js';
import { footnoteTail } from '../footnotes.js';
import { createGhostPreview } from './ghost.js';
import { DEFAULT_EDITOR_LABELS, type EditorLabels } from './labels.js';
import type { GhostCallbacks, GhostPreview } from './ghost.js';
import {
  HISTORY_JOURNAL_VERSION,
  HISTORY_MAX_ENTRIES,
  createHistoryRing,
  freshState,
  historyKindOf,
  replayEntries,
  schemaSignature,
} from './history-journal.js';
import type { HistoryJournal, HistoryPort } from './history-journal.js';
import { createPictureController } from './pictures.js';
import type { PicturesPort } from './pictures.js';
import type { SuggestionLayer } from './suggestions.js';
import { insertedSpans, reachesScope, replacedSpans, shrinkSpan, unionSpan } from './undo-scope.js';
import type { Span } from './undo-scope.js';
import { editorSession, stepEditorSession, type EditorSessionEvent } from './session.js';

/**
 * The seam's mount options, plus what only the live editor needs. Every addition is
 * optional, so a caller that passes an `EditorMountOptions` gets the seam's behaviour.
 */
export interface TiptapMountOptions extends EditorMountOptions {
  /**
   * The document's revision as the store last reported it. **Required with `autosave`**:
   * the store's scheduler will not write a body it has no revision for (§9's guard), and
   * a mount without one is a programmer error. Without a store it is the number
   * `captureAnchor` reports, and {@link TiptapEditorInstance.setRevision} moves it.
   */
  revision?: number;
  /**
   * The store's autosave scheduler (`createAutosave` from `@caotang/store`), created and
   * owned by the caller. The editor opens the document on it at mount, forwards each user
   * edit to it, and asks it to flush on teardown. Its lifecycle signals (`pagehide`,
   * `visibilitychange`) are the caller's to wire when it creates the scheduler.
   */
  autosave?: Autosave;
  /** §8's Apply, Retry and Discard handlers. */
  ghost?: GhostCallbacks;
  /** The editor's own words; the app passes its translated set, and the package's English defaults fill any it leaves out. */
  labels?: Partial<EditorLabels>;
  /**
   * Shows the project's pictures and stores new ones (`pictures.ts`). With it the editor has the slash menu, takes picture files from
   * a drop or a paste, and has {@link TiptapEditorInstance.choosePictures}. Without it a picture is an `<img>` and nothing inserts one.
   */
  pictures?: PicturesPort;
  /**
   * §7: Lane 1's history across a reload. The app hands in the journal it kept for the document and is told when the history changes. The
   * journal rebuilds the user's undo only if it replays to the body the editor opened with (`history-journal.ts`).
   */
  history?: HistoryPort;
  /** §10's empty-document hint. */
  placeholder?: string;
  /**
   * §15: where an approved agent edit lands. `ghost` (the default) replaces the text, as `setContent` does. `suggestions` loads the
   * review layer when the editor mounts, and `showAgentEdit` then shows the edit as marks. A change takes effect on the next mount.
   */
  agentEditMode?: 'ghost' | 'suggestions';
  /** How the review layer is fetched. Absent, it is the dynamic import above; a test passes its own to stand in for the layer. */
  loadReviewLayer?: () => Promise<SuggestionLayer>;
  /** Default `true`, which is Tiptap's own default. Pass `false` if the app owns the stylesheet. */
  injectCSS?: boolean;
  /**
   * Whether the browser's spellchecker runs over the focus document. Default `false`, which is
   * editor-engine.md D9: Chromium's spellcheck is a documented severe slowdown at manuscript scale,
   * so turning it on is the app's decision, per document.
   */
  spellcheck?: boolean;
  /**
   * The save state changed for this document: an edit, a write, a failure or a conflict (§9). It is
   * driven by the store's own notifications, so a failed flush reaches the app without polling.
   * Without a store it reports the editor's own edits.
   */
  onSaveStatusChange?: (status: EditorSaveStatus) => void;
  /**
   * #270: the writer deleted the last marker of these notes. The notes are kept; the app asks whether
   * they go too and answers with {@link TiptapEditorInstance.deleteFootnoteNote}.
   */
  onFootnoteOrphaned?: (orphans: readonly FootnoteOrphan[]) => void;
}

/**
 * What the unsaved state is, as the store reports it (§9). A failed flush and a pending edit are not
 * the same state, so an indicator needs this and not `hasUnsavedEdits()` alone.
 */
export interface EditorSaveStatus {
  /** The store's state for the document. Without a store, `pending` while an edit is unsaved and `clean` otherwise. */
  readonly state: AutosaveState;
  /** The same answer as `hasUnsavedEdits()`: true while a body is unsaved or mid-write. */
  readonly dirty: boolean;
  /**
   * The latest failure, with its cause; revisionConflict separately retains an unresolved revision refusal.
   * `null` after a successful write, or when none has failed.
   */
  readonly lastError: unknown;
  readonly revisionConflict: boolean;
}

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

/** The seam's load diagnostics, grouped for the banner (grouping is a separate call). */
export interface LoadResult extends LoadDiagnostics {
  groups: LossWarningGroup[];
}

/** Options for `setContent`. The lane is `historyExcluded`, as on the seam. */
export interface SetContentOptions extends LaneOptions {
  /**
   * §7 rule 3's explicit restore: replace the document although it holds unsaved user
   * edits. The restore confirmation has already told the writer those edits go, so this
   * is the one replacement allowed to discard them. Without it an agent apply over
   * unsaved edits is refused. Only meaningful with `historyExcluded`.
   */
  discardUnsaved?: boolean;
  /**
   * With a store, on the agent lane: the revision the store holds for `body`, which is the
   * number the write that produced it settled on. The rebase sets the store's base to it in
   * the same step as the body (§9), so the next edit is written against the store's own
   * number. Absent, the base is the one the store reported when the replacement was made,
   * and the caller follows with {@link TiptapEditorInstance.setRevision}, as the desktop
   * app does today. Without a store it has no effect: the revision is {@link setRevision}'s.
   */
  revision?: number;
}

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

/**
 * The seam's instance, widened by what the app needs from a live editor. The seam's
 * members are unchanged, so a function that takes an `EditorInstance` takes this too.
 */
/** A kept caret: a selection's body offsets, and whether it was made from its end, which `revealRange` restores. */
export interface KeptCaret extends EditorSelection {
  backward?: boolean;
  /** The selection was a node, an inline picture: `revealRange` selects that node again rather than text over it (#1019). */
  node?: boolean;
}

export interface TiptapEditorInstance extends ReviewableEditorInstance {
  /** `restore` is the reopened window's own call: its caret reaches the browser when that window is focused (#1039). */
  revealRange(sel: KeptCaret, opts?: { restore?: boolean }): void;
  readonly ghost: GhostPreview;
  /** The load's diagnostics, grouped. Updated by every `setContent`. */
  loadResult(): LoadResult;
  /**
   * The store moved this document to `revision`, and the editor's body is the store's
   * body. A caller whose body changed re-syncs with `setContent` first. With a store, a
   * pending user edit keeps the revision it was typed against, so its write conflicts and
   * does not overwrite the store's newer revision (§9). A call never schedules a write of
   * a body the store has not been told about.
   */
  setRevision(revision: number): void;
  /** Whether user edits are not yet stored. `captureAnchor` and an agent apply both read it. */
  hasUnsavedEdits(): boolean;
  /**
   * Sends the pending user edits now, if any, and reports what the store did with them. The
   * store keeps one write in flight, so a call during a write waits for it rather than
   * sending a second one. A failed write keeps its body, and calling this again retries it. A
   * `conflict` outcome means the store moved on, and the edits are kept for the writer to
   * resolve, not dropped (§9).
   */
  flush(): Promise<FlushReport[]>;
  /**
   * The document's save state (§9): the store's state, `dirty`, and the last failure with its cause.
   * The indicator reads this, so a failed flush shows as an error and a pending edit does not.
   */
  saveStatus(): EditorSaveStatus;
  /**
   * The persisted form of Lane 1's history (`history-journal.ts`), or `null` when there is none to keep. It serializes the ring's base, so a
   * caller asks once per write. It answers after teardown with what the editor held.
   */
  historyJournal(): HistoryJournal | null;
  /**
   * Opens the file chooser and inserts the pictures chosen at the caret, as one undoable edit. Resolves with how many went in, and
   * with 0 when the writer cancelled or the mount has no picture port.
   */
  choosePictures(): Promise<number>;
  /** Stores the files as pictures and inserts them at the caret, as one undoable edit. Resolves with how many went in. */
  insertPictures(files: readonly File[]): Promise<number>;
  /**
   * #270, Lane 1: a footnote at the caret, with an empty note at the end of the document, and the caret
   * in the note — what Ctrl+Shift+6 does. `false` when the caret is where a footnote cannot go (inside a
   * note, a code block).
   */
  insertFootnote(): boolean;
  /**
   * #270, Lane 1: deletes the orphan's note if no marker refers to it any more, the answer to
   * `onFootnoteOrphaned`. The note is the one the question named, followed by the editor since
   * by its node (not whichever note holds its label, text or place now). `'referenced'` or
   * `'gone'`, and nothing changes, when the note has a marker again, or was removed or edited
   * (a look-alike note in its place is not it); the app tells the writer which.
   */
  deleteFootnoteNote(orphan: FootnoteOrphan): FootnoteNoteDeletion;
  /**
   * Replaces the app's labels in a mounted editor, as on a language switch, without remounting it. The footnote markers' and notes'
   * accessible names follow at once; the other words are read when their part is next drawn. English fills any left out.
   */
  setLabels(labels: Partial<EditorLabels>): void;
  /**
   * The caret or selection as body offsets, a collapsed caret included (`getSelection` answers `null` for one). `revealRange` puts it
   * back, which is how the windowed desktop returns a reopened document's caret. `backward` marks a selection made from its end, so
   * `revealRange` puts the active end back where it was. `null` after teardown.
   */
  getCaret(): KeptCaret | null;
  /** Lane 1: the user's own undo. Never reverts an agent apply. */
  undo(): boolean;
  /** Lane 1: the user's own redo. */
  redo(): boolean;
  /**
   * Parses and replaces the document. Rejects with {@link UnsavedEditsError} for an agent
   * apply over unsaved user edits, unless `discardUnsaved` is set. Rejects with
   * `LoadSupersededError` when a newer load or teardown takes over before it lands.
   *
   * With a store, an agent-lane replacement also rebases the store onto the body it puts in the
   * editor (`reseat`): the store's unsaved edits are dropped, and its persisted body becomes this one.
   * With `revision` given, the store's base moves to it in the same step; without it the base stays
   * the store's own until the app reports the new one with {@link setRevision}.
   *
   * **The app re-syncs the editor after a store-side body change.** The store's notices
   * now carry the body (`AutosaveEvent.body`), but the editor does not re-render from them yet. So an
   * agent apply, a restore or an undo-all that changes the stored body reaches the editor only when the
   * app calls this with `historyExcluded`, and then {@link setRevision}.
   */
  setContent(body: string, opts?: SetContentOptions): Promise<void>;
}

export interface TiptapEditorApi extends EditorApi {
  mount(host: HTMLElement, opts: TiptapMountOptions): Promise<TiptapEditorInstance>;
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

/** The meta an accept carries, so the update it causes is not mistaken for the writer's edit. */
const REVIEW_ACCEPT = 'caotangReviewAccept';

const assertElement = (host: unknown): HTMLElement => {
  if (host === null || typeof host !== 'object' || (host as { nodeType?: unknown }).nodeType !== 1) {
    throw new TypeError('EditorApi.mount: host must be an element (programmer error)');
  }
  return host as HTMLElement;
};

/**
 * A position text can be inserted at or selected from: `pos` itself when it sits in a
 * textblock, and otherwise the nearest such position. The seam's offsets are clamped
 * to text positions already, so this is the guard for a document whose only blocks hold
 * no text at all (an empty list item), where the seam's answer is a container position.
 */
const textPosition = (doc: PmNode, pos: number): number => {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  if ($pos.parent.inlineContent) return $pos.pos;
  return Selection.near($pos).from;
};

/**
 * Puts a range into the browser's own selection, as ProseMirror's own `selectionToDOM` does, for the case it leaves out: a window
 * whose editor is not focused yet, where the range has to be in the DOM before the writer's next keystroke extends it.
 */
const writeDomSelection = (view: EditorView, from: number, to: number): void => {
  const dom = view.dom.ownerDocument.getSelection();
  if (dom === null) return;
  try {
    const anchor = view.domAtPos(from);
    const head = view.domAtPos(to);
    dom.setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
  } catch {
    // A position the DOM cannot be asked for is not a range to write; the state's selection still holds it.
  }
};

/** The store's status, in the shape the editor reports. */
const toSaveStatus = (status: AutosaveStatus): EditorSaveStatus => ({
  state: status.state,
  dirty: status.dirty,
  lastError: status.lastError,
  revisionConflict: status.revisionConflict,
});

/** The editor's own flag, for a document with no store to report on. Nothing fails without a store. */
const localSaveStatus = (dirty: boolean): EditorSaveStatus => ({
  state: dirty ? 'pending' : 'clean',
  dirty,
  lastError: null,
  revisionConflict: false,
});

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
  const doc = host.ownerDocument;
  const docId = opts.docId;
  const autosave = opts.autosave;

  // The store is opened on the body the editor shows, at the revision that body is based on. With a
  // store, `settleStoreWork` has already chosen that body, which may be newer than the one given. `open`
  // keeps any work the store holds for this document, so a remount does not re-base it.
  if (autosave !== undefined && seed.revision !== undefined) {
    autosave.open(docId, { body: seed.body, revision: seed.revision });
  }

  // The DOM this instance owns. Two children: the focus document, and the ghost
  // region §8 renders below it. `destroy` removes the root and nothing else.
  const root = doc.createElement('div');
  root.className = 'caotang-editor';
  root.setAttribute('data-doc-id', docId);
  const focusEl = doc.createElement('div');
  focusEl.className = 'caotang-editor-focus';
  const ghostEl = doc.createElement('div');
  ghostEl.className = 'caotang-editor-ghost';
  root.append(focusEl, ghostEl);
  host.append(root);

  let session = editorSession(opts.agentEditMode === 'suggestions' ? layer === null ? 'unavailable' : 'suggestions' : 'ghost', autosave !== undefined);
  const send = (event: EditorSessionEvent): void => {
    const next = stepEditorSession(session, event);
    if (next.kind !== session.kind) root.dataset['state'] = next.kind;
    session = next;
  };
  const isDestroyed = (): boolean => session.kind === 'destroyed';
  root.dataset['state'] = session.kind;
  let load: LoadDiagnostics = { warnings: loaded.warnings, dialect: loaded.dialect };
  let lastBody = '';
  // The revision without a store. With one, the store's own `status().revision` is the number.
  let revision: number | undefined = seed.revision;
  // §7 rule 1's scope: the smallest span holding every text the user's undo can still
  // reach. `undo-scope.ts` explains why an agent apply is checked against it.
  let scope: Span | null = null;

  const pictures = opts.pictures === undefined ? null : createPictureController(opts.pictures);
  // The labels as the app last gave them: the mount's, then each `setLabels`.
  let liveLabels: Partial<EditorLabels> = opts.labels ?? {};
  const footnoteOptions = {
    ...(opts.onFootnoteOrphaned !== undefined ? { onFootnoteOrphaned: opts.onFootnoteOrphaned } : {}),
    currentLabels: () => liveLabels,
  };
  const editor = new Editor({
    element: focusEl,
    extensions: (() => {
      const options = {
        role: 'focus' as const,
        placeholder: opts.placeholder,
        ...(opts.labels === undefined ? {} : { labels: opts.labels }),
        ...(pictures === null ? {} : { pictures }),
        ...footnoteOptions,
      };
      return layer === null ? caotangExtensions(options) : layer.extensions(options);
    })(),
    content: loaded.doc.toJSON(),
    editable: opts.readOnly !== true,
    injectCSS: opts.injectCSS ?? true,
    enableContentCheck: false,
    // D9: off unless the app turns it on, and set explicitly so the attribute says what the editor does.
    editorProps: { attributes: { spellcheck: opts.spellcheck === true ? 'true' : 'false' } },
  });

  // --- Lane 1's history journal (history-journal.ts) ---------------------------------
  const liveSchema = editor.schema;
  const ring = createHistoryRing();
  ring.reset(editor.state.doc);
  /** The state before the transaction being handled, which tells an undo from a redo. */
  let lastState = editor.state;
  /** The document without review marks: the journal keeps the accepted text, never a mark (§15). */
  const plainOf = (node: PmNode): PmNode => layer?.project(node)?.doc ?? node;
  const serializeDoc = (node: PmNode): string => serialize(caotangSchema.nodeFromJSON(plainOf(node).toJSON()));
  const readJournal = (): HistoryJournal | null => ring.snapshot(serializeDoc, liveSchema);
  /** Tells the app the ring changed. Cheap by contract: the app reads the journal when it writes. */
  const announceHistory = (): void => opts.history?.onChange(readJournal);

  // --- Derived state, per document state (decisions 1 and 2) ---------------------
  interface Snapshot {
    readonly doc: PmNode;
    /** The document on `caotangSchema`, which is what serialization and the map read. With review marks it is the accepted text (§15). */
    readonly copy: PmNode;
    /** Live positions to the positions of `copy`, or `null` while the document holds no review marks. */
    readonly mapping: Mapping | null;
    text: string | null;
    map: ProjectionMap | null;
  }
  let snapshot: Snapshot | null = null;
  const current = (): Snapshot => {
    const live = editor.state.doc;
    if (snapshot === null || snapshot.doc !== live) {
      const projected = layer?.project(live) ?? null;
      snapshot = {
        doc: live,
        copy: caotangSchema.nodeFromJSON((projected?.doc ?? live).toJSON()),
        mapping: projected?.mapping ?? null,
        text: null,
        map: null,
      };
    }
    return snapshot;
  };

  /** The body projection. Serializes only: no offset map is built to answer it. */
  const body = (): string => {
    if (isDestroyed()) return lastBody;
    const shot = current();
    if (shot.text === null) shot.text = serialize(shot.copy);
    return shot.text;
  };

  /** A live position as the position the body projection reads, and back. They differ only while review marks are on screen. */
  const toProjected = (pos: number, assoc: -1 | 1 = 1): number => current().mapping?.map(pos, assoc) ?? pos;
  const toLive = (pos: number, assoc: -1 | 1 = 1): number => current().mapping?.invert().map(pos, assoc) ?? pos;

  /** The projection map, for the members that take or return offsets. Built at most once per document state. */
  const projection = (): ProjectionMap => {
    const shot = current();
    if (shot.map === null) shot.map = buildProjectionMap(shot.copy);
    return shot.map;
  };

  // --- Unsaved state and the revision the editor is based on ----------------------
  const unsaved = (): boolean => session.source.kind === 'autosave' ? autosave!.status(docId).dirty : session.source.dirty;
  const currentRevision = (): number | undefined =>
    autosave !== undefined ? autosave.status(docId).revision : revision;
  const saveStatus = (): EditorSaveStatus =>
    autosave !== undefined ? toSaveStatus(autosave.status(docId)) : localSaveStatus(unsaved());
  /** Tells the app the editor's own flag changed. The store reports its own changes, so this is for no store. */
  const publishLocal = (): void => {
    if (autosave === undefined && !isDestroyed()) opts.onSaveStatusChange?.(localSaveStatus(unsaved()));
  };
  const setLocallyEdited = (value: boolean): void => {
    const before = session;
    send({ type: 'local-edit', dirty: value });
    if (before === session) return;
    publishLocal();
  };

  /**
   * The selection the writer can see, which is the browser's, not always the one ProseMirror last committed: the view adopts a DOM
   * selection on its observer's turn, so a read in the same task as the keystroke would answer the range from before it (#1039).
   * Mapping the DOM selection's ends through the view is the answer the observer would reach, asked for on demand.
   */
  const currentSelection = (): Selection => {
    // The browser's own selection is the truth while both of its ends are inside this editor, focused or not: ProseMirror takes the
    // DOM selection on its observer's turn, so a read in the same task as a keystroke would answer the range from before it, and a
    // window whose focus has moved to its close button still shows the caret the writer left (#1039). `revealRange` writes a
    // restored range into the DOM as well, so the two agree whenever a reader asks.
    const view = editor.view;
    const dom = view.dom.ownerDocument.getSelection();
    if (dom === null || dom.anchorNode === null || dom.focusNode === null) return editor.state.selection;
    if (!view.dom.contains(dom.anchorNode) || !view.dom.contains(dom.focusNode)) return editor.state.selection;
    const committed = editor.state.selection;
    try {
      const anchor = view.posAtDOM(dom.anchorNode, dom.anchorOffset);
      const head = view.posAtDOM(dom.focusNode, dom.focusOffset);
      if (committed.anchor === anchor && committed.head === head) return committed;
      return TextSelection.create(view.state.doc, anchor, head);
    } catch {
      return committed;
    }
  };

  /** §4's `getSelection`: body offsets, `null` when collapsed or when the range maps to nothing. */
  const getSelection = (): EditorSelection | null => {
    if (isDestroyed()) return null;
    const selection = currentSelection();
    if (selection.empty) return null;
    const map = projection();
    // The end takes the earlier run at a markup boundary, so the range stops before the markup
    // that closes the run it selected (seam.ts, PmAssoc).
    const from = bodyOffsetFromPmPos(map, toProjected(selection.from, 1), 'start');
    const to = bodyOffsetFromPmPos(map, toProjected(selection.to, -1), 'end');
    return from === to ? null : { from, to };
  };

  /**
   * A restored range reaches the browser when its editor is focused next, which is the first moment it may be written there: the
   * browser's selection is the page's, one for every window, so writing it from an editor nobody is in would take it away from the
   * window the writer is working in (#1039, and the window the seventh editor reopens in). ProseMirror writes its state's selection
   * only while the editor owns that selection, so a window that has just reopened keeps its own caret where the closed window left
   * it, and the writer's next keystroke would extend that instead of the range just restored. A DOM with no boxes of its own — a
   * headless one in a unit test — has no selection to write into; there the state's answer is all there is.
   */
  let pendingRestore: { readonly anchor: number; readonly head: number } | null = null;
  const writeOnFocus = (): void => {
    const pending = pendingRestore;
    pendingRestore = null;
    if (pending === null || isDestroyed()) return;
    writeDomSelection(editor.view, pending.anchor, pending.head);
  };
  editor.view.dom.addEventListener('focus', writeOnFocus);

  const getCaret = (): KeptCaret | null => {
    if (isDestroyed()) return null;
    const selection = currentSelection();
    const map = projection();
    const from = bodyOffsetFromPmPos(map, toProjected(selection.from, 1), 'start');
    const to = selection.empty ? from : Math.max(from, bodyOffsetFromPmPos(map, toProjected(selection.to, -1), 'end'));
    if (selection instanceof NodeSelection) return { from, to, node: true };
    return selection.anchor > selection.head && to > from ? { from, to, backward: true } : { from, to };
  };

  const announce = (): void => {
    if (isDestroyed()) return;
    opts.onSelectionChange?.(getSelection());
  };

  /**
   * The user's unsaved text, taken now, while the document still holds it.
   *
   * §9's window holds the body of the user's last edit, and the body belongs to the
   * **write**, not to the keystroke that armed the window: the editor offers a
   * producer, and the scheduler reads the text when the body is needed. So a change
   * that is not the user's — an agent apply, a restore, a body that arrived from
   * elsewhere — must not be read by that producer as if the user had typed it, and
   * must not be written under the user's revision.
   *
   * Asking the store for the pending body takes the text as it is now and keeps it:
   * the write that follows sends what the user typed, and the agent's change is the
   * agent's own write to make. This is asked for *before* the change lands, which is
   * the only moment the user's text is still the document's text.
   *
   * The store's `pendingBodyOf` is the ask: it produces a producer's body once and
   * keeps it, so the flush that follows writes that same text without asking again.
   *
   * **What the ask cannot do is freeze a text it could not read.** The producer
   * yields the editor's own text, so a read that fails is that text failing to be
   * read: the capture leaves the store's pending source a producer still, and the
   * change lands on top of it. The next attempt reads the text again, and what it
   * reads then is the text the change left behind — so a producer that failed once
   * and then succeeded stores the change's text under the user's revision. That is
   * the hazard this capture closes, and a failed read is the one case where it
   * stays open; the store records the failure, so the "unsaved changes" indicator
   * is what the writer has.
   *
   * **A text the store could not read also refuses the next mount.** The mount
   * shows the store's unsaved body, and a body it could not read is not a body it
   * can show: mounting over it would replace the store's work with a body that
   * does not have it. So the mount is refused with
   * {@link UnreadablePendingBodyError}, which names the failure rather than
   * blaming a store that has not moved. The store keeps the text, and the mount
   * reads it again — the flush a mount makes asks a failed producer once more, so
   * a text that can be read now is stored, and one that cannot is still the
   * store's to keep.
   *
   * **The lane is the one this file reads everywhere.** A change that is not the
   * user's is a transaction carrying `addToHistory: false`, and `markLane` is the
   * only writer of that meta — so a change that arrives without it is a user
   * change by §7's own definition, and it is counted as one.
   */
  const capturePending = (): void => {
    if (autosave === undefined) return;
    autosave.pendingBodyOf(docId);
  };

  /**
   * Every transaction the adapter makes goes through here, after its lane is marked. An
   * agent apply that reaches the user's undo scope empties that undo after it lands, so
   * the user's Ctrl+Z cannot rebase its inverse over the agent's text (§7 rule 1).
   */
  const commit = (tr: Transaction): void => {
    if (isDestroyed()) return;
    const agent = tr.getMeta('addToHistory') === false;
    // A change that is not the user's, landing on a document with an unsaved edit of
    // the user's, must not become part of that edit's body. The body is taken first,
    // while the document still holds the user's text (§9).
    if (agent && tr.docChanged) capturePending();
    const collide = agent && tr.docChanged && reachesScope(replacedSpans(tr), scope);
    editor.view.dispatch(tr);
    if (collide) resetUndoHistory();
  };

  const dispatch = (tr: Transaction, laneOpts?: LaneOptions): void => {
    commit(markLane(tr, laneOpts));
  };

  /**
   * A fresh undo history over the same document and selection. This is the reset §7
   * rule 1 needs, and it is a view-level state swap: no transaction is emitted, so the
   * document is not saved or counted as an edit, and the redo stack goes with the undo.
   */
  const resetUndoHistory = (): void => {
    const state = editor.state;
    editor.view.updateState(
      EditorState.create({
        doc: state.doc,
        selection: state.selection,
        storedMarks: state.storedMarks,
        plugins: state.plugins,
      }),
    );
    scope = null;
    // The journal restarts with the history it records: a reload must not rebuild undo across the text that emptied it.
    lastState = editor.state;
    ring.reset(editor.state.doc);
    announceHistory();
  };

  /**
   * Shared by `replaceRange` and `insertAtSelection`: §4's primitive on the real view. The
   * text is body Markdown (`insertionOf`), so the offsets it is given and the offsets the
   * next projection reports are measured in the same spelling.
   */
  const replaceAt = (sel: EditorSelection, text: string, laneOpts?: LaneOptions): void => {
    if (isDestroyed()) return;
    const map = projection();
    const from = textPositionFor(map, sel.from);
    const to = textPositionFor(map, sel.to);
    if (from === null || to === null) return;
    const live = editor.state.doc;
    const [low, high] = from <= to ? [from, to] : [to, from];
    // The offsets name text of the body projection; while review marks are on screen the range is found in the live document.
    const start = toLive(low, 1);
    const end = toLive(high, -1);
    const at = textPosition(live, Math.min(start, end));
    const until = textPosition(live, Math.max(start, end));
    const tr = editor.state.tr;
    if (text.length === 0) {
      dispatch(tr.delete(at, until), laneOpts);
      return;
    }
    // ProseMirror's fitting joins the blocks around a range that crosses a block boundary,
    // which is what replacing a selection across two paragraphs does in any editor.
    // #270: the text is read against the notes this document defines, so a `[^1]` the agent kept stays a marker.
    const labels = footnoteTail(live).defs.map((def) => def.attrs.label as string);
    dispatch(tr.replace(at, until, insertionOf(text, editor.schema, labels)), laneOpts);
  };

  // --- §9: the dirty pipeline is the store's (decision 4) -----------------------
  /**
   * A user edit: forwarded to the store's clock, or counted locally when there is no store.
   *
   * The body is offered as a **producer** (§9): the body belongs to the write, not to
   * the keystroke, so the text is read when the write needs it — once per window —
   * rather than rendered on the leading edge of every keystroke and thrown away.
   */
  const noteUserEdit = (): void => {
    if (autosave === undefined) {
      setLocallyEdited(true);
      return;
    }
    autosave.noteEdit(docId, () => body());
  };

  // --- The view's events -------------------------------------------------------
  /**
   * The scope after a transaction. Every transaction moves it with the text it covers, so the scope never points at text that has moved. A
   * user transaction, undo and redo included, grows it to cover what it changed. An agent transaction does not, because agent text is not
   * the user's.
   */
  const followScope = (from: Span | null, transaction: Transaction, appended: readonly Transaction[]): Span | null => {
    if (!transaction.docChanged) return from;
    let next = from;
    if (next !== null) {
      for (const tr of [transaction, ...appended]) next = shrinkSpan(next, tr.mapping);
    }
    if (transaction.getMeta('addToHistory') === false) return next;
    for (const span of insertedSpans(transaction, appended)) next = unionSpan(next, span);
    return next;
  };
  editor.on('transaction', ({ transaction, appendedTransactions }) => {
    const before = lastState;
    lastState = editor.state;
    if (isDestroyed() || !transaction.docChanged) return;
    scope = followScope(scope, transaction, appendedTransactions);
    // §7: a Lane 2 change starts a new ring at the document it leaves, and a Lane 1 change is added to the ring.
    if (transaction.getMeta('addToHistory') === false) {
      ring.reset(editor.state.doc);
    } else {
      const kind = historyKindOf(before, editor.state, transaction);
      if (kind === null) ring.recordEdit(transaction);
      else ring.recordHistory(kind);
      if (ring.size() > HISTORY_MAX_ENTRIES) ring.compact((doc) => freshState(doc, editor.state.plugins), editor.state.doc);
    }
    announceHistory();
  });
  editor.on('update', ({ transaction }) => {
    if (isDestroyed()) return;
    // Lane 2 is an agent apply or a restore. The store already holds it, so it is not
    // a user edit and schedules nothing. Everything else is the user's, undo included.
    // An accept removes marks and changes no text the store holds (§15), so it is not an edit to save.
    if (transaction.getMeta('addToHistory') !== false && transaction.getMeta(REVIEW_ACCEPT) !== true) noteUserEdit();
    opts.onChange?.();
  });
  editor.on('selectionUpdate', announce);

  // A kept history is rebuilt only if it replays to the body this editor opened with. Anything else leaves the empty history it started with.
  if (opts.history?.journal !== undefined) {
    const journal = opts.history.journal;
    if (historyBase !== null && journal.schema === schemaSignature(liveSchema)) {
      try {
        const start = freshState(liveSchema.nodeFromJSON(historyBase.doc.toJSON()), editor.state.plugins);
        let followed: Span | null = null;
        const rebuilt = replayEntries(start, journal.entries, (tr, appended) => {
          followed = followScope(followed, tr, appended);
        });
        if (rebuilt !== null && serializeDoc(rebuilt.doc) === serializeDoc(editor.state.doc)) {
          editor.view.updateState(rebuilt);
          lastState = editor.state;
          scope = followed;
          ring.restore(start.doc, journal.entries);
        }
      } catch {
        // A journal that cannot be read is dropped like one that does not replay.
      }
    }
    // Told either way: a journal that did not rebuild is for the app to drop, or it would be tried again at every open.
    announceHistory();
  }

  const ghost = createGhostPreview(ghostEl, opts.ghost, { ...DEFAULT_EDITOR_LABELS, ...opts.labels });

  // §9's indicator: the store announces each change to a document's save state. Another
  // document's change is not this editor's to report, so it is filtered here, and the
  // subscription ends with the editor.
  const unsubscribeSaves = autosave?.subscribe((event) => {
    if (isDestroyed() || event.docId !== docId) return;
    opts.onSaveStatusChange?.(toSaveStatus(event.status));
  });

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
    // The replacement puts the store's body in the editor, so the user's unsaved edits, if
    // any were discarded, are no longer unsaved. Cleared before the commit, because a user
    // replacement is itself an edit and the update event must be the one that sets the flag.
    if (laneOf(setOpts) === 'agent') setLocallyEdited(false);
    commit(tr);
    noteLoad(next);
  };

  // --- §15: the review marks and the calls that resolve them (the lazily loaded layer's) ----
  const desk = layer?.createReview({
    editor,
    commit,
    destroyed: isDestroyed,
    replace: (next) => landReplacement(next, { historyExcluded: true }),
    markAgent: (tr) => markLane(tr, { historyExcluded: true }),
    matches: (doc, next) => serialize(caotangSchema.nodeFromJSON(doc.toJSON())) === serialize(next.doc),
    loaded: noteLoad,
  });

  /**
   * `setContent`'s road: parses `text`, rebases the store on it in the agent lane, and hands the parse to `land`.
   */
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
      // The lane is read from the options by the one reader there is (`laneOf`), the same one `markLane` uses.
      const agent = session.kind === 'loading' && session.lane === 'agent';
      if (agent && unsaved() && setOpts?.discardUnsaved !== true) {
        // §8 and §9: an apply over the user's mid-keystroke body is a conflict. Nothing is
        // replaced, so the keystrokes and the ghost both survive, and the apply can be made
        // again once the edits are stored or the writer confirms the restore.
        throw new UnsavedEditsError(docId);
      }
      if (agent && autosave !== undefined) {
        // The store is rebased onto the body this apply puts in the editor, so the two agree. The
        // rebase drops unsaved edits. A plain apply has none left to drop (the check above refused
        // them), so only a restore with `discardUnsaved` changes anything here. It is awaited before
        // the replacement, so an edit typed during the wait is replaced along with the rest. The base
        // moves with the body when the caller names its revision. Without one, the base read here is
        // the one the store reported when the replacement was made; a write in flight that settles during
        // the wait has a newer revision, and `reseat` keeps that one, since it never moves the base back.
        await autosave.reseat(docId, {
          body: serialize(next.doc),
          revision: setOpts?.revision ?? autosave.status(docId).revision,
        });
        // A later load, or a teardown, that began during the wait supersedes this one.
        checkCurrent();
      }
      return land(next);
    } finally {
      send({ type: 'settled', token });
    }
  };

  /**
   * §15's entry path. The store already holds `text`, so this only shows the difference. It falls back to `setContent` whenever
   * the marks could be wrong: the projection of the marked document must serialize to exactly the body the store holds.
   */
  const showAgentEdit = async (text: string, info: AgentEditInfo): Promise<AgentEditOutcome> => {
    const replaceOpts: SetContentOptions = { historyExcluded: true, discardUnsaved: true, revision: info.revision };
    // Read before the replacement: its reseat drops the unsaved typing, so afterwards the store reads clean. Typing that is
    // dropped is reported as `unsaved` even when the layer is also missing, so the writer is told about the loss.
    const dirty = unsaved();
    try {
      if (session.mode !== 'suggestions' || dirty) {
        await instance.setContent(text, replaceOpts);
        return { landed: 'replaced', reason: dirty && session.mode !== 'ghost' ? 'unsaved' : session.mode === 'unavailable' ? 'no-layer' : 'off' };
      }
      return await loadBody(text, replaceOpts, (next) => desk!.land(next, info.toolCallId));
    } catch (error) {
      if (error instanceof LoadSupersededError) return { landed: 'replaced', reason: 'superseded' };
      throw error;
    }
  };

  const instance: TiptapEditorInstance = {
    getContent: () => body(),

    setContent: async (text: string, setOpts?: SetContentOptions): Promise<void> => {
      await loadBody(text, setOpts, (next) => landReplacement(next, setOpts));
    },

    showAgentEdit,

    review: desk?.api ?? INERT_REVIEW,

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
      if (unsaved()) return null;
      const captured = currentRevision();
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

    getCaret,
    revealRange: (sel: KeptCaret, opts?: { restore?: boolean }): void => {
      if (isDestroyed()) return;
      const map = projection();
      const from = textPositionFor(map, sel.from);
      const to = textPositionFor(map, sel.to);
      if (from === null || to === null) return;
      const live = editor.state.doc;
      const [start, end] = from <= to ? [toLive(from, 1), toLive(to, -1)] : [toLive(to, 1), toLive(from, -1)];
      if (sel.node === true) {
        const at = textPosition(live, start);
        const picture = live.resolve(at).nodeAfter;
        if (picture?.isInline === true && NodeSelection.isSelectable(picture)) {
          dispatch(editor.state.tr.setSelection(NodeSelection.create(live, at)).scrollIntoView());
          return;
        }
      }
      const [anchor, head] = sel.backward === true ? [end, start] : [start, end];
      dispatch(
        editor.state.tr
          .setSelection(TextSelection.create(live, textPosition(live, anchor), textPosition(live, head)))
          .scrollIntoView(),
      );
      if (opts?.restore === true) {
        const restored = editor.state.selection;
        pendingRestore = editor.view.hasFocus() || editor.view.dom.getClientRects().length === 0 ? null : { anchor: restored.anchor, head: restored.head };
      }
    },

    insertAtSelection: (text: string, laneOpts?: LaneOptions): void => {
      if (isDestroyed()) return;
      // The caret, or the end of a selection: a primitive inserts, it does not replace.
      const at = bodyOffsetFromPmPos(projection(), toProjected(editor.state.selection.to));
      replaceAt({ from: at, to: at }, text, laneOpts);
    },

    replaceRange: (sel: EditorSelection, text: string, laneOpts?: LaneOptions): void => {
      replaceAt(sel, text, laneOpts);
    },

    ghost,

    wordCount: () => countBody(body()),

    focus: (): void => {
      if (!isDestroyed()) editor.view.focus();
    },

    setRevision: (next: number): void => {
      if (isDestroyed()) return;
      send({ type: 'acknowledged' });
      if (autosave !== undefined) {
        // The store owns the number. `open` on a document with outstanding work keeps that
        // work and its base, so a stale body is never re-labelled with the new revision (§9).
        autosave.open(docId, { body: body(), revision: next });
        return;
      }
      revision = next;
    },

    hasUnsavedEdits: (): boolean => !isDestroyed() && unsaved(),

    // After teardown the store still owns the state, because `destroy` has handed it the last write.
    saveStatus,

    flush: async (): Promise<FlushReport[]> => {
      if (isDestroyed() || autosave === undefined) return [];
      return autosave.flush(docId);
    },

    historyJournal: readJournal,

    choosePictures: (): Promise<number> =>
      isDestroyed() || pictures === null ? Promise.resolve(0) : pictures.choose(editor.view),

    insertPictures: (files: readonly File[]): Promise<number> =>
      isDestroyed() || pictures === null ? Promise.resolve(0) : pictures.insertFiles(editor.view, files, 'choose'),

    insertFootnote: (): boolean => {
      if (isDestroyed() || !editor.isEditable) return false;
      const done = insertFootnote(editor.state, (tr) => dispatch(tr));
      if (done) editor.view.focus();
      return done;
    },

    deleteFootnoteNote: (orphan: FootnoteOrphan): FootnoteNoteDeletion =>
      isDestroyed() ? 'gone' : deleteOrphanNote(editor.state, (tr) => dispatch(tr), orphan),

    setLabels: (labels: Partial<EditorLabels>): void => {
      if (isDestroyed()) return;
      liveLabels = labels;
      // A transaction that changes nothing, so the view redraws its decorations with the new words. Nothing is saved or undone.
      editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false));
    },

    undo: (): boolean => (isDestroyed() ? false : editor.commands.undo()),

    redo: (): boolean => (isDestroyed() ? false : editor.commands.redo()),

    destroy: (): void => {
      if (isDestroyed()) return;
      // The teardown's own store writes are not this editor's to report, so the listener goes first.
      unsubscribeSaves?.();
      // §9: a pending edit is not lost by teardown. The store starts the write now, and keeps
      // the body if the write fails, so the edit is still the store's to retry.
      if (autosave !== undefined) void autosave.flush(docId);
      // The body is read while the view still exists, so `getContent` can answer after
      // teardown with what the document held, and not with whatever was read before.
      lastBody = body();
      send({ type: 'destroy' });
      ghost.destroy();
      editor.view.dom.removeEventListener('focus', writeOnFocus);
      editor.destroy();
      root.remove();
    },

    loadResult: (): LoadResult => ({
      // Copies, so a caller that sorts or trims its banner cannot reorder §3.3's array.
      warnings: [...load.warnings],
      dialect: [...load.dialect],
      groups: groupLossWarnings(load.warnings),
    }),
  };

  return instance;
};
