/**
 * A stored review shown in place, and kept true while the writer resolves it ([review.md](../../../docs/architecture/review.md), issue #439;
 * editor-engine §15's marks). A document's stored body is the all-accepted text, and the manifest's `review` key says what is still pending
 * against it. This is what the pane asks when such a document opens, and what it does while the marks are on screen.
 *
 * ## Opening
 *
 * An entry that no longer matches the stored body is re-anchored and written back before anything is shown, so the manifest and the marks
 * agree from the first frame; an entry with nothing left is cleared. What the entry could not place in the body — a suggestion whose words
 * are gone, a comment whose passage reads the same in several places — is told to the pane, which reports it; a review is never dropped in
 * silence. The rejected text then goes on screen and the difference to the stored body is marked (`showReview`). A document that holds no
 * entry never reaches the editor's review layer at all.
 *
 * ## Keeping it true
 *
 * Only a resolution call by the writer rewrites the entry. The watch holds no subscription to the review state, because the state cannot say
 * why it changed: the marks are gone after everything is settled and after the text is replaced under them alike. So the pane makes a gate over the
 * editor's review calls (`resolutionGate`), whose six resolution calls report to the watch, and the watch attaches to it when it starts. A
 * report carries the generation of the stored review whose marks were on screen when the call was made, and a report for any other
 * generation — marks of an agent's edit, text with no marks — is not this watch's to answer.
 *
 * A resolution is captured at the gesture: the editor's two projections are read once, and the body write starts at once, while the editor
 * is still there to be written from. What follows is the commit, which waits in a queue the session owns so that it finishes after the pane
 * has gone. The manifest is written only when the store's own report says the write did not fail and that the store holds the accepted text
 * of the pair the entry is derived from. A failed or conflicting write, a store that holds another body, and a refused `review.set` all
 * leave the resolution retryable instead of settling it. Every gesture is a version, so a resolution that arrives while a write is in
 * flight supersedes the manifest update of that pass, and the newest revision is flushed and committed on its own.
 *
 * The previous entry's suggestions and comments are the source list, so a suggestion that is still pending keeps its author and date. Those
 * sources' offsets stand in the body that entry was derived against, which is not the text this pair holds, so the watch names that body and
 * the derivation maps every offset into the accepted text before it compares one; a body the watch cannot name leaves a suggestion without an
 * author rather than crediting the wrong reviewer, and a source whose own words were taken out of the text is not the source of an insertion
 * that still stands, so an undo that brings back one of two identical insertions names the reviewer whose change is pending; a source whose
 * words were replaced by other words is not undone, so shortening one reviewer's words does not hand that change to another reviewer. Only a
 * change in **what is pending** is written: the offsets move with every plain edit, and writing those would put an undo step in the history
 * for typing that settled nothing. A stale offset is what `reanchor` is for, the next time the document is opened or exported.
 *
 * ## Undo and redo
 *
 * Undoing a resolution brings its marks back, and the entry has to come back with them, or the review would be on screen and missing from
 * the export. The editor says when a history transaction changed a stored review's marks (`onStoredHistory`); the watch then derives the
 * entry again from the projections the transaction left, with the entry the document opened with as the source list, so the marks that
 * return keep their author and date however many resolutions were made and undone in between. The watch therefore does not end when the
 * last mark is settled: it ends when the pane ends it.
 *
 * ## What ends it
 *
 * `stop` is the pane's ordinary unmount. The editor may be torn down behind it, so a commit that is already under way finishes from what
 * its gesture captured and reads nothing more from the editor. `replaced` is the reviewed content being replaced under the marks — a
 * rebase, a restore, an agent edit that answered `replaced/review` — and then nothing more is written at all, because the text the captured
 * pair describes is no longer the document's.
 *
 * ## What is never written
 *
 * A review that does not land as marks (the layer could not load, the editor held unsaved typing, the marks would not project back to the
 * stored body) leaves the entry exactly as it is and starts nothing: the review is still pending in the manifest, and the next open or the
 * export reads it there. So does a pair of projections the review package cannot read as a review (its caps): that is not an answer about the
 * document, and clearing the entry for it would lose suggestions the writer never settled.
 *
 * An agent edit never settles a stored review. While its marks are on screen the editor puts the agent's text on screen by replacement and
 * answers `replaced/review`; the pane tells the watch (`agentEdit`), which ends at once, and the entry stays exactly as the manifest holds
 * it — the marks were not settled, only replaced, and the next open re-anchors them against the text the agent left. A change of the review
 * state that no resolution call made is not a resolution either: an agent edit in the default mode, a `setContent`, a rebase or a teardown
 * takes the marks off the screen, and writes nothing.
 */

