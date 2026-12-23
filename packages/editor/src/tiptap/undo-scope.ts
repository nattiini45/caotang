/**
 * [editor-engine.md] §7 rule 1: which part of the user's undo history an agent apply can reach.
 *
 * `prosemirror-history` rebases the user's recorded events over a history-excluded transaction, so an undo after an agent replaced
 * text the user typed would delete the agent's text and autosave that as a user edit. The adapter tracks one **scope**, the smallest
 * span holding every text the user's undo can still reach; an agent apply that overlaps it empties the undo, and one elsewhere leaves
 * it alone. One span over-approximates (an overlap with the gap between two edits resets too), which is the cheap side of the error;
 * an exact rebase would need the stack's own events, which the library does not expose. The rules are pure and tested headless.
 */
import type { Transaction } from '@tiptap/pm/state';
import { Mapping } from '@tiptap/pm/transform';

/** A document span, `from` to `to` exclusive. `from === to` is an insertion point. */
export interface Span {
  readonly from: number;
  readonly to: number;
}

/**
 * Whether an edit replacing `a` can change the text of `b`.
 *
 * Strict on both ends, which is the tight form of the rule and is right in both
 * directions. Touching at an end (`a.to === b.from`) is not an overlap: an edit adjacent to
 * the user's text leaves the user's inverse step pointing at the user's text. An insertion
 * point strictly inside `b` is an overlap, because the user's inverse would then delete
 * the inserted text along with its own.
 */
export const spansOverlap = (a: Span, b: Span): boolean => a.from < b.to && b.from < a.to;

/**
 * A span carried through an edit **without growing**.
 *
 * Text an edit inserts at either end of the scope is not the user's text, so the scope
 * must not stretch to cover it: the `from` end stays after an insertion at `from`, and
 * the `to` end stays before an insertion at `to`. A scope that grew would make every
 * later agent edit next to the user's text look like an overlap.
 *
 * A point the edit splits or swallows ends up empty at the first position it reached,
 * which is where the user's inverse of a deletion inserts the deleted text.
 */
export const shrinkSpan = (span: Span, mapping: Mapping): Span => {
  const from = mapping.map(span.from, 1);
  const to = mapping.map(span.to, -1);
  return to < from ? { from, to: from } : { from, to };
};

/** The smallest span holding both. `null` stands for "no scope yet". */
export const unionSpan = (scope: Span | null, span: Span): Span =>
  scope === null
    ? { from: span.from, to: span.to }
    : { from: Math.min(scope.from, span.from), to: Math.max(scope.to, span.to) };

/**
 * The spans a transaction **replaces**, in the document it was built on, or `'all'`.
 *
 * Only a single-step transaction is decomposed. Every agent apply the adapter makes is
 * one `ReplaceStep`, so the answer is exact for them. A multi-step transaction could only
 * be placed by mapping each step back through the ones before it, and rather than
 * implement that inverse for a case the adapter never produces, the answer is `'all'`,
 * which the caller treats as an overlap with any scope.
 */
export const replacedSpans = (tr: Transaction): readonly Span[] | 'all' => {
  const maps = tr.mapping.maps;
  if (maps.length > 1) return 'all';
  const spans: Span[] = [];
  for (const map of maps) {
    map.forEach((oldStart, oldEnd) => {
      spans.push({ from: oldStart, to: oldEnd });
    });
  }
  return spans;
};

/**
 * The spans a user transaction **inserts or replaces**, in the document after the
 * transaction and every transaction appended to it.
 *
 * Each step's new range is mapped forward through the steps after it, so a span stays
 * correct when a later step of the same transaction (or a plugin's appended one) moves
 * it. The mapping is growing on purpose: text the user typed belongs to the scope, and
 * a span that did not cover it would let a later agent edit slip past the overlap check.
 */
export const insertedSpans = (root: Transaction, later: readonly Transaction[]): Span[] => {
  const spans: Span[] = [];
  root.mapping.maps.forEach((map, index) => {
    // A fresh `Mapping` over a copied array. `Mapping.slice` shares its array with the
    // parent, so appending to it would extend the root transaction's own mapping.
    const rest = new Mapping(root.mapping.maps.slice(index + 1));
    for (const tr of later) rest.appendMapping(tr.mapping);
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      spans.push({ from: rest.map(newStart, -1), to: rest.map(newEnd, 1) });
    });
  });
  return spans;
};

/**
 * Whether an agent edit replacing `replaced` can reach a scope.
 *
 * `'all'` answers yes for any scope, which is the conservative reading of a transaction
 * this module does not decompose. A `null` scope is no user history, so nothing can be
 * reached.
 */
export const reachesScope = (replaced: readonly Span[] | 'all', scope: Span | null): boolean => {
  if (scope === null) return false;
  if (replaced === 'all') return true;
  return replaced.some((span) => spansOverlap(span, scope));
};
