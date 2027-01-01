/**
 * [editor-engine.md] §4 — `EditorApi`, the engine-agnostic seam, and the
 * **projection map** the spec calls its one subtle mechanism. The map itself lives in
 * `projection.ts`, which this module re-exports.
 *
 * ## What this module is, and what it is not
 *
 * It is the **interface** plus the **coordinate bridge**. §4 states the property
 * that makes the interface importable headless, and this file is that property
 * working: it imports no engine, no DOM *value* and no store. The only engine type
 * it names is `Node` from `@tiptap/pm/model`, which is the document model §3's
 * schema already uses, not a view, an editor or a plugin.
 *
 * It is **not** the Tiptap adapter. §4's `mount` is implemented there, and the
 * in-memory implementation this slice tests against
 * (`test/memory-api.ts`) is a *fixture*, not the product's second engine: it
 * exists because an interface nothing implements satisfies every test written
 * about it. What is measured to be absent from this package is named at the end
 * of this comment rather than left for the reader to infer.
 *
 * ## What is deliberately absent, named so it cannot be read as the editor finishing
 *
 * The Tiptap adapter and its `mount` are **not in this file**, and that is the
 * point: this module stays headless. They live in `src/tiptap/`, reached through
 * `@caotang/editor/tiptap`, and implement the interfaces above on a real view. §8's
 * ghost rendering and §9's dirty pipeline are there too. What this file still does
 * not own is §6's anchor **resolution** (the four-step ladder, in `edit-anchors.ts`):
 * `captureAnchor` here only reads the selection, and the adapter takes the revision
 * from the store because §9 makes the store its owner.
 *
 * **§7's two-lane undo is not on that list**: it is `./lanes.js`, the one place that reads `historyExcluded`
 * and the one that writes `addToHistory: false`. It left this list because the
 * thing that kept it out was not a scope decision — §7's mechanism is
 * `EditorState` + transactions with no view, so it was buildable headless the
 * whole time and no row had asked for it. §4's three `historyExcluded`
 * parameters are now spelled with `lanes.ts`'s `LaneOptions`, so the interface
 * and the read cannot drift apart.
 */
import type { DialectNotice } from './dialect.js';
import type { LossWarning } from './handlers.js';
import type { LaneOptions } from './lanes.js';

export {
  bodyOffsetFromPmPos,
  buildProjectionMap,
  pmFromBodyOffset,
  prefixBlockSpans,
  textPositionFor,
} from './projection.js';
export type { PmAssoc, ProjectionBlock, ProjectionMap, ProjectionRun, RunMatch } from './projection.js';

/** §4's two interfaces that are pure data. Offsets are body-projection char offsets
 *  (UTF-16 code units, 0-indexed, `to` exclusive) — edit-anchors.md §2. */
export interface EditorSelection {
  from: number;
  to: number;
}

/**
 * edit-anchors.md §2's `TextAnchor`, declared there and re-exported here
 * unchanged. §4's `captureAnchor` returns one, and this file is the seam that
 * has to name it.
 */
export interface TextAnchor {
  from: number;
  to: number;
  exact: string;
  prefix: string;
  suffix: string;
  capturedRevision: number;
}

/**
 * §8's `GhostController` — the *shape* §4's `EditorInstance` needs, which is the
 * two methods §8 names. The ghost region itself (a separate read-only
 * `EditorInstance`, tinted, rendered below the focus doc) is §8's slice; a
 * controller declared here and implemented nowhere would be the declaration
 * without behaviour this repo keeps paying for, so the minimum is stated and the
 * rest is left to the row that owns it.
 */
export interface GhostController {
  /** §8: "harness receives chunks → `ghost.append(delta)`". Never in Lane 1. */
  append(delta: string): void;
  /** §8: "**Discard** → `ghost.clear()` only". */
  clear(): void;
}

