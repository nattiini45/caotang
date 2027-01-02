/**
 * The pending review of a document ([project-format.md §2](../../../docs/architecture/project-format.md), the additive
 * `review` key; [editor-engine.md §15](../../../docs/architecture/editor-engine.md), the review marks this feeds).
 *
 * **What a review is.** A document's stored body is always the *all-accepted* text: what a reader who accepted every
 * change would read. A review entry says what is still pending against that text — the words a redline inserted (they are
 * in the body) and the words it deleted (they are not), each at an offset into the body, with who made the change and
 * when. Nothing is duplicated: an entry holds only the changed fragments.
 *
 * **Why offsets into the body and not a second copy of the text.** The project format's rule is that a body file stays
 * the writer's own Markdown (project-format §3); a second copy of the scene in the manifest would drift the moment the
 * writer typed. An offset that no longer matches its fragment is re-anchored or dropped, never trusted, and the words
 * around it are kept with it so a deletion — which has no words in the body to look for — can be found again.
 */

/** What a pending change does to the text: `insert` adds words that are in the body, `delete` takes words that are not. */
export type ReviewChangeKind = 'insert' | 'delete';

/** One change as a source described it, before it is placed: the reader's or the editor's word, with its author. */
export interface ReviewChange {
  readonly kind: ReviewChangeKind;
  /** The Markdown fragment that was inserted or deleted. */
  readonly text: string;
  readonly author?: string;
  /** ISO-8601 as the source wrote it; empty or absent when the source named no time. */
  readonly date?: string;
}

/**
 * A change a source described, with what the source can say about which change it was and where it stood. A caller that
 * re-derives an entry passes the previous entry's suggestions, which carry both, so a suggestion that survives keeps its
 * reviewer and a repeated fragment is not credited to the wrong one.
 */
export interface ReviewChangeSource extends ReviewChange {
  /** The id the source gave the change, when it has one: a suggestion that survives a re-derivation keeps it. */
  readonly id?: string;
  /** Where the source placed the change in the accepted body, when it knows. */
  readonly at?: number;
}

/** One pending suggestion, placed in the document's stored body. */
export interface ReviewSuggestion extends ReviewChange {
  /** `s1`, `s2`, … in document order. Local to the entry; nothing outside the project refers to it. */
  readonly id: string;
  /**
   * Offset into the stored body, in UTF-16 code units. An `insert` covers `[at, at + text.length)`; a `delete` marks
   * where its text would come back, so a replacement is a delete and an insert at the same offset.
   */
  readonly at: number;
  /**
   * The body text that stands immediately before `at` (empty at the start of the body), up to `REVIEW_CONTEXT_MAX`
   * characters. Absent in an entry written before contexts were kept: such a deletion can only keep its offset.
   */
  readonly before?: string;
  /** The body text that stands immediately after the suggestion's place: after `at + text.length` for an insertion, after `at` for a deletion. */
  readonly after?: string;
}

/** One comment a reviewer left against a passage of the body. */
export interface ReviewComment {
  readonly id: string;
  /** Offset into the stored body where the anchored passage starts. */
  readonly at: number;
  /** The passage the comment was anchored to, as it stands in the stored body. Empty when the source anchored nothing. */
  readonly anchor: string;
  readonly text: string;
  readonly author?: string;
  readonly date?: string;
}

/** One document's pending review. A document with nothing pending has no entry at all. */
export interface ReviewEntry {
  readonly suggestions: readonly ReviewSuggestion[];
  readonly comments: readonly ReviewComment[];
}

/** A comment as a source described it, before it is placed. */
export interface ReviewCommentSource {
  readonly text: string;
  /** The passage it was anchored to; empty when the source anchored nothing. */
  readonly anchor: string;
  /**
   * Where the anchored passage starts in the accepted body, when the source knows. A comment whose passage cannot be
   * found is dropped and counted, never placed at a guess.
   */
  readonly at?: number;
  readonly author?: string;
  readonly date?: string;
}

/** The most suggestions one document's review holds: a ceiling, not a target (a scene rarely carries a dozen). */
export const REVIEW_SUGGESTIONS_MAX = 2000;
/** The most comments one document's review holds. */
export const REVIEW_COMMENTS_MAX = 500;
/** A suggestion's or comment's text, in characters. */
export const REVIEW_TEXT_MAX = 20_000;
/** An author's name, in characters. */
export const REVIEW_AUTHOR_MAX = 200;
/** A comment's anchored passage, in characters. */
export const REVIEW_ANCHOR_MAX = 2_000;
/** The body text an entry keeps on each side of a suggestion's place, so the suggestion can be found again after an edit. */
export const REVIEW_CONTEXT_MAX = 80;

/** An entry with nothing in it: what a document has when its last suggestion was settled. */
export const EMPTY_REVIEW: ReviewEntry = { suggestions: [], comments: [] };

/** Whether the entry holds anything pending. */
export function hasPendingReview(entry: ReviewEntry | undefined | null): boolean {
  return entry !== undefined && entry !== null && (entry.suggestions.length > 0 || entry.comments.length > 0);
}