import { deriveReview, entryMatches, reanchor, rejectedText, writeEntry, type ReviewEntry, type ReviewSourceSpace, type ReviewSuggestion } from '@caotang/review';
import type { CommandError } from '@caotang/bus';
import type { AgentEditOutcome, ReviewApi, ReviewShowOutcome } from '@caotang/editor';
import type { FlushReport } from '@caotang/store';

/** One answer of the editor's flush, with the body the store holds for the document when it answers. */
export interface StoredReviewFlushReport extends FlushReport {
  /**
   * The body the store holds for the document after the flush, at the revision the report names. A report that cannot say leaves it out,
   * and a commit that cannot read it writes nothing.
   */
  readonly body?: string;
}

/** What writing the entry answers: the command bus's `Result`, as `session.dispatch` returns it. */
export type StoredReviewWrite = { readonly ok: true } | { readonly ok: false; readonly error: CommandError };

/** A history transaction that changed a stored review's marks, as the editor's review calls report it. */
export interface StoredReviewHistoryChange {
  readonly direction: 'undo' | 'redo';
  /** The generation of the stored review on screen before the transaction, and after it; 0 is none. */
  readonly before: number;
  readonly after: number;
}

/**
 * What the watch needs of the editor's review calls beyond the review bar's: which stored review's marks are on screen, and when a history
 * transaction changes them.
 */
export interface StoredReviewSeam {
  /** The generation of the stored review whose marks are on screen, or 0 when none is; marks of an agent's edit are none. */
  storedGeneration(): number;
  /** Hears of every history transaction that changed a stored review's marks, until the returned function is called. */
  onStoredHistory(listener: (change: StoredReviewHistoryChange) => void): () => void;
}

/** What showing a stored review needs from the open editor: the two calls the review layer gained for #439, and the flush before an entry is derived. */
export interface StoredReviewEditor {
  /** The body with every pending suggestion accepted, which is the body the store holds. */
  getContent(): string;
  /** Puts the rejected text on screen and marks the difference to the accepted text as suggestions of no tool call. */
  showReview(rejectedBody: string, acceptedBody: string): Promise<ReviewShowOutcome>;
  /** The editor's review calls, which the pane's gate wraps for the review bar. */
  readonly review: ReviewApi & StoredReviewSeam;
  /** Sends the pending body write now, so the store holds the accepted text before an entry is derived from it. */
  flush(): Promise<readonly StoredReviewFlushReport[]>;
}

/** What it needs from the project: the document's entry as the manifest holds it, and the command that writes it. */
export interface StoredReviewProject {
  /** The document's pending review, or `null` when the manifest holds none. */
  entry(): ReviewEntry | null;
  /** Writes the document's pending review, or clears it with `null` (`review.set`), and answers whether that landed. */
  set(entry: ReviewEntry | null): StoredReviewWrite;
}

/** What opening a document that holds an entry asks for. */
export interface StoredReviewOpen {
  /** The entry as it stands against `body`: the stored one when it still matches, else re-anchored; `null` when nothing is left. */
  readonly entry: ReviewEntry | null;
  /** Whether the manifest holds an entry that no longer matches the body, and must be written before anything is shown. */
  readonly write: boolean;
  /** The text to put on screen with every pending change rejected, or `null` when there is nothing to mark. */
  readonly rejected: string | null;
  /** How many suggestions the stored entry lost because they could not be placed in this body; they are not in `entry`. */
  readonly dropped: number;
  /** How many comments the stored entry lost because their passage could not be placed in this body; they are not in `entry`. */
  readonly droppedComments: number;
}

/** What opening a document's review could not place in its body: the suggestions and the comments that are not in the entry it shows. */
export interface StoredReviewDropped {
  readonly suggestions: number;
  readonly comments: number;
}

/** The watch on a document's stored review: what ends it, what an agent edit tells it, and what asks again for a resolution. */
export interface StoredReviewWatch {
  /**
   * The pane's ordinary unmount: no further request is taken, and a commit that is already under way finishes from what its gesture
   * captured, because the editor may be torn down behind it.
   */
  stop(): void;
  /** The reviewed content was replaced under the marks (a rebase, a restore, an agent edit): nothing more is written for this document. */
  replaced(): void;
  /** What the editor answered an agent edit with. An edit that replaced a stored review's marks ends the watch and leaves the entry as it is. */
  agentEdit(outcome: AgentEditOutcome): void;
  /** Asks again for a resolution the store did not confirm, from the projections the editor holds now; a no-op when there is none. */
  retry(): void;
}

