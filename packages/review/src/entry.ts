/**
 * The review entry and what it means for a body ([review.md](../../../docs/architecture/review.md)): how an entry is
 * derived from two texts, how a body reads with the review applied, and how an entry that no longer matches its body is
 * re-anchored. Pure: no DOM, no clock, no I/O.
 */

import { diffRegions } from './diff.js';
import {
  EMPTY_REVIEW,
  REVIEW_ANCHOR_MAX,
  REVIEW_AUTHOR_MAX,
  REVIEW_COMMENTS_MAX,
  REVIEW_SUGGESTIONS_MAX,
  REVIEW_TEXT_MAX,
  hasPendingReview,
  type ReviewChange,
  type ReviewComment,
  type ReviewCommentSource,
  type ReviewEntry,
  type ReviewSuggestion,
} from './model.js';

const normalise = (text: string): string => text.replace(/\s+/gu, ' ').trim();

const clampText = (text: string, max: number): string => (text.length > max ? text.slice(0, max) : text);

/** Whether a change of this kind and text may be paired with a derived suggestion: the same kind, and one text inside the other. */
function pairs(change: ReviewChange, kind: ReviewChange['kind'], text: string): boolean {
  if (change.kind !== kind) return false;
  const a = normalise(change.text);
  const b = normalise(text);
  return a !== '' && b !== '' && (a.includes(b) || b.includes(a));
}

/**
 * The entry two texts describe: `accepted` (the stored body) and `rejected` (the same text with every change rejected).
 * `changes` are the source's own list, in document order, which gives a suggestion its author and date; a suggestion the
 * list does not name keeps none. `null` when the texts cannot be diffed (too long) or the result would exceed the caps.
 */
export function reviewEntryOf(accepted: string, rejected: string, changes: readonly ReviewChange[] = [], comments: readonly ReviewCommentSource[] = []): ReviewEntry | null {
  if (accepted === rejected) {
    if (comments.length === 0) return null;
    const placed = placeComments(accepted, comments);
    return placed === null ? null : { suggestions: [], comments: placed };
  }
  const regions = diffRegions(rejected, accepted);
  if (regions === null) return null;
  const suggestions: ReviewSuggestion[] = [];
  const unused = [...changes];
  let counter = 0;
  for (const region of regions) {
    if (region.kind === 'equal') continue;
    const text = region.kind === 'insert' ? accepted.slice(region.bFrom, region.bTo) : rejected.slice(region.aFrom, region.aTo);
    if (text === '') continue;
    // Shortened to the cap, the fragment would no longer read back to the text it came from: the derivation answers `null`.
    if (text.length > REVIEW_TEXT_MAX) return null;
    // Both kinds are placed by where they stand in the accepted text: an insertion covers its own range, a deletion
    // marks the place its words would come back to.
    const at = region.bFrom;
    const kind = region.kind === 'insert' ? 'insert' : 'delete';
    const index = unused.findIndex((change) => pairs(change, kind, text));
    const source = index < 0 ? undefined : unused.splice(index, 1)[0];
    counter += 1;
    suggestions.push({
      id: `s${counter}`,
      kind,
      at,
      text,
      ...(source?.author === undefined || source.author === '' ? {} : { author: clampText(source.author, REVIEW_AUTHOR_MAX) }),
      ...(source?.date === undefined || source.date === '' ? {} : { date: source.date }),
    });
    if (suggestions.length > REVIEW_SUGGESTIONS_MAX) return null;
  }
  const placed = placeComments(accepted, comments);
  if (placed === null) return null;
  return { suggestions, comments: placed };
}

/** The comments, each placed at the passage it was anchored to, searched from the previous comment onwards. `null` past the cap. */
function placeComments(body: string, comments: readonly ReviewCommentSource[]): ReviewComment[] | null {
  if (comments.length > REVIEW_COMMENTS_MAX) return null;
  const out: ReviewComment[] = [];
  let cursor = 0;
  for (const [index, comment] of comments.entries()) {
    const anchor = clampText(comment.anchor, REVIEW_ANCHOR_MAX);
    const found = anchor === '' ? -1 : body.indexOf(anchor, cursor);
    const at = found >= 0 ? found : cursor;
    if (found >= 0) cursor = found + anchor.length;
    out.push({
      id: `c${index + 1}`,
      at,
      anchor,
      text: clampText(comment.text, REVIEW_TEXT_MAX),
      ...(comment.author === undefined || comment.author === '' ? {} : { author: clampText(comment.author, REVIEW_AUTHOR_MAX) }),
      ...(comment.date === undefined || comment.date === '' ? {} : { date: comment.date }),
    });
  }
  return out;
}

