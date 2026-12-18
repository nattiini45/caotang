/**
 * The TextBundle reader public result shapes (#282): the detected app, the notices and per-note descriptors a read
 * returns, the import with its document and assets, the errors it refuses with and its options. Types only; index.ts
 * fills them and bundles.ts supplies the per-bundle data.
 */

import type { ImportDocument } from '@caotang/import-core';
import type { MarkdownFileFacts } from '@caotang/import-markdown';

export type TextBundleApp = 'ulysses' | 'bear' | 'ia-writer' | 'generic';

/** What the app mapping did, as codes the preview names in the writer's language (the package carries no words). */
export type TextBundleNotice =
  | { kind: 'ulysses-comments'; count: number }
  | { kind: 'bear-tags'; count: number }
  | { kind: 'ia-authorship' }
  | { kind: 'ia-content-blocks'; count: number }
  | { kind: 'ia-csv'; count: number }
  | { kind: 'ia-block-missing'; paths: readonly string[] }
  | { kind: 'ia-block-unsupported'; paths: readonly string[] }
  | { kind: 'bear-dates'; count: number }
  | { kind: 'fountain-bundles'; count: number };

/** One note of a many-bundle container: a Bear backup's note, a Ulysses group's sheet. */
export interface TextBundleNote {
  /** The bundle's folder in the archive, e.g. `Bear Notes/ABC.textbundle`. */
  readonly path: string;
  readonly title: string;
  /** Bear tags, in the order the note wrote them. */
  readonly keywords: readonly string[];
  /** The note's own front-matter facts key (its `text.md` path). */
  readonly unit: string;
  /** Whether this bundle's body is Markdown or a Fountain script. */
  readonly kind: 'markdown' | 'fountain';
  /** ISO dates from `info.json`, when the app wrote them. The project has no date field; the preview keeps them as a note line. */
  readonly created?: string;
  readonly modified?: string;
}

export interface TextBundleImport {
  document: ImportDocument;
  frontMatter: Record<string, MarkdownFileFacts>;
  title: string;
  assetData: Map<string, Uint8Array>;
  app: TextBundleApp;
  notices: TextBundleNotice[];
  /** Every bundle the container holds, in import order. One entry for a lone TextBundle. */
  bundles: readonly TextBundleNote[];
  /** `single` for one bundle, `bear-backup` for a `.bear2bk`, `group` for a Ulysses group or any other many-bundle container. */
  container: 'single' | 'bear-backup' | 'group';
}

export type TextBundleError =
  | { kind: 'no-text' }
  | { kind: 'fountain'; text: string }
  | { kind: 'ask-encoding' }
  | { kind: 'too-large'; bytes: number; limit: number }
  | { kind: 'too-many-lines'; lines: number; limit: number }
  | { kind: 'archive'; message: string };

export type TextBundleResult = { ok: true; value: TextBundleImport } | { ok: false; error: TextBundleError };

export interface TextBundleReadOptions {
  /** The chooser's file name ended in `.bear2bk`, the only signal a zip of one Bear note carries outside its bytes. */
  readonly bearBackup?: boolean;
}

export type TextBundleInspection = { readonly kind: 'markdown' } | { readonly kind: 'fountain'; readonly text: string };
