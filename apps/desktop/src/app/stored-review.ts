/**
 * A stored review shown in place, and kept true while the writer resolves it ([review.md](../../../docs/architecture/review.md), issue #439;
 * editor-engine §15's marks). A document's stored body is the all-accepted text, and the manifest's `review` key says what is still pending
 * against it. This is what the pane asks when such a document opens, and what it does while the marks are on screen.
 *
 * ## Opening
 *
 * An entry that no longer matches the stored body is re-anchored and written back before anything is shown, so the manifest and the marks
 * agree from the first frame; an entry with nothing left is cleared. The rejected text then goes on screen and the difference to the stored
 * body is marked (`showReview`). A document that holds no entry never reaches the editor's review layer at all.
 *
 * ## Keeping it true
 *
 * Only a resolution call by the writer rewrites the entry. The watch holds no subscription to the review state, because the state cannot say
 * why it changed: the marks are gone after everything is settled and after the text is replaced under them alike. So the pane makes a gate over the
 * editor's review calls (`resolutionGate`), whose six resolution calls report to the watch, and the watch attaches to it when it starts. It
 * then sends the editor's pending body write, so the store holds the accepted text, and derives the entry again from the editor's two
 * projections. The previous entry's suggestions and
 * comments are the source list, so a suggestion that is still pending keeps its author and date. Only a change in **what is pending** is
 * written: the offsets move with every plain edit, and writing those would put an undo step in the history for typing that settled nothing.
 * A stale offset is what `reanchor` is for, the next time the document is opened or exported. The watch ends with the marks: nothing is on
 * screen, so there is no review left to keep true.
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

import { entryMatches, reanchor, rejectedText, reviewEntryOf, type ReviewEntry, type ReviewSuggestion } from '@caotang/review';
import type { AgentEditOutcome, ReviewApi, ReviewShowOutcome } from '@caotang/editor';

/** What showing a stored review needs from the open editor: the two calls the review layer gained for #439, and the flush before an entry is derived. */
export interface StoredReviewEditor {
  /** The body with every pending suggestion accepted, which is the body the store holds. */
  getContent(): string;
  /** Puts the rejected text on screen and marks the difference to the accepted text as suggestions of no tool call. */
  showReview(rejectedBody: string, acceptedBody: string): Promise<ReviewShowOutcome>;
  /** The editor's review calls, which the pane's gate wraps for the review bar. */
  readonly review: ReviewApi;
  /** Sends the pending body write now, so the store holds the accepted text before an entry is derived from it. */
  flush(): Promise<unknown>;
}

/** What it needs from the project: the document's entry as the manifest holds it, and the command that writes it. */
export interface StoredReviewProject {
  /** The document's pending review, or `null` when the manifest holds none. */
  entry(): ReviewEntry | null;
  /** Writes the document's pending review, or clears it with `null` (`review.set`). */
  set(entry: ReviewEntry | null): void;
}

/** What opening a document that holds an entry asks for. */
export interface StoredReviewOpen {
  /** The entry as it stands against `body`: the stored one when it still matches, else re-anchored; `null` when nothing is left. */
  readonly entry: ReviewEntry | null;
  /** Whether the manifest holds an entry that no longer matches the body, and must be written before anything is shown. */
  readonly write: boolean;
  /** The text to put on screen with every pending change rejected, or `null` when there is nothing to mark. */
  readonly rejected: string | null;
}

/** The watch on a document's stored review: what ends it, and what an agent edit tells it. */
export interface StoredReviewWatch {
  /** Ends the watch: nothing more is written for this document, whatever a sync still waiting for the store goes on to derive. */
  stop(): void;
  /** What the editor answered an agent edit with. An edit that replaced a stored review's marks ends the watch and leaves the entry as it is. */
  agentEdit(outcome: AgentEditOutcome): void;
}

/**
 * What opening `body` — the document's stored text — asks for, when the manifest holds `stored`. A stored entry that still matches is
 * shown as it is; one whose offsets no longer match is re-anchored and flagged for writing, and one whose text is gone comes back `null`.
 */
export function openStoredReview(body: string, stored: ReviewEntry): StoredReviewOpen {
  const matches = entryMatches(body, stored);
  const entry = matches ? stored : reanchor(body, stored).entry;
  const rejected = entry === null ? null : rejectedText(body, entry);
  // Comments alone, or suggestions whose words are empty, leave the two texts alike: there is no difference to mark.
  return { entry, write: !matches, rejected: rejected === null || rejected === body ? null : rejected };
}

