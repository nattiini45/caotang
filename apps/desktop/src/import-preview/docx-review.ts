/**
 * The Word import's pending review (import-preview.md §5, review.md, issue #439): what the reader read beside the accepted
 * document becomes the pending review of each document the import makes.
 *
 * **What is derived, and from what.** For each document the import writes, the body it wrote and the body the same document
 * holds with every tracked change rejected are handed to `@caotang/review`, which places each suggestion and comment and
 * refuses a pair it cannot read. A document is derived whenever its two bodies differ: the change records give a suggestion
 * its author and date, and a pair that differs with none is still a pair that differs.
 *
 * **What is never guessed.** A document whose rejected text cannot be paired with it — a change to a heading or a paragraph
 * mark split the two plans differently — gets no entry and says why. A document whose blocks stand in no rejected walk at all
 * was inserted whole, and is derived against nothing. A comment is placed on the passage it was written against, found inside
 * the block the reader says it sits in; a comment whose block or passage cannot be found in the body the import wrote is left
 * out and counted. Both bodies are written with the import's own picture paths before they are diffed, so a suggestion can
 * never land in the image markup the import stored under another path.
 *
 * **What the answer holds.** The entries to write after the tree's one command, what each document could not keep and why, and
 * how much the entries keep. Before Import there are no ids to write an entry under, and the answer holds the counts and the
 * reasons alone.
 */

import { splitImport, type ImportBlock, type SplitRuleInput } from '@caotang/import-core';
import type { DocxReview, DocxReviewComment, DocxReviewPlace } from '@caotang/import-docx';
import { REVIEW_ANCHOR_MAX, clampAtBoundary, deriveReview, type ReviewChangeSource, type ReviewCommentSource } from '@caotang/review';

import type { CommitPlan, PreviewHelpers, PreviewNode, ReviewEntryToWrite, ReviewOmission, ReviewOmitted, ReviewOutcome } from './model.js';
import { flattenTree } from './shape.js';
import { splitLabels, treeOf } from './splitter-plan.js';

export interface DocxReviewInput {
  /** What the reader read beside the accepted document. */
  readonly review: DocxReview;
  /** The accepted document's blocks. */
  readonly blocks: readonly ImportBlock[];
  /** The rules the accepted document was split with: the chips and the writer's manual splits. */
  readonly rules: SplitRuleInput;
  /** Whether the pictures option is on: the rejected text is read the same way. */
  readonly pictures: boolean;
  /** The accepted plan's tree: where each document's blocks stand in the accepted document. */
  readonly tree: readonly PreviewNode[];
  /** The nodes the writer left out of the import; their documents are not derived. */
  readonly excluded?: readonly string[];
  /** The commit the import wrote: its documents and the bodies it wrote for them. Absent in the preview, before Import. */
  readonly commit?: CommitPlan;
  /** The ids `binder.importTree` made, in the order of the commit's nodes. */
  readonly createdIds?: readonly string[];
  /** The body each created document holds after the import, by id: `binder.importTree` stores the pictures under their own paths. */
  readonly storedBodies?: ReadonlyMap<string, string>;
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

/** What the rejected walk holds for a document: the counterpart to diff against, nothing at all, or nothing that can be told. */
type Counterpart = { readonly kind: 'paired'; readonly node: PreviewNode } | { readonly kind: 'inserted' } | { readonly kind: 'ambiguous' };

/**
 * The rejected document a node pairs with, by the reader's own alignment: every block of the node must stand in one rejected
 * document, and every block of that document must pair back into the node. A node whose blocks stand in no rejected block at
 * all was inserted whole; anything else that does not pair is refused rather than guessed.
 */
function counterpartOf(node: PreviewNode, rejected: readonly PreviewNode[], holderOf: readonly number[], alignment: DocxReview['alignment']): Counterpart {
  let at = -1;
  for (let block = node.startBlock; block <= node.endBlock; block += 1) {
    const other = alignment.rejectedOfAccepted[block];
    if (other === undefined || other < 0) continue;
    const holder = holderOf[other] ?? -1;
    if (holder < 0 || (at >= 0 && at !== holder)) return { kind: 'ambiguous' };
    at = holder;
  }
  if (at < 0) return { kind: 'inserted' };
  const counterpart = rejected[at];
  if (counterpart === undefined) return { kind: 'ambiguous' };
  for (let block = counterpart.startBlock; block <= counterpart.endBlock; block += 1) {
    const own = alignment.acceptedOfRejected[block];
    if (own !== undefined && own >= 0 && !within(node, own)) return { kind: 'ambiguous' };
  }
  return { kind: 'paired', node: counterpart };
}

/** Every `](import:…)` target of a body, in order, as the store's own rewrite finds them (import-body.ts). */
function importTargets(body: string): { readonly at: number; readonly ref: string }[] {
  const pattern = /\]\((import:[A-Za-z0-9._/-]{1,120})(?=[)\s])/g;
  const found: { at: number; ref: string }[] = [];
  for (let match = pattern.exec(body); match !== null; match = pattern.exec(body)) found.push({ at: match.index + 2, ref: match[1] as string });
  return found;
}

