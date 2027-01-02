/**
 * [editor-engine.md] §15 — **apply-then-review**: the review marks, the accepted projection, the diff that makes the marks, and the
 * accept and reject helpers. Everything that needs `@handlewithcare/prosemirror-suggest-changes` lives here, and this module is imported
 * dynamically, only by an editor mounted with `agentEditMode: 'suggestions'`, so the ghost editor and every default mount never load it.
 * The diff document helpers live in `instance/review-diff.ts`, the one part of the layer that does not need the library's runtime.
 *
 * ## What the marks are for, and what they are not
 *
 * The store is the authority. An approved agent edit has already been written to it when the editor hears of it, so the marks only SHOW
 * the difference between the text on screen and the text the store holds. The stored body is always the all-accepted text:
 * {@link SuggestionLayer.project} builds that text from the live document (the library's public `applySuggestions` run on a scratch
 * state), and the adapter serializes the projection and nothing else. The mdast handler table does not map the marks.
 *
 * ## Entry path
 *
 * {@link SuggestionLayer.trackAgentEdit} takes the live state and the document the store now holds and returns one transaction of minimal
 * replace steps, run through `transformToSuggestionTransaction` (the library's dispatch decorator is never installed, so a writer's own
 * keystrokes are never tracked). It diffs block by block, then word by word inside a changed paragraph, with diff-match-patch over word
 * tokens (`instance/review-diff.ts`), so an unchanged paragraph carries no mark and a rewritten sentence carries marks on the words that changed.
 *
 * Suggestion ids are local: `${turn}.${n}`, a per-editor turn number and a counter. The tool call that made a turn is looked up in the
 * adapter's own map, so no id a provider supplies is ever part of a mark.
 */
