/**
 * The Word reader mutable walk state (#279): the counters and tables a document walk fills while it reads paragraphs,
 * runs, tables, notes and pictures, and the blank counters a batch merges into. Filled by reader.ts, written by
 * runs.ts and body.ts.
 */

import type { ImportAsset, ImportBlock, ImportComment, ImportFootnote, LossWarning } from '@caotang/import-core';

import type { DocxLevel, DocxNote, DocxRel, DocxStyle } from './parts.js';
import type { DocxChanges, DocxDropped, DocxOptions, DocxReviewChange, DocxReviewComment } from './types.js';

export const EMPTY_DROPPED: DocxDropped = { underline: 0, smallCaps: 0, fonts: 0, colours: 0, highlighting: 0, indents: 0, unsafeLinks: 0, textBoxes: 0, emf: 0, svg: 0, toc: 0 };
export const EMPTY_CHANGES: DocxChanges = { insertions: 0, deletions: 0, moves: 0, paragraphMarks: 0 };

export interface WalkState {
  options: Required<Pick<DocxOptions, 'tracked' | 'underlineAs' | 'images' | 'comments'>> & { unit: string | undefined; refPrefix: string };
  styles: Map<string, DocxStyle>;
  numbering: Map<string, DocxLevel[]>;
  rels: Map<string, DocxRel>;
  footnotes: Map<string, DocxNote>;
  endnotes: Map<string, DocxNote>;
  comments: Map<string, DocxNote>;
  blocks: ImportBlock[];
  losses: LossWarning[];
  notes: ImportFootnote[];
  commentList: ImportComment[];
  assets: ImportAsset[];
  assetData: Map<string, Uint8Array>;
  imageTargets: Map<string, string>;
  /** Each picture this paragraph has produced, in the order its runs were read. */
  imagePlacements: { ref: string; alt: string }[];
  remoteImages: string[];
  changes: DocxChanges;
  dropped: DocxDropped;
  deletions: { blockIndex: number; text: string }[];
  sizes: number[];
  /** Each paragraph's own median run size, by the block index it will get. */
  paragraphSizes: Map<number, number>;
  /** A `w:br w:type="page"` inside the paragraph being read. */
  pageBreakInRuns: boolean;
  noteIndex: number;
  imageIndex: number;
  /** The comment ranges open at this point, by id, with the text they have anchored so far and the Markdown it stands in. */
  openComments: Map<string, { start: number; text: string; md: string }>;
  /** The blocks each source element of the body pushed, in document order: one range per paragraph or table, so the two walks of a review read can be lined up block by block (#439). */
  sourceBlocks: { from: number; to: number }[];
  /** Every tracked change, by the source element it sat in. Filled in `review` mode only (#439). */
  reviewChanges: { source: number; change: DocxReviewChange }[];
  /** Every comment with the passage it anchored, by the source element it sat in. Filled in `review` mode only (#439). */
  reviewComments: { source: number; comment: DocxReviewComment }[];
  /** The rejected walk of a review read (#439): the same file read with every change rejected, so the two texts differ only where a change says so. */
  reviewWalk: boolean;
  /** The fragment being read sits inside a tracked change, so a picture in it is refused (#439). */
  inChange: boolean;
  tocDepth: number;
}
