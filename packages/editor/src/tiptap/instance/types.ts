/**
 * The live editor's public types ([editor-engine.md] §4): the mount options, the instance and
 * the save status. They are declared here rather than in `adapter.ts` so the adapter, the
 * instance modules and the package's type exports can name them without importing the DOM
 * implementation; `adapter.ts` re-exports them from the tiptap entry point.
 */
import type { Autosave, AutosaveState, FlushReport } from '@caotang/store';
import type { LaneOptions } from '../../lanes.js';
import type {
  EditorApi,
  EditorMountOptions,
  EditorSelection,
  LoadDiagnostics,
  LossWarningGroup,
  ReviewableEditorInstance,
} from '../../seam.js';
import type { FootnoteNoteDeletion, FootnoteOrphan } from '../footnotes.js';
import type { GhostCallbacks, GhostPreview } from '../ghost.js';
import type { HistoryJournal, HistoryPort } from '../history-journal.js';
import type { EditorLabels } from '../labels.js';
import type { PicturesPort } from '../pictures.js';
import type { SuggestionLayer } from '../suggestions.js';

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
   * A stored review (`showReview`, #439) loads the layer whatever this says, so a document with no review never loads it.
   */
  agentEditMode?: 'ghost' | 'suggestions';
  /**
   * How the review layer is fetched: by a mount in review mode, and by `showReview` when the mount did not load it. Absent, it is the
   * dynamic import above; a test passes its own to stand in for the layer.
   */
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

/** A kept caret: a selection's body offsets, and whether it was made from its end, which `revealRange` restores. */
export interface KeptCaret extends EditorSelection {
  backward?: boolean;
  /** The selection was a node, an inline picture: `revealRange` selects that node again rather than text over it (#1019). */
  node?: boolean;
}

/**
 * The seam's instance, widened by what the app needs from a live editor. The seam's
 * members are unchanged, so a function that takes an `EditorInstance` takes this too.
 */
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