/**
 * The queue a session owns for the commits of its stored reviews: each is run to its end, in the order it was asked for, whatever becomes
 * of the pane that asked. A document that opens while a commit is on its way starts behind it, so it never shows a review already settled.
 */
export interface StoredReviewQueue {
  /** Adds a commit to the queue. */
  enqueue(work: () => Promise<void>): void;
  /** Whether a commit is still to be made. */
  busy(): boolean;
  /** What the queue has been given so far, once every commit in it is made. */
  settled(): Promise<void>;
}

/** A queue of commits: one at a time, in the order they were asked for, and a failure in one does not keep the next from running. */
export function createStoredReviewQueue(): StoredReviewQueue {
  let tail: Promise<void> = Promise.resolve();
  let waiting = 0;
  const done = (): void => {
    waiting -= 1;
  };
  return {
    enqueue: (work) => {
      waiting += 1;
      tail = tail.then(work).then(done, done);
    },
    busy: () => waiting > 0,
    settled: () => tail,
  };
}

/**
 * What opening `body` — the document's stored text — asks for, when the manifest holds `stored`. A stored entry that still matches is
 * shown as it is; one whose offsets no longer match is re-anchored and flagged for writing, and one whose text is gone comes back `null`.
 */
export function openStoredReview(body: string, stored: ReviewEntry): StoredReviewOpen {
  const matches = entryMatches(body, stored);
  const anchored = matches ? { entry: stored, dropped: 0, droppedComments: 0 } : reanchor(body, stored);
  const entry = anchored.entry;
  const rejected = entry === null ? null : rejectedText(body, entry);
  // Comments alone, or suggestions whose words are empty, leave the two texts alike: there is no difference to mark.
  return {
    entry,
    write: !matches,
    rejected: rejected === null || rejected === body ? null : rejected,
    dropped: anchored.dropped,
    droppedComments: anchored.droppedComments,
  };
}

/**
 * The entry the editor's two projections describe: `accepted` with every pending suggestion kept, `rejected` with every one put back.
 * The previous entry's suggestions and comments are the source list, so a suggestion that is still pending keeps its author, its date and
 * its id. `space` says where the previous entry's offsets stand when that is not `accepted`: an entry read from the manifest was derived
 * against an earlier body, and comparing its offsets with this pair's would credit a suggestion to the wrong reviewer. `null` is a document
 * with nothing pending, which includes a comment whose passage left the accepted text with the change it was about. `undefined` is a pair the
 * review package cannot read as a review (its caps), which says nothing about the document and must change nothing.
 */
export function reviewEntryFrom(
  accepted: string,
  rejected: string,
  previous: ReviewEntry | null,
  space?: ReviewSourceSpace,
): ReviewEntry | null | undefined {
  const derived = deriveReview(accepted, rejected, previous?.suggestions ?? [], previous?.comments ?? [], space);
  return derived.refused === null ? derived.entry : undefined;
}

/**
 * Whether two entries are the same manifest state: what the canonical writer writes for each, field by field. The store writes a copy of
 * what a caller hands it, so an entry the manifest holds is told from another by what it says rather than by which object it is.
 */
function sameEntry(a: ReviewEntry | null, b: ReviewEntry | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return JSON.stringify(writeEntry(a)) === JSON.stringify(writeEntry(b));
}

const sameSuggestion = (a: ReviewSuggestion, b: ReviewSuggestion): boolean => a.kind === b.kind && a.text === b.text && a.author === b.author && a.date === b.date;

/**
 * Whether two entries hold the same pending changes: what each suggestion and each comment says, in order. Offsets and ids are not compared,
 * because the editor's own diff places a suggestion afresh after every plain edit while the words it holds are the same.
 */
export function samePendingReview(a: ReviewEntry | null, b: ReviewEntry | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.suggestions.length !== b.suggestions.length || a.comments.length !== b.comments.length) return false;
  const sameSuggestions = a.suggestions.every((suggestion, index) => {
    const other = b.suggestions[index];
    return other !== undefined && sameSuggestion(suggestion, other);
  });
  const sameComments = a.comments.every((comment, index) => {
    const other = b.comments[index];
    return other !== undefined && comment.text === other.text && comment.anchor === other.anchor && comment.author === other.author && comment.date === other.date;
  });
  return sameSuggestions && sameComments;
}

/**
 * The editor's review calls with every resolution reported to the watch attached to them, so a watch can tell a resolution from any other
 * change of the review state. The pane makes one for an open editor, so the review bar has it from its first render, and the document's
 * watch attaches to it when it starts.
 */
