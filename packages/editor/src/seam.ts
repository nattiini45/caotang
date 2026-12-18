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

/** Offsets are body-projection char offsets (UTF-16 code units, 0-indexed, `to` exclusive) — edit-anchors.md §2. */
export interface EditorSelection {
  from: number;
  to: number;
}

/** edit-anchors.md §2's `TextAnchor`, which §4's `captureAnchor` returns. */
export interface TextAnchor {
  from: number;
  to: number;
  exact: string;
  prefix: string;
  suffix: string;
  capturedRevision: number;
}

/** §8's `GhostController`: the two methods §4's `EditorInstance` needs. */
export interface GhostController {
  /** §8: "harness receives chunks → `ghost.append(delta)`". Never in Lane 1. */
  append(delta: string): void;
  /** §8: "**Discard** → `ghost.clear()` only". */
  clear(): void;
}

/**
 * §4's carrier: `ParseResult` without its `doc`. `warnings` is the very array the parse produced
 * (no merging, reordering or dedupe) and `dialect` travels beside it. Presentation is
 * `groupLossWarnings`, which the carrier never calls.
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
 */
export type AgentEditOutcome =
  | { landed: 'suggestions'; suggestions: number }
  | { landed: 'replaced'; reason: 'off' | 'no-layer' | 'unsaved' | 'diff' | 'mismatch' | 'superseded' };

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
}

/** §15's widening of the instance: an agent edit shown as marks, and the calls that resolve them. */
export interface ReviewableEditorInstance extends EditorInstance {
  /**
   * Shows `nextBody`, which the store already holds, as suggestion marks over the text on screen, grouped as one turn. Falls back to
   * `setContent` (and says so in the outcome) when the editor is not in review mode, holds unsaved edits, or the marks would not
   * project back to `nextBody` exactly.
   */
  showAgentEdit(nextBody: string, info: AgentEditInfo): Promise<AgentEditOutcome>;
  readonly review: ReviewApi;
}

export interface EditorApi {
  mount(host: HTMLElement, opts: EditorMountOptions): Promise<EditorInstance>;
}

/** One banner entry: the members merged, and how many (`nodes`), so a group never under-reports the input. */
export interface LossWarningGroup {
  code: LossWarning['code'];
  mdastType: string;
  /** The line, or `null` when the members carried no position. */
  line: number | null;
  nodes: number;
  warnings: LossWarning[];
}

/**
 * §4's banner, grouped by `(code, mdastType, line)` — sound because §3.3 assigns one code per type.
 * Groups keep the input's order of first appearance, which is handlers-then-structural (the merged
 * run warnings are appended after the compile), not document order: grouping must not reorder
 * (`test/merged-runs.test.ts`).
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
