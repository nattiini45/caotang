/**
 * The shapes a read Obsidian vault takes (#281): the manuscript document, its per-file front matter, the codex notes
 * classified from the vault, the Longform drafts, the unlisted and missing scene lists, the count of resolved syntax
 * and the refusal a vault with no readable note gives. Shared by the reader and every module it composes.
 */

import type { ImportDocument } from '@caotang/import-core';
import type { MarkdownFileFacts } from '@caotang/import-markdown';

import type { LongformIndex } from './longform.js';
import type { CodexType } from './vault.js';

export interface ObsidianCodexNote {
  readonly path: string;
  readonly name: string;
  readonly type: CodexType;
  readonly aliases: readonly string[];
  readonly keywords: readonly string[];
  readonly body: string;
  /** Outgoing relations named by link properties, by the linked note name. */
  readonly relations: readonly { readonly target: string }[];
}

export interface ObsidianOptions {
  /** The Longform draft to read; absent or unknown, the highest draft. */
  readonly draftNumber?: number;
  /** Bring scenes the index does not list in under one `Unlisted scenes` heading. */
  readonly unlisted?: boolean;
}

export interface ObsidianImport {
  document: ImportDocument;
  frontMatter: Record<string, MarkdownFileFacts>;
  title: string;
  assetData: Map<string, Uint8Array>;
  codex: readonly ObsidianCodexNote[];
  longform: LongformIndex | null;
  /** Every Longform index the vault holds, so the preview can offer the drafts. */
  drafts: readonly LongformIndex[];
  /** Manuscript notes the chosen Longform index does not list. */
  unlisted: readonly string[];
  /** Index-listed scene titles no note in the vault resolves. */
  missing: readonly string[];
  /** Whether those unlisted scenes were imported in this read. */
  unlistedImported: boolean;
  /** Notes left out without importing: `.obsidian/`, `.trash/`, templates, `.canvas`, `.base`. */
  skipped: readonly string[];
  /** How much Obsidian syntax the reader resolved, for the report. */
  resolved: { wikilinks: number; highlights: number; callouts: number; blockIds: number; dataview: number; comments: number };
}

export type ObsidianError = { kind: 'no-markdown' } | { kind: 'archive'; message: string };
export type ObsidianResult = { ok: true; value: ObsidianImport } | { ok: false; error: ObsidianError };
