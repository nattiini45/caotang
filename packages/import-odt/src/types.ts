/**
 * The OpenDocument reader public result shapes (#298): what an `.odt` or flat `.fodt` read returns — the
 * import document, its metadata, tracked-change and dropped-feature counts, the notes kept from deletions and remote
 * pictures — and the error kinds it refuses with. Types only; state.ts collects the walk and reader.ts returns these.
 */

import type { ImportDocument } from '@caotang/import-core';

export type OdtTrackedMode = 'accept' | 'reject' | 'keep';

export interface OdtOptions {
  tracked?: OdtTrackedMode;
  underlineAs?: 'italic' | 'none';
  images?: boolean;
  comments?: boolean;
  unit?: string;
  refPrefix?: string;
}

export interface OdtChanges {
  insertions: number;
  deletions: number;
}

export interface OdtDropped {
  underline: number;
  fonts: number;
  colours: number;
  indents: number;
  unsafeLinks: number;
  textBoxes: number;
  svg: number;
  otherPictures: number;
}

export interface OdtImport {
  document: ImportDocument;
  title: string;
  author: string;
  language: string;
  assetData: Map<string, Uint8Array>;
  changes: OdtChanges;
  dropped: OdtDropped;
  deletions: { blockIndex: number; text: string }[];
  remoteImages: string[];
}

export type OdtError = { kind: 'not-odt' } | { kind: 'archive'; message: string } | { kind: 'not-xml'; message: string } | { kind: 'empty' };
export type OdtResult = { ok: true; value: OdtImport } | { ok: false; error: OdtError };
