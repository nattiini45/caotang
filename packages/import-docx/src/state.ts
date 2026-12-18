/**
 * The Word reader mutable walk state (#279): the counters and tables a document walk fills while it reads paragraphs,
 * runs, tables, notes and pictures, and the blank counters a batch merges into. Filled by reader.ts, written by
 * runs.ts and body.ts.
 */

import type { ImportAsset, ImportBlock, ImportComment, ImportFootnote, LossWarning } from '@caotang/import-core';

import type { DocxLevel, DocxNote, DocxRel, DocxStyle } from './parts.js';
import type { DocxChanges, DocxDropped, DocxOptions } from './types.js';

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
  /** The comment ranges open at this point, by id, with the text they have anchored so far. */
  openComments: Map<string, { start: number; text: string }>;
  tocDepth: number;
}