import { Extension, Mark } from '@tiptap/core';
import type { Extensions } from '@tiptap/core';
import type { Mark as PmMark, MarkSpec, Node as PmNode } from '@tiptap/pm/model';
import { EditorState, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { Transaction } from '@tiptap/pm/state';
import { isHistoryTransaction } from '@tiptap/pm/history';
import { Mapping, ReplaceStep } from '@tiptap/pm/transform';
import type { Step } from '@tiptap/pm/transform';
import {
  applySuggestion,
  applySuggestions,
  revertSuggestion,
  revertSuggestions,
  suggestChanges,
  suggestChangesKey,
  transformToSuggestionTransaction,
} from '@handlewithcare/prosemirror-suggest-changes';
import type { Editor } from '@tiptap/core';
import type { ParseResult } from '../pipeline.js';
import type { ReviewApi, ReviewState, ReviewSuggestion } from '../seam.js';
import { caotangExtensions, REVIEW_ACCEPT } from './extensions.js';
import type { CaotangExtensionOptions } from './extensions.js';
import { diffHunks } from './instance/review-diff.js';
import type { DiffEngine } from './instance/review-diff.js';

export { diffHunks } from './instance/review-diff.js';
export type { DiffEngine, Hunk } from './instance/review-diff.js';

/** One pending suggestion: the marks that share an id. */
export interface SuggestionSpan {
  /** The local id, `${turn}.${n}`. */
  readonly id: string;
  /** The editor's turn number, which {@link SuggestionLayer} groups by. */
  readonly turn: number;
  /** What the span does to the text on screen. */
  readonly kind: 'insert' | 'delete' | 'replace';
  /** The first and last position of the marks in the live document. */
  readonly from: number;
  readonly to: number;
  /** The words added and the words removed, shortened for a status line. */
  readonly added: string;
  readonly removed: string;
}

/** The accepted text of a document that holds marks, and how its positions relate to the live ones. */
export interface Projection {
  readonly doc: PmNode;
  /** Live positions to projected positions. */
  readonly mapping: Mapping;
}

export interface SuggestionLayer {
  /** The review state, the calls that resolve the marks of one editor, and the call that lands an agent edit as marks. */
  createReview(host: ReviewHost): ReviewDesk;
  /** The mark extensions and the plugin, to add to the focus editor's set. */
  extensions(options: CaotangExtensionOptions): Extensions;
  hasMarks(doc: PmNode): boolean;
  /** The all-accepted document, or `null` when `doc` holds no marks (it is its own projection). */
  project(doc: PmNode): Projection | null;
  /** The all-rejected document, or `null` when `doc` holds no marks (it is its own rejection). #439 reads the rejected body through it. */
  reject(doc: PmNode): Projection | null;
  /** The pending suggestions of `doc`, in document order. */
  spans(doc: PmNode): SuggestionSpan[];
  /** The ids of the suggestions at the selection `[from, to]`: the marks it touches, or sits against when it is a caret. */
  idsAt(doc: PmNode, from: number, to: number): string[];
  /**
   * One transaction that shows `next` over `state.doc` as marks, ids made by `newId`. `meta` is set on the transaction before the
   * transform, because the transform copies the meta of the transaction it is given and builds a new one. `null` when no diff could be
   * made (more distinct words than the token table holds), which the caller treats as a fallback.
   */
  trackAgentEdit(state: EditorState, next: PmNode, newId: () => string, meta: (tr: Transaction) => void): Transaction | null;
  /** One transaction that accepts (or rejects) the suggestions `ids`; `null` when none of them is in the document. */
  resolve(state: EditorState, ids: readonly string[], mode: 'accept' | 'reject'): Transaction | null;
  /** The same for every suggestion in the document. */
  resolveAll(state: EditorState, mode: 'accept' | 'reject'): Transaction | null;
  /** A selection transaction that selects the span, scrolled into view. */
  select(state: EditorState, span: SuggestionSpan): Transaction;
}

/* ------------------------------------------------------------------ *
 * Marks
 * ------------------------------------------------------------------ */

/**
 * The three review marks: the tag each renders as, the marks it excludes, and the library's attributes it carries beside `id`. Every
 * mark carries an `id`; a modification also carries the library's `type`, `attrName`, `previousValue` and `newValue`.
 */
const REVIEW_MARKS = new Map<string, { readonly tag: string; readonly excludes: string; readonly attrs?: readonly string[] }>([
  ['insertion', { tag: 'ins', excludes: 'deletion modification insertion' }],
  ['deletion', { tag: 'del', excludes: 'insertion modification deletion' }],
  ['modification', { tag: 'span', excludes: 'deletion insertion', attrs: ['type', 'attrName', 'previousValue', 'newValue'] }],
]);

const isReviewMark = (mark: PmMark): boolean => REVIEW_MARKS.has(mark.type.name);

const markIds = (node: PmNode): string[] => node.marks.filter(isReviewMark).map((mark) => String(mark.attrs['id']));

/**
 * The marks render with classes, never an inline `style` (the library's own `toDOM` writes `style="display: block"`
 * on a block mark, which the app's CSP refuses). A block mark's display is a rule in styles.css.
 */
const markSpec = (tag: string, name: string): Pick<MarkSpec, 'toDOM'> => ({
  toDOM: (mark, inline) => [
    tag,
    { class: `suggestion suggestion-${name}`, 'data-suggestion-id': String(mark.attrs['id']), 'data-inline': String(inline) },
    0,
  ],
});

const MARKS = [...REVIEW_MARKS].map(([name, { excludes, attrs = [] }]) =>
  Mark.create({
    name,
    priority: 10,
    inclusive: false,
    excludes,
    addAttributes: () => Object.fromEntries(['id', ...attrs].map((attr) => [attr, { default: null }])),
  }),
);

/**
 * The writer's own typing never becomes a deletion. A character typed inside a struck-through span inherits its mark, and the
 * projection would delete it from the stored body, so the mark is taken off whatever a user transaction inserts. An undo, a redo and
 * the resolutions bring marks back on purpose, so they are left alone.
 */
const typingGuard = (): Plugin =>
  new Plugin({
    key: new PluginKey('reviewTypingGuard'),
    appendTransaction(transactions, _before, state) {
      const deletion = state.schema.marks['deletion'];
      if (deletion === undefined) return null;
      const fix = state.tr;
      transactions.forEach((tr, at) => {
        if (!tr.docChanged || tr.getMeta('addToHistory') === false || isHistoryTransaction(tr) || tr.getMeta(suggestChangesKey) !== undefined) return;
        // Positions after this transaction's step travel through the rest of it and through the transactions that follow.
        const later = new Mapping();
        for (const following of transactions.slice(at + 1)) later.appendMapping(following.mapping);
        tr.steps.forEach((step, index) => {
          if (!(step instanceof ReplaceStep)) return;
          const rest = tr.mapping.slice(index + 1);
          step.getMap().forEach((_from, _to, start, end) => {
            if (end > start) fix.removeMark(later.map(rest.map(start, -1), -1), later.map(rest.map(end, 1), 1), deletion);
          });
        });
      });
      return fix.steps.length > 0 ? fix : null;
    },
  });

/* ------------------------------------------------------------------ *
 * Projection
 * ------------------------------------------------------------------ */

const hasMarks = (doc: PmNode): boolean => {
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    found = node.marks.some(isReviewMark);
    return !found;
  });
  return found;
};