/** The suggestions in the order they apply: by offset, a deletion before an insertion at the same place. */
export function orderedSuggestions(entry: ReviewEntry): ReviewSuggestion[] {
  return [...entry.suggestions].sort((a, b) => a.at - b.at || (a.kind === b.kind ? 0 : a.kind === 'delete' ? -1 : 1));
}

/**
 * The body as a reader who rejected every pending change sees it: inserted words taken out, deleted words put back.
 * `null` when an insertion no longer stands where the entry says it does — the entry is stale and must be re-anchored.
 */
export function rejectedText(body: string, entry: ReviewEntry): string | null {
  const ordered = orderedSuggestions(entry);
  let out = '';
  let at = 0;
  for (const suggestion of ordered) {
    if (suggestion.at < at || suggestion.at > body.length) return null;
    out += body.slice(at, suggestion.at);
    at = suggestion.at;
    if (suggestion.kind === 'delete') {
      out += suggestion.text;
      continue;
    }
    if (body.slice(at, at + suggestion.text.length) !== suggestion.text) return null;
    at += suggestion.text.length;
  }
  return out + body.slice(at);
}

/** The body as a reader who has not settled anything sees it: every pending word in place, deletions marked. */
export function pendingText(body: string, entry: ReviewEntry): string {
  return walkPending(body, entry).text;
}

/**
 * The pending text and its spans in one walk: the body with every deleted fragment put back where its suggestion says,
 * each insertion covering the body text it already stands in. A suggestion whose offset is behind the cursor or past the
 * body is placed at the cursor, so a hand-edited entry can never make the walk read out of bounds.
 */
function walkPending(body: string, entry: ReviewEntry): { readonly text: string; readonly spans: PendingSpan[] } {
  const spans: PendingSpan[] = [];
  let text = '';
  let at = 0;
  for (const suggestion of orderedSuggestions(entry)) {
    const start = Math.min(Math.max(suggestion.at, at), body.length);
    text += body.slice(at, start);
    at = start;
    const meta = { id: suggestion.id, ...(suggestion.author === undefined ? {} : { author: suggestion.author }), ...(suggestion.date === undefined ? {} : { date: suggestion.date }) };
    if (suggestion.kind === 'delete') {
      spans.push({ ...meta, kind: 'delete', from: text.length, to: text.length + suggestion.text.length, text: suggestion.text });
      text += suggestion.text;
      continue;
    }
    const end = Math.min(body.length, start + suggestion.text.length);
    const piece = body.slice(start, end);
    spans.push({ ...meta, kind: 'insert', from: text.length, to: text.length + piece.length, text: piece });
    text += piece;
    at = end;
  }
  return { text: text + body.slice(at), spans };
}

/** One pending change in the pending text: where it stands and what it is. The exporter writes these as tracked changes. */
export interface PendingSpan {
  readonly id: string;
  readonly kind: ReviewChange['kind'];
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly author?: string;
  readonly date?: string;
}

/** The pending changes as spans of the pending text, in document order. */
export function pendingSpans(body: string, entry: ReviewEntry): PendingSpan[] {
  return walkPending(body, entry).spans;
}

/** Whether every suggestion and comment of the entry still stands where the entry says it does. */
export function entryMatches(body: string, entry: ReviewEntry): boolean {
  return rejectedText(body, entry) !== null;
}

/**
 * The entry as it stands against `body`: an insertion whose text moved is looked for again (near where it was, then from
 * the cursor), and one whose text is gone is dropped. A deletion has no text in the body to look for, so it keeps its
 * offset; the app re-derives the entry from the editor's two projections after any resolution or edit, so this is the
 * safety net for a file that changed underneath a review, not the path a review normally takes. Returns the entry and how
 * many suggestions were dropped; an entry with nothing left and no comments is `null`.
 */
export function reanchor(body: string, entry: ReviewEntry): { readonly entry: ReviewEntry | null; readonly dropped: number } {
  const ordered = orderedSuggestions(entry);
  const kept: ReviewSuggestion[] = [];
  let dropped = 0;
  let at = 0;
  for (const suggestion of ordered) {
    const placed = place(body, suggestion, at);
    // A suggestion that would land before the one already placed would make the entry read out of order: it is dropped
    // with the count, never kept where it cannot stand.
    if (placed === null || placed < at) {
      dropped += 1;
      continue;
    }
    kept.push({ ...suggestion, at: placed });
    at = suggestion.kind === 'insert' ? placed + suggestion.text.length : placed;
  }
  const comments = entry.comments.map((comment) => {
    const found = comment.anchor === '' ? -1 : body.indexOf(comment.anchor, Math.max(0, comment.at - 200));
    return found >= 0 ? { ...comment, at: found } : comment;
  });
  const next: ReviewEntry = { suggestions: kept, comments };
  return { entry: hasPendingReview(next) ? next : null, dropped };
}

