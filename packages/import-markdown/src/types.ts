/**
 * The Markdown reader public result shapes (#280): per-file front-matter facts, the import with its assets and
 * remote images, the refusals it returns and the options a read accepts. Types only; index.ts fills them and
 * frontmatter.ts supplies the scene facts they carry.
 */

import type { ImportDocument } from '@caotang/import-core';
import type { DecodableEncoding } from '@caotang/store/encoding';

import type { MarkdownSceneFacts } from './frontmatter.js';

/** The front-matter facts for one source file, keyed by its `sourceUnit`. */
export interface MarkdownFileFacts {
  scene: MarkdownSceneFacts;
  notes: string;
}

export interface MarkdownImport {
  document: ImportDocument;
  /** Per-file front matter, keyed by the blocks' `sourceUnit`. */
  frontMatter: Record<string, MarkdownFileFacts>;
  /** The import's title: the first file's `title`, else the folder/file name. */
  title: string;
  /** Resolved picture bytes by asset ref, for the picture pipeline (empty for a lone file). */
  assetData: Map<string, Uint8Array>;
  /** Each picture token's original target in the source, so a container can resolve its bytes. */
  imageTargets: Map<string, string>;
  /** Every http(s) picture address the source named. They are listed and never downloaded in this import. */
  remoteImages: readonly string[];
  /** Archive members that are neither Markdown nor pictures, macOS/Finder residue apart. */
  leftOut: readonly string[];
}

export type MarkdownError =
  | { kind: 'ask-encoding'; suggested: DecodableEncoding | undefined }
  | { kind: 'too-large'; bytes: number; limit: number }
  | { kind: 'too-many-lines'; lines: number; limit: number }
  | { kind: 'no-markdown' }
  | { kind: 'archive'; message: string };

export type MarkdownResult = { ok: true; value: MarkdownImport } | { ok: false; error: MarkdownError };

export interface MarkdownReadOptions {
  encoding?: DecodableEncoding;
  /** Keeps this file's picture tokens apart from another's when a caller merges several files into one document. */
  tokenNamespace?: string;
  /**
   * Turn a picture whose bytes this read cannot carry into its alt text and a named loss. Archives always do this; a lone file
   * does it only when asked, because a container reader (TextBundle) may resolve the token itself.
   */
  dropUnresolved?: boolean;
}
