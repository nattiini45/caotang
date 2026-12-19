/**
 * The AO3 reader's shapes (#297, epic #263): what a work download becomes — its document, its preface metadata as
 * keywords and notes, its pictures and its losses — and the refusals a read can name. Kept apart from the reader so
 * the HTML reader, the EPUB reader and the note placement each take only the shape they need.
 */

import type { ImportDocument } from '@caotang/import-core';
import type { EpubChapter, EpubMatter } from '@caotang/import-epub';
import type { HtmlDropped } from '@caotang/import-html';

import type { Ao3Meta } from './preface.js';

/** A piece of the preface, placed at the block it sat before so the preview can attach it to the right node. */
export interface Ao3Note {
  blockIndex: number;
  kind: 'work-summary' | 'work-notes' | 'chapter-summary' | 'chapter-notes' | 'end-notes';
  text: string;
}

export interface Ao3Import {
  document: ImportDocument;
  title: string;
  meta: Ao3Meta;
  /** Every tag, deduplicated: the keywords the import offers (the preview lists what a scene cannot hold). */
  keywords: string[];
  summary: string;
  seriesNote: string;
  notes: Ao3Note[];
  assetData: Map<string, Uint8Array>;
  remoteImages: string[];
  dropped: HtmlDropped;
  /** The EPUB download's own chapter titles, by unit; empty for the HTML download, whose headings name the chapters. */
  chapters: EpubChapter[];
  matter: EpubMatter[];
  format: 'html' | 'epub';
}

export type Ao3Error =
  | { kind: 'not-ao3' }
  | { kind: 'ask-encoding' }
  | { kind: 'too-large' }
  | { kind: 'not-xml'; message: string }
  | { kind: 'archive'; message: string }
  | { kind: 'drm'; message: string }
  | { kind: 'no-opf' }
  | { kind: 'empty' };

export type Ao3Result = { ok: true; value: Ao3Import } | { ok: false; error: Ao3Error };