export interface ResolutionGate {
  /** The review calls to hand the review bar: the editor's own, with every resolution call reported to the attached watch once it is made. */
  readonly review: ReviewApi & StoredReviewSeam;
  /** Attaches the function that hears of a resolution and the generation of stored marks it was made against, or `null` when there is none. */
  attach(resolved: ((generation: number) => void) | null): void;
}

/**
 * A gate over the editor's review calls: `state`, `subscribe`, `next`, `previous` and `rejectedBody` are the editor's own, and each of the
 * six resolution calls is reported to the attached function once it has been made.
 */
export function resolutionGate(review: ReviewApi & StoredReviewSeam): ResolutionGate {
  let hearing: ((generation: number) => void) | null = null;
  const noted = (settle: () => number): number => {
    // Read before the call: a resolution that settles the last mark leaves no stored review on screen to read afterwards.
    const generation = review.storedGeneration();
    const settled = settle();
    hearing?.(generation);
    return settled;
  };
  return {
    review: {
      ...review,
      accept: () => noted(() => review.accept()),
      reject: () => noted(() => review.reject()),
      acceptToolCall: (toolCallId) => noted(() => review.acceptToolCall(toolCallId)),
      rejectToolCall: (toolCallId) => noted(() => review.rejectToolCall(toolCallId)),
      acceptAll: () => noted(() => review.acceptAll()),
      rejectAll: () => noted(() => review.rejectAll()),
      storedGeneration: () => review.storedGeneration(),
      onStoredHistory: (listener) => review.onStoredHistory(listener),
    },
    attach: (resolved) => {
      hearing = resolved;
    },
  };
}

/** A resolution or a history transaction as its gesture left the editor: the two projections, and which request this is. */
interface Capture {
  readonly version: number;
  readonly kind: 'resolution' | 'history';
  readonly accepted: string;
  readonly rejected: string;
}

/**
 * Shows the document's stored review when its editor is mounted, and keeps the entry true while the writer resolves it. `body` is the
 * document's stored text, which the editor holds as its accepted projection. `gate` is the pane's gate over the editor's review calls,
 * which the review bar resolves through. `queue` is the session's queue of commits, so that one made just before the pane went is finished
 * before the next document starts. `onDropped` hears what the entry could not place in the body when the document opens. Returns the watch:
 * what ends it, what an agent edit tells it, and what asks again for a resolution.
 */