/**
 * The picture paths `binder.importTree` wrote a body under, read back from the body the commit wrote and the body the project
 * holds: each `](import:…)` target of the written body becomes the target the stored body holds in its place. An empty map when
 * the two do not line up; the caller then finds a body it cannot read and writes no entry.
 */
function picturePathsOf(written: string, stored: string): Map<string, string> {
  const paths = new Map<string, string>();
  let shift = 0;
  for (const { at, ref } of importTargets(written)) {
    const start = at + shift;
    if (!stored.startsWith('](', start - 2)) return new Map();
    let end = start;
    while (end < stored.length && stored[end] !== ')' && !/\s/u.test(stored[end] as string)) end += 1;
    const path = stored.slice(start, end);
    if (path === '') return new Map();
    paths.set(ref, path);
    shift += path.length - ref.length;
  }
  return stored.length - written.length === shift ? paths : new Map();
}

/** Whether the rejected body names a picture the accepted body does not: the import's paths cannot place it, so the pair cannot be diffed. */
function unplacedPicture(rejectedBody: string, acceptedBody: string): boolean {
  const accepted = new Set(importTargets(acceptedBody).map(({ ref }) => ref));
  return importTargets(rejectedBody).some(({ ref }) => !accepted.has(ref));
}

/** The Markdown a block contributes to a body, as the splitter writes it; `undefined` when it contributes none. */
function markdownOf(block: ImportBlock): string | undefined {
  switch (block.kind) {
    case 'heading':
    case 'para':
    case 'other':
      return block.md.trim() === '' ? undefined : block.md;
    case 'image':
      return `![${block.alt.replace(/[[\]]/gu, '')}](${block.assetRef})`;
    case 'break':
    case 'pagebreak':
      return undefined;
  }
}

/** Where `text` stands in `body` from `from` on as whole lines: a block's text always starts and ends a line. */
function findBlock(body: string, text: string, from: number): number | undefined {
  if (text === '') return undefined;
  for (let at = body.indexOf(text, from); at >= 0; at = body.indexOf(text, at + 1)) {
    const lineStart = at === 0 || body[at - 1] === '\n';
    const lineEnd = at + text.length === body.length || body[at + text.length] === '\n';
    if (lineStart && lineEnd) return at;
  }
  return undefined;
}

/** A block of the document, as it stands in the body the import wrote. */
interface PlacedBlock {
  readonly at: number;
  readonly text: string;
}

/**
 * Where each of the node's blocks stands in the body the import wrote, found in reading order so a block can never be pinned
 * to an earlier passage that reads the same. A block the body does not hold as it stands — a heading the split consumed as the
 * document's title, a break, a paragraph the canonicaliser or the pictures option wrote differently — is not placed, and a
 * comment on it is left out rather than put somewhere else.
 */