/**
 * A scratch state over a document and one empty paragraph after it. The library's accept and reject code, when a marked block ends the
 * document, reads the character after it, one position past the end, and throws (0.1.8, commands.js). The padding gives it
 * something to read; the steps it makes never touch the padding, and the projection drops it again.
 */
const padded = (doc: PmNode): EditorState => {
  const pad = doc.type.schema.nodes['paragraph']?.createAndFill();
  return EditorState.create({ doc: pad === null || pad === undefined ? doc : doc.copy(doc.content.addToEnd(pad)) });
};

/** Passes of the library's accept or reject over one document; a deletion that crosses differently marked runs needs more than one. */
const SWEEPS = 8;

/**
 * Runs the library's accept-all or reject-all on a scratch state until no mark is left, and returns the transaction of every step it made.
 * One pass leaves part of a deleted range marked when the range starts on plain text and crosses runs whose other marks differ (0.1.8:
 * 'a b *it* c d' becoming 'a d'), so a single pass is not the accepted text. The steps are in the positions of `doc`, because the padding
 * sits after it.
 */
const sweep = (doc: PmNode, mode: 'accept' | 'reject'): Transaction => {
  const command = mode === 'accept' ? applySuggestions : revertSuggestions;
  let state = padded(doc);
  const all = state.tr;
  for (let pass = 0; pass < SWEEPS && hasMarks(state.doc); pass += 1) {
    let made: Transaction | null = null;
    command(state, (tr) => {
      made = tr;
    });
    const step = made as Transaction | null;
    if (step === null || step.steps.length === 0) break;
    for (const each of step.steps) all.step(each);
    state = EditorState.create({ doc: all.doc });
  }
  return all;
};

/** `doc` with any review mark `sweep` could not settle removed, so no document leaves here holding a mark the plain schema lacks. */
const unmarked = (doc: PmNode): PmNode => {
  if (!hasMarks(doc)) return doc;
  const tr = EditorState.create({ doc }).tr;
  for (const name of REVIEW_MARKS.keys()) {
    const type = doc.type.schema.marks[name];
    if (type !== undefined) tr.removeMark(0, tr.doc.content.size, type);
  }
  return tr.doc;
};

/** `doc` with every suggestion accepted or rejected, as the library settles them; `null` when it holds no marks, so it is its own projection. */
const settled = (doc: PmNode, mode: 'accept' | 'reject'): Projection | null => {
  if (!hasMarks(doc)) return null;
  const done = sweep(doc, mode);
  // Marks the library would not touch at all still leave the document marked: strip them so the projection is always plain.
  if (done.steps.length === 0) return { doc: unmarked(doc), mapping: done.mapping };
  // The padding goes, unless it is all that is left: a document the edit emptied reads as one empty paragraph, as an empty body parses.
  const last = done.doc.lastChild;
  const kept = last !== null && done.doc.childCount > 1 ? done.doc.copy(done.doc.content.cut(0, done.doc.content.size - last.nodeSize)) : done.doc;
  return { doc: unmarked(kept), mapping: done.mapping };
};

