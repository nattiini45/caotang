/**
 * [editor-engine.md] §7 — **the two-lane undo policy**, as pure functions over
 * `(EditorState, Transaction)`.
 *
 * Lane 1 is the user's keystrokes (`prosemirror-history`, engine-default coalescing); Lane 2 is
 * every agent apply, with `tr.setMeta('addToHistory', false)`. This file is the one reader of §4's
 * `historyExcluded` and the one writer of that meta. It imports no view, DOM or store; Tiptap's
 * `History` extension is this same `prosemirror-history` plugin, so the adapter and this policy share
 * one history stack.
 *
 * `closeHistory` is needed as well (measured on `prosemirror-history@1.5.1`):
 *
 * | | after the excluded agent apply + one more user keystroke | after one Ctrl+Z |
 * |---|---|---|
 * | `addToHistory: false` alone | depth **1** — the keystroke coalesced into the user's still-open event | depth **0**, both keystrokes gone |
 * | `addToHistory: false` + `closeHistory` | depth **2** — the agent turn is a boundary | depth **1**, one keystroke gone |
 *
 * Without it the excluded transaction leaves the user's event open, the next keystroke joins it,
 * and one Ctrl+Z undoes two of the user's edits. `addToHistory: false` is still needed: it decides
 * whether the step is recorded at all, while `closeHistory` only ends the grouping window.
 */
import { closeHistory } from '@tiptap/pm/history';
import type { Transaction } from '@tiptap/pm/state';

/** §4's option on `EditorInstance`'s three mutating members, declared once (`seam.ts` names it; {@link markLane} reads it). */
export interface LaneOptions {
  /** A lane choice, not a guard: primitives with it never throw for content reasons (§4). */
  historyExcluded?: boolean;
}

/** §7's table's two rows, as a value. */
export type Lane = 'user' | 'agent';

/** The one read of `historyExcluded`: only `true` is Lane 2; omitted, `{}` and `false` are Lane 1. */
export const laneOf = (opts?: LaneOptions): Lane =>
  opts?.historyExcluded === true ? 'agent' : 'user';

/**
 * The one place `addToHistory: false` is written. Lane 1 transactions pass through untouched, and
 * a transaction ProseMirror generated itself (a Ctrl+Z replay) arrives without `opts`.
 */
export const markLane = <T extends Transaction>(tr: T, opts?: LaneOptions): T => {
  if (laneOf(opts) === 'user') return tr;
  closeHistory(tr);
  tr.setMeta('addToHistory', false);
  return tr;
};
