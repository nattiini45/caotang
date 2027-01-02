/**
 * The shared import preview's model (import-preview.md, issue #267): what every structured import shows before anything is written,
 * the writer's corrections to it, and the one `binder.importTree` command it commits. Pure: no React, no DOM, no store writes.
 *
 * **Readers plug in through a source.** The dialog never parses. A source (`ImportPreviewSource`) has already read its file (in a
 * `'self'` Worker where the format needs one) and answers one question again and again: given these rule chips and these manual
 * splits, what is the proposed tree? The splitter of #266 is one such source's answer; the Twee import is another. So the dialog's
 * rule chips, options and fields are the source's own, and the dialog draws them, keeps the writer's edits, and commits.
 *
 * **Rules first, manual edits second** (import-preview.md §3). A chip change re-runs `source.plan`; the manual splits ride along as
 * overrides by block index, and the binder edits (rename, exclude, reorder) are applied after, by node id. The dialog asks before it
 * drops them.
 */

/* lingui-set comment="The import preview's notices and sentences. Interpolated values: words, partCount, chapters, scenes, images, comments, footnotes and codexRows are counts; megabytes and kilobytes are sizes; label and host name a download option; title, rowName and name are node or row names; documents and folders are the import's own counts; fileName is the file's name." */

import { plural, t } from '@lingui/core/macro';

import type { ImportTreeNode } from '@caotang/bus';
import type { ReviewEntry } from '@caotang/review';
import type { canonicalizeBody, canonicalizeBodyWithWarnings } from '@caotang/editor';
import type { importScanSentence, scanImport } from '@caotang/harness';
import type { keepsImportedBody, rewritePictureRefs } from '@caotang/store';

import { formatCount } from '../i18n/locale.js';
import type { ProjectSession } from '../app/session.js';
import type { CommitPlan } from './commit.js';
import { flattenTree } from './shape.js';

/**
 * The package functions the model calls, handed in rather than imported (helpers.ts builds the one set the app uses). The dialog and
 * this model load in a lazy chunk; importing `@caotang/harness` or `@caotang/store` here made the bundler split the package roots out
 * of the entry into a shared chunk of their own. The entry already holds both, so the host passes them down.
 */
export interface PreviewHelpers {
  readonly scanImport: typeof scanImport;
  readonly importScanSentence: typeof importScanSentence;
  readonly keepsImportedBody: typeof keepsImportedBody;
  /** A body's `import:` picture targets replaced by the paths `binder.importTree` stores them under, and the offset map that goes with them. */
  readonly rewritePictureRefs: typeof rewritePictureRefs;
  readonly canonicalizeBody: typeof canonicalizeBody;
  readonly canonicalizeBodyWithWarnings: typeof canonicalizeBodyWithWarnings;
}

// ---------------------------------------------------------------------------------------------------------------------------
// What a source hands the dialog
// ---------------------------------------------------------------------------------------------------------------------------

/** A node of the proposed tree. Folders have children; documents have a body. Ids are stable for one input (`chapter-12`). */
export interface PreviewNode {
  readonly id: string;
  readonly role: 'part' | 'chapter' | 'scene' | 'text' | 'front' | 'back' | 'container';
  readonly title: string;
  /** The first block of the node in the text pane, and the last (inclusive). */
  readonly startBlock: number;
  readonly endBlock: number;
  readonly words: number;
  readonly children?: readonly PreviewNode[];
  /** Caotang-dialect Markdown. Images are `![alt](import:…)`, the refs of `pictures()`. */
  readonly body?: string;
  readonly notes?: string;
  readonly synopsis?: string;
  readonly keywords?: readonly string[];
  /** The node's kind: a document is a screenplay, an AV script or a comic script; a folder is a show or a storyboard. Absent: prose, or a plain folder. */
  readonly kind?: 'screenplay' | 'av-script' | 'comic-script' | 'show' | 'storyboard';
  /** Kept in the binder but left out of compiles (a Scrivener non-compile item). */
  readonly excludeFromCompile?: boolean;
  /** Timeline declarations a scene starts with (CSV/TSV timeline import). */
  readonly sceneMeta?: ImportTreeNode['sceneMeta'];
  /** Where a top-level node goes. Front and back matter offer `skip` (kept out, and the report says so); a source whose import belongs in Research (a Bear backup) sets `research` on its top-level nodes. */
  readonly place?: 'manuscript' | 'research' | 'skip';
  /** The source's own fields (front-matter keys, CSV columns), mapped by the writer in the Fields section. */
  readonly fields?: Readonly<Record<string, string | readonly string[]>>;
}