const project = (doc: PmNode): Projection | null => settled(doc, 'accept');

const reject = (doc: PmNode): Projection | null => settled(doc, 'reject');

/* ------------------------------------------------------------------ *
 * Spans
 * ------------------------------------------------------------------ */

const turnOf = (id: string): number => Number(id.slice(0, id.indexOf('.')));

const shorten = (text: string): string => (text.length > 60 ? `${text.slice(0, 57)}…` : text);

const spansOf = (doc: PmNode): SuggestionSpan[] => {
  interface Draft {
    from: number;
    to: number;
    added: string;
    removed: string;
  }
  const byId = new Map<string, Draft>();
  doc.descendants((node, pos) => {
    for (const mark of node.marks) {
      if (!isReviewMark(mark)) continue;
      const name = mark.type.name;
      const id = String(mark.attrs['id']);
      const draft = byId.get(id) ?? { from: pos, to: pos, added: '', removed: '' };
      draft.from = Math.min(draft.from, pos);
      draft.to = Math.max(draft.to, pos + node.nodeSize);
      const text = node.isText ? (node.text ?? '').replace(/\u200B/g, '') : '';
      if (name === 'insertion') draft.added += text;
      if (name === 'deletion') draft.removed += text;
      byId.set(id, draft);
    }
    return true;
  });
  return [...byId.entries()]
    .map(([id, draft]): SuggestionSpan => ({
      id,
      turn: turnOf(id),
      kind: draft.added !== '' && draft.removed !== '' ? 'replace' : draft.removed !== '' ? 'delete' : 'insert',
      from: draft.from,
      to: draft.to,
      added: shorten(draft.added),
      removed: shorten(draft.removed),
    }))
    .sort((a, b) => a.from - b.from);
};

const idsAt = (doc: PmNode, from: number, to: number): string[] => {
  const found = new Set<string>();
  const size = doc.content.size;
  // A caret is next to a mark when the node before or after it carries one.
  const lo = from === to ? Math.max(0, from - 1) : from;
  const hi = from === to ? Math.min(size, to + 1) : to;
  doc.nodesBetween(lo, hi, (node) => {
    for (const id of markIds(node)) found.add(id);
    return true;
  });
  return [...found];
};

/* ------------------------------------------------------------------ *
 * The layer
 * ------------------------------------------------------------------ */

/** Loads the diff engine the way the anchor ladder loads it: from the CommonJS module's three possible shapes. */
export const loadEngine = async (): Promise<DiffEngine> => {
  const module = (await import('diff-match-patch')) as unknown as {
    diff_match_patch?: new () => DiffEngine;
    default?: { diff_match_patch?: new () => DiffEngine } & (new () => DiffEngine);
  };
  const ctor = module.diff_match_patch ?? module.default?.diff_match_patch ?? module.default;
  if (typeof ctor !== 'function') throw new Error('diff-match-patch@1.0.5 exported no constructor, so the review layer cannot diff.');
  return new ctor();
};

/** `steps` as one transaction over `state`, or `null` when one fails or there are none. */
const resolution = (state: EditorState, steps: readonly Step[]): Transaction | null => {
  const tr = state.tr;
  let failed = false;
  for (const step of steps) failed = tr.maybeStep(step).failed !== null || failed;
  if (failed || tr.steps.length === 0) return null;
  // The library's commands set this on their own transaction; a merged one is a new object that must say the same.
  return tr.setMeta(suggestChangesKey, { skip: true });
};

