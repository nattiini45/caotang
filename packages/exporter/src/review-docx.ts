/**
 * What a document's pending review becomes in a DOCX body — [review.md](../../../docs/architecture/review.md) and
 * [exporter.md §3](../../../docs/architecture/exporter.md): Word's own tracked changes and comments, placed by the
 * offsets a review entry holds into the body's Markdown.
 *
 * ## Why a walk, and not a rewrite
 *
 * An entry's offsets are into the stored body, and the DOCX renderer writes that body through the shared prose model
 * (`prose.ts`). So nothing here rewrites text: the walk hands the renderer the body's own runs, cut at the offsets a
 * suggestion or a comment boundary falls on, each piece saying which change covers it, and the renderer builds the
 * `w:ins`, `w:del` and comment elements. The body a reader who accepts every change reads is therefore the body the
 * file already held — a change can only mark words, never move or lose them.
 *
 * ## What is written, and what is left out
 *
 * A mark is written only where the file writes the body's own characters: inside a run whose source offsets the parse
 * kept, at the start of one, or at the end of one — so a mark at the end of a paragraph stays in that paragraph
 * instead of moving to the start of the next. Anything else is left out and counted for the compile log, never
 * written at the next boundary the body happens to offer:
 *
 * - a deletion whose place stands in text the file does not write in place (a footnote definition, inline code, a
 *   picture's markup, a rebuilt run), and one that holds no words at all;
 * - a deletion whose fragment spans a paragraph break, which one deleted run cannot carry;
 * - a comment whose anchored passage is gone from the body, which `reanchor` drops and counts — the anchor is still
 *   checked where a comment stands, so a range never wraps the words that happen to stand at its offset now — and one
 *   whose anchor stands in text the file does not write in place.
 *
 * An entry that no longer matches its body is re-anchored here (`reanchor`), and what it dropped is counted for the
 * compile log rather than thrown.
 */

import { orderedSuggestions, reanchor, type ReviewComment, type ReviewEntry, type ReviewSuggestion } from '@caotang/review';
import { runSource, type ParsedProse, type ProseBlock, type Run } from './prose.js';

/** One thing the renderer writes in a body: a piece of the body's own text, or a mark a change puts beside it. */
export type ReviewItem =
  | { readonly kind: 'text'; readonly run: Run; readonly text: string; readonly inserted?: ReviewSuggestion }
  | { readonly kind: 'delete'; readonly suggestion: ReviewSuggestion }
  | { readonly kind: 'comment-start'; readonly comment: ReviewComment }
  | { readonly kind: 'comment-end'; readonly comment: ReviewComment }
  | { readonly kind: 'comment-reference'; readonly comment: ReviewComment };

/** What one document's walk wrote, and what it could not place. */
export interface ReviewTally {
  /** Suggestions `reanchor` dropped because their words are gone from the body. */
  readonly dropped: number;
  /** Suggestions written into the file, in whole or in part. */
  readonly suggestions: number;
  /** Of those, the ones whose words are not all the body's own text, so only part of the change could be marked. */
  readonly partial: number;
  /** Suggestions left out because their words, or the place a deletion marks, stand in no text this file writes. */
  readonly unplaced: number;
  /** Deletions left out because their fragment spans a paragraph break, which one deleted run cannot carry. */
  readonly spanning: number;
  /** Comments written into the file. */
  readonly comments: number;
  /** Comments dropped because their anchored passage no longer stands where the entry says it does. */
  readonly commentsDropped: number;
  /** Comments left out because their anchor stands in no text this file writes. */
  readonly commentsUnplaced: number;
}

/** One document's review, walked in the order the renderer writes the body. */
export interface ReviewWalk {
  /** The items one paragraph's runs become, in order: the runs' pieces with the marks that fall at their edges. */
  items(runs: readonly Run[]): readonly ReviewItem[];
  readonly tally: ReviewTally;
}

/** A boundary of the body: where a change's words start or end, and the marks written there. */
interface Stop {
  readonly at: number;
  readonly rank: number;
  readonly items: readonly ReviewItem[];
}

