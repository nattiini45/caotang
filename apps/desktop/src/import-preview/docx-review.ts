/**
 * The Word import's pending review (import-docx.md, issue #439): what the reader read beside the accepted document — the same file
 * with every tracked change rejected, the changes and the comments — becomes the pending review of each document the import made.
 *
 * The rejected text is split with the rules and options the accepted document was split with, and each created document is paired
 * with the rejected plan's document that holds the rejected blocks the reader's alignment gives its own blocks — and only when that
 * document holds nothing that belongs to another accepted document. What such a document holds beyond those blocks is a paragraph a
 * tracked change deleted, and becomes a pending deletion in the entry. A document whose counterpart cannot be paired, or whose entry
 * cannot be derived, is imported with no entry: never refused, and never given a guessed one.
 *
 * Pure: no React, no store, no clock. The dialog writes each entry with `review.set` after the tree's one command.
 */

import { splitImport, type SplitRuleInput } from '@caotang/import-core';
import type { DocxReview, DocxReviewPlace } from '@caotang/import-docx';
import { reviewEntryOf, type ReviewChange, type ReviewCommentSource } from '@caotang/review';

import type { CommitPlan, PreviewHelpers, PreviewNode, ReviewEntryToWrite } from './model.js';
import { flattenTree } from './shape.js';
import { splitLabels, treeOf } from './splitter-plan.js';

export interface DocxReviewInput {
  /** What the reader read beside the accepted document. */
  readonly review: DocxReview;
  /** The rules the accepted document was split with: the chips and the writer's manual splits. */
  readonly rules: SplitRuleInput;
  /** Whether the pictures option is on: the rejected text is read the same way. */
  readonly pictures: boolean;
  /** The accepted plan's tree: where each document's blocks stand in the accepted document. */
  readonly tree: readonly PreviewNode[];
  /** The commit the import wrote: its documents and the bodies it wrote for them. */
  readonly commit: CommitPlan;
  /** The ids `binder.importTree` made, in the order of the commit's nodes. */
  readonly createdIds: readonly string[];
  readonly helpers: PreviewHelpers;
}

/** A node's body as `buildCommit` writes it: prose in the editor's canonical dialect, any other kind as the reader wrote it. */
function writtenBody(node: PreviewNode, helpers: PreviewHelpers): string {
  const body = node.body ?? '';
  return node.kind === undefined ? helpers.canonicalizeBodyWithWarnings(body).body : body;
}

/** Whether a block of one walk's document stands in the node's own range. */
function within(node: PreviewNode, blockIndex: number | undefined): boolean {
  return blockIndex !== undefined && blockIndex >= node.startBlock && blockIndex <= node.endBlock;
}

/**
 * The rejected plan's document that is the same text as `node`, or nothing. It is the one rejected document that holds every
 * rejected block the reader's alignment gives `node`'s own blocks, and it must hold no block that belongs to another accepted
 * document. A tracked change that added or removed a heading or a paragraph mark makes the two plans split differently, and the
 * document then gets no entry rather than a guessed one.
 */
function counterpartOf(node: PreviewNode, rejected: readonly PreviewNode[], holderOf: readonly number[], alignment: DocxReview['alignment']): PreviewNode | undefined {
  let at = -1;
  for (let block = node.startBlock; block <= node.endBlock; block += 1) {
    const other = alignment.rejectedOfAccepted[block];
    if (other === undefined || other < 0) continue;
    const holder = holderOf[other] ?? -1;
    if (holder < 0 || (at >= 0 && at !== holder)) return undefined;
    at = holder;
  }
  if (at < 0) return undefined;
  const counterpart = rejected[at];
  if (counterpart === undefined) return undefined;
  for (let block = counterpart.startBlock; block <= counterpart.endBlock; block += 1) {
    const own = alignment.acceptedOfRejected[block];
    if (own !== undefined && own >= 0 && !within(node, own)) return undefined;
  }
  return counterpart;
}

/**
 * The pending review of every document the import made that has something pending, in the order the commit wrote them. A document
 * with no change or comment in its blocks, no rejected counterpart, or an entry that cannot be derived gets none.
 */
export function docxReviewEntries(input: DocxReviewInput): readonly ReviewEntryToWrite[] {
  const accepted = new Map(flattenTree(input.tree).map((node) => [node.id, node]));
  const rejected = flattenTree(treeOf(splitImport(input.review.rejected, input.rules, { labels: splitLabels() }), input.pictures)).filter((node) => node.body !== undefined);
  // Which rejected document holds each rejected block; a block no document holds (a heading the split consumed, a line it skipped) holds none.
  const holderOf = new Array<number>(input.review.rejected.blocks.length).fill(-1);
  for (const [at, node] of rejected.entries()) for (let block = node.startBlock; block <= node.endBlock; block += 1) holderOf[block] = at;
  const entries: ReviewEntryToWrite[] = [];
  for (const { nodeId, index } of input.commit.written) {
    const docId = input.createdIds[index];
    const node = accepted.get(nodeId);
    if (docId === undefined || node === undefined) continue;
    const other = counterpartOf(node, rejected, holderOf, input.review.alignment);
    if (other === undefined) continue;
    // A change or a comment is the document's own when its paragraph's block stands in the document, or — a paragraph the reviewer
    // deleted, which only the rejected text holds — in the rejected document paired with it.
    const owns = (place: DocxReviewPlace): boolean => (place.blockIndex === undefined ? within(other, place.rejectedBlockIndex) : within(node, place.blockIndex));
    const changes: ReviewChange[] = input.review.changes.filter(owns).map(({ change }) => change);
    const comments: ReviewCommentSource[] = input.review.comments.filter(owns).map(({ comment }) => comment);
    if (changes.length === 0 && comments.length === 0) continue;
    const acceptedBody = input.commit.params.nodes[index]?.body ?? '';
    const entry = reviewEntryOf(acceptedBody, writtenBody(other, input.helpers), changes, comments);
    if (entry !== null) entries.push({ docId, entry });
  }
  return entries;
}
