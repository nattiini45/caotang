/**
 * The apply of `review.set` — a document's pending review, written or cleared (review.md, issue #439; project-format.md §2's
 * additive `review` key). Its descriptor is the bus's (`reviewCommands`), which reads the entry with `@caotang/review`'s
 * strict reader, so what reaches here is already normalised: unknown keys dropped, text clamped, an unreadable entry refused.
 *
 * What the store owns is the manifest key. The entry is written under the document's id, and a project with nothing pending
 * holds no `review` key at all, as a project that never had one. The inverse is this same command with the entry that was
 * there — `null` when there was none — so an undo is a dispatch the descriptor validates like any other.
 *
 * The two helpers beside it are for the commands that remove a node: an entry whose document is gone would be a lie the next
 * load carries forward, so `project.deleteNode` takes the entries of the nodes it removes and its undo puts them back.
 */

import type { ReviewEntry } from '@caotang/review';
import { reviewCommands, type CommandParams, type CommandRegistry } from '@caotang/bus';

import { countOf, inverseCommand, narrow, nodeTitle, type CommandClock, type ProjectApply } from './apply-support.js';
import type { ProjectState } from './state.js';

/** What a removed node's review entry was, so an undo can put it back. */
export interface TakenReview {
  readonly docId: string;
  readonly entry: ReviewEntry;
}

/**
 * The review entries of `ids`, taken out of the manifest. The `review` key goes with the last one, so a project that held
 * nothing pending before holds nothing after.
 */
export function takeReviewEntries(state: ProjectState, ids: Iterable<string>): TakenReview[] {
  const review = state.manifest.review;
  if (review === undefined) return [];
  const taken: TakenReview[] = [];
  for (const id of ids) {
    const entry = review[id];
    if (entry === undefined) continue;
    taken.push({ docId: id, entry: structuredClone(entry) });
    delete review[id];
  }
  if (Object.keys(review).length === 0) delete state.manifest.review;
  return taken;
}

/** The entries {@link takeReviewEntries} took, put back under the ids they came from. An id that already holds one keeps it. */
export function restoreReviewEntries(state: ProjectState, taken: readonly TakenReview[]): void {
  if (taken.length === 0) return;
  const review = state.manifest.review ?? (state.manifest.review = {});
  for (const { docId, entry } of taken) {
    if (review[docId] === undefined) review[docId] = structuredClone(entry);
  }
}

function setApply(clock: CommandClock): ProjectApply<CommandParams['review.set']> {
  return (state, params, context) => {
    const { docId, entry } = params;
    const previous = state.manifest.review?.[docId];
    if (entry === null) {
      takeReviewEntries(state, [docId]);
    } else {
      const review = state.manifest.review ?? (state.manifest.review = {});
      review[docId] = structuredClone(entry);
    }
    context.undo.inverse(
      inverseCommand('review.set', { docId, entry: previous === undefined ? null : structuredClone(previous) }, clock),
    );
    const title = nodeTitle(state, docId);
    context.report({
      affected: [{ nodeId: docId, title }],
      summary:
        entry === null
          ? `cleared the pending review of "${title}"`
          : `set the pending review of "${title}": ${countOf(entry.suggestions.length, 'suggestion')} and ${countOf(entry.comments.length, 'comment')}`,
    });
    return { docId };
  };
}

/** The review registration, for the store's registry. */
export function reviewCommandRegistrations(options: { readonly clock: CommandClock }): Partial<CommandRegistry> {
  return {
    'review.set': { descriptor: reviewCommands.reviewSet, apply: narrow(setApply(options.clock)) },
  };
}