function placeBlocks(node: PreviewNode, blocks: readonly ImportBlock[], body: string, paths: ReadonlyMap<string, string>, helpers: PreviewHelpers, last: number): Map<number, PlacedBlock> {
  const placed = new Map<number, PlacedBlock>();
  let cursor = 0;
  for (let index = node.startBlock; index <= Math.min(node.endBlock, last); index += 1) {
    const block = blocks[index];
    if (block === undefined) continue;
    // A heading the split consumed as this document's title is not in its body.
    if (index === node.startBlock && block.kind === 'heading' && block.text === node.title) continue;
    const md = markdownOf(block);
    if (md === undefined) continue;
    const written = helpers.rewritePictureRefs(md, paths).body;
    let text = written;
    let at = findBlock(body, text, cursor);
    if (at === undefined) {
      // The body holds the block in the editor's canonical dialect: the same block on its own, canonicalised the way the body was.
      text = helpers.rewritePictureRefs(helpers.canonicalizeBodyWithWarnings(md).body.replace(/\n+$/u, ''), paths).body;
      at = findBlock(body, text, cursor);
    }
    if (at === undefined) continue;
    placed.set(index, { at, text });
    cursor = at + text.length;
  }
  return placed;
}

/**
 * The comments the reader placed in this document, each with where its anchored passage starts in the body the import wrote. A
 * comment is placed only when its own block is found in that body and the passage stands in it; one whose block or passage
 * cannot be found is left out and counted, never put on a passage that reads the same.
 */
function commentSources(
  node: PreviewNode,
  blocks: readonly ImportBlock[],
  body: string,
  paths: ReadonlyMap<string, string>,
  helpers: PreviewHelpers,
  owned: readonly (DocxReviewPlace & { readonly comment: DocxReviewComment })[],
): { readonly placed: ReviewCommentSource[]; readonly unplaced: number } {
  const placed: ReviewCommentSource[] = [];
  let unplaced = 0;
  if (owned.length === 0) return { placed, unplaced };
  const last = Math.max(...owned.map(({ blockIndex }) => blockIndex ?? node.startBlock));
  const placedBlocks = placeBlocks(node, blocks, body, paths, helpers, last);
  for (const { blockIndex, comment } of owned) {
    const block = blockIndex === undefined ? undefined : placedBlocks.get(blockIndex);
    const anchor = clampAtBoundary(comment.anchor, REVIEW_ANCHOR_MAX);
    // A comment that anchored nothing stands where its own paragraph stands.
    const inner = block === undefined || anchor === '' ? 0 : block.text.indexOf(anchor);
    if (block === undefined || inner < 0) {
      unplaced += 1;
      continue;
    }
    placed.push({ ...comment, anchor, at: block.at + inner });
  }
  return { placed, unplaced };
}

/** One document the import writes, or in the preview would write, as the derivation sees it. */
interface ReviewDocument {
  readonly node: PreviewNode;
  readonly title: string;
  /** The body `buildCommit` writes, before the import stores its pictures under their own paths. */
  readonly body: string;
  /** The id `binder.importTree` made for it; absent in the preview, where nothing is written. */
  readonly docId?: string;
}

/** The documents to derive: the commit's own, or — before Import — the plan's, less what the writer left out. */
function documentsOf(input: DocxReviewInput): ReviewDocument[] {
  const accepted = new Map(flattenTree(input.tree).map((node) => [node.id, node]));
  const commit = input.commit;
  if (commit !== undefined) {
    return commit.written.flatMap(({ nodeId, index }) => {
      const node = accepted.get(nodeId);
      if (node === undefined) return [];
      const written = commit.params.nodes[index];
      const docId = input.createdIds?.[index];
      return [{ node, title: written?.title ?? node.title, body: written?.body ?? '', ...(docId === undefined ? {} : { docId }) }];
    });
  }
  const excluded = new Set(input.excluded ?? []);
  const kept = (nodes: readonly PreviewNode[]): PreviewNode[] => nodes.flatMap((node) => (excluded.has(node.id) || node.place === 'skip' ? [] : [node, ...kept(node.children ?? [])]));
  return kept(input.tree)
    .filter((node) => node.body !== undefined)
    .map((node) => ({ node, title: node.title, body: writtenBody(node, input.helpers) }));
}

