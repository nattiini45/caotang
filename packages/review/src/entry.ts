/**
 * The review entry and what it means for a body ([review.md](../../../docs/architecture/review.md)): how an entry is
 * derived from two texts, how a body reads with the review applied, and how an entry that no longer matches its body is
 * re-anchored. Pure: no DOM, no clock, no I/O.
 */

import { clampAtBoundary, diffRegions, splitsPair, wellFormed, type Region } from './diff.js';
import {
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

/** How far from where a suggestion stood a re-anchoring looks for its words before it looks from the cursor on. */
const NEAR = 400;

/**
 * How many times the plan may be read again beyond twice for every mark of the entry while a review is re-anchored: a
 * reading is tried against each refusal it names, and the search must not read a review of many marks again for every
 * way its refusals can be combined.
 */
const REANCHOR_READS_EXTRA = 64;

const normalise = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/** Whether a change of this kind and text may be paired with a derived suggestion: the same kind, and one text inside the other. */
function pairs(change: ReviewChange, kind: ReviewChangeKind, text: string): boolean {
  if (change.kind !== kind) return false;
  const a = normalise(change.text);
  const b = normalise(text);
  // A change that is nothing but whitespace normalises to nothing: its words are compared as they stand, so the space
  // a reviewer typed keeps the reviewer who typed it.
  if (a === '' || b === '') return change.text !== '' && text !== '' && (change.text.includes(text) || text.includes(change.text));
  return a.includes(b) || b.includes(a);
}

/** The body text around a suggestion's place: what stands before `at` and after `end`, cut at character boundaries. */
function contextOf(body: string, at: number, end: number): { readonly before: string; readonly after: string } {
  const from = Math.max(0, at - REVIEW_CONTEXT_MAX);
  const to = Math.min(body.length, end + REVIEW_CONTEXT_MAX);
  return {
    before: body.slice(splitsPair(body, from) ? from + 1 : from, at),
    after: body.slice(end, splitsPair(body, to) ? to - 1 : to),
  };
}

/**
 * Where the sources' offsets stand, as a caller can say it. Offsets of two different texts cannot be compared, so a caller
 * that re-derives an entry from sources whose offsets stand in an earlier body says which body that was, and every offset is
 * mapped into the accepted text before it is used.
 */
export interface ReviewSourceSpace {
  /** The accepted body the sources' offsets stand in. Omitted when they stand in the accepted text itself, as an import's do. */
  readonly body?: string;
  /** The sources' offsets stand in a body this caller cannot name: none of them may be compared with an offset of the accepted text. */
  readonly unknown?: boolean;
}

/** A source change with where it stood, as this derivation can compare it: an offset of the accepted text, or none that can be told. */
interface SourceSlot {
  readonly change: ReviewChangeSource;
  readonly at: number | undefined;
  /** Whether the text the source stood in was provably taken out: its place in the body the sources were read from is gone. */
  readonly gone: boolean;
}

/** Where a source's words stand in the accepted text, and whether none of them stands there any more. */
interface SourceSpan {
  readonly at: number | undefined;
  readonly gone: boolean;
}

/** What a caller that names the body the sources' offsets stand in gets: the place of an offset, and of an insertion's words. */
interface SourcePlacer {
  readonly place: (at: number | undefined) => number | undefined;
  readonly span: (at: number | undefined, length: number) => SourceSpan;
}

/**
 * Where an offset of the text `regions` was taken from stands in the text they turn it into; `null` when the text around
 * it changed, so that no offset of the new text can be told for it. A region covers the half-open interval
 * `[aFrom, aTo)` of the source text: the end of a run belongs to what follows it, so the first character that still
 * stands after a deletion keeps its place, and an insertion — which covers no character of the source text — claims no
 * offset at all. The end of the source text is the end of the text it turns into.
 */
function mapOffset(regions: readonly Region[], at: number): number | null {
  for (const region of regions) {
    if (region.aFrom === region.aTo) continue;
    if (at < region.aFrom) return null;
    if (at < region.aTo) return region.kind === 'equal' ? region.bFrom + (at - region.aFrom) : null;
  }
  const last = regions[regions.length - 1];
  return last !== undefined && at === last.aTo ? last.bTo : null;
}

/** The index of the deletion that covers `at` of the text `regions` was taken from; -1 when no deletion does. */
function deletionAt(regions: readonly Region[], at: number): number {
  return regions.findIndex((region) => region.kind === 'delete' && region.aFrom < region.aTo && at >= region.aFrom && at < region.aTo);
}

/**
 * The insertion a deletion is the other half of, when the two stand together as a replacement: the words the deletion took
 * out came back as other words. The halves of a replacement touch in both texts — the insertion covers the place the
 * deletion left, and stands where the deletion ended or began — whichever of the two the diff put first. `null` when the
 * deletion stands alone, which is a deletion and nothing else.
 */
function replacementOf(regions: readonly Region[], index: number): Region | null {
  const region = regions[index];
  if (region === undefined || region.kind !== 'delete' || region.aFrom === region.aTo) return null;
  const next = regions[index + 1];
  if (next !== undefined && next.kind === 'insert' && next.aFrom === region.aTo && next.bFrom === region.bTo) return next;
  const before = regions[index - 1];
  if (before !== undefined && before.kind === 'insert' && before.aTo === region.aFrom && before.bTo === region.bFrom) return before;
  return null;
}

/** How many characters `a` and `b` share at their start. */
function commonPrefix(a: string, b: string): number {
  let length = 0;
  while (length < a.length && length < b.length && a[length] === b[length]) length += 1;
  return length;
}

/** How many characters `a` and `b` share at their end. */
function commonSuffix(a: string, b: string): number {
  let length = 0;
  while (length < a.length && length < b.length && a[a.length - 1 - length] === b[b.length - 1 - length]) length += 1;
  return length;
}

/**
 * Where the words of a source that survived a replacement stand in the accepted text: a prefix that began where the
 * deleted words began stands where the inserted ones begin, and a suffix that ended where the deleted words ended stands
 * at the end of the inserted ones. `null` where the span neither begins nor ends with the deleted words, or where no word
 * of it survived — the place cannot be told.
 */
function survivingPlace(body: string, accepted: string, at: number, end: number, region: Region, insert: Region): number | null {
  const source = body.slice(at, end);
  const inserted = accepted.slice(insert.bFrom, insert.bTo);
  if (at === region.aFrom && commonPrefix(source, inserted) > 0) return insert.bFrom;
  if (end === region.aTo) {
    const suffix = commonSuffix(source, inserted);
    if (suffix > 0) {
      // Where the surviving suffix stands, moved off the middle of a surrogate pair if the words end in one.
      let place = insert.bTo - suffix;
      while (place > insert.bFrom && splitsPair(accepted, place)) place -= 1;
      return place;
    }
  }
  return null;
}

/**
 * The functions that bring a source into the accepted text: itself when the sources were read from that text, the mapped
 * place when the caller named the body they stood in, and nothing when no offset may be compared. An insertion stands over
 * its own words in that body, so `span` reads the whole of it: the first of its characters that still stands places it, and
 * only an insertion none of whose characters stands any more is gone. An offset that cannot be told because the text around
 * it changed is not gone — this derivation knows nothing about it.
 */
function placer(space: ReviewSourceSpace | undefined, accepted: string): SourcePlacer {
  const nowhere: SourcePlacer = { place: () => undefined, span: () => ({ at: undefined, gone: false }) };
  if (space === undefined || space.body === accepted) return { place: (at) => at, span: (at) => ({ at, gone: false }) };
  if (space.unknown === true || typeof space.body !== 'string') return nowhere;
  const body = space.body;
  const regions = diffRegions(body, accepted);
  if (regions === null) return nowhere;
  return {
    place: (at) => (at === undefined ? undefined : mapOffset(regions, at) ?? undefined),
    span: (at, length) => {
      // An offset that does not stand in that body says nothing about the words: it is unknown, not gone.
      if (at === undefined || at < 0 || at >= body.length) return { at: undefined, gone: false };
      const end = Math.min(body.length, at + Math.max(1, length));
      // Where every character of the span went: the first that still stands places it; one that stands in a deletion
      // which is half of a replacement says the words were rewritten rather than taken out; one that stands nowhere the
      // diff can name says nothing at all.
      let first: number | undefined;
      let unknown = false;
      let replaced = false;
      let candidate: number | null = null;
      let whole: number | null = null;
      let several = false;
      for (let offset = at; offset < end; offset += 1) {
        const mapped = mapOffset(regions, offset);
        if (mapped !== null) {
          if (first === undefined) first = mapped;
          continue;
        }
        const index = deletionAt(regions, offset);
        if (index < 0) {
          unknown = true;
          continue;
        }
        if (replacementOf(regions, index) !== null) {
          replaced = true;
          if (candidate === null && first === undefined) candidate = index;
        }
        if (whole === null) whole = index;
        else if (whole !== index) several = true;
      }
      // A replacement the span ran into before any character of it still stands: what survived of the source's own words
      // there names the place, and a character that still stands further on — the space a mark carries behind its word —
      // would put the source behind the words its own change was edited to.
      if (candidate !== null && !several && whole === candidate) {
        const region = regions[candidate];
        const insert = replacementOf(regions, candidate);
        if (region !== undefined && insert !== null) {
          const place = survivingPlace(body, accepted, at, end, region, insert);
          if (place !== null) return { at: place, gone: false };
        }
      }
      if (first !== undefined) return { at: first, gone: false };
      // A deletion that stands alone took the words out of the text: that change was undone.
      if (unknown || !replaced) return { at: undefined, gone: !unknown };
      // The words were replaced by other words and none of them survived, or they stand inside the deleted text and can be
      // placed either way: the change was edited and not undone, so its place is unknown rather than gone.
      return { at: undefined, gone: false };
    },
  };
}

/**
 * The source change a derived suggestion belongs to, taken out of `unused`. One source that names the text is that
 * source; several can only be told apart by where each stood **in the accepted text**, and a tie — or a source whose place
 * in it cannot be told — is ambiguous, so the suggestion is left without an author rather than credited to the wrong reviewer.
 * A source whose own words were all taken out of the body the sources stood in is not a candidate for an insertion: that
 * change was undone, and an insertion that stands in the text is another reviewer's. One that keeps part of its words is a
 * candidate at the place its first surviving character stands, and so is one whose words were replaced by other words —
 * that change was edited rather than undone, and it is placed where the words of it that survived stand.
 */
function takeSource(unused: SourceSlot[], kind: ReviewChangeKind, text: string, at: number): SourceSlot | undefined {
  const candidates = unused.filter((slot) => pairs(slot.change, kind, text) && !(slot.gone && kind === 'insert'));
  if (candidates.length === 0) return undefined;
  let chosen: SourceSlot | undefined;
  if (candidates.length === 1) {
    chosen = candidates[0];
  } else if (candidates.every((slot) => typeof slot.at === 'number')) {
    const ranked = candidates.map((slot) => ({ slot, distance: Math.abs((slot.at as number) - at) })).sort((a, b) => a.distance - b.distance);
    const first = ranked[0];
    const second = ranked[1];
    if (first !== undefined && second !== undefined && first.distance !== second.distance) chosen = first.slot;
  }
  if (chosen === undefined) return undefined;
  unused.splice(unused.indexOf(chosen), 1);
  return chosen;
}

/** The id a derived suggestion carries: the one its source gave it when that is free, else the next free `s`n. */
function mintId(preferred: string | undefined, counter: number, used: Set<string>): string {
  if (preferred !== undefined && preferred !== '' && !used.has(preferred)) {
    used.add(preferred);
    return preferred;
  }
  let id = `s${counter}`;
  while (used.has(id)) {
    counter += 1;
    id = `s${counter}`;
  }
  used.add(id);
  return id;
}

/** What a derivation answers beside its entry: the comments it could not place, and why it derived nothing at all. */
export interface ReviewDerivation {
  /** The entry, or `null` when nothing is pending — the two texts are alike and no comment is left to place. */
  readonly entry: ReviewEntry | null;
  /** How many comments the sources named whose anchored passage could not be found in the accepted body. They are not in the entry. */
  readonly droppedComments: number;
  /** Why no entry was derived, when `entry` is `null` for a reason other than nothing pending. */
  readonly refused: 'too-long' | 'caps' | null;
}

/**
 * The entry two texts describe: `accepted` (the stored body) and `rejected` (the same text with every change rejected).
 * `changes` are the source's own list, in document order, which gives a suggestion its author and date — and, when the
 * source says so, its id and where it stood; a suggestion the list does not name, or names ambiguously, keeps none.
 * `comments` are the reviewer's comments, each with the passage it was anchored to and, when the source knows, where
 * that passage starts. A comment is placed where the source says, and otherwise only where its passage stands exactly once
 * in `accepted`; one whose passage cannot be placed is dropped and counted, never placed at a guess. `space` says where
 * the sources' offsets stand when that is not `accepted` itself, so that no offset of one text is compared with an offset of
 * another. `entry` is `null` when nothing is pending, and when the pair cannot be diffed or a cap would be exceeded —
 * `refused` tells the two apart.
 */
export function deriveReview(
  accepted: string,
  rejected: string,
  changes: readonly ReviewChangeSource[] = [],
  comments: readonly ReviewCommentSource[] = [],
  space?: ReviewSourceSpace,
): ReviewDerivation {
  if (comments.length > REVIEW_COMMENTS_MAX) return { entry: null, droppedComments: 0, refused: 'caps' };
  // Every offset a source carries is brought into the accepted text before it is compared with one of it.
  const brought = placer(space, accepted);
  const sources = comments.map((comment) => ({ ...comment, at: brought.place(comment.at) }));
  if (accepted === rejected) {
    const placed = placeComments(accepted, sources);
    const entry: ReviewEntry = { suggestions: [], comments: placed.placed };
    return { entry: hasPendingReview(entry) ? entry : null, droppedComments: placed.dropped, refused: null };
  }
  const regions = diffRegions(rejected, accepted);
  if (regions === null) return { entry: null, droppedComments: 0, refused: 'too-long' };
  const suggestions: ReviewSuggestion[] = [];
  // An insertion source is read over its whole span, so that a change whose first word was deleted still names the place
  // its remaining words stand at; a deletion source has no words in that body and keeps the place of its offset.
  const unused: SourceSlot[] = changes.map((change) => {
    const placed = change.kind === 'insert' ? brought.span(change.at, change.text.length) : { at: brought.place(change.at), gone: false };
    return { change, at: placed.at, gone: placed.gone };
  });
  const usedIds = new Set<string>();
  let counter = 0;
  for (const region of regions) {
    if (region.kind === 'equal') continue;
    const text = region.kind === 'insert' ? accepted.slice(region.bFrom, region.bTo) : rejected.slice(region.aFrom, region.aTo);
    if (text === '') continue;
    // Shortened to the cap, the fragment would no longer read back to the text it came from: the derivation refuses.
    if (text.length > REVIEW_TEXT_MAX) return { entry: null, droppedComments: 0, refused: 'caps' };
    // Both kinds are placed by where they stand in the accepted text: an insertion covers its own range, a deletion
    // marks the place its words would come back to.
    const at = region.bFrom;
    const kind: ReviewChangeKind = region.kind === 'insert' ? 'insert' : 'delete';
    const source = takeSource(unused, kind, text, at);
    counter += 1;
    const end = kind === 'insert' ? at + text.length : at;
    suggestions.push({
      id: mintId(source?.change.id, counter, usedIds),
      kind,
      at,
      text,
      ...contextOf(accepted, at, end),
      ...(source?.change.author === undefined || source.change.author === '' ? {} : { author: clampAtBoundary(source.change.author, REVIEW_AUTHOR_MAX) }),
      ...(source?.change.date === undefined || source.change.date === '' ? {} : { date: source.change.date }),
    });
    if (suggestions.length > REVIEW_SUGGESTIONS_MAX) return { entry: null, droppedComments: 0, refused: 'caps' };
  }
  const placed = placeComments(accepted, sources);
  const entry: ReviewEntry = { suggestions, comments: placed.placed };
  return { entry: hasPendingReview(entry) ? entry : null, droppedComments: placed.dropped, refused: null };
}

/** The entry two texts describe, or `null` when nothing is pending or the pair cannot be derived. */
export function reviewEntryOf(
  accepted: string,
  rejected: string,
  changes: readonly ReviewChangeSource[] = [],
  comments: readonly ReviewCommentSource[] = [],
  space?: ReviewSourceSpace,
): ReviewEntry | null {
  return deriveReview(accepted, rejected, changes, comments, space).entry;
}

/**
 * Where a comment's anchored passage starts in `body`; `null` when the passage is gone or cannot be placed. The passage
 * stands where the source says when it stands there; otherwise it must stand exactly once in the body, because a passage
 * that reads the same in several places cannot be told apart and a comment must never be put on a guess.
 */
function placeComment(body: string, anchor: string, mapped: number | undefined): number | null {
  const fits = (at: number): boolean => at >= 0 && at <= body.length && !splitsPair(body, at);
  const mappedAt = typeof mapped === 'number' && Number.isInteger(mapped) ? mapped : null;
  // A comment that anchored no passage can only stand where the source says it stood.
  if (anchor === '') return mappedAt !== null && fits(mappedAt) ? mappedAt : null;
  // The body the source read: the passage stands exactly where it was told to.
  if (mappedAt !== null && fits(mappedAt) && body.slice(mappedAt, mappedAt + anchor.length) === anchor) return mappedAt;
  // A body that has moved: the passage is placed only where the body holds it exactly once.
  const only = uniqueFrom(body, anchor, 0);
  return only !== null && fits(only) ? only : null;
}

/** The comments, each placed at the passage it was anchored to; the ones that cannot be placed are counted, not guessed. */
function placeComments(body: string, comments: readonly ReviewCommentSource[]): { readonly placed: ReviewComment[]; readonly dropped: number } {
  const placed: ReviewComment[] = [];
  let dropped = 0;
  for (const [index, comment] of comments.entries()) {
    const anchor = clampAtBoundary(comment.anchor, REVIEW_ANCHOR_MAX);
    const at = placeComment(body, anchor, comment.at);
    if (at === null) {
      dropped += 1;
      continue;
    }
    placed.push({
      id: `c${index + 1}`,
      at,
      anchor,
      text: clampAtBoundary(comment.text, REVIEW_TEXT_MAX),
      ...(comment.author === undefined || comment.author === '' ? {} : { author: clampAtBoundary(comment.author, REVIEW_AUTHOR_MAX) }),
      ...(comment.date === undefined || comment.date === '' ? {} : { date: comment.date }),
    });
  }
  return { placed, dropped };
}

/** The suggestions in the order they apply: by offset, a deletion before an insertion at the same place. */
export function orderedSuggestions(entry: ReviewEntry): ReviewSuggestion[] {
  return [...entry.suggestions].sort((a, b) => a.at - b.at || (a.kind === b.kind ? 0 : a.kind === 'delete' ? -1 : 1));
}

/**
 * The body as a reader who rejected every pending change sees it: inserted words taken out, deleted words put back.
 * `null` when an insertion no longer stands where the entry says it does, or a suggestion's place falls between the two
 * halves of a surrogate pair — the entry is stale and must be re-anchored.
 */
export function rejectedText(body: string, entry: ReviewEntry): string | null {
  const ordered = orderedSuggestions(entry);
  let out = '';
  let at = 0;
  for (const suggestion of ordered) {
    if (suggestion.at < at || suggestion.at > body.length || splitsPair(body, suggestion.at)) return null;
    out += body.slice(at, suggestion.at);
    at = suggestion.at;
    if (suggestion.kind === 'delete') {
      out += suggestion.text;
      continue;
    }
    if (body.slice(at, at + suggestion.text.length) !== suggestion.text) return null;
    at += suggestion.text.length;
    if (splitsPair(body, at)) return null;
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

/**
 * Whether every suggestion and comment of the entry still stands where the entry says it does: an insertion over its own
 * words, a deletion between the text it was derived with, a comment over the passage it was anchored to.
 */
export function entryMatches(body: string, entry: ReviewEntry): boolean {
  if (rejectedText(body, entry) === null) return false;
  for (const suggestion of entry.suggestions) {
    const end = suggestion.kind === 'insert' ? suggestion.at + suggestion.text.length : suggestion.at;
    if (suggestion.before !== undefined && body.slice(Math.max(0, suggestion.at - suggestion.before.length), suggestion.at) !== suggestion.before) return false;
    if (suggestion.after !== undefined && body.slice(end, end + suggestion.after.length) !== suggestion.after) return false;
  }
  for (const comment of entry.comments) {
    if (comment.at < 0 || comment.at > body.length || splitsPair(body, comment.at)) return false;
    if (comment.anchor !== '' && body.slice(comment.at, comment.at + comment.anchor.length) !== comment.anchor) return false;
  }
  return true;
}

/**
 * The entry as it stands against `body`: an insertion whose text moved is looked for again — where the words the entry kept
 * around it stand, else near where it was and then from the cursor — and one whose text is gone is dropped. A deletion
 * has no words in the body to look for, so it is placed by the text that stood around it: the whole context when the
 * entry kept both sides and it stands, one side alone when that side stands exactly once in the body, and dropped when
 * neither does — an ambiguous placement is refused rather than guessed. Comments are looked for again near their offset,
 * and dropped when their passage is gone. A mark that cannot stand where the plan counted on it — the place its own words
 * name lies behind the cursor, or two of the places it may stand on are equally near — is dropped and named, and the plan is
 * read again without it, so a mark that is dropped never costs the marks before it a place; a mark that is dropped although
 * it passes something on is named as well. The plan is read again along the chain the refusals of each reading name first and
 * breadth-first over the states that name one refusal more, and the reading that drops fewest marks wins — among readings
 * that drop as many, the one that named fewest refusals, so a recovery in one part of the body never masks a suggestion in
 * another one that never needed to move. A state is read at most once; a state the chain read is expanded from what it
 * offered, which costs no read, once the search over the states the first reading's refusals name is done — so a refusal
 * an evaluated state exposes is not skipped, and a reading that search found is never pushed out of the reads the plan
 * may be given by the states the chain exposes. The plan is read again at most twice for every mark of the entry and a
 * few times more, and what a deletion is looked for in is read once for every context the entry kept around its
 * deletions — not for every mark and every reading — so a review of many deletions that kept the same words around them
 * does not fill the heap. Returns the entry, how many suggestions were dropped and how many comments; an entry with
 * nothing left is `null`.
 */
export function reanchor(body: string, entry: ReviewEntry): { readonly entry: ReviewEntry | null; readonly dropped: number; readonly droppedComments: number } {
  const ordered = orderedSuggestions(entry);
  const byText = new Map<string, ReviewSuggestion[]>();
  for (const suggestion of ordered) {
    if (suggestion.kind !== 'insert' || suggestion.text === '') continue;
    const marks = byText.get(suggestion.text);
    if (marks === undefined) byText.set(suggestion.text, [suggestion]);
    else marks.push(suggestion);
  }
  // What every text the insertions share is read from, once: the places that text stands in, which marks' words stand around
  // each of them, and the places each mark's own words name. None of it depends on which marks the plan counts on, so a
  // plan that is read again reads the bounds alone.
  const indexes = new Map<string, GroupIndex>();
  const deletions = new Map<string, Map<string, DeletionIndex>>();
  /** One reading of the plan for the marks it may not count on: what it keeps, what it drops, and what it could not place. */
  const read = (refused: ReadonlySet<ReviewSuggestion>): Reading => {
    // The plan: what every text is read from, and how far back the marks after each mark can still be placed.
    const plans = new Map<ReviewSuggestion, { readonly group: Group; readonly rank: number }>();
    for (const [text, marks] of byText) {
      let index = indexes.get(text);
      if (index === undefined) {
        index = indexGroup(body, text, marks);
        indexes.set(text, index);
      }
      const group = boundsOf(index, marks, refused);
      marks.forEach((mark, rank) => plans.set(mark, { group, rank }));
    }
    const kept: ReviewSuggestion[] = [];
    const refusals: ReviewSuggestion[] = [];
    const others: ReviewSuggestion[] = [];
    let dropped = 0;
    let at = 0;
    for (const suggestion of ordered) {
      const placement = place(body, suggestion, at, plans.get(suggestion), deletions);
      // A mark the plan counted on cannot stand where it was counted on: it is dropped here and named, so that the plan can
      // be read again without it rather than leaving the marks before it the room it will not use. A mark that is dropped
      // although it passes something on is named as well, for a reading that tries it: one refusal is tried at a time, and a
      // refusal can hang on the cursor, so the marks after it are placed again before anything else is tried.
      if (!refused.has(suggestion)) {
        if (placement.refused) refusals.push(suggestion);
        else if (placement.loose) others.push(suggestion);
      }
      const placed = placement.at;
      // A suggestion that would land before the one already placed would make the entry read out of order: it is dropped
      // with the count, never kept where it cannot stand.
      if (placed === null || placed < at) {
        dropped += 1;
        continue;
      }
      const end = suggestion.kind === 'insert' ? placed + suggestion.text.length : placed;
      kept.push({ ...suggestion, at: placed, ...contextOf(body, placed, end) });
      at = end;
    }
    return { kept, dropped, refusals, others };
  };
  // A state is the marks the plan may not count on, and is read at most once however the search comes back to it.
  const numberOf = new Map<ReviewSuggestion, number>();
  ordered.forEach((suggestion, index) => numberOf.set(suggestion, index));
  const keyOf = (refused: ReadonlySet<ReviewSuggestion>): string => {
    const keys: number[] = [];
    for (const mark of refused) keys.push(numberOf.get(mark) as number);
    return keys.sort((a, b) => a - b).join(',');
  };
  const tried = new Set<string>();
  // What every state that was read offers to name next, kept by its key: a state the chain read is expanded by the search
  // without being read again.
  const outgoing = new Map<string, readonly ReviewSuggestion[]>();
  const readsMax = ordered.length * 2 + REANCHOR_READS_EXTRA;
  let reads = 0;
  let best: Reading | undefined;
  let bestSize = 0;
  const offer = (state: ReadonlySet<ReviewSuggestion>): Reading => {
    const key = keyOf(state);
    tried.add(key);
    const reading = read(state);
    reads += 1;
    outgoing.set(key, [...reading.refusals, ...reading.others]);
    // The reading that drops fewest marks wins, and among readings that drop as many the one that named fewest refusals:
    // a refusal that recovers nothing must not move a mark that stood where it was.
    if (best === undefined || reading.dropped < best.dropped || (reading.dropped === best.dropped && state.size < bestSize)) {
      best = reading;
      bestSize = state.size;
    }
    return reading;
  };
  // The plan is read again along the chain the refusals of each reading name first, so that no review is read worse than it
  // was before; the reading that drops fewest marks wins.
  let chain = new Set<ReviewSuggestion>();
  const chainStates: Set<ReviewSuggestion>[] = [chain];
  const root = offer(chain);
  let along = root;
  while (along.refusals.length > 0 && reads < readsMax) {
    const next = new Set(chain);
    next.add(along.refusals[0] as ReviewSuggestion);
    chain = next;
    chainStates.push(chain);
    along = offer(chain);
  }
  // And breadth-first over the states that name another refusal: a state is read before the states that name one refusal
  // more, so a recovery in one part of the body never masks a suggestion in another one that never needed to move. A state
  // the chain already read is not read again here; every state is read at most once, and the states kept waiting are
  // bounded by the reads the plan may still be given.
  const queue: Set<ReviewSuggestion>[] = [];
  for (const refusal of [...root.refusals, ...root.others]) queue.push(new Set([refusal]));
  const expanded = new Set<string>();
  while (queue.length > 0 && reads < readsMax) {
    const state = queue.shift() as Set<ReviewSuggestion>;
    const key = keyOf(state);
    if (tried.has(key)) continue;
    expanded.add(key);
    const reading = offer(state);
    for (const refusal of [...reading.refusals, ...reading.others]) {
      if (queue.length >= readsMax) break;
      const next = new Set(state);
      next.add(refusal);
      if (!tried.has(keyOf(next))) queue.push(next);
    }
  }
  // What the states the chain read offered is kept by their key, so they are expanded without being read again: the states
  // that name one refusal more than a state the chain read are read for the reads the plan may still be given. They are
  // expanded only once the search above is done, so that a reading that search found is never pushed out of the reads the
  // plan may be given by the states the chain exposes.
  const later: Set<ReviewSuggestion>[] = chainStates.filter((state) => !expanded.has(keyOf(state)));
  while (later.length > 0 && reads < readsMax) {
    const state = later.shift() as Set<ReviewSuggestion>;
    const key = keyOf(state);
    if (expanded.has(key)) continue;
    expanded.add(key);
    let marks = outgoing.get(key);
    if (marks === undefined) {
      const reading = offer(state);
      marks = [...reading.refusals, ...reading.others];
    }
    for (const refusal of marks) {
      if (later.length >= readsMax) break;
      const next = new Set(state);
      next.add(refusal);
      const nextKey = keyOf(next);
      if (!expanded.has(nextKey) && !tried.has(nextKey)) later.push(next);
    }
  }
  const reading = best ?? root;
  const comments: ReviewComment[] = [];
  let droppedComments = 0;
  for (const comment of entry.comments) {
    const placed = placeCommentAgain(body, comment);
    if (placed === null) {
      droppedComments += 1;
      continue;
    }
    comments.push(placed === comment.at ? comment : { ...comment, at: placed });
  }
  const next: ReviewEntry = { suggestions: reading.kept, comments };
  return { entry: hasPendingReview(next) ? next : null, dropped: reading.dropped, droppedComments };
}

/**
 * Where a comment stands in `body`: where it stands now when its passage is still there, else where the body holds that
 * passage exactly once; `null` when the passage is gone, or reads the same in several places and cannot be told apart.
 */
function placeCommentAgain(body: string, comment: ReviewComment): number | null {
  const fits = (at: number): boolean => at >= 0 && at <= body.length && !splitsPair(body, at);
  if (comment.anchor === '') return fits(comment.at) ? comment.at : null;
  if (fits(comment.at) && body.slice(comment.at, comment.at + comment.anchor.length) === comment.anchor) return comment.at;
  const only = uniqueFrom(body, comment.anchor, 0);
  return only !== null && fits(only) ? only : null;
}

/** The place in `list` where its first value at or above `low` stands; `list.length` when it has none. */
function lowerBound(list: readonly number[], low: number): number {
  let from = 0;
  let to = list.length;
  while (from < to) {
    const middle = (from + to) >> 1;
    if ((list[middle] as number) < low) from = middle + 1;
    else to = middle;
  }
  return from;
}

/** The place in `list` where its first value above `high` stands; `list.length` when it has none. */
function upperBound(list: readonly number[], high: number): number {
  let from = 0;
  let to = list.length;
  while (from < to) {
    const middle = (from + to) >> 1;
    if ((list[middle] as number) <= high) from = middle + 1;
    else to = middle;
  }
  return from;
}

/**
 * The place in `list` between `from` and `to` where the first occurrence that starts at or after `at` stands; `to` when
 * it has none. The occurrences rise with the values of `list`, so a search reads it.
 */
function firstAt(found: readonly number[], list: readonly number[], from: number, to: number, at: number): number {
  let low = from;
  let high = to;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((found[list[middle] as number] as number) < at) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * The occurrence nearest to `at` among the ones `list` holds between `from` and `to`, or `null` when the one before and
 * the one after `at` are equally near — a tie `nearest` refuses as well. Only those two are read: a mark that is placed
 * again for every reading of the plan must not walk every place it may stand on.
 */
function nearestIn(found: readonly number[], list: readonly number[], from: number, to: number, at: number): number | null {
  if (from >= to) return null;
  const cut = firstAt(found, list, from, to, at);
  const after = cut < to ? (found[list[cut] as number] as number) : null;
  const before = cut > from ? (found[list[cut - 1] as number] as number) : null;
  if (before === null) return after;
  if (after === null) return before;
  const down = at - before;
  const up = after - at;
  return down < up ? before : up < down ? after : null;
}

/**
 * The value in `list` between `from` and `to` nearest to `at`, or `null` when the one before and the one after `at` are
 * equally near. Only those two are read: a mark that is placed again for every reading of the plan must not walk every
 * place it may stand on.
 */
function nearestValue(list: readonly number[], from: number, to: number, at: number): number | null {
  if (from >= to) return null;
  let low = from;
  let high = to;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((list[middle] as number) < at) low = middle + 1;
    else high = middle;
  }
  const after = low < to ? (list[low] as number) : null;
  const before = low > from ? (list[low - 1] as number) : null;
  if (before === null) return after;
  if (after === null) return before;
  const down = at - before;
  const up = after - at;
  return down < up ? before : up < down ? after : null;
}

/** Where `needle` stands in `body` when it stands exactly once from `from` on; `null` when it is absent or repeated. */
function uniqueFrom(body: string, needle: string, from: number): number | null {
  const first = body.indexOf(needle, Math.max(0, from));
  if (first < 0 || body.indexOf(needle, first + 1) >= 0) return null;
  return first;
}

/** The one value `list` holds from `from` on; `null` when it holds none, or several from there on. */
function onlyFrom(list: readonly number[], from: number): number | null {
  const at = lowerBound(list, Math.max(0, from));
  return at === list.length - 1 ? (list[at] as number) : null;
}

/**
 * What the deletions whose entry kept the same words around them are looked for in, read once for the whole
 * re-anchoring rather than for every mark and every reading of the plan: the places the whole context stands in where a
 * mark may sit, and the last two places each of its sides stands in — whether one value stands from a place on is read
 * from the last two alone.
 */
interface DeletionIndex {
  /** The places the whole context stands in the body where a mark may sit, in order. */
  readonly whole: readonly number[];
  /** The last two places `after` stands in the body, in order. */
  readonly tail: readonly number[];
  /** The last two places `before` stands in the body, in order. */
  readonly head: readonly number[];
}

/** The last two places `needle` stands in `body`, in order; none when it stands nowhere. */
function lastTwo(body: string, needle: string): readonly number[] {
  if (needle === '') return [];
  let first = -1;
  let second = -1;
  for (let at = body.indexOf(needle); at >= 0; at = body.indexOf(needle, at + 1)) {
    first = second;
    second = at;
  }
  if (second < 0) return [];
  return first < 0 ? [second] : [first, second];
}

/** The places a context's whole text and its sides stand in `body`, read once for every mark that kept those words. */
function indexDeletion(body: string, head: string, tail: string): DeletionIndex {
  const whole: number[] = [];
  if (head !== '' && tail !== '') {
    const text = head + tail;
    for (let at = body.indexOf(text); at >= 0; at = body.indexOf(text, at + 1)) {
      const place = at + head.length;
      if (!splitsPair(body, place)) whole.push(place);
    }
  }
  return { whole, tail: lastTwo(body, tail), head: lastTwo(body, head) };
}

/** Whether the words a deletion would put back already stand in `body` immediately before or after `at`. */
function alreadyStands(body: string, text: string, at: number): boolean {
  if (text === '') return false;
  if (at + text.length <= body.length && body.startsWith(text, at)) return true;
  return at >= text.length && body.slice(at - text.length, at) === text;
}

/**
 * Where a deletion would come back in `body`, at or after `from`: between the text that stood on both sides of it when the
 * entry kept both sides and that text stands in the body, else beside the one side that stands exactly once. An entry
 * written without context can only keep its offset. A place read from one side alone is a guess, so it is refused where
 * the deleted words already stand beside it: the deletion was settled somewhere the entry was not told, and rejecting the
 * mark there would put those words in the text twice. `null` when the place cannot be told.
 */
function placeDeletion(body: string, suggestion: ReviewSuggestion, from: number, index: DeletionIndex): number | null {
  const fits = (at: number): boolean => at >= from && at <= body.length && !splitsPair(body, at);
  const beside = (at: number): boolean => !alreadyStands(body, suggestion.text, at);
  const before = suggestion.before;
  const after = suggestion.after;
  if (before === undefined && after === undefined) return fits(suggestion.at) ? suggestion.at : null;
  const head = before ?? '';
  const tail = after ?? '';
  // A side the entry kept as nothing is the edge of the body the suggestion stood in. Where its own place still fits, that
  // edge still holds and the other side still stands beside it, the deletion is kept where it is: nothing about it moved,
  // and words that read the same elsewhere in the body are not its words. The guards below are for a place that has to be
  // looked for again, not for one that never left.
  if (typeof before === 'string' && typeof after === 'string' && (before === '' || after === '') && fits(suggestion.at) && contextStands(body, '', suggestion.at, before, after)) {
    return suggestion.at;
  }
  // The whole context is only the text between the two sides when both were kept: one side alone is the guess the guards
  // below are for, and read as a whole context it would place the deletion beside its own words.
  if (head !== '' && tail !== '') {
    // The places the whole context stands in that lie at or after the cursor: what the entry kept on both sides places the
    // deletion, and the nearest of them is read by search.
    const start = lowerBound(index.whole, Math.max(head.length, from));
    const wholePlace = nearestValue(index.whole, start, index.whole.length, suggestion.at);
    if (wholePlace !== null) return wholePlace;
  }
  if (tail !== '') {
    const place = onlyFrom(index.tail, from);
    if (place !== null && fits(place) && beside(place)) return place;
  }
  if (head !== '') {
    const found = onlyFrom(index.head, Math.max(0, from - head.length));
    const place = found === null ? null : found + head.length;
    if (place !== null && fits(place) && beside(place)) return place;
  }
  return null;
}

/** Whether the words the entry kept around a suggestion stand around its text at `at` in `body`. */
function contextStands(body: string, text: string, at: number, before: string | undefined, after: string | undefined): boolean {
  // A side the entry kept as nothing is the edge of the body the suggestion stood in: its text began that body, or ended it.
  if (before !== undefined && (before === '' ? at !== 0 : body.slice(Math.max(0, at - before.length), at) !== before)) return false;
  const end = at + text.length;
  if (after !== undefined && (after === '' ? end !== body.length : body.slice(end, end + after.length) !== after)) return false;
  return true;
}

/**
 * What one group of insertions that read the same is read from: every place their text stands in the body, which marks'
 * words stand around each of them, and the places each mark's own words name. It is read once for the whole group, so that
 * opening a review of many identical marks does not read every later mark again for every place — and none of it depends on
 * which marks the plan counts on, so a plan that is read again reads the bounds alone.
 */
interface GroupIndex {
  /** Every place the text stands in the body where a mark may sit, in order. */
  readonly found: readonly number[];
  /** The occurrences each mark's own words stand around, in order; none for a mark that kept no words around its suggestion. */
  readonly matches: readonly (readonly number[])[];
  /** How many marks name each occurrence, and the first and the last of them. */
  readonly count: readonly number[];
  readonly first: readonly number[];
  readonly last: readonly number[];
  /** The first occurrence that starts at or after the end of each one. */
  readonly next: readonly number[];
  /** Whether an occurrence that only a mark's own words name is left for it: its own place, which no other mark may take. */
  readonly anchored: readonly boolean[];
  /**
   * The last occurrence each mark's own words name that no later mark's words name: where it stands when its bound leaves
   * it none, and what the marks before it are bounded by then; -1 where it has none.
   */
  readonly own: readonly number[];
  /** The occurrences that no single mark's words name alone, in order: the ones any mark may stand on. */
  readonly shared: readonly number[];
  /** The occurrences only each mark's own words name, in order; none for a mark whose words name none alone. */
  readonly aloneOf: readonly (readonly number[])[];
  /** The occurrences each mark's own words name that no later mark's words name, in order. */
  readonly ownPlaces: readonly (readonly number[])[];
  /** The places among `ownPlaces` a mark may stand on: all of them, or only the ones its words name alone. */
  readonly ownOpen: readonly (readonly number[])[];
}

/** A group's index and the bounds read backwards from its last mark. */
interface Group extends GroupIndex {
  /**
   * The last occurrence each mark may stand on while every mark after it keeps a place it can stand on — an anchored mark
   * one of the occurrences only its own words name, any other mark any occurrence that leaves the marks after it theirs;
   * -1 where the bound leaves it none, and the mark then stands on the place its own words name, or is dropped and counted
   * when it has none either.
   */
  readonly floor: readonly number[];
}

/**
 * One reading of the plan: the marks it keeps, how many it drops, the marks it could not place although it counted on them
 * or could not tell apart, and the marks it dropped although they pass something on to the marks before them.
 */
interface Reading {
  readonly kept: ReviewSuggestion[];
  readonly dropped: number;
  readonly refusals: ReviewSuggestion[];
  readonly others: ReviewSuggestion[];
}

/** Where a suggestion stands in `body`, and whether the plan has to be read again for it. */
interface Placement {
  readonly at: number | null;
  /**
   * Whether a mark that passes something on to the marks before it is dropped although the plan counted on it: the place
   * its own words name lies behind the cursor, or two of the places it may stand on are equally near. The plan is read again
   * without it, so it costs the marks before it nothing.
   */
  readonly refused: boolean;
  /**
   * Whether a mark that passes something on to the marks before it is dropped at all, whatever keeps it from standing. Such
   * a mark costs the marks before it a place it will not use, so the plan may be read again without it as well.
   */
  readonly loose: boolean;
}

/**
 * What the insertions of one text are read from, once: every place their text stands in `body`, which marks' words stand
 * around each of them, and the places each mark's own words name. None of it depends on which marks the plan counts on, so a
 * plan that is read again reads the bounds alone.
 */
function indexGroup(body: string, text: string, marks: readonly ReviewSuggestion[]): GroupIndex {
  const found: number[] = [];
  for (let at = body.indexOf(text); at >= 0; at = body.indexOf(text, at + 1)) {
    if (!splitsPair(body, at) && !splitsPair(body, at + text.length)) found.push(at);
  }
  // Marks that kept the same words around their suggestion name the same occurrences: each context is read once.
  const read = new Map<string, readonly number[]>();
  const matches = marks.map((mark) => {
    if (mark.before === undefined && mark.after === undefined) return [] as readonly number[];
    const key = `${mark.before === undefined ? '' : `${mark.before.length}:${mark.before}`}|${mark.after === undefined ? '' : `${mark.after.length}:${mark.after}`}`;
    let own = read.get(key);
    if (own === undefined) {
      const list: number[] = [];
      for (let index = 0; index < found.length; index += 1) {
        if (contextStands(body, text, found[index] as number, mark.before, mark.after)) list.push(index);
      }
      own = list;
      read.set(key, own);
    }
    return own;
  });
  const count = found.map(() => 0);
  const first = found.map(() => -1);
  const last = found.map(() => -1);
  matches.forEach((own, rank) => {
    for (const index of own) {
      count[index] = (count[index] as number) + 1;
      if ((first[index] as number) < 0) first[index] = rank;
      last[index] = rank;
    }
  });
  // The first occurrence that starts at or after the end of each one; the occurrences are in order, so one pass reads them.
  const next: number[] = [];
  let ahead = 0;
  for (const at of found) {
    while (ahead < found.length && (found[ahead] as number) < at + text.length) ahead += 1;
    next.push(ahead);
  }
  // What any mark may stand on, and what only one mark's words name: both in order, so that a place is looked for
  // among them by search rather than by reading every occurrence of the text again for every mark and every reading.
  const shared: number[] = [];
  for (let index = 0; index < found.length; index += 1) if (count[index] !== 1) shared.push(index);
  const aloneOf = matches.map((places, rank) => places.filter((index) => count[index] === 1 && first[index] === rank));
  const anchored = aloneOf.map((places) => places.length > 0);
  // The places each mark's own words name that no later mark's words name, and the ones among them it may stand on.
  const ownPlaces = matches.map((places, rank) => places.filter((index) => (last[index] as number) <= rank));
  const ownOpen = ownPlaces.map((places, rank) => (anchored[rank] ? places.filter((index) => count[index] === 1 && first[index] === rank) : places));
  // The last place each mark's own words name that no later mark's words name: where it stands although the bound below
  // leaves it no place that keeps the marks after it theirs.
  const own = ownPlaces.map((places) => (places.length > 0 ? (places[places.length - 1] as number) : -1));
  return { found, matches, count, first, last, next, anchored, own, shared, aloneOf, ownPlaces, ownOpen };
}

/**
 * The bounds of a group, read backwards from its last mark: how far the marks after a mark can still be placed bounds where
 * it may stand. Occurrences can overlap (`aa` stands four times in `aaaaa`) and only the ones that do not can hold marks side
 * by side, so the marks after it start at the first occurrence that does not overlap the one it stands on. What a mark passes
 * on to the marks before it is the last place it can stand on itself: the last place its bound leaves it where it has one,
 * else the place its own words name — which it takes rather than be dropped, and which replaces what the marks after it asked
 * for, since it stands there whatever they need — and a mark that can stand nowhere passes nothing on. `refused` names the
 * marks the plan may not count on: a mark that could not stand where the plan counted on it when it came to be placed passes
 * nothing on, neither its bound nor the place its own words name, so the marks before it are bounded by what the marks after
 * it asked for again. The occurrences a mark's own words name stay its own: no other mark may take one, whichever side of
 * that mark it stands.
 */
function boundsOf(index: GroupIndex, marks: readonly ReviewSuggestion[], refused: ReadonlySet<ReviewSuggestion>): Group {
  const { found, next, anchored, own, shared, aloneOf } = index;
  // The places a mark may stand on: never one that only another mark's words name — that mark's own place, whichever side
  // of this mark it stands — and for a mark whose words name an occurrence alone, only such an occurrence. A mark whose
  // words name no occurrence alone stands on the shared ones alone, and a mark whose words name one stands on those alone.
  const open = (rank: number): readonly number[] => (anchored[rank] ? (aloneOf[rank] as readonly number[]) : shared);
  const floor: number[] = new Array<number>(marks.length).fill(-1);
  let limit = -1;
  for (let rank = marks.length - 1; rank >= 0; rank -= 1) {
    let top = found.length - 1;
    if (limit >= 0) {
      // The last occurrence whose successor still lies within that limit; the successors rise with the occurrences.
      top = -1;
      let low = 0;
      let high = found.length - 1;
      while (low <= high) {
        const middle = (low + high) >> 1;
        if ((next[middle] as number) <= limit) {
          top = middle;
          low = middle + 1;
        } else high = middle - 1;
      }
    }
    if (top >= 0) {
      // The last occurrence it may stand on that still lies within the bound: the places it may stand on are in order, so
      // a search reads it rather than every occurrence of the text behind the bound.
      const places = open(rank);
      const end = upperBound(places, top);
      floor[rank] = end > 0 ? (places[end - 1] as number) : -1;
    }
    // A mark the plan may not count on passes nothing on, so it never costs the marks before it a place.
    if (refused.has(marks[rank] as ReviewSuggestion)) continue;
    const bound = floor[rank] as number;
    if (bound >= 0) limit = limit < 0 ? bound : Math.min(limit, bound);
    else if ((own[rank] as number) >= 0) limit = own[rank] as number;
  }
  return { ...index, floor };
}

/**
 * Where a suggestion stands in `body`, searched near `at` and then from `from`; `at` is `null` when its text is gone. `plan` is the
 * mark's place in the group of insertions that read the same: it may stand only where every mark after it keeps a place
 * of its own, so a mark never takes the words a later mark's own words name, nor the place a later mark needs — and where
 * the plan counted on a mark standing on the place its own words name and it cannot, the placement says so.
 */
function place(body: string, suggestion: ReviewSuggestion, from: number, plan?: { readonly group: Group; readonly rank: number }, deletions?: Map<string, Map<string, DeletionIndex>>): Placement {
  if (suggestion.kind === 'delete') {
    // What a deletion is looked for in is read once for every context, not for every mark and every reading of the plan:
    // the marks whose entry kept the same words around them are looked for in the same places.
    const head = suggestion.before ?? '';
    const tail = suggestion.after ?? '';
    let byTail = deletions?.get(head);
    if (byTail === undefined) {
      byTail = new Map<string, DeletionIndex>();
      deletions?.set(head, byTail);
    }
    let index = byTail.get(tail);
    if (index === undefined) {
      index = indexDeletion(body, head, tail);
      byTail.set(tail, index);
    }
    return { at: placeDeletion(body, suggestion, from, index), refused: false, loose: false };
  }
  const text = suggestion.text;
  const fits = (at: number): boolean => at >= from && at <= body.length && !splitsPair(body, at) && !splitsPair(body, at + text.length);
  const before = suggestion.before;
  const after = suggestion.after;
  // An insertion of nothing has no words to look for: it keeps its own place when that still fits, else the first place
  // near where it was, then from the cursor on.
  if (text === '') {
    if (fits(suggestion.at)) return { at: suggestion.at, refused: false, loose: false };
    const near = body.indexOf(text, Math.max(from, suggestion.at - NEAR));
    if (near >= 0 && fits(near)) return { at: near, refused: false, loose: false };
    const anywhere = body.indexOf(text, from);
    return { at: anywhere >= 0 && fits(anywhere) ? anywhere : null, refused: false, loose: false };
  }
  if (plan === undefined) return { at: null, refused: false, loose: false };
  const { group, rank } = plan;
  const found = group.found;
  // The first occurrence at or after the cursor, and the last this mark may stand on. The occurrences are in order, so a
  // binary search reads the first: a plan that is read again for every named mark must not scan them all for each of them.
  let low = 0;
  let high = found.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((found[middle] as number) < from) low = middle + 1;
    else high = middle;
  }
  const start = low;
  const top = group.floor[rank] as number;
  // Whether the plan counted on this mark's own place: its bound leaves it none, and the marks before it were bounded by
  // the place its own words name. Where it cannot stand there, the plan has to be read again.
  const counted = top < 0 && (group.own[rank] as number) >= 0;
  // Whether this mark passes something on to the marks before it: a bound, or the place its own words name. A mark that is
  // dropped although it passes something on costs them a place, so the plan may be read again without it — whatever it is
  // that keeps it from standing: the cursor has passed its places, its bound leaves it none, or two of the places it may
  // stand on are equally near. A mark that passes nothing on costs the marks before it nothing, and is named for neither.
  const passes = top >= 0 || (group.own[rank] as number) >= 0;
  if (start >= found.length) return { at: null, refused: counted, loose: passes };
  // The occurrences this mark may stand on, in order: never one that only another mark's words name — that mark's own
  // place, whichever side of this mark it stands — and for a mark whose words name an occurrence alone, only such an
  // occurrence. The places its own words name that no later mark's words name are its own, and among them only the ones
  // it may stand on are left to it. Every one of them is in order, so the places it may stand on between the cursor and
  // its bound are read by search rather than by walking the occurrences of the text again for every reading of the plan.
  const alone = group.aloneOf[rank] as readonly number[];
  const open = group.anchored[rank] ? alone : group.shared;
  const ownAll = group.ownPlaces[rank] as readonly number[];
  const ownOpen = group.ownOpen[rank] as readonly number[];
  // The words the entry kept around the suggestion name its own occurrence: where they stand at an occurrence that no later
  // identical mark's words name as well, that occurrence is this mark's own and is taken before anything is reserved for
  // the later marks — a mark must not be moved onto another reviewer's copy, nor dropped, because a later mark has nowhere
  // to go. An occurrence that several marks name is not any mark's own, and the bound below stands for it. A mark that kept
  // no words around its suggestion names no occurrence at all and contests none.
  if (before !== undefined || after !== undefined) {
    const leftFrom = lowerBound(ownOpen, start);
    const leftTo = upperBound(ownOpen, top);
    const ownFrom = lowerBound(ownAll, start);
    const left = leftFrom < leftTo;
    if (left || ownFrom < ownAll.length) {
      const at = left ? nearestIn(found, ownOpen, leftFrom, leftTo, suggestion.at) : nearestIn(found, ownAll, ownFrom, ownAll.length, suggestion.at);
      // A tie among the places its own words name is refused rather than guessed; where the mark passes something on, that
      // refusal is what the plan has to hear.
      return { at, refused: at === null && passes, loose: at === null && passes };
    }
  }
  // What is left for it: never an occurrence that would leave a later mark without a place of its own — not the words a
  // later mark's own words name, and not the last place a later mark could stand on. Where nothing is left the mark is
  // dropped and counted, and the later marks keep the places they need.
  const openFrom = lowerBound(open, start);
  const openTo = upperBound(open, top);
  if (openFrom >= openTo) return { at: null, refused: counted, loose: passes };
  // An entry that kept no words around its suggestion — one written before contexts were — can only be looked for by its
  // own text: an exact match at or after the cursor, then near where it was, then from the cursor on.
  if (before === undefined && after === undefined) {
    const exact = firstAt(found, open, openFrom, openTo, suggestion.at);
    if (exact < openTo && (found[open[exact] as number] as number) === suggestion.at) return { at: suggestion.at, refused: false, loose: false };
    const near = firstAt(found, open, openFrom, openTo, Math.max(from, suggestion.at - NEAR));
    return { at: near < openTo ? (found[open[near] as number] as number) : (found[open[openFrom] as number] as number), refused: false, loose: false };
  }
  // Words that read the same in several places are told apart by the text the entry kept around them: an occurrence that
  // stands in that context is preferred, and among the occurrences that are left the nearest to where the suggestion
  // stood is taken — an ambiguous tie is refused rather than guessed.
  const matching = group.anchored[rank] ? alone : (group.matches[rank] as readonly number[]);
  const matchFrom = lowerBound(matching, start);
  const matchTo = upperBound(matching, top);
  if (matchFrom < matchTo) {
    const at = nearestIn(found, matching, matchFrom, matchTo, suggestion.at);
    // A tie is refused rather than guessed; where the mark passes something on, that refusal is what the plan has to hear.
    return { at, refused: at === null && passes, loose: at === null && passes };
  }
  // Nothing stands in the entry's context any more, so the occurrence is chosen by distance alone.
  const byDistance = nearestIn(found, open, openFrom, openTo, suggestion.at);
  return { at: byDistance, refused: byDistance === null && passes, loose: byDistance === null && passes };
}

/**
 * An entry read back from a manifest or a command: every field checked, an entry that cannot be read is `null` rather
 * than a half-trusted review. Unknown keys are dropped, as the manifest's other additive keys are; so is a fragment with
 * a lone surrogate, which no run of text could carry.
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
      const before = item['before'];
      const after = item['after'];
      if ((kind !== 'insert' && kind !== 'delete') || typeof at !== 'number' || !Number.isInteger(at) || at < 0 || typeof text !== 'string' || typeof id !== 'string' || id === '') continue;
      if (!wellFormed(text)) continue;
      suggestions.push({
        id,
        kind,
        at,
        text: clampAtBoundary(text, REVIEW_TEXT_MAX),
        ...(typeof before === 'string' && wellFormed(before) ? { before: clampAtBoundary(before, REVIEW_CONTEXT_MAX) } : {}),
        ...(typeof after === 'string' && wellFormed(after) ? { after: clampAtBoundary(after, REVIEW_CONTEXT_MAX) } : {}),
        ...(typeof item['author'] === 'string' && item['author'] !== '' ? { author: clampAtBoundary(item['author'], REVIEW_AUTHOR_MAX) } : {}),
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
      if (!wellFormed(text) || !wellFormed(anchor)) continue;
      comments.push({
        id,
        at,
        anchor: clampAtBoundary(anchor, REVIEW_ANCHOR_MAX),
        text: clampAtBoundary(text, REVIEW_TEXT_MAX),
        ...(typeof item['author'] === 'string' && item['author'] !== '' ? { author: clampAtBoundary(item['author'], REVIEW_AUTHOR_MAX) } : {}),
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
      ...(suggestion.before === undefined ? {} : { before: suggestion.before }),
      ...(suggestion.after === undefined ? {} : { after: suggestion.after }),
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