/** An insertion's span in the body — the words it covers, which the body already holds. */
interface Region {
  readonly from: number;
  readonly to: number;
  readonly suggestion: ReviewSuggestion;
}

/**
 * The order marks at one offset are written in: a comment's end before another comment's start, so two ranges never
 * cross; a comment's reference beside its end; a deletion after a start, so the words a comment anchors keep the
 * deleted ones inside the range. A boundary that only cuts writes nothing, so it goes first.
 */
const RANK = { edge: 0, end: 1, reference: 2, start: 3, delete: 4 } as const;

/** A blank line: the paragraph break a Markdown body separates its blocks with. */
const PARAGRAPH_BREAK = /\n[ \t]*\n/;

/** The source ranges of the runs the file writes as the body's own characters, in the order the renderer writes them. */
function coveredRanges(blocks: readonly ProseBlock[]): { readonly from: number; readonly to: number }[] {
  const out: { from: number; to: number }[] = [];
  const visit = (list: readonly ProseBlock[]): void => {
    for (const block of list) {
      if (block.kind === 'paragraph' || block.kind === 'heading') {
        for (const run of block.runs) {
          const source = runSource(run);
          if (source !== undefined) out.push(source);
        }
      } else if (block.kind === 'quote') {
        visit(block.blocks);
      } else if (block.kind === 'list') {
        for (const item of block.items) visit(item);
      }
    }
  };
  visit(blocks);
  return out;
}

/**
 * The review of one body as a walk the renderer reads paragraph by paragraph. `body` is the body the renderer writes
 * and `parsed` its parse, which tells the walk which offsets the file writes as the body's own characters: the
 * renderer hands the walk every run `parsed.blocks` holds, in order, so a mark the walk places is one the renderer
 * writes where it stands.
 */