/**
 * §4's carrier. **The diagnostics half of `ParseResult`, passed through
 * untouched** — and that is the whole contract.
 *
 * This carrier's shape settles §4's
 * ambiguity — *"the carrier is named, its shape is not"* — with two requirements
 * that pull against each other in their spelling: the carrier "carries exactly
 * the per-node `LossWarning[]` that `parseWithDiagnostics` returns — same array,
 * same length, same `position` values, no merging, no reordering, no dedupe", and
 * `DialectNotice[]` "travels as a separate field beside it rather than merged
 * into it". One argument cannot be both a bare array and an object with a field
 * beside the array, so the object is the only shape satisfying both:
 * `warnings` **is** the array §3.3 produced, by reference, and `dialect` sits
 * next to it.
 *
 * So `LoadDiagnostics` is `ParseResult` without its `doc`: the seam hands the
 * parse's reporting half to the banner and keeps the document. Presentation is
 * `groupLossWarnings` below, a **separate call the carrier never makes** — the
 * carrier is the one layer a caller cannot bypass (`parse` itself refuses
 * nothing), so interpreting the list there would make §3.3's taxonomy a function
 * of who is listening.
 */
export interface LoadDiagnostics {
  warnings: LossWarning[];
  dialect: DialectNotice[];
}

export interface EditorMountOptions {
  /** Binds the instance to a document. */
  docId: string;
  /** Body projection MD ([project-format.md](project-format.md) §3). */
  initialBody: string;
  /** Read-only mounts, for previews. Carried by the seam; `editable` is the **adapter's** to enforce, so no implementation here does.
   *  Apply-then-review (§15) is not read-only: the marks sit in an editable document, and the writer resolves them. */
  readOnly?: boolean;
  /** Content changed (autosave + revision pipeline, §9). */
  onChange?: () => void;
  onSelectionChange?: (sel: EditorSelection | null) => void;
  /** §4's error-modes clause: a load that produced diagnostics says so here. */
  onLoadDiagnostics?: (diagnostics: LoadDiagnostics) => void;
}

export interface EditorInstance {
  /** Serialize current doc → body projection MD (sync; §5). */
  getContent(): string;
  /** Parse+replace (§5, §7). */
  setContent(body: string, opts?: LaneOptions): Promise<void>;
  /** `null` when collapsed. */
  getSelection(): EditorSelection | null;
  /**
   * edit-anchors.md §2 — from the selection. `null` when the selection is collapsed, and `null`
   * when it is longer than the anchor's bound of 2000 characters: §2 bounds `exact`, so a longer
   * target splits into several anchored steps, each captured from its own selection. An anchor
   * that carried more text would be refused at apply time, and never resolve.
   */
  captureAnchor(): TextAnchor | null;
  /**
   * Scroll into view + select (agent "show me" affordances). `restore` is the reopened window's own call: a caret the writer left
   * when the window closed, which reaches the browser as soon as that window is focused again (window-manager.md §5.6, #1039).
   * Without it the range is the state's and the browser's selection is left to the writer.
   */
  revealRange(sel: EditorSelection, opts?: { restore?: boolean }): void;
  /**
   * `editor.insert` primitive: inserts `text` at the caret, or at the end of a selection.
   *
   * **The text is body Markdown**. It is read the way §5 reads a body, so `*x*`
   * inserts emphasis that saves as `_x_`, and a space at either edge of the text is kept. One
   * paragraph joins the text around the insertion point; several blocks join it at their ends.
   * The text takes its own marks. A primitive never throws for content: offsets map to the
   * nearest text position (§4's error-modes clause).
   */
  insertAtSelection(text: string, opts?: LaneOptions): void;
  /**
   * `editor.replaceRange` primitive: replaces `[sel.from, sel.to)` with `text`, read as body
   * Markdown exactly as `insertAtSelection` reads it. The replaced text's marks are not kept,
   * because the replacement states its own. An empty `text` deletes the range.
   */
  replaceRange(sel: EditorSelection, text: string, opts?: LaneOptions): void;
  ghost: GhostController;
  /** §9. */
  wordCount(): { words: number; chars: number };
  focus(): void;
  destroy(): void;
}

/** §15: where an approved agent edit came from, so the editor can group its marks and the store can be re-seated. */
export interface AgentEditInfo {
  /** The tool call that made the edit. Kept in the editor's own map; it is never part of a mark. */
  toolCallId: string;
  /** The revision the store holds for the edit's body. */
  revision: number;
}

/**
 * §15: how `showAgentEdit` landed an edit. `suggestions` means the marks are on screen; `replaced` means the text was swapped in
 * as `setContent` does, with `reason` saying why. `off` means the editor was not mounted in review mode, so no notice is owed;
 * `no-layer` means review mode was asked for but the review layer could not be loaded, so the writer is told.
 * #439: `review` means marks of no tool call — a stored review — were on screen. The text was replaced and **none of them was
 * settled**: `unsettled` is how many were there, and the app keeps its entry for them. `state()` reads nothing pending afterwards
 * because the marks left the screen, not because the writer resolved them.
 */