/** The steps of the commands that resolve `ids`, run one after another on the state each leaves, as one transaction. */
const chain = (
  state: EditorState,
  runs: ReadonlyArray<(on: EditorState, dispatch: (tr: Transaction) => void) => boolean>,
): Transaction | null => {
  const steps: Step[] = [];
  let on = padded(state.doc);
  for (const run of runs) {
    run(on, (tr) => {
      steps.push(...tr.steps);
      on = on.apply(tr);
    });
  }
  return resolution(state, steps);
};

/** What the review calls need from the adapter that owns the editor. */
export interface ReviewHost {
  readonly editor: Editor;
  /** Dispatches a transaction through the adapter's lane and scope handling. */
  commit(tr: Transaction): void;
  destroyed(): boolean;
  /** Puts a parsed body in the place of the whole document, outside the writer's undo: the fallback when marks are not trusted. */
  replace(next: ParseResult): void;
  /** Marks a transaction as the agent's (Lane 2), so the writer's undo never reaches it. */
  markAgent(tr: Transaction): void;
  /** Whether `doc`, on the live schema, serializes to exactly the body `next` serializes to. */
  matches(doc: PmNode, next: ParseResult): boolean;
  /** The body `doc`, on the live schema, serializes to: the one reader of a projected document (#439's rejected body reads through it). */
  bodyOf(doc: PmNode): string;
  /** The body the editor now shows came from `next`: its diagnostics are the load's. */
  loaded(next: ParseResult): void;
}

/**
 * How `land` ended: `AgentEditOutcome` without `off`, because whether review mode is on at all is the adapter's to say before it calls.
 */
export type LandOutcome =
  | { landed: 'suggestions'; suggestions: number }
  | { landed: 'replaced'; reason: 'diff' | 'mismatch' }
  | { landed: 'replaced'; reason: 'review'; unsettled: number };

/** One editor's review calls, and the call that lands an agent edit or a stored review. */
export interface ReviewDesk {
  /** The calls the review bar makes; the two #439 members about a stored review's generation and history are the instance's own. */
  readonly api: Omit<ReviewApi, 'storedGeneration' | 'onStoredHistory'>;
  /**
   * #439: how many pending suggestions belong to no tool call — a stored review. No landing settles them, so the adapter asks
   * before it lands an agent turn.
   */
  unsettled(): number;
  /**
   * The number the next turn's marks take, whichever path makes them: a landing here, or a stored review the adapter prepares off-screen
   * (#439). Reading it records nothing, so a stored review's marks stay marks of no tool call.
   */
  nextTurn(): number;
  /**
   * #439: the turns of the marks `doc` holds that this editor never recorded as a tool call's — a stored review's, in order.
   */
  storedTurnsOf(doc: PmNode): readonly number[];
  /** #439: the ids of those marks, sorted: what a history transaction changed when it changed a stored review. */
  storedIdsOf(doc: PmNode): readonly string[];
  /**
   * Shows `next`, which the store already holds, as marks over the text on screen, as one turn of `toolCallId` — or of no tool call at
   * all when it is `null` (#439's stored review), which leaves the marks pending and out of every per-turn row. Earlier marks of a
   * tool call are accepted first: that changes nothing the store holds, and the new diff is made against the text on screen. Marks of
   * no tool call are **never** settled here: the text is replaced instead, and the outcome counts them. When the marks would not
   * project back to `next` exactly, the text is replaced instead and the outcome says why.
   */
  land(next: ParseResult, toolCallId: string | null): LandOutcome;
}

/**
 * How many of the suggestions `among` (all of them when it is left out) a commit settled: those gone from the document, and those
 * whose words changed because the library settled only part of them in one pass.
 */
const settledCount = (before: readonly SuggestionSpan[], after: readonly SuggestionSpan[], among?: ReadonlySet<string>): number => {
  const left = new Map(after.map((span) => [span.id, span]));
  return before.filter((span) => {
    if (among !== undefined && !among.has(span.id)) return false;
    const now = left.get(span.id);
    return now === undefined || now.kind !== span.kind || now.added !== span.added || now.removed !== span.removed;
  }).length;
};