export function docxReviewEntries(input: DocxReviewInput): ReviewOutcome {
  const rejected = flattenTree(treeOf(splitImport(input.review.rejected, input.rules, { labels: splitLabels() }), input.pictures)).filter((node) => node.body !== undefined);
  const holderOf = new Array<number>(input.review.rejected.blocks.length).fill(-1);
  for (const [at, node] of rejected.entries()) for (let block = node.startBlock; block <= node.endBlock; block += 1) holderOf[block] = at;
  const entries: ReviewEntryToWrite[] = [];
  const omitted: ReviewOmitted[] = [];
  let suggestions = 0;
  let comments = 0;
  for (const document of documentsOf(input)) {
    const { node } = document;
    const counterpart = counterpartOf(node, rejected, holderOf, input.review.alignment);
    if (counterpart.kind === 'ambiguous') {
      omitted.push({ nodeId: node.id, title: document.title, reasons: [{ kind: 'no-counterpart' }] });
      continue;
    }
    const owns = (place: DocxReviewPlace): boolean =>
      place.blockIndex === undefined ? counterpart.kind === 'paired' && within(counterpart.node, place.rejectedBlockIndex) : within(node, place.blockIndex);
    const ownedComments = input.review.comments.filter(owns);
    // The import stores the pictures under their own paths: both bodies are written that way before they are diffed, and a body
    // the stored one does not match is one this derivation cannot read.
    const stored = document.docId === undefined ? undefined : input.storedBodies?.get(document.docId);
    const paths = stored === undefined ? new Map<string, string>() : picturePathsOf(document.body, stored);
    const acceptedBody = input.helpers.rewritePictureRefs(document.body, paths).body;
    const rejectedBody = counterpart.kind === 'inserted' ? '' : input.helpers.rewritePictureRefs(writtenBody(counterpart.node, input.helpers), paths).body;
    if (stored !== undefined && (acceptedBody !== stored || unplacedPicture(rejectedBody, acceptedBody))) {
      omitted.push({ nodeId: node.id, title: document.title, reasons: [{ kind: 'unmatched' }] });
      continue;
    }
    // A change record that names no words places nothing; the two bodies are all the derivation needs.
    const changes: ReviewChangeSource[] = input.review.changes
      .filter(owns)
      .map(({ change }) => change)
      .filter((change) => change.text !== '');
    const sources = commentSources(node, input.blocks, acceptedBody, paths, input.helpers, ownedComments);
    const derived = deriveReview(acceptedBody, rejectedBody, changes, sources.placed);
    // A pair the review package would not read keeps no comment either: every comment of the document is left out.
    const dropped = derived.refused !== null ? ownedComments.length : sources.unplaced + derived.droppedComments;
    const reasons: ReviewOmission[] = [];
    if (derived.entry === null) {
      reasons.push(derived.refused === null ? { kind: 'nothing-pending' } : { kind: 'refused', reason: derived.refused });
    } else {
      suggestions += derived.entry.suggestions.length;
      comments += derived.entry.comments.length;
      if (document.docId !== undefined) entries.push({ docId: document.docId, entry: derived.entry });
    }
    if (dropped > 0) reasons.push({ kind: 'comments-dropped', count: dropped });
    if (reasons.length > 0) omitted.push({ nodeId: node.id, title: document.title, reasons });
  }
  return { entries, omitted, kept: { suggestions, comments } };
}
