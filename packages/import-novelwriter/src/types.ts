/**
 * The shapes a read novelWriter project takes (#294): the project, its parts, chapters and scenes, its codex rows,
 * Research documents, Archive and Trash documents, and the losses that name everything the format carries that Caotang
 * does not import. Shared by the reader and every module it composes; no DOM and no dependency.
 */

export type NovelWriterClass = 'NOVEL' | 'PLOT' | 'CHARACTER' | 'WORLD' | 'TIMELINE' | 'OBJECT' | 'ENTITY' | 'CUSTOM' | 'ARCHIVE' | 'TRASH' | 'TEMPLATE';

export interface NovelWriterProject {
  readonly name: string;
  readonly author?: string;
}

export interface NovelWriterScene {
  readonly id: string;
  readonly title: string;
  readonly synopsis: string;
  readonly body: string;
  readonly notes: readonly string[];
  readonly status?: string;
  readonly label?: string;
  readonly pov?: string;
  readonly expectedPresent: readonly string[];
  readonly locations: readonly string[];
}

export interface NovelWriterChapter {
  readonly id: string;
  readonly title: string;
  readonly synopsis: string;
  readonly scenes: readonly NovelWriterScene[];
}

export interface NovelWriterPart {
  readonly title?: string;
  readonly synopsis?: string;
  readonly chapters: readonly NovelWriterChapter[];
}

export interface NovelWriterCodexRow {
  readonly id: string;
  readonly tag: string;
  readonly name: string;
  readonly type: 'character' | 'location' | 'object' | 'lore';
  readonly aliases: readonly string[];
  readonly description?: string;
  readonly page: { readonly title: string; readonly body: string };
}

export interface NovelWriterResearch {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly kind: string;
}

export interface NovelWriterSkipped {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly reason: 'archive' | 'trash';
}

export interface NovelWriterLoss {
  readonly code: 'field' | 'shortcode';
  readonly subject?: 'shortcode' | 'unresolved-reference' | 'truncated' | 'inactive' | 'unclassified-note' | 'missing-document' | 'chapter-text' | 'ignored-text' | 'reference-notes' | 'footnote-reference' | 'alignment' | 'duplicate-tag';
  readonly title?: string;
  readonly value?: string;
  readonly detail?: string;
  readonly count?: number;
  readonly message?: string;
}

export interface NovelWriterImport {
  readonly project: NovelWriterProject;
  readonly parts: readonly NovelWriterPart[];
  readonly codex: readonly NovelWriterCodexRow[];
  readonly research: readonly NovelWriterResearch[];
  readonly skipped: readonly NovelWriterSkipped[];
  readonly losses: readonly NovelWriterLoss[];
}

export type NovelWriterError =
  | { readonly kind: 'not-novelwriter' }
  | { readonly kind: 'ambiguous-project' }
  | { readonly kind: 'bad-xml'; readonly message: string }
  | { readonly kind: 'too-large' }
  | { readonly kind: 'empty' };

export type NovelWriterResult = { readonly ok: true; readonly value: NovelWriterImport } | { readonly ok: false; readonly error: NovelWriterError };