/** The review state of one editor, and the calls that resolve its marks. Exported so a test can give it a stand-in layer. */
export const createReview = (layer: Omit<SuggestionLayer, 'createReview'>, host: ReviewHost): ReviewDesk => {
  const { editor } = host;
  /** The turns this editor has shown, by their local number. A mark's id holds the number and never the tool call. */
  const turnTools = new Map<number, string>();
  const listeners = new Set<() => void>();
  const empty: ReviewState = { pending: 0, byToolCall: [], current: null, selected: 0, position: 0 };
  let review: ReviewState = empty;
  let spansFor: { readonly doc: PmNode; readonly spans: SuggestionSpan[] } | null = null;
  const pendingSpans = (): SuggestionSpan[] => {
    if (host.destroyed()) return [];
    const live = editor.state.doc;
    if (spansFor === null || spansFor.doc !== live) spansFor = { doc: live, spans: layer.spans(live) };
    return spansFor.spans;
  };
  const suggestionOf = (span: SuggestionSpan): ReviewSuggestion => ({
    id: span.id,
    toolCallId: turnTools.get(span.turn) ?? null,
    kind: span.kind,
    added: span.added,
    removed: span.removed,
  });
  /** The ids of the suggestions the caret or selection touches, in document order. */
  const selectedIds = (): string[] => {
    const { from, to } = editor.state.selection;
    const here = new Set(layer.idsAt(editor.state.doc, from, to));
    return pendingSpans()
      .filter((span) => here.has(span.id))
      .map((span) => span.id);
  };
  const read = (): ReviewState => {
    const spans = pendingSpans();
    if (spans.length === 0) return empty;
    const here = new Set(selectedIds());
    const at = spans.findIndex((span) => here.has(span.id));
    const counts = new Map<number, number>();
    for (const span of spans) counts.set(span.turn, (counts.get(span.turn) ?? 0) + 1);
    return {
      pending: spans.length,
      byToolCall: [...counts.entries()]
        .sort((a, b) => a[0] - b[0])
        .flatMap(([turn, pending]) => {
          const toolCallId = turnTools.get(turn);
          return toolCallId === undefined ? [] : [{ toolCallId, pending }];
        }),
      current: at < 0 ? null : suggestionOf(spans[at] as SuggestionSpan),
      selected: here.size,
      position: at + 1,
    };
  };
  const same = (a: ReviewState, b: ReviewState): boolean =>
    a.pending === b.pending &&
    a.position === b.position &&
    a.selected === b.selected &&
    a.current?.id === b.current?.id &&
    a.byToolCall.length === b.byToolCall.length &&
    a.byToolCall.every((entry, index) => entry.toolCallId === b.byToolCall[index]?.toolCallId && entry.pending === b.byToolCall[index]?.pending);
  // Tells the subscribers when the marks or the caret's place among them changed. Nothing is computed while no one listens.
  editor.on('transaction', () => {
    if (host.destroyed() || listeners.size === 0) return;
    const next = read();
    if (same(review, next)) return;
    review = next;
    for (const listener of [...listeners]) listener();
  });

  /** Commits a resolution as one Lane 1 transaction, so one Ctrl+Z puts it back, and counts what it settled among `among`. */
  const commitResolution = (tr: Transaction | null, mode: 'accept' | 'reject', among?: ReadonlySet<string>): number => {
    if (tr === null) return 0;
    if (mode === 'accept') tr.setMeta(REVIEW_ACCEPT, true);
    const before = pendingSpans();
    host.commit(tr);
    return settledCount(before, pendingSpans(), among);
  };
  const resolveIds = (ids: readonly string[], mode: 'accept' | 'reject'): number =>
    host.destroyed() || ids.length === 0 ? 0 : commitResolution(layer.resolve(editor.state, ids, mode), mode, new Set(ids));
  const idsOfToolCall = (toolCallId: string): string[] => {
    const turns = new Set([...turnTools].filter(([, call]) => call === toolCallId).map(([turn]) => turn));
    return pendingSpans()
      .filter((span) => turns.has(span.turn))
      .map((span) => span.id);
  };
  const resolveAll = (mode: 'accept' | 'reject'): number =>
    host.destroyed() ? 0 : commitResolution(layer.resolveAll(editor.state, mode), mode);
  const moveTo = (direction: 1 | -1): boolean => {
    const spans = pendingSpans();
    if (spans.length === 0) return false;
    const here = read().current;
    const hereSpan = here === null ? undefined : spans.find((span) => span.id === here.id);
    const from = hereSpan === undefined ? editor.state.selection.from : hereSpan.from;
    const ahead =
      direction === 1
        ? spans.filter((span) => (hereSpan === undefined ? span.from >= from : span.from > from))
        : spans.filter((span) => span.from < from).reverse();
    const target = ahead[0] ?? (direction === 1 ? spans[0] : spans[spans.length - 1]);
    if (target === undefined) return false;
    host.commit(layer.select(editor.state, target));
    return true;
  };
  const api: Omit<ReviewApi, 'storedGeneration' | 'onStoredHistory'> = {
    // The same object while nothing in it changed, so a view that reads it on every render sees a stable value.
    state: () => {
      const next = read();
      if (!same(review, next)) review = next;
      return review;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    accept: () => resolveIds(selectedIds(), 'accept'),
    reject: () => resolveIds(selectedIds(), 'reject'),
    acceptToolCall: (toolCallId) => resolveIds(idsOfToolCall(toolCallId), 'accept'),
    rejectToolCall: (toolCallId) => resolveIds(idsOfToolCall(toolCallId), 'reject'),
    acceptAll: () => resolveAll('accept'),
    rejectAll: () => resolveAll('reject'),
    next: () => moveTo(1),
    previous: () => moveTo(-1),
    // #439: the live document with every pending suggestion rejected, read on demand so it follows a resolution and an edit. With no
    // marks left the document is its own rejection, which is the accepted body. The adapter answers from its last body after teardown.
    rejectedBody: () => host.bodyOf(layer.reject(editor.state.doc)?.doc ?? editor.state.doc),
  };
  /**
   * #439: how many suggestions the live document holds whose turn this editor never recorded — a stored review, which no landing
   * settles. Read from the document's own marks, so a layer that reports a suggestion the document does not hold is not counted.
   */
  const unsettled = (): number => {
    if (host.destroyed()) return 0;
    const ids = new Set<string>();
    editor.state.doc.descendants((node) => {
      for (const id of markIds(node)) ids.add(id);
      return true;
    });
    let stored = 0;
    for (const id of ids) if (!turnTools.has(turnOf(id))) stored += 1;
    return stored;
  };
  /**
   * The number the next turn's marks take: one more than every turn this editor has minted, a tool call's or a stored review's, so a
   * number is never used twice and a stored review's marks keep their identity through undo and redo.
   */
  let minted = 0;
  const nextTurn = (): number => (minted += 1);
  /** The ids of the marks `doc` holds whose turn this editor never recorded as a tool call's: a stored review's, read from the document's own marks. */
  const storedIdsOf = (doc: PmNode): readonly string[] => {
    const ids = new Set<string>();
    doc.descendants((node) => {
      for (const id of markIds(node)) if (!turnTools.has(turnOf(id))) ids.add(id);
      return true;
    });
    return [...ids].sort();
  };
  const storedTurnsOf = (doc: PmNode): readonly number[] => [...new Set(storedIdsOf(doc).map((id) => turnOf(id)))].sort((a, b) => a - b);
  const land = (next: ParseResult, toolCallId: string | null): LandOutcome => {
    const fallback = (reason: 'diff' | 'mismatch'): LandOutcome => {
      host.replace(next);
      return { landed: 'replaced', reason };
    };
    // #439: marks of no tool call are a stored review, and landing never settles one. They are not accepted, the new marks are not
    // made over them, and the text is replaced instead — so the state reads nothing pending because the marks left the screen, not
    // because the writer resolved them.
    const stored = unsettled();
    if (stored > 0) {
      host.replace(next);
      return { landed: 'replaced', reason: 'review', unsettled: stored };
    }
    if (layer.hasMarks(editor.state.doc)) {
      const earlier = layer.resolveAll(editor.state, 'accept');
      if (earlier !== null) {
        host.markAgent(earlier);
        host.commit(earlier);
      }
    }
    const turn = nextTurn();
    let counter = 0;
    const tracked = layer.trackAgentEdit(
      editor.state,
      editor.schema.nodeFromJSON(next.doc.toJSON()),
      () => `${turn}.${(counter += 1)}`,
      (tr) => host.markAgent(tr),
    );
    if (tracked === null) return fallback('diff');
    if (!host.matches(layer.project(tracked.doc)?.doc ?? tracked.doc, next)) return fallback('mismatch');
    // A stored review has no tool call to keep, so its turn is never recorded: the marks stay pending and out of every per-turn row.
    if (toolCallId !== null) turnTools.set(turn, toolCallId);
    if (tracked.docChanged) host.commit(tracked);
    host.loaded(next);
    return { landed: 'suggestions', suggestions: api.state().pending };
  };
  return { api, unsettled, nextTurn, storedTurnsOf, storedIdsOf, land };
};

/** Loads the review layer: the library, the diff engine and the helpers over them. The lazy module is this package's review boundary. */
export const loadSuggestionLayer = async (diff?: DiffEngine): Promise<SuggestionLayer> => {
  const engine = diff ?? (await loadEngine());
  const resolveWith = (state: EditorState, ids: readonly string[], mode: 'accept' | 'reject'): Transaction | null =>
    chain(
      state,
      ids.map((id) => (on: EditorState, dispatch: (tr: Transaction) => void) =>
        (mode === 'accept' ? applySuggestion(id) : revertSuggestion(id))(on, dispatch),
      ),
    );
  const layer: Omit<SuggestionLayer, 'createReview'> = {
    extensions: (options) => [
      ...caotangExtensions({ ...options, reviewMarks: true }),
      ...MARKS,
      Extension.create({
        name: 'reviewSchema',
        extendMarkSchema: (extension) => {
          const spec = REVIEW_MARKS.get(extension.name);
          return spec === undefined ? {} : markSpec(spec.tag, extension.name);
        },
        addProseMirrorPlugins: () => [suggestChanges(), typingGuard()],
      }),
    ],
    hasMarks,
    project,
    reject,
    spans: spansOf,
    idsAt,
    trackAgentEdit: (state, next, newId, meta) => {
      const hunks = diffHunks(engine, state.doc, next);
      if (hunks === null) return null;
      const raw = state.tr;
      // In document order, each hunk's positions carried through the steps before it. Blocks added at one place keep their order because the
      // second goes in after the first (`rebasePos` in the library does the same through its own steps).
      for (const hunk of hunks) raw.replace(raw.mapping.map(hunk.from, 1), raw.mapping.map(hunk.to, 1), hunk.slice);
      meta(raw);
      const tracked = transformToSuggestionTransaction(raw, state, newId);
      // The library moves an empty caret to the suggestion it just made; the writer's caret stays where their text is.
      return tracked.setSelection(state.selection.map(tracked.doc, tracked.mapping));
    },
    resolve: resolveWith,
    resolveAll: (state, mode) => resolution(state, sweep(state.doc, mode).steps),
    select: (state, span) => {
      const $from = state.doc.resolve(Math.min(span.from, state.doc.content.size));
      const $to = state.doc.resolve(Math.min(span.to, state.doc.content.size));
      return state.tr.setSelection(TextSelection.between($from, $to)).scrollIntoView();
    },
  };
  return { ...layer, createReview: (host) => createReview(layer, host) };
};