export type AgentEditOutcome =
  | { landed: 'suggestions'; suggestions: number }
  | { landed: 'replaced'; reason: 'off' | 'no-layer' | 'unsaved' | 'diff' | 'mismatch' | 'superseded' }
  | { landed: 'replaced'; reason: 'review'; unsettled: number };

/**
 * #439: how `showReview` landed. `suggestions` means the marks are on screen. `replaced` means the review was not shown as marks,
 * with `reason` saying why: `diff` and `mismatch` put the accepted text there by replacement, while `no-layer`, `unsaved` and
 * `superseded` leave the document, the view and the store exactly as they were — the app keeps the entry, and the next open shows
 * it. There is no `off`: a stored review is shown whatever `agentEditMode` says, so the review layer is loaded when the mount did
 * not load it, and a layer that cannot load is the `no-layer` the writer is told about.
 */
export type ReviewShowOutcome =
  | { landed: 'suggestions'; suggestions: number }
  | { landed: 'replaced'; reason: 'no-layer' | 'unsaved' | 'diff' | 'mismatch' | 'superseded' };

/** One pending suggestion, as the review bar and the agent panel show it. */
export interface ReviewSuggestion {
  id: string;
  /** The tool call of the turn that made it, or `null` for a span whose turn this editor never recorded. */
  toolCallId: string | null;
  kind: 'insert' | 'delete' | 'replace';
  /** The words added and the words removed, shortened. */
  added: string;
  removed: string;
}

/** What the review bar reads. A new object whenever anything in it changed. */
export interface ReviewState {
  /** Pending suggestions in the document. */
  pending: number;
  /** The pending suggestions of each tool call, oldest first. */
  byToolCall: ReadonlyArray<{ toolCallId: string; pending: number }>;
  /** The first suggestion at the caret or selection, or `null`. */
  current: ReviewSuggestion | null;
  /** How many suggestions the caret or selection touches: what Accept and Reject act on. */
  selected: number;
  /** 1-based place of `current` among the pending, or 0. */
  position: number;
}

/**
 * §15's resolution calls. Each is Lane 1 (undoable with Ctrl+Z) and returns how many suggestions it resolved. Accepting writes
 * nothing, because the store already holds the accepted text; rejecting changes the body, so autosave stores it as the writer's edit.
 */
/**
 * #439: a history transaction that changed a stored review's marks, as the editor's review calls report it.
 */
export interface StoredReviewHistoryChange {
  readonly direction: 'undo' | 'redo';
  /** The generation of the stored review on screen before the transaction, and after it; 0 is none. */
  readonly before: number;
  readonly after: number;
}

export interface ReviewApi {
  state(): ReviewState;
  subscribe(listener: () => void): () => void;
  /** The suggestions at the caret or selection. */
  accept(): number;
  reject(): number;
  acceptToolCall(toolCallId: string): number;
  rejectToolCall(toolCallId: string): number;
  acceptAll(): number;
  rejectAll(): number;
  /** Moves the selection to the next or previous pending suggestion, wrapping round. */
  next(): boolean;
  previous(): boolean;
  /**
   * #439: the body projection with every pending suggestion rejected — insertions out, deletions back — read from the live document, so
   * it follows a resolution and an edit. The accepted body while nothing is pending, and the plain body when the review layer is not
   * loaded. `getContent()` is the other half of the pair: the body with every pending suggestion accepted.
   */
  rejectedBody(): string;
  /**
   * #439: the generation of the stored review whose marks are on screen, or 0 when none is. Each landed `showReview` mints one that
   * no other review of this editor takes, and it follows its marks through undo and redo; marks of an agent's edit are none.
   */
  storedGeneration(): number;
  /**
   * #439: hears of every undo or redo that changed a stored review's marks, after the transaction, until the returned function is
   * called. A plain edit, a resolution and a replacement report nothing.
   */
  onStoredHistory(listener: (change: StoredReviewHistoryChange) => void): () => void;
}