/**
 * The entry the editor's two projections describe: `accepted` with every pending suggestion kept, `rejected` with every one put back.
 * The previous entry's suggestions and comments are the source list, so a suggestion that is still pending keeps its author and date.
 * `null` is a document with nothing pending. `undefined` is a pair the review package cannot read as a review (its caps), which says
 * nothing about the document and must change nothing.
 */
export function reviewEntryFrom(accepted: string, rejected: string, previous: ReviewEntry | null): ReviewEntry | null | undefined {
  const next = reviewEntryOf(accepted, rejected, previous?.suggestions ?? [], previous?.comments ?? []);
  // `null` means nothing pending only when the two texts are alike and no comment is left to place; any other `null` is a refusal.
  if (next === null && (accepted !== rejected || (previous?.comments.length ?? 0) > 0)) return undefined;
  return next;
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
  readonly review: ReviewApi;
  /** Attaches the function that hears of a resolution, or `null` when there is none. */
  attach(resolved: (() => void) | null): void;
}

/**
 * A gate over the editor's review calls: `state`, `subscribe`, `next`, `previous` and `rejectedBody` are the editor's own, and each of the
 * six resolution calls is reported to the attached function once it has been made.
 */
export function resolutionGate(review: ReviewApi): ResolutionGate {
  let hearing: (() => void) | null = null;
  const noted = (settle: () => number): number => {
    const settled = settle();
    hearing?.();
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
    },
    attach: (resolved) => {
      hearing = resolved;
    },
  };
}

/**
 * Shows the document's stored review when its editor is mounted, and keeps the entry true while the writer resolves it. `body` is the
 * document's stored text, which the editor holds as its accepted projection. `gate` is the pane's gate over the editor's review calls,
 * which the review bar resolves through. Returns the watch: what ends it, and what an agent edit tells it.
 */
export function startStoredReview(editor: StoredReviewEditor, project: StoredReviewProject, body: string, gate: ResolutionGate | null = null): StoredReviewWatch {
  let alive = true;
  let resolution: (() => void) | null = null;
  const end = (): void => {
    alive = false;
    resolution = null;
    gate?.attach(null);
  };
  gate?.attach(() => resolution?.());
  const watch: StoredReviewWatch = {
    stop: end,
    agentEdit: (outcome) => {
      if (outcome.landed === 'replaced' && outcome.reason === 'review') end();
    },
  };
  const stored = project.entry();
  if (stored === null) return watch;
  const open = openStoredReview(body, stored);
  if (open.write) project.set(open.entry);
  if (open.rejected === null) return watch;
  void editor.showReview(open.rejected, body).then(
    (outcome) => {
      // Marks on screen are the only thing worth watching; a document whose review was replaced keeps the entry it has.
      if (alive && outcome.landed === 'suggestions' && editor.review.state().pending > 0) resolution = keepTrue(editor, project, () => alive);
    },
    // A review that could not be put on screen is not one that was settled, so it is handled as a review that did not land.
    () => undefined,
  );
  return watch;
}

/**
 * Keeps a stored entry true for an editor whose marks are on screen: every resolution call sends the editor's pending body write, then
 * derives the entry again and writes it when what is pending changed. One sync runs at a time and one more waits behind it, so a burst of
 * resolutions is a second pass over the state the burst left, not a pass each. The watch ends with the marks, or when it is told to.
 */
function keepTrue(editor: StoredReviewEditor, project: StoredReviewProject, alive: () => boolean): () => void {
  let watching = true;
  let running = false;
  let waiting = false;
  const sync = async (): Promise<void> => {
    await editor.flush();
    // A watch that ended while the store was answering writes nothing: the text may have been replaced under the marks.
    if (!alive() || !watching) return;
    const previous = project.entry();
    const next = reviewEntryFrom(editor.getContent(), editor.review.rejectedBody(), previous);
    if (next === undefined || samePendingReview(previous, next)) return;
    project.set(next);
  };
  const drain = async (): Promise<void> => {
    try {
      do {
        waiting = false;
        await sync();
        if (editor.review.state().pending === 0) watching = false;
      } while (waiting && alive() && watching);
    } finally {
      running = false;
    }
  };
  return () => {
    if (!watching) return;
    if (running) {
      waiting = true;
      return;
    }
    running = true;
    void drain();
  };
}
