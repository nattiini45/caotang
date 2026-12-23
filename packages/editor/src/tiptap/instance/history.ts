/**
 * [editor-engine.md] §7 — Lane 1 as the live editor keeps it: the undo scope an agent apply is checked against (`undo-scope.ts`), and
 * the journal that carries the history across a reload (`history-journal.ts`).
 */
import type { Editor } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import type { Transaction } from '@tiptap/pm/state';
import { serialize } from '../../pipeline.js';
import type { ParseResult } from '../../pipeline.js';
import { caotangSchema } from '../../schema.js';
import {
  HISTORY_MAX_ENTRIES,
  createHistoryRing,
  freshState,
  historyKindOf,
  replayEntries,
  schemaSignature,
} from '../history-journal.js';
import type { HistoryJournal, HistoryPort } from '../history-journal.js';
import type { SuggestionLayer } from '../suggestions.js';
import { insertedSpans, reachesScope, replacedSpans, shrinkSpan, unionSpan } from '../undo-scope.js';
import type { Span } from '../undo-scope.js';

export interface LaneOneHistory {
  /** Whether an agent transaction can reach the text the user's undo still reaches (§7 rule 1). */
  reaches(tr: Transaction): boolean;
  /**
   * A fresh undo history over the same document and selection, as a view-level state swap: no transaction is emitted, so nothing is
   * saved or counted as an edit, and the redo stack goes with the undo. The journal restarts with it.
   */
  reset(): void;
  journal(): HistoryJournal | null;
}

const isAgent = (tr: Transaction): boolean => tr.getMeta('addToHistory') === false;

/**
 * The scope after a transaction: moved with the text it covers, and grown over what a user transaction (undo and redo included)
 * changed. Agent text is not the user's, so an agent transaction does not grow it.
 */
const followScope = (from: Span | null, transaction: Transaction, appended: readonly Transaction[]): Span | null => {
  if (!transaction.docChanged) return from;
  let next = from;
  if (next !== null) {
    for (const tr of [transaction, ...appended]) next = shrinkSpan(next, tr.mapping);
  }
  if (isAgent(transaction)) return next;
  for (const span of insertedSpans(transaction, appended)) next = unionSpan(next, span);
  return next;
};

export const createLaneOneHistory = (
  editor: Editor,
  options: {
    readonly layer: SuggestionLayer | null;
    readonly port: HistoryPort | undefined;
    /** The parsed body the kept journal started at, or `null`. */
    readonly base: ParseResult | null;
    readonly destroyed: () => boolean;
  },
): LaneOneHistory => {
  const { layer, port } = options;
  const schema = editor.schema;
  const ring = createHistoryRing();
  ring.reset(editor.state.doc);
  /** The smallest span holding every text the user's undo can still reach. */
  let scope: Span | null = null;
  /** The state before the transaction being handled, which tells an undo from a redo. */
  let lastState = editor.state;
  // The journal keeps the accepted text, never a review mark (§15).
  const serializeDoc = (node: PmNode): string =>
    serialize(caotangSchema.nodeFromJSON((layer?.project(node)?.doc ?? node).toJSON()));
  const journal = (): HistoryJournal | null => ring.snapshot(serializeDoc, schema);
  /** Cheap by contract: the app reads the journal when it writes. */
  const announce = (): void => port?.onChange(journal);

  editor.on('transaction', ({ transaction, appendedTransactions }) => {
    const before = lastState;
    lastState = editor.state;
    if (options.destroyed() || !transaction.docChanged) return;
    scope = followScope(scope, transaction, appendedTransactions);
    // A Lane 2 change starts a new ring at the document it leaves; a Lane 1 change is added to the ring.
    if (isAgent(transaction)) {
      ring.reset(editor.state.doc);
    } else {
      const kind = historyKindOf(before, editor.state, transaction);
      if (kind === null) ring.recordEdit(transaction);
      else ring.recordHistory(kind);
      if (ring.size() > HISTORY_MAX_ENTRIES) ring.compact((doc) => freshState(doc, editor.state.plugins), editor.state.doc);
    }
    announce();
  });

  // A kept history is rebuilt only if it replays to the body the editor opened with; anything else leaves the empty history.
  const kept = port?.journal;
  if (kept !== undefined) {
    if (options.base !== null && kept.schema === schemaSignature(schema)) {
      try {
        const start = freshState(schema.nodeFromJSON(options.base.doc.toJSON()), editor.state.plugins);
        let followed: Span | null = null;
        const rebuilt = replayEntries(start, kept.entries, (tr, appended) => {
          followed = followScope(followed, tr, appended);
        });
        if (rebuilt !== null && serializeDoc(rebuilt.doc) === serializeDoc(editor.state.doc)) {
          editor.view.updateState(rebuilt);
          lastState = editor.state;
          scope = followed;
          ring.restore(start.doc, kept.entries);
        }
      } catch {
        // A journal that cannot be read is dropped like one that does not replay.
      }
    }
    // Told either way: a journal that did not rebuild is for the app to drop, or it would be tried again at every open.
    announce();
  }

  return {
    reaches: (tr) => isAgent(tr) && tr.docChanged && reachesScope(replacedSpans(tr), scope),
    reset: () => {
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
      lastState = editor.state;
      ring.reset(editor.state.doc);
      announce();
    },
    journal,
  };
};