export function reviewWalk(body: string, entry: ReviewEntry, parsed: ParsedProse): ReviewWalk {
  const { entry: standing, dropped, droppedComments } = reanchor(body, entry);
  const covered = coveredRanges(parsed.blocks);
  /** Whether the file writes body characters at `at`, or begins or ends a run there. */
  const covers = (at: number): boolean => covered.some((range) => range.from <= at && at <= range.to);
  const stops: Stop[] = [];
  const regions: Region[] = [];
  /** The suggestions and comments the walk still owes a mark to; whatever is not written is counted as left out. */
  const kept: ReviewSuggestion[] = [];
  const keptComments: ReviewComment[] = [];
  let unplaced = 0;
  let spanning = 0;
  let commentsDropped = droppedComments;
  let commentsUnplaced = 0;

  for (const suggestion of standing === null ? [] : orderedSuggestions(standing)) {
    if (suggestion.kind === 'delete') {
      // A deletion marks a place rather than words, so it is written only where the file writes the body's own
      // characters, and only as the one run a fragment without a paragraph break is.
      if (suggestion.text === '' || !covers(suggestion.at)) {
        unplaced += 1;
        continue;
      }
      if (PARAGRAPH_BREAK.test(suggestion.text)) {
        spanning += 1;
        continue;
      }
      stops.push({ at: suggestion.at, rank: RANK.delete, items: [{ kind: 'delete', suggestion }] });
      kept.push(suggestion);
      continue;
    }
    const to = Math.min(body.length, suggestion.at + suggestion.text.length);
    regions.push({ from: suggestion.at, to, suggestion });
    // A boundary inside text the file does not write cuts nothing; the pieces the file does write are marked all the same.
    if (covers(suggestion.at)) stops.push({ at: suggestion.at, rank: RANK.edge, items: [] });
    if (covers(to)) stops.push({ at: to, rank: RANK.edge, items: [] });
    kept.push(suggestion);
  }

  for (const comment of standing === null ? [] : standing.comments) {
    if (comment.anchor === '') {
      if (!covers(comment.at)) {
        commentsUnplaced += 1;
        continue;
      }
      stops.push({ at: comment.at, rank: RANK.reference, items: [{ kind: 'comment-reference', comment }] });
      keptComments.push(comment);
      continue;
    }
    const to = comment.at + comment.anchor.length;
    // `reanchor` has already dropped and counted a comment whose anchored passage it could not place; the anchor is
    // checked again where the comment stands, so a range never wraps whatever now stands at its offset.
    if (body.slice(comment.at, to) !== comment.anchor) {
      commentsDropped += 1;
      continue;
    }
    // A range needs both its ends where the file writes the body's own characters, or it would wrap words it does not anchor.
    if (!covers(comment.at) || !covers(to)) {
      commentsUnplaced += 1;
      continue;
    }
    stops.push(
      { at: comment.at, rank: RANK.start, items: [{ kind: 'comment-start', comment }] },
      { at: to, rank: RANK.end, items: [{ kind: 'comment-end', comment }, { kind: 'comment-reference', comment }] },
    );
    keptComments.push(comment);
  }
  stops.sort((a, b) => a.at - b.at || a.rank - b.rank);

  let next = 0;
  const written = new Set<string>();
  const inserted = new Map<string, number>();
  const referenced = new Set<string>();

  const take = (out: ReviewItem[], stop: Stop): void => {
    for (const item of stop.items) {
      out.push(item);
      if (item.kind === 'delete') written.add(item.suggestion.id);
      else if (item.kind === 'comment-reference') referenced.add(item.comment.id);
    }
  };

  /** One piece of a run, marked with the insertion that covers it when one does. */
  const piece = (run: Run, source: { readonly from: number; readonly to: number }, from: number, to: number): ReviewItem[] => {
    const text = run.text.slice(from - source.from, to - source.from);
    if (text === '') return [];
    const region = regions.find((candidate) => candidate.from <= from && to <= candidate.to);
    if (region === undefined) return [{ kind: 'text', run, text }];
    inserted.set(region.suggestion.id, (inserted.get(region.suggestion.id) ?? 0) + text.length);
    return [{ kind: 'text', run, text, inserted: region.suggestion }];
  };

  return {
    items(runs) {
      const out: ReviewItem[] = [];
      for (const run of runs) {
        const source = runSource(run);
        if (source === undefined) {
          out.push({ kind: 'text', run, text: run.text });
          continue;
        }
        // A mark whose offset is behind this run belongs to text the renderer did not hand the walk; it is never
        // written, and the tally counts it as left out.
        while (next < stops.length && (stops[next]?.at ?? Number.POSITIVE_INFINITY) < source.from) next += 1;
        while (next < stops.length && stops[next]?.at === source.from) {
          const stop = stops[next];
          if (stop !== undefined) take(out, stop);
          next += 1;
        }
        let at = source.from;
        while (next < stops.length && (stops[next]?.at ?? Number.POSITIVE_INFINITY) < source.to) {
          const stop = stops[next];
          next += 1;
          if (stop === undefined) continue;
          if (stop.at > at) {
            out.push(...piece(run, source, at, stop.at));
            at = stop.at;
          }
          take(out, stop);
        }
        if (source.to > at) out.push(...piece(run, source, at, source.to));
        // A mark that ends where this run ends is written after it, so a mark at the end of a paragraph stays in it.
        while (next < stops.length && stops[next]?.at === source.to) {
          const stop = stops[next];
          if (stop !== undefined) take(out, stop);
          next += 1;
        }
      }
      return out;
    },
    get tally(): ReviewTally {
      let writtenCount = 0;
      let partial = 0;
      let unplacedCount = unplaced;
      for (const suggestion of kept) {
        if (suggestion.kind === 'delete') {
          if (written.has(suggestion.id)) writtenCount += 1;
          else unplacedCount += 1;
          continue;
        }
        const characters = inserted.get(suggestion.id) ?? 0;
        if (characters === 0) {
          unplacedCount += 1;
          continue;
        }
        writtenCount += 1;
        if (characters < suggestion.text.length) partial += 1;
      }
      let commentsWritten = 0;
      let commentsLeft = commentsUnplaced;
      for (const comment of keptComments) {
        if (referenced.has(comment.id)) commentsWritten += 1;
        else commentsLeft += 1;
      }
      return {
        dropped,
        suggestions: writtenCount,
        partial,
        unplaced: unplacedCount,
        spanning,
        comments: commentsWritten,
        commentsDropped,
        commentsUnplaced: commentsLeft,
      };
    },
  };
}
