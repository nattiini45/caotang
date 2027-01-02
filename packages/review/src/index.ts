/**
 * `@caotang/review` — the pending review of a document ([review.md](../../../docs/architecture/review.md), issue #439).
 *
 * A document's stored body is the all-accepted text; a review entry says what is still pending against it, as offsets
 * into that body. This package derives an entry from two texts (an import's two renderings, or the editor's two
 * projections after a review), reads a body with the review applied, and re-anchors an entry whose text has moved.
 * Pure: no DOM, no clock, no third-party dependency, so the store, the editor's host, the exporter and Node all run it.
 */

export {
  EMPTY_REVIEW,
  REVIEW_ANCHOR_MAX,
  REVIEW_AUTHOR_MAX,
  REVIEW_COMMENTS_MAX,
  REVIEW_CONTEXT_MAX,
  REVIEW_SUGGESTIONS_MAX,
  REVIEW_TEXT_MAX,
  hasPendingReview,
  type ReviewChange,
  type ReviewChangeKind,
  type ReviewChangeSource,
  type ReviewComment,
  type ReviewCommentSource,
  type ReviewEntry,
  type ReviewSuggestion,
} from './model.js';
export { CELLS_MAX, TOKENS_MAX, clampAtBoundary, diffRegions, splitsPair, tokenize, wellFormed, type Region, type Token } from './diff.js';
export {
  deriveReview,
  entryMatches,
  orderedSuggestions,
  pendingSpans,
  pendingText,
  readEntry,
  reanchor,
  rejectedText,
  reviewEntryOf,
  writeEntry,
  type PendingSpan,
  type ReviewDerivation,
  type ReviewSourceSpace,
} from './entry.js';