export function startStoredReview(
  editor: StoredReviewEditor,
  project: StoredReviewProject,
  body: string,
  gate: ResolutionGate | null = null,
  queue: StoredReviewQueue = createStoredReviewQueue(),
  onDropped: (dropped: StoredReviewDropped) => void = () => undefined,
): StoredReviewWatch {
  // A request is taken while the watch is attached; the editor's own projections are read while it is mounted.
  let attached = true;
  let mounted = true;
  // The generation of the marks this watch keeps true, once they are on screen.
  let watching: number | null = null;
  // The newest request, which is the only one the manifest may be written for.
  let newest: Capture | null = null;
  // A request the store did not confirm, kept for another try.
  let retryable: Capture | null = null;
  // The entry the document opened with, and the body its offsets stand in: the source list every history transaction of this generation derives
  // from, so that a suggestion which comes back after more than one undo still finds the reviewer who made it.
  let retained: ReviewEntry | null = null;
  let retainedBody: string | null = null;
  // The manifest entry this watch knows the body of, and that body: an entry it did not write, or could not place, is one whose offsets stand in a body it cannot name.
  let knownEntry: ReviewEntry | null = null;
  let knownBody: string | null = null;
  let offHistory: (() => void) | null = null;
  let version = 0;

  const commit = async (capture: Capture, writing: Promise<readonly StoredReviewFlushReport[]>): Promise<void> => {
    const reports = await writing;
    // A newer request owns the manifest now, or the content was replaced: this pass writes nothing, and the newest request flushes its own revision.
    if (newest?.version !== capture.version) return;
    const held = reports.find((report) => report.outcome !== 'failed' && report.outcome !== 'conflict')?.body;
    let pair: { readonly accepted: string; readonly rejected: string } | null = null;
    if (held === capture.accepted) pair = capture;
    // A write that carried a later plain edit of the writer's is still this request's: the editor's own pair, while the editor can be read.
    else if (mounted && held !== undefined && held === editor.getContent()) pair = { accepted: held, rejected: editor.review.rejectedBody() };
    if (pair === null) {
      retryable = capture;
      return;
    }
    const previous = project.entry();
    // The source list's offsets stand in the body that entry was derived against, which is not the text this pair holds: the derivation brings
    // them into the accepted text before it compares one, and a body this watch cannot name leaves a suggestion without an author.
    const fromRetained = capture.kind === 'history' || previous === null;
    const source = fromRetained ? retained : previous;
    const sourceBody = fromRetained ? retainedBody : sameEntry(previous, knownEntry) ? knownBody : null;
    const next = reviewEntryFrom(pair.accepted, pair.rejected, source, sourceBody === null ? { unknown: true } : { body: sourceBody });
    // A pair the package cannot read as a review says nothing about the document: nothing is written, and there is nothing to try again.
    if (next === undefined) {
      retryable = null;
      return;
    }
    // A `set` that answers nothing cannot be confirmed either, so it is kept like a refusal.
    const written = !samePendingReview(previous, next);
    if (written && project.set(next)?.ok !== true) {
      retryable = capture;
      return;
    }
    // The retained entry is the one the document opened with and is not moved on: a history transaction derives from it, and an entry written after a
    // resolution holds only what was still pending then, so a second undo would bring a suggestion back without its reviewer.
    // The manifest holds the entry just derived, whose offsets stand in the accepted text it was derived from; what it held before keeps the body it had.
    if (written) {
      // Read back: the store holds a copy of what was written, normalised by the command's strict reader.
      knownEntry = project.entry();
      knownBody = pair.accepted;
    }
    retryable = null;
  };

  const launch = (kind: Capture['kind']): void => {
    version += 1;
    const capture: Capture = { version, kind, accepted: editor.getContent(), rejected: editor.review.rejectedBody() };
    newest = capture;
    // The write starts at the gesture, while the editor is still there to be written from; the commit only reads what it answers.
    const writing = editor.flush().catch(() => []);
    queue.enqueue(() => commit(capture, writing));
  };

  const detach = (): void => {
    attached = false;
    gate?.attach(null);
    offHistory?.();
    offHistory = null;
  };

  const begin = (current: string): void => {
    const stored = project.entry();
    if (stored === null) return;
    const open = openStoredReview(current, stored);
    // The manifest holds the re-anchored entry from here on, and its offsets stand in `current`; a write that did not land leaves an entry whose
    // body this watch cannot name.
    const landed = !open.write || project.set(open.entry)?.ok === true;
    knownEntry = landed ? project.entry() : null;
    knownBody = landed ? current : null;
    // The entry on screen is derived against `current` whatever the manifest holds, so it is the source list a history transaction takes.
    retained = open.entry;
    retainedBody = current;
    // What the entry could not place in this body is said to the pane, which reports it (review.md §5).
    if (open.dropped > 0 || open.droppedComments > 0) onDropped({ suggestions: open.dropped, comments: open.droppedComments });
    if (open.rejected === null) return;
    void editor.showReview(open.rejected, current).then(
      (outcome) => {
        // Marks on screen are the only thing worth watching; a document whose review was replaced keeps the entry it has.
        if (!attached || outcome.landed !== 'suggestions' || editor.review.state().pending === 0) return;
        watching = editor.review.storedGeneration();
        offHistory = editor.review.onStoredHistory((change) => {
          if (attached && (change.before === watching || change.after === watching)) launch('history');
        });
      },
      // A review that could not be put on screen is not one that was settled, so it is handled as a review that did not land.
      () => undefined,
    );
  };

  const start = (): void => {
    if (!queue.busy()) {
      begin(body);
      return;
    }
    // A commit for this document may still be on its way — the writer settled it and came back at once — so it starts behind that commit,
    // against the body the store holds then.
    void queue.settled().then(async () => {
      if (!attached) return;
      const reports = await editor.flush().catch(() => []);
      if (!attached) return;
      begin(reports.find((report) => typeof report.body === 'string')?.body ?? body);
    });
  };

  gate?.attach((generation) => {
    if (attached && generation === watching) launch('resolution');
  });

  const watch: StoredReviewWatch = {
    stop: () => {
      mounted = false;
      detach();
    },
    replaced: () => {
      newest = null;
      retryable = null;
      detach();
    },
    agentEdit: (outcome) => {
      if (outcome.landed === 'replaced' && outcome.reason === 'review') watch.replaced();
    },
    retry: () => {
      const capture = retryable;
      if (!attached || capture === null) return;
      // Asked again from the projections the editor holds now: typing since the request was captured is part of the pair the entry is derived
      // from, and the resolution the pair carries is still in it.
      retryable = null;
      launch(capture.kind);
    },
  };
  start();
  return watch;
}