/** §15's widening of the instance: an agent edit shown as marks, and the calls that resolve them. */
export interface ReviewableEditorInstance extends EditorInstance {
  /**
   * Shows `nextBody`, which the store already holds, as suggestion marks over the text on screen, grouped as one turn. Falls back to
   * `setContent` (and says so in the outcome) when the editor is not in review mode, holds unsaved edits, or the marks would not
   * project back to `nextBody` exactly. #439: while marks of no tool call are on screen — a stored review — it always falls back,
   * and never settles one of them.
   */
  showAgentEdit(nextBody: string, info: AgentEditInfo): Promise<AgentEditOutcome>;
  /**
   * #439: shows a stored review in place. The difference from `rejectedBody` to `acceptedBody` — the body the store holds — is
   * marked as suggestions that belong to no tool call, so they count as pending and never make a per-turn row. Works whatever
   * `agentEditMode` says: the review layer is loaded when the mount did not load it. The marked document is prepared off-screen and
   * committed in one step, and only while no newer load and no edit of the writer's has arrived; marks that would not project back
   * to `acceptedBody` exactly put the accepted text there instead. Anything else — the layer cannot load, the editor holds unsaved
   * edits, a newer load took over — leaves the document, the view and the store untouched, and says so in the outcome. The store is
   * never re-seated on the rejected text.
   */
  showReview(rejectedBody: string, acceptedBody: string): Promise<ReviewShowOutcome>;
  readonly review: ReviewApi;
}

export interface EditorApi {
  mount(host: HTMLElement, opts: EditorMountOptions): Promise<EditorInstance>;
}

/**
 * One banner entry: the members merged, and **how many**. A group that
 * reports '1' where two nodes warned is a lie about the input, so `nodes` is
 * not optional and the corpus test sums it against the input length.
 */
export interface LossWarningGroup {
  code: LossWarning['code'];
  mdastType: string;
  /** The line, or `null` when the members carried no position (mdast's own
   *  `position` is optional, and inventing a line would be a claim about a
   *  location rather than about a loss). */
  line: number | null;
  nodes: number;
  warnings: LossWarning[];
}

/**
 * §4's banner, grouped for display. **Not called by the carrier** — see
 * {@link LoadDiagnostics}.
 *
 * The key is `(code, mdastType, line)`, and it is sound rather than convenient
 * because §3.3's table assigns **one code per mdast type**: within a group, every
 * member really is the same event reported per node. The rejected
 * `mdastType`-only key would merge two different codes on one line; dropping
 * `code` from the key is that failure one layer out.
 *
 * Order is the input's order of first appearance, verbatim — **which is not
 * document order, and used to be read as if it were.**
 *
 * It does **not** read top to bottom in the order the constructs were met:
 * §3.3's merged-inline-run warnings are appended
 * **after** the compile (`pipeline.ts`, deliberately: one ordering rule for one
 * list). The array is therefore handlers-then-structural, and a document whose
 * merged-run loss sits *above* a degrade construct hands the banner the higher
 * line last. Measured on `_gone and _struck_ together_` + a `<div>` three lines
 * below: the array is `[unsupported-node:html@5, lossy-structure:emphasis@1]` and
 * the groups read **5, 1**. A sort is not missing by
 * accident and not a bug here — **grouping must not reorder**, because the warning
 * carrier contract is "no merging, no reordering, no dedupe" — so whether the
 * *product* wants a top-to-bottom banner is a separate decision, not this function's.
 *
 * What is pinned here instead is the true rule, so the next reader inherits a
 * fact rather than a wish: the order is preserved exactly as given
 * (`test/merged-runs.test.ts`, "the array is handlers-then-structural, and the
 * banner shows it").
 */
export const groupLossWarnings = (warnings: readonly LossWarning[]): LossWarningGroup[] => {
  const groups: LossWarningGroup[] = [];
  const byKey = new Map<string, LossWarningGroup>();
  for (const warning of warnings) {
    const line = warning.position?.line ?? null;
    // A JSON tuple: any delimiter could appear in an `mdastType` or is a control character, which
    // `test/searchable-sources.test.ts` rejects in a source file.
    const key = JSON.stringify([warning.code, warning.mdastType, line]);
    const existing = byKey.get(key);
    if (existing) {
      existing.warnings.push(warning);
      existing.nodes += 1;
      continue;
    }
    const group: LossWarningGroup = { code: warning.code, mdastType: warning.mdastType, line, nodes: 1, warnings: [warning] };
    byKey.set(key, group);
    groups.push(group);
  }
  return groups;
};
