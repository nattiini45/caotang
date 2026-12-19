/**
 * The NovelCrafter reader's shapes (#292, epic #263): what a read returns — the manuscript document, per-file front
 * matter, codex entries, pictures and whatever was lost or left out — the manuscript a writer may pick beside the
 * zip, and the refusals a read can name. Kept apart so the entry reader, the archive views and the orchestrator take
 * only the shape they need.
 */

import type { ImportDocument } from '@caotang/import-core';
import type { MarkdownFileFacts } from '@caotang/import-markdown';

import type { NovelCrafterCodexEntry } from './codex.js';

export interface NovelCrafterImport {
  document: ImportDocument;
  /** Per-file front matter for the manuscript, keyed by the blocks' `sourceUnit`. */
  frontMatter: Record<string, MarkdownFileFacts>;
  title: string;
  /** Resolved picture bytes by asset ref (manuscript pictures and codex thumbnails). */
  assetData: Map<string, Uint8Array>;
  codex: readonly NovelCrafterCodexEntry[];
  /** What NovelCrafter keeps that the export does not carry. */
  lost: { progressions: number };
  /**
   * Markdown in the export that was left out because the writer picked a manuscript file beside the zip. Named, never
   * dropped silently: the picked file is the manuscript, and the export's own is reported.
   */
  leftOut: readonly string[];
  /**
   * Codex folders whose `entry.md` could not be read at all, so the whole entry is missing from the import. Named, never dropped
   * silently: the folder is in the export and the writer can see it there.
   */
  unreadable: readonly string[];
}

/**
 * A manuscript the writer picked beside the codex zip. NovelCrafter exports the two separately, so a full project arrives as
 * `novel.md` and `codex.zip`; the picked file becomes the manuscript and the zip still supplies the codex and any pictures.
 */
export interface NovelCrafterManuscript {
  /** The file's name as picked; it is the manuscript's source unit, so its front matter keys on it. */
  readonly path: string;
  readonly bytes: Uint8Array;
}

export type NovelCrafterError = { kind: 'empty' } | { kind: 'archive'; message: string };
export type NovelCrafterResult = { ok: true; value: NovelCrafterImport } | { ok: false; error: NovelCrafterError };
