/**
 * The Word reader public result shapes (#279): what a `.docx` read returns — the import document, its
 * metadata, tracked-change and dropped-feature counts, the notes kept from deletions and remote pictures — and the
 * error kinds it refuses with. Types only; state.ts collects the walk and reader.ts returns these.
 */

import type { ImportDocument } from '@caotang/import-core';

export type TrackedMode = 'accept' | 'reject' | 'keep';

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
}

export type DocxError =
  | { kind: 'not-docx' }
  | { kind: 'archive'; message: string }
  | { kind: 'not-xml'; message: string }
  | { kind: 'empty'; message?: string };

export type DocxResult = { ok: true; value: DocxImport } | { ok: false; error: DocxError };
