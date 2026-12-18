/** The live editor's public types ([editor-engine.md] §4): the mount options, the instance and the save status. */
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

/** The seam's mount options, plus what only the live editor needs. Every addition is optional. */
export interface TiptapMountOptions extends EditorMountOptions {
  /**
   * The document's revision as the store last reported it. **Required with `autosave`** (§9: the store will not write a body it has
   * no revision for). Without a store it is the number `captureAnchor` reports, and `setRevision` moves it.
   */
  revision?: number;
  /**
   * The store's autosave scheduler (`createAutosave`), created and owned by the caller, who also wires its lifecycle signals. The
   * editor opens the document on it at mount, forwards each user edit to it, and asks it to flush on teardown.
   */
  autosave?: Autosave;
  /** §8's Apply, Retry and Discard handlers. */
  ghost?: GhostCallbacks;
  /** The editor's own words; the app passes its translated set, and the package's English defaults fill any it leaves out. */
  labels?: Partial<EditorLabels>;
  /** Shows and stores the project's pictures (`pictures.ts`). Without it a picture is an `<img>` and nothing inserts one. */
  pictures?: PicturesPort;
  /** §7: Lane 1's history across a reload (`history-journal.ts`). */
  history?: HistoryPort;
  /** §10's empty-document hint. */
  placeholder?: string;
  /**
   * §15: where an approved agent edit lands. `ghost` (the default) replaces the text; `suggestions` loads the review layer at mount,
   * and `showAgentEdit` then shows the edit as marks. A change takes effect on the next mount.
   */
  agentEditMode?: 'ghost' | 'suggestions';
  /** How the review layer is fetched. Absent, it is the dynamic import; a test passes its own. */
  loadReviewLayer?: () => Promise<SuggestionLayer>;
  /** Default `true`, which is Tiptap's own default. Pass `false` if the app owns the stylesheet. */
  injectCSS?: boolean;
  /** The browser's spellchecker over the focus document. Default `false` (D9: a severe slowdown at manuscript scale). */
  spellcheck?: boolean;
  /** The save state changed (§9), driven by the store's notifications; without a store, the editor's own edits. */
  onSaveStatusChange?: (status: EditorSaveStatus) => void;
  /** #270: the writer deleted the last marker of these notes, which are kept; the app answers with `deleteFootnoteNote`. */
  onFootnoteOrphaned?: (orphans: readonly FootnoteOrphan[]) => void;
}

/** What the unsaved state is, as the store reports it (§9): a failed flush and a pending edit are not the same state. */
export interface EditorSaveStatus {
  /** The store's state for the document. Without a store, `pending` while an edit is unsaved and `clean` otherwise. */
  readonly state: AutosaveState;
  /** The same answer as `hasUnsavedEdits()`: true while a body is unsaved or mid-write. */
  readonly dirty: boolean;
  /** The latest failure with its cause, or `null`; `revisionConflict` separately keeps an unresolved revision refusal. */
  readonly lastError: unknown;
  readonly revisionConflict: boolean;
}

/** The seam's load diagnostics, grouped for the banner. */
export interface LoadResult extends LoadDiagnostics {
  groups: LossWarningGroup[];
}

/** Options for `setContent`. The lane is `historyExcluded`, as on the seam. */
export interface SetContentOptions extends LaneOptions {
  /**
   * §7 rule 3's explicit restore: replace the document although it holds unsaved user edits, which the restore confirmation has
   * already told the writer go. Without it an agent apply over unsaved edits is refused. Only meaningful with `historyExcluded`.
   */
  discardUnsaved?: boolean;
  /**
   * With a store, on the agent lane: the revision the store holds for `body`, so the rebase moves the store's base in the same step
   * (§9). Absent, the base stays the store's until the caller reports it with `setRevision`. Without a store it has no effect.
   */
  revision?: number;
}

/** A kept caret: a selection's body offsets, and whether it was made from its end, which `revealRange` restores. */
export interface KeptCaret extends EditorSelection {
  backward?: boolean;
  /** The selection was a node, an inline picture: `revealRange` selects that node again rather than text over it (#1019). */
  node?: boolean;
}

/** The seam's instance, widened by what the app needs from a live editor. */
export interface TiptapEditorInstance extends ReviewableEditorInstance {
  /** `restore` is the reopened window's own call: its caret reaches the browser when that window is focused (#1039). */
  revealRange(sel: KeptCaret, opts?: { restore?: boolean }): void;
  readonly ghost: GhostPreview;
  /** The load's diagnostics, grouped. Updated by every `setContent`. */
  loadResult(): LoadResult;
  /**
   * The store moved this document to `revision`, and the editor's body is the store's body. With a store, a pending user edit keeps
   * the revision it was typed against, so its write conflicts rather than overwrites the newer revision (§9).
   */
  setRevision(revision: number): void;
  /** Whether user edits are not yet stored. `captureAnchor` and an agent apply both read it. */
  hasUnsavedEdits(): boolean;
  /**
   * Sends the pending user edits now and reports what the store did with them. A call during a write waits for it; a failed write
   * keeps its body for the next call; a `conflict` keeps the edits for the writer to resolve (§9).
   */
  flush(): Promise<FlushReport[]>;
  /** The document's save state (§9), which the indicator reads. */
  saveStatus(): EditorSaveStatus;
  /** The persisted form of Lane 1's history, or `null` when there is none. It serializes, so ask once per write; it answers after teardown. */
  historyJournal(): HistoryJournal | null;
  /** Opens the file chooser and inserts the chosen pictures at the caret as one undoable edit; resolves with how many went in. */
  choosePictures(): Promise<number>;
  /** Stores the files as pictures and inserts them at the caret, as one undoable edit. Resolves with how many went in. */
  insertPictures(files: readonly File[]): Promise<number>;
  /** #270, Lane 1: a footnote at the caret, with an empty note and the caret in it (Ctrl+Shift+6). `false` where one cannot go. */
  insertFootnote(): boolean;
  /**
   * #270, Lane 1: deletes the orphan's note, followed by its node, if no marker refers to it any more: the answer to
   * `onFootnoteOrphaned`. `'referenced'` or `'gone'`, and nothing changes, otherwise.
   */
  deleteFootnoteNote(orphan: FootnoteOrphan): FootnoteNoteDeletion;
  /** Replaces the app's labels in a mounted editor (a language switch) without remounting it. English fills any left out. */
  setLabels(labels: Partial<EditorLabels>): void;
  /** The caret or selection as body offsets, a collapsed caret included, which `revealRange` puts back. `null` after teardown. */
  getCaret(): KeptCaret | null;
  /** Lane 1: the user's own undo. Never reverts an agent apply. */
  undo(): boolean;
  /** Lane 1: the user's own redo. */
  redo(): boolean;
  /**
   * Parses and replaces the document. Rejects with `UnsavedEditsError` for an agent apply over unsaved user edits unless
   * `discardUnsaved` is set, and with `LoadSupersededError` when a newer load or teardown takes over first. With a store, an
   * agent-lane replacement also rebases the store onto the body (`reseat`). The app re-syncs the editor after a store-side body
   * change by calling this with `historyExcluded`, then `setRevision`.
   */
  setContent(body: string, opts?: SetContentOptions): Promise<void>;
}

export interface TiptapEditorApi extends EditorApi {
  mount(host: HTMLElement, opts: TiptapMountOptions): Promise<TiptapEditorInstance>;
}