/** Why a split is where it is, shown on its ✂ marker ("Heading 1", "scene break \"* * *\"", "Page break + \"CHAPTER TWO\""). */
export interface PreviewMarker {
  readonly blockIndex: number;
  readonly kind: 'part' | 'chapter' | 'scene' | 'back-matter';
  readonly reason: string;
}

/** One unit of the text pane: a paragraph, a heading, a break, a picture. */
export interface PreviewBlock {
  readonly kind: 'heading' | 'para' | 'break' | 'image' | 'pagebreak' | 'other';
  readonly text: string;
}

export interface PreviewLoss {
  readonly message: string;
  readonly count?: number;
  readonly blockIndex?: number;
}

/** A sanity flag ("Chapter 2 is 26,000 words with no scene breaks"), with a one-click fix when one is obvious. */
export interface PreviewFlag {
  readonly message: string;
  readonly nodeId?: string;
  readonly fix?: { readonly label: string; readonly overrides: Partial<PreviewOverrides> };
}

export interface PreviewCounts {
  readonly words: number;
  readonly parts: number;
  readonly chapters: number;
  readonly scenes: number;
  readonly images: number;
  readonly comments: number;
  readonly footnotes: number;
}

export interface PreviewPlan {
  readonly blocks: readonly PreviewBlock[];
  readonly markers: readonly PreviewMarker[];
  readonly tree: readonly PreviewNode[];
  readonly counts: PreviewCounts;
  readonly losses: readonly PreviewLoss[];
  readonly flags: readonly PreviewFlag[];
  /** Manuscript-root word goals the source proposes (Scrivener's project target). */
  readonly goals?: readonly { readonly target: number; readonly deadline?: string }[];
  /** A writer-facing reason this proposal cannot be committed at all; the dialog keeps Import disabled while it is present. */
  readonly refusal?: string;
}

/** Manual splits by block index, applied by the source after its rules (#266's `SplitOverrides`). */
export interface PreviewOverrides {
  readonly noSplit: readonly number[];
  readonly sceneAt: readonly number[];
  readonly chapterAt: readonly number[];
}

