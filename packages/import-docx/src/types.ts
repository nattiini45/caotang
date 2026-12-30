/**
 * The Word reader public result shapes (#279): what a `.docx` read returns — the import document, its
 * metadata, tracked-change and dropped-feature counts, the notes kept from deletions and remote pictures — and the
 * error kinds it refuses with. Types only; state.ts collects the walk and reader.ts returns these.
 */

import type { ImportDocument } from '@caotang/import-core';

/**
 * What to do with insertions and deletions. `review` (#439) keeps the accepted text as the document and hands the
 * changes back beside it, so the import can store them as pending suggestions.
 */
export type TrackedMode = 'accept' | 'reject' | 'keep' | 'review';

export interface DocxOptions {
  /** What to do with insertions and deletions. `accept` by default. */
  tracked?: TrackedMode;
  /** Underline as italics (the default), or dropped and counted. */
  underlineAs?: 'italic' | 'none';
  /** Bring the pictures in. On by default. */
  images?: boolean;
  /** Comments as scene notes. On by default. */
  comments?: boolean;
  /** `Signals.sourceUnit` for a file in a batch. */
  unit?: string;
  /** The picture refs' namespace, so two files' pictures never share a ref. */
  refPrefix?: string;
}

export interface DocxChanges {
  insertions: number;
  deletions: number;
  moves: number;
  /** Paragraph marks that were inserted or deleted: counted, never merged. */
  paragraphMarks: number;
}

export interface DocxDropped {
  underline: number;
  smallCaps: number;
  fonts: number;
  colours: number;
  highlighting: number;
  indents: number;
  unsafeLinks: number;
  textBoxes: number;
  /** EMF or WMF pictures, listed and skipped. */
  emf: number;
  /** SVG pictures, refused by the registry's rule. */
  svg: number;
  /** Paragraphs of a generated table of contents, kept out of the chapters. */
  toc: number;
}

/** One tracked change as the file wrote it: the Markdown fragment, who made it and when. */
export interface DocxReviewChange {
  kind: 'insert' | 'delete';
  /** The fragment as it stands in the block's Markdown, so a stored suggestion reads back to the same text. */
  text: string;
  author?: string;
  /** ISO-8601 as Word wrote it; absent when the change carries no date. */
  date?: string;
}

/** One comment as the file wrote it, with the passage it was anchored to. */
export interface DocxReviewComment {
  text: string;
  /** The anchored passage as it stands in the block's Markdown; empty when the comment anchored nothing. */
  anchor: string;
  author?: string;
  date?: string;
}

/**
 * How the two walks of a review read line up (#439): every block of one walk with the block of the other that came from
 * the same paragraph or table, or `-1` where that walk holds no block for it — a whole paragraph a tracked change
 * deleted or inserted. Both walks read the same elements in the same order, so the pairing is exact, never guessed.
 */
export interface DocxReviewAlignment {
  /** By rejected block: the accepted block that came from the same source element, or `-1`. */
  acceptedOfRejected: number[];
  /** By accepted block: the rejected block that came from the same source element, or `-1`. */
  rejectedOfAccepted: number[];
}

/**
 * Where a change or a comment sits (#439): the block its paragraph produced in the accepted document, or — when a
 * tracked change deleted the whole paragraph, so the accepted document holds no block for it — the block of the
 * rejected document, where the words still stand.
 */
export interface DocxReviewPlace {
  /** The block of the accepted document its paragraph produced; absent when a tracked change deleted the whole paragraph. */
  blockIndex?: number;
  /** The block of the rejected document its paragraph produced; present only when the accepted document holds none. */
  rejectedBlockIndex?: number;
}

/**
 * What `review` mode reads beside the document (#439): the same file with every tracked change rejected, every change
 * and comment with the block it sits in, and the two walks lined up block by block. The import stores the accepted
 * document and derives a pending review from the pair.
 */
export interface DocxReview {
  /** The document as a reader who rejected every change sees it. */
  rejected: ImportDocument;
  changes: (DocxReviewPlace & { change: DocxReviewChange })[];
  comments: (DocxReviewPlace & { comment: DocxReviewComment })[];
  alignment: DocxReviewAlignment;
}

export interface DocxImport {
  document: ImportDocument;
  title: string;
  author: string;
  language: string;
  assetData: Map<string, Uint8Array>;
  changes: DocxChanges;
  dropped: DocxDropped;
  /** Deletions kept for the notes, in `keep` mode, by the block they sat in. */
  deletions: { blockIndex: number; text: string }[];
  remoteImages: string[];
  /** Present only in `review` mode. */
  review?: DocxReview;
}

export type DocxError =
  | { kind: 'not-docx' }
  | { kind: 'archive'; message: string }
  | { kind: 'not-xml'; message: string }
  | { kind: 'empty'; message?: string };

export type DocxResult = { ok: true; value: DocxImport } | { ok: false; error: DocxError };