/** Where a suggestion stands in `body`, searched near `at` and then from `from`; `null` when its text is gone. */
function place(body: string, suggestion: ReviewSuggestion, from: number): number | null {
  if (suggestion.kind === 'delete') return suggestion.at >= from && suggestion.at <= body.length ? suggestion.at : null;
  if (body.slice(suggestion.at, suggestion.at + suggestion.text.length) === suggestion.text) return suggestion.at;
  const near = body.indexOf(suggestion.text, Math.max(0, suggestion.at - 400));
  if (near >= 0) return near;
  const anywhere = body.indexOf(suggestion.text, Math.max(0, from));
  return anywhere >= 0 ? anywhere : null;
}

/**
 * An entry read back from a manifest or a command: every field checked, an entry that cannot be read is `null` rather
 * than a half-trusted review. Unknown keys are dropped, as the manifest's other additive keys are.
 */
export function readEntry(value: unknown): ReviewEntry | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const rawSuggestions = record['suggestions'];
  const rawComments = record['comments'];
  const suggestions: ReviewSuggestion[] = [];
  const comments: ReviewComment[] = [];
  if (Array.isArray(rawSuggestions)) {
    for (const raw of rawSuggestions) {
      if (typeof raw !== 'object' || raw === null) continue;
      const item = raw as Record<string, unknown>;
      const kind = item['kind'];
      const at = item['at'];
      const text = item['text'];
      const id = item['id'];
      if ((kind !== 'insert' && kind !== 'delete') || typeof at !== 'number' || !Number.isInteger(at) || at < 0 || typeof text !== 'string' || typeof id !== 'string' || id === '') continue;
      suggestions.push({
        id,
        kind,
        at,
        text: clampText(text, REVIEW_TEXT_MAX),
        ...(typeof item['author'] === 'string' && item['author'] !== '' ? { author: clampText(item['author'], REVIEW_AUTHOR_MAX) } : {}),
        ...(typeof item['date'] === 'string' && item['date'] !== '' ? { date: item['date'] } : {}),
      });
      if (suggestions.length > REVIEW_SUGGESTIONS_MAX) return null;
    }
  }
  if (Array.isArray(rawComments)) {
    for (const raw of rawComments) {
      if (typeof raw !== 'object' || raw === null) continue;
      const item = raw as Record<string, unknown>;
      const at = item['at'];
      const text = item['text'];
      const id = item['id'];
      const anchor = item['anchor'];
      if (typeof at !== 'number' || !Number.isInteger(at) || at < 0 || typeof text !== 'string' || typeof id !== 'string' || id === '' || typeof anchor !== 'string') continue;
      comments.push({
        id,
        at,
        anchor: clampText(anchor, REVIEW_ANCHOR_MAX),
        text: clampText(text, REVIEW_TEXT_MAX),
        ...(typeof item['author'] === 'string' && item['author'] !== '' ? { author: clampText(item['author'], REVIEW_AUTHOR_MAX) } : {}),
        ...(typeof item['date'] === 'string' && item['date'] !== '' ? { date: item['date'] } : {}),
      });
      if (comments.length > REVIEW_COMMENTS_MAX) return null;
    }
  }
  if (suggestions.length === 0 && comments.length === 0) return null;
  return { suggestions, comments };
}

/** The entry as the manifest writes it: the fields it holds, in a fixed order, nothing it does not. */
export function writeEntry(entry: ReviewEntry): { suggestions: unknown[]; comments: unknown[] } {
  return {
    suggestions: entry.suggestions.map((suggestion) => ({
      id: suggestion.id,
      kind: suggestion.kind,
      at: suggestion.at,
      text: suggestion.text,
      ...(suggestion.author === undefined ? {} : { author: suggestion.author }),
      ...(suggestion.date === undefined ? {} : { date: suggestion.date }),
    })),
    comments: entry.comments.map((comment) => ({
      id: comment.id,
      at: comment.at,
      anchor: comment.anchor,
      text: comment.text,
      ...(comment.author === undefined ? {} : { author: comment.author }),
      ...(comment.date === undefined ? {} : { date: comment.date }),
    })),
  };
}

export { EMPTY_REVIEW, hasPendingReview };
