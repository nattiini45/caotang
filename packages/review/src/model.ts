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
 * writer typed. An offset that no longer matches its fragment is re-anchored or dropped, never trusted.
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

/** One pending suggestion, placed in the document's stored body. */
export interface ReviewSuggestion extends ReviewChange {
  /** `s1`, `s2`, … in document order. Local to the entry; nothing outside the project refers to it. */
  readonly id: string;
  /**
   * Offset into the stored body, in UTF-16 code units. An `insert` covers `[at, at + text.length)`; a `delete` marks
   * where its text would come back, so a replacement is a delete and an insert at the same offset.
   */
  readonly at: number;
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

/** An entry with nothing in it: what a document has when its last suggestion was settled. */
export const EMPTY_REVIEW: ReviewEntry = { suggestions: [], comments: [] };

/** Whether the entry holds anything pending. */
export function hasPendingReview(entry: ReviewEntry | undefined | null): boolean {
  return entry !== undefined && entry !== null && (entry.suggestions.length > 0 || entry.comments.length > 0);
}