/** A rule chip: "Chapters at [Heading 1 (24) ▾]". */
export interface PreviewChip {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

/** A reader option: "Accept tracked changes", "Comments → scene notes (12)", "Import images (3, 2.1 MB)". */
export interface PreviewOption {
  readonly id: string;
  readonly label: string;
  readonly checked: boolean;
  readonly detail?: string;
  /** A network step (decision 10): always off until the writer turns it on, and the label names the host, the count and the size. */
  readonly network?: { readonly host: string; readonly count: number; readonly bytes: number };
}

/** A source field the writer maps: a front-matter key, a CSV column. */
export interface PreviewField {
  readonly key: string;
  readonly count: number;
  readonly samples: readonly string[];
  /** The source's guess; `ignore` when it has none. */
  readonly suggested?: FieldTarget;
}

export type FieldTarget = 'synopsis' | 'keywords' | 'status' | 'label' | 'notes' | 'pov' | 'day' | 'ignore';
export const FIELD_TARGETS: readonly FieldTarget[] = ['synopsis', 'keywords', 'status', 'label', 'notes', 'pov', 'day', 'ignore'];

/** A codex row the source found (a Characters folder, a cast list, a CSV row). */
export interface PreviewCodexRow {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly description?: string;
  /** The passage that names it, in the imported text: the first document (or this node) that holds the quote. */
  readonly cite?: { readonly nodeId?: string; readonly quote: string };
  /** The row's full text as a Research page, when the source has one. */
  readonly page?: { readonly title: string; readonly body: string };
  /** The source's own words for it (a Kanka module, a tag), offered as the entry's keywords. */
  readonly keywords?: readonly string[];
  /** Other names the source used for the same thing. */
  readonly aliases?: readonly string[];
  /** The include policy the source asks for: a private entity is `'manual'`, never detected into a prompt. */
  readonly includePolicy?: string;
  /** The answer the row starts with when the source makes it opt-in rather than automatic (Final Draft's optional seeds). */
  readonly initialAction?: 'import' | 'skip';
  /** Picture refs (`import:…`) the entry uses as visual references after the import stores them. */
  readonly visualRefs?: readonly string[];
  /** Outgoing typed relations to other rows, by their source names (Scapple arrows). */
  readonly relations?: readonly { readonly target: string; readonly targetRowId?: string }[];
  /** Preview node ids of imported research documents this entry also attaches to. */
  readonly attachmentNodes?: readonly string[];
  /** The row is a named entry even when no imported document quotes it (a Final Draft SmartType seed). */
  readonly allowUnattached?: boolean;
  /**
   * The row's page is its own text and is created even when the name also appears in the imported documents (a Kanka entity,
   * whose name is in the world-history index). Without it, a name found in the tree is cited there and no page is made.
   */
  readonly preferPage?: boolean;
}

export interface PreviewPicture {
  readonly ref: string;
  readonly name: string;
  readonly bytes: number;
  readonly alt?: string;
  readonly data: () => Uint8Array;
}

export interface PreviewSettings {
  readonly chips: Readonly<Record<string, string>>;
  readonly options: Readonly<Record<string, boolean>>;
}

/** A list the source adds to the report (the Twee import's "What the import does", "Warnings"). */
export interface PreviewReportList {
  readonly heading: string;
  readonly label: string;
  readonly lines: readonly string[];
}

/** What the commit hands a source that writes on its own (the Twee import's `dialogue.importInk`). */
export interface CustomCommit {
  /** `message` is the completion sentence the dialog reports, or carries into the project the import opens. */
  (plan: PreviewPlan, session: ProjectSession): Promise<{ readonly ok: true; readonly message?: string } | { readonly ok: false; readonly message: string }>;
}

/** One document's pending review, written with `review.set` after the tree's one command (review.md, issue #439). */
export interface ReviewEntryToWrite {
  readonly docId: string;
  readonly entry: ReviewEntry;
}

/** What the dialog hands a source that read something beside the document it imports (Word's tracked changes and comments). */
export interface ReviewInput {
  readonly plan: PreviewPlan;
  readonly settings: PreviewSettings;
  readonly overrides: PreviewOverrides;
  /** The nodes the writer left out of the import. */
  readonly excluded: readonly string[];
  readonly helpers: PreviewHelpers;
}

/** What it hands such a source once the tree is written. */
export interface ReviewEntriesInput extends ReviewInput {
  readonly commit: CommitPlan;
  /** The ids `binder.importTree` made, in the order of the commit's nodes. */
  readonly createdIds: readonly string[];
  /** The body each created document holds after the import, by id: `binder.importTree` stores the pictures under their own paths. */
  readonly storedBodies: ReadonlyMap<string, string>;
}

/** Why a document the import made holds no pending review, or fewer comments than the file had. */
export type ReviewOmission =
  /** The rejected text could not be paired with the document: a change to a heading or a paragraph mark split the two plans differently. */
  | { readonly kind: 'no-counterpart' }
  /** The two bodies are alike and no comment is left to place. */
  | { readonly kind: 'nothing-pending' }
  /** The pair could not be diffed, or a cap would be exceeded. */
  | { readonly kind: 'refused'; readonly reason: 'too-long' | 'caps' }
  /** Comments whose passage could not be found in the body the import wrote; they are scene notes only. */
  | { readonly kind: 'comments-dropped'; readonly count: number }
  /** The import stored a body this derivation cannot read. */
  | { readonly kind: 'unmatched' };

/** One document's share of what an import could not keep as a pending review. */
export interface ReviewOmitted {
  readonly nodeId: string;
  readonly title: string;
  readonly reasons: readonly ReviewOmission[];
}

/** What a source's derivation answers with: the pending review of each document that has one, and what it could not keep. */
export interface ReviewOutcome {
  /** The pending review of each document that has one, written with `review.set` after the tree's one command. */
  readonly entries: readonly ReviewEntryToWrite[];
  /** What was not kept, by document and by reason. */
  readonly omitted: readonly ReviewOmitted[];
  /** How many suggestions and comments the entries hold, in all. */
  readonly kept: { readonly suggestions: number; readonly comments: number };
}

/** What such a source answers the dialog with: the derivation, and what it could not keep in the source's own words. */
export interface ReviewEntries extends ReviewOutcome {
  /** One sentence for each kind of review the import skipped, for the completion. */
  readonly skipped: readonly string[];
}

/** Text a reader kept out of the blocks that the injection scan still reads (RTF hidden text, link targets), with what it is. */
export interface ScanExtra {
  /** Where the text is, as the report names it ("hidden text"). */
  readonly label: string;
  readonly text: string;
}

export interface ImportPreviewSource {
  readonly fileName: string;
  /** The dialog's title: "Import “The Lighthouse Keeper.docx”". */
  readonly title: string;
  /** One sentence above the header, when the source has something to say first. */
  readonly intro?: string;
  /** Reads the file. Called once, before anything else, with a progress line and a cancel. */
  load?(progress: (text: string) => void, signal: AbortSignal): Promise<void>;
  /**
   * Ensures the document for these settings is read, off the main thread where the reader runs in a Worker (#390). The dialog calls
   * it before planning whenever the reader's chips or options change; a source that caches by its own read key returns at once when
   * the settings are already read. `plan` then reads the cached document synchronously.
   */
  prepare?(settings: PreviewSettings, signal: AbortSignal): Promise<void>;
  /** Whether `prepare` would return at once for these settings (the document is already read). Lets the dialog skip a reading flash. */
  prepared?(settings: PreviewSettings): boolean;
  /** Releases the source's reader (its Worker) when the preview closes. */
  dispose?(): void;
  /** Where this source itself puts the import for these settings; the dialog names it instead of offering a misleading manuscript target. */
  fixedDestination?(settings: PreviewSettings): 'research' | undefined;
  chips(): readonly PreviewChip[];
  options(): readonly PreviewOption[];
  plan(settings: PreviewSettings, overrides: PreviewOverrides): PreviewPlan;
  fields?(): readonly PreviewField[];
  /** A source-specific rows preview (the CSV/TSV import's first twenty rows). A column may carry the chip that edits its role. */
  grid?(settings: PreviewSettings): {
    readonly columns: readonly {
      readonly key: string;
      readonly label: string;
      readonly chipId?: string;
      readonly value?: string;
      readonly options?: readonly { readonly value: string; readonly label: string }[];
    }[];
    readonly rows: readonly (readonly string[])[];
  };
  codexRows?(settings?: PreviewSettings): readonly PreviewCodexRow[];
  pictures?(): readonly PreviewPicture[];
  /** Text outside the tree that the injection scan reads too (issue #54); its hits are listed by `label`. */
  scanExtra?(settings: PreviewSettings): readonly ScanExtra[];
  /** Title, author and language from the file's metadata. */
  metadata?(): { readonly title?: string; readonly author?: string; readonly language?: string };
  /** Hex colours the source knows for vocabulary values it may add (Scrivener label colours). */
  termColors?(): { readonly statuses?: Readonly<Record<string, string>>; readonly labels?: Readonly<Record<string, string>> };
  /** The lists the source adds to the report. A source that keeps something beside the document says what becomes of it here. */
  report?(plan: PreviewPlan, asked?: ReviewInput): readonly PreviewReportList[];
  importLabel?(plan: PreviewPlan, settings?: PreviewSettings): string;
  /** Writes the import itself, as one undo step. Absent: the dialog commits through `binder.importTree`. */
  readonly commit?: CustomCommit;
  /**
   * The pending review of the documents the import made, for a source that read something beside the document (Word's tracked changes
   * and comments, #439). The dialog writes each with `review.set` after the tree's one command; every other source has none.
   */
  reviewEntries?(input: ReviewEntriesInput): ReviewEntries;
  /** The id of the option that brings the pictures in; the pictures are left out when it is off. */
  readonly picturesOption?: string;
  /**
   * The tree is the source's to make and the writer only reads it (the Twee import's one container): no split, merge, rename,
   * reorder or exclude controls are shown.
   */
  readonly readOnly?: boolean;
}

// ---------------------------------------------------------------------------------------------------------------------------
// The header, the report and the scan
// ---------------------------------------------------------------------------------------------------------------------------

/** "84,212 words · 24 chapters · 71 scenes · 3 images · 12 comments · 9 footnotes · 4 codex rows": what was detected, zeros left out. */
export function headerLine(counts: PreviewCounts, codexRows: number): string {
  const { words, parts: partCount, chapters, scenes, images, comments, footnotes } = counts;
  const parts = [plural(words, { one: '# word', other: '# words' })];
  if (partCount > 0) parts.push(plural(partCount, { one: '# part', other: '# parts' }));
  parts.push(plural(chapters, { one: '# chapter', other: '# chapters' }), plural(scenes, { one: '# scene', other: '# scenes' }));
  if (images > 0) parts.push(plural(images, { one: '# image', other: '# images' }));
  if (comments > 0) parts.push(plural(comments, { one: '# comment', other: '# comments' }));
  if (footnotes > 0) parts.push(plural(footnotes, { one: '# footnote', other: '# footnotes' }));
  if (codexRows > 0) parts.push(plural(codexRows, { one: '# codex row', other: '# codex rows' }));
  return parts.join(' · ');
}

/** A network option's label (decision 10): the host, the count and the size, so the writer knows what leaves the machine. */
export function networkLabel(option: PreviewOption): string {
  if (option.network === undefined) return option.label;
  const { host, count, bytes } = option.network;
  const megabytes = formatCount(Math.round(bytes / 100_000) / 10);
  const kilobytes = formatCount(Math.max(1, Math.round(bytes / 1000)));
  const size = bytes >= 1_000_000 ? t`${megabytes} MB` : t`${kilobytes} kB`;
  const label = option.label;
  return t`${label} (downloads ${plural(count, { one: '# file', other: '# files' })}, about ${size}, from ${host})`;
}

/** The settings a source starts from. A network option starts off whatever the source says (decision 10). */
export function initialSettings(chips: readonly PreviewChip[], options: readonly PreviewOption[]): PreviewSettings {
  return {
    chips: Object.fromEntries(chips.map((chip) => [chip.id, chip.value])),
    options: Object.fromEntries(options.map((option) => [option.id, option.network === undefined ? option.checked : false])),
  };
}

/** One passage that reads like instructions to an AI, with where it is: the node's title. */
export interface InjectionRow {
  readonly nodeId: string;
  readonly where: string;
  readonly excerpt: string;
  readonly kind: string;
}

/**
 * The injection scan over every document of the tree, its notes and its synopsis (issue #54), located by node, and over the text the
 * reader kept outside the tree (`extra`), located by its label with no node. Nothing is changed by it.
 */
export function scanTree(tree: readonly PreviewNode[], helpers: PreviewHelpers, extra: readonly ScanExtra[] = []): { readonly total: number; readonly rows: readonly InjectionRow[]; readonly sentence: (name: string) => string | undefined } {
  const parts: { where: string; text: string }[] = [];
  const titles = new Map<string, string>();
  for (const node of flattenTree(tree)) {
    titles.set(node.id, node.title);
    if (node.body !== undefined) parts.push({ where: node.id, text: node.body });
    if (node.notes !== undefined && node.notes !== '') parts.push({ where: node.id, text: node.notes });
    if (node.synopsis !== undefined && node.synopsis !== '') parts.push({ where: node.id, text: node.synopsis });
  }
  const labels = new Map<string, string>();
  extra.forEach((part, index) => {
    const where = `extra:${index}`;
    labels.set(where, part.label);
    parts.push({ where, text: part.text });
  });
  const found = helpers.scanImport(parts);
  return {
    total: found.total,
    rows: found.hits.map((hit) => {
      const label = labels.get(hit.where);
      if (label !== undefined) return { nodeId: '', where: label, excerpt: hit.excerpt, kind: hit.kind };
      return { nodeId: hit.where, where: titles.get(hit.where) ?? hit.where, excerpt: hit.excerpt, kind: hit.kind };
    }),
    // The status line's sentence after the import, the one every import says (ScriptImport.tsx).
    sentence: (name) => helpers.importScanSentence(name, found),
  };
}

export * from './edits.js';
export * from './commit.js';
