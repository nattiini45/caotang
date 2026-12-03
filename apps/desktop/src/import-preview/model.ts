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

import { codexImportCommands, type ImportTreeCodexEntry, type ImportTreeNode, type ImportTreeParams } from '@caotang/bus';
import type { canonicalizeBody, canonicalizeBodyWithWarnings } from '@caotang/editor';
import type { importScanSentence, scanImport } from '@caotang/harness';
import type { keepsImportedBody } from '@caotang/store';

import { formatCount } from '../i18n/locale.js';
import type { ProjectSession } from '../app/session.js';

/**
 * The package functions the model calls, handed in rather than imported (helpers.ts builds the one set the app uses). The dialog and
 * this model load in a lazy chunk; importing `@caotang/harness` or `@caotang/store` here made the bundler split the package roots out
 * of the entry into a shared chunk of their own. The entry already holds both, so the host passes them down.
 */
export interface PreviewHelpers {
  readonly scanImport: typeof scanImport;
  readonly importScanSentence: typeof importScanSentence;
  readonly keepsImportedBody: typeof keepsImportedBody;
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
  report?(plan: PreviewPlan): readonly PreviewReportList[];
  importLabel?(plan: PreviewPlan, settings?: PreviewSettings): string;
  /** Writes the import itself, as one undo step. Absent: the dialog commits through `binder.importTree`. */
  readonly commit?: CustomCommit;
  /** The id of the option that brings the pictures in; the pictures are left out when it is off. */
  readonly picturesOption?: string;
  /**
   * The tree is the source's to make and the writer only reads it (the Twee import's one container): no split, merge, rename,
   * reorder or exclude controls are shown.
   */
  readonly readOnly?: boolean;
}

// ---------------------------------------------------------------------------------------------------------------------------
// The writer's edits
// ---------------------------------------------------------------------------------------------------------------------------

export interface PreviewEdits {
  readonly overrides: PreviewOverrides;
  /** New titles, by node id. */
  readonly titles: Readonly<Record<string, string>>;
  /** Left out of the import, by node id (and everything under it). */
  readonly excluded: readonly string[];
  /** A sibling order the writer chose, by parent id (`''` for the top level). */
  readonly order: Readonly<Record<string, readonly string[]>>;
}

export const NO_OVERRIDES: PreviewOverrides = { noSplit: [], sceneAt: [], chapterAt: [] };
export const NO_EDITS: PreviewEdits = { overrides: NO_OVERRIDES, titles: {}, excluded: [], order: {} };

/** How many manual edits the writer made: what a rule change asks before it drops. */
export function editCount(edits: PreviewEdits): number {
  const { noSplit, sceneAt, chapterAt } = edits.overrides;
  return noSplit.length + sceneAt.length + chapterAt.length + Object.keys(edits.titles).length + edits.excluded.length + Object.keys(edits.order).length;
}

function without(list: readonly number[], value: number): number[] {
  return list.filter((item) => item !== value);
}

/** `×` on a ✂ marker: the split at this block goes (a manual split is taken back; a rule's split is overridden). */
export function removeSplit(edits: PreviewEdits, blockIndex: number): PreviewEdits {
  const o = edits.overrides;
  if (o.sceneAt.includes(blockIndex) || o.chapterAt.includes(blockIndex)) {
    return { ...edits, overrides: { ...o, sceneAt: without(o.sceneAt, blockIndex), chapterAt: without(o.chapterAt, blockIndex) } };
  }
  return { ...edits, overrides: { ...o, noSplit: [...without(o.noSplit, blockIndex), blockIndex].sort((a, b) => a - b) } };
}

/** "+ split here" (a scene) or "+ chapter here", before this block. */
export function addSplit(edits: PreviewEdits, blockIndex: number, kind: 'scene' | 'chapter'): PreviewEdits {
  const o = edits.overrides;
  const noSplit = without(o.noSplit, blockIndex);
  const sceneAt = without(o.sceneAt, blockIndex);
  const chapterAt = without(o.chapterAt, blockIndex);
  if (kind === 'scene') sceneAt.push(blockIndex);
  else chapterAt.push(blockIndex);
  return { ...edits, overrides: { noSplit, sceneAt: sceneAt.sort((a, b) => a - b), chapterAt: chapterAt.sort((a, b) => a - b) } };
}

/** Merge a chapter (or part) with the next one: the next one's split goes. */
export function mergeWithNext(edits: PreviewEdits, tree: readonly PreviewNode[], nodeId: string): PreviewEdits {
  const siblings = siblingsOf(tree, nodeId);
  if (siblings === undefined) return edits;
  const at = siblings.findIndex((node) => node.id === nodeId);
  const next = siblings[at + 1];
  if (next === undefined) return edits;
  return removeSplit(edits, next.startBlock);
}

export function rename(edits: PreviewEdits, nodeId: string, title: string): PreviewEdits {
  const trimmed = title.trim();
  if (trimmed === '') return edits;
  return { ...edits, titles: { ...edits.titles, [nodeId]: trimmed } };
}

export function toggleExcluded(edits: PreviewEdits, nodeId: string): PreviewEdits {
  const excluded = edits.excluded.includes(nodeId) ? edits.excluded.filter((id) => id !== nodeId) : [...edits.excluded, nodeId];
  return { ...edits, excluded };
}

/** Move a node one place up or down among its siblings. */
export function move(edits: PreviewEdits, tree: readonly PreviewNode[], nodeId: string, by: -1 | 1): PreviewEdits {
  const shown = applyEdits(tree, edits);
  const parentId = parentOf(shown, nodeId) ?? '';
  const siblings = (parentId === '' ? shown : findNode(shown, parentId)?.children ?? []).map((node) => node.id);
  const at = siblings.indexOf(nodeId);
  const to = at + by;
  if (at < 0 || to < 0 || to >= siblings.length) return edits;
  const next = [...siblings];
  next.splice(at, 1);
  next.splice(to, 0, nodeId);
  return { ...edits, order: { ...edits.order, [parentId]: next } };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Reading the tree
// ---------------------------------------------------------------------------------------------------------------------------

export function findNode(tree: readonly PreviewNode[], id: string): PreviewNode | undefined {
  for (const node of tree) {
    if (node.id === id) return node;
    const found = findNode(node.children ?? [], id);
    if (found !== undefined) return found;
  }
  return undefined;
}

function siblingsOf(tree: readonly PreviewNode[], id: string): readonly PreviewNode[] | undefined {
  if (tree.some((node) => node.id === id)) return tree;
  for (const node of tree) {
    const found = siblingsOf(node.children ?? [], id);
    if (found !== undefined) return found;
  }
  return undefined;
}

function parentOf(tree: readonly PreviewNode[], id: string, parent: string | null = null): string | null | undefined {
  for (const node of tree) {
    if (node.id === id) return parent;
    const found = parentOf(node.children ?? [], id, node.id);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The tree as the writer sees it: the renames applied and the chosen order kept. Excluded nodes stay (shown unticked). */
export function applyEdits(tree: readonly PreviewNode[], edits: PreviewEdits, parentId = ''): PreviewNode[] {
  const order = edits.order[parentId];
  const nodes = tree.map((node) => {
    const title = edits.titles[node.id] ?? node.title;
    const children = node.children === undefined ? undefined : applyEdits(node.children, edits, node.id);
    return { ...node, title, ...(children === undefined ? {} : { children }) };
  });
  if (order === undefined) return nodes;
  const rank = new Map(order.map((id, index) => [id, index] as const));
  return [...nodes].sort((a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER));
}

export function isExcluded(edits: PreviewEdits, tree: readonly PreviewNode[], nodeId: string): boolean {
  let at: string | null | undefined = nodeId;
  while (at !== null && at !== undefined) {
    if (edits.excluded.includes(at)) return true;
    at = parentOf(tree, at);
  }
  return false;
}

/** One visible row of the binder pane, with what the tree role needs (`aria-level`, `aria-setsize`, `aria-posinset`). */
export interface TreeRow {
  readonly node: PreviewNode;
  readonly level: number;
  readonly setSize: number;
  readonly position: number;
  readonly hasChildren: boolean;
}

export function visibleRows(tree: readonly PreviewNode[], collapsed: ReadonlySet<string>, level = 1): TreeRow[] {
  const rows: TreeRow[] = [];
  tree.forEach((node, index) => {
    const children = node.children ?? [];
    rows.push({ node, level, setSize: tree.length, position: index + 1, hasChildren: children.length > 0 });
    if (children.length > 0 && !collapsed.has(node.id)) rows.push(...visibleRows(children, collapsed, level + 1));
  });
  return rows;
}

/** The deepest node that holds a block: the row the binder selects when the writer clicks in the text. */
export function nodeAtBlock(tree: readonly PreviewNode[], blockIndex: number): PreviewNode | undefined {
  for (const node of tree) {
    if (blockIndex < node.startBlock || blockIndex > node.endBlock) continue;
    return nodeAtBlock(node.children ?? [], blockIndex) ?? node;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------------------
// The virtualised text pane
// ---------------------------------------------------------------------------------------------------------------------------

/** A block's estimated height before it is measured: a line per 90 characters, at the pane's line height, plus its margin. */
export function estimateHeight(block: PreviewBlock, lineHeight = 22, charsPerLine = 90): number {
  const lines = Math.max(1, Math.ceil(block.text.length / charsPerLine));
  return lines * lineHeight + (block.kind === 'heading' ? 16 : 10);
}

/** Prefix sums of the heights: `offsets[i]` is the top of block i, `offsets[n]` the whole height. */
export function offsetsOf(heights: readonly number[]): Float64Array {
  const offsets = new Float64Array(heights.length + 1);
  for (let i = 0; i < heights.length; i += 1) offsets[i + 1] = (offsets[i] as number) + (heights[i] as number);
  return offsets;
}

/** The blocks to render for a scroll position: the ones in view and `overscan` blocks either side. Binary search, so 200k words stay cheap. */
export function visibleRange(offsets: Float64Array, scrollTop: number, viewport: number, overscan = 8): { start: number; end: number } {
  const count = offsets.length - 1;
  if (count <= 0) return { start: 0, end: 0 };
  const find = (y: number): number => {
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((offsets[mid] as number) <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const first = find(Math.max(0, scrollTop));
  const last = find(scrollTop + Math.max(viewport, 1));
  return { start: Math.max(0, first - overscan), end: Math.min(count, last + overscan + 1) };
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
  const walk = (nodes: readonly PreviewNode[]): void => {
    for (const node of nodes) {
      titles.set(node.id, node.title);
      if (node.body !== undefined) parts.push({ where: node.id, text: node.body });
      if (node.notes !== undefined && node.notes !== '') parts.push({ where: node.id, text: node.notes });
      if (node.synopsis !== undefined && node.synopsis !== '') parts.push({ where: node.id, text: node.synopsis });
      walk(node.children ?? []);
    }
  };
  walk(tree);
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

/**
 * The codex rows' own text as scan parts (#54): a description and a page body are imported text like a scene's, so a passage that reads
 * like instructions to an AI is listed against the entry it would land in. A row the writer skips is not scanned: it is not imported.
 */
export function codexScanExtra(rows: readonly PreviewCodexRow[], answers: Readonly<Record<string, CodexAnswer>>): readonly ScanExtra[] {
  const parts: ScanExtra[] = [];
  for (const row of rows) {
    const answer = answers[row.id] ?? (row.initialAction === 'skip' ? { action: 'skip' as const } : { action: 'import' as const });
    if (answer.action === 'skip') continue;
    const name = answer.action === 'rename' && answer.name.trim() !== '' ? answer.name.trim() : row.name;
    if (answer.action !== 'page') {
      parts.push({ label: name, text: name });
      if (row.description !== undefined && row.description !== '') parts.push({ label: name, text: row.description });
      if (row.aliases !== undefined && row.aliases.length > 0) parts.push({ label: name, text: row.aliases.join('\n') });
    }
    if (row.page !== undefined && row.page.body !== '') parts.push({ label: row.page.title === name ? name : `${name} — ${row.page.title}`, text: row.page.body });
  }
  return parts;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Mapping: fields, vocabulary values and codex rows
// ---------------------------------------------------------------------------------------------------------------------------

export type ValueAnswer = { readonly action: 'add' } | { readonly action: 'map'; readonly termId: string } | { readonly action: 'ignore' };

export interface VocabularyTermLike {
  readonly id: string;
  readonly name: string;
}

/** A status or label value the project does not hold, by id or name (case-insensitively). */
export function unknownValues(values: readonly string[], terms: readonly VocabularyTermLike[]): string[] {
  const held = new Set(terms.flatMap((term) => [term.id.toLowerCase(), term.name.trim().toLowerCase()]));
  return [...new Set(values.map((value) => value.trim()).filter((value) => value !== '' && !held.has(value.toLowerCase())))];
}

export type CodexAnswer =
  | { readonly action: 'import' }
  | { readonly action: 'skip' }
  | { readonly action: 'rename'; readonly name: string }
  | { readonly action: 'page' };

/** The codex row's name collides with an entry or alias the codex holds, or with an earlier row (case-insensitively). */
export function collisions(rows: readonly PreviewCodexRow[], held: readonly string[]): Set<string> {
  const taken = new Set(held.map((name) => name.trim().toLowerCase()));
  const out = new Set<string>();
  for (const row of rows) {
    const key = row.name.trim().toLowerCase();
    if (taken.has(key)) out.add(row.id);
    taken.add(key);
  }
  return out;
}

/** The answer a row starts with: Skip when it collides, Import otherwise. Never a merge. */
export function defaultCodexAnswer(rowId: string, colliding: ReadonlySet<string>, initialAction?: 'import' | 'skip'): CodexAnswer {
  return colliding.has(rowId) || initialAction === 'skip' ? { action: 'skip' } : { action: 'import' };
}

/** The batch shape the chosen codex answers would send, counted before Import so the bus never has to refuse the write. */
export function codexBatchRefusal(rows: readonly PreviewCodexRow[], answers: Readonly<Record<string, CodexAnswer>>): string | undefined {
  let entries = 0;
  let pages = 0;
  let text = 0;
  for (const row of rows) {
    const answer = answers[row.id] ?? (row.initialAction === 'skip' ? { action: 'skip' as const } : { action: 'import' as const });
    if (answer.action === 'skip') continue;
    if (answer.action === 'page') {
      if (row.page !== undefined) {
        pages += 1;
        text += row.page.body.length;
      }
      continue;
    }
    if (answer.action === 'rename' && answer.name.trim() === '') continue;
    entries += 1;
    if (row.page !== undefined) {
      pages += 1;
      text += row.page.body.length;
    }
  }
  if (entries > codexImportCommands.CODEX_IMPORT_BATCH_MAX) return t`The chosen codex rows make ${{ count: formatCount(entries) }} codex entries, above one import's limit of ${{ limit: formatCount(codexImportCommands.CODEX_IMPORT_BATCH_MAX) }}. Skip rows or split the import.`;
  if (pages > codexImportCommands.CODEX_IMPORT_PAGES_MAX) return t`The chosen codex rows make ${{ count: formatCount(pages) }} Research pages, above one import's limit of ${{ limit: formatCount(codexImportCommands.CODEX_IMPORT_PAGES_MAX) }}. Skip rows or split the import.`;
  if (text > codexImportCommands.CODEX_IMPORT_PAGES_TEXT_MAX) return t`The chosen codex pages hold ${{ count: formatCount(text) }} characters, above one import's limit of ${{ limit: formatCount(codexImportCommands.CODEX_IMPORT_PAGES_TEXT_MAX) }}. Skip rows or split the import.`;
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------------------
// The commit: one binder.importTree
// ---------------------------------------------------------------------------------------------------------------------------

export interface CommitInput {
  readonly plan: PreviewPlan;
  readonly edits: PreviewEdits;
  /** `manuscript`, or the id of a folder of this project; folders are appended, never merged. */
  readonly destination: string;
  readonly mapping: Readonly<Record<string, FieldTarget>>;
  readonly statuses: readonly VocabularyTermLike[];
  readonly labels: readonly VocabularyTermLike[];
  readonly statusAnswers: Readonly<Record<string, ValueAnswer>>;
  readonly labelAnswers: Readonly<Record<string, ValueAnswer>>;
  /** Hex colours a source knows for vocabulary terms it adds, by kind and source value. */
  readonly termColors?: { readonly statuses?: Readonly<Record<string, string>>; readonly labels?: Readonly<Record<string, string>> };
  readonly codexRows: readonly PreviewCodexRow[];
  readonly codexAnswers: Readonly<Record<string, CodexAnswer>>;
  readonly codexHeld: readonly string[];
  readonly pictures: readonly PreviewPicture[];
}

export interface CommitPlan {
  readonly params: Omit<ImportTreeParams, 'pictures'>;
  readonly pictures: readonly { readonly ref: string; readonly bytes: Uint8Array; readonly alt?: string }[];
  /** What the import leaves out, in sentences, for the status line. */
  readonly notices: readonly string[];
  /** Documents whose body would not survive a save and reload: the commit is refused until they are excluded. */
  readonly unkept: readonly string[];
  readonly documents: number;
  readonly folders: number;
}

function asList(value: string | readonly string[] | undefined): string[] {
  if (value === undefined) return [];
  return (typeof value === 'string' ? value.split(/[,;]/) : [...value]).map((item) => item.trim()).filter((item) => item !== '');
}

function resolveTerm(value: string, terms: readonly VocabularyTermLike[], answers: Readonly<Record<string, ValueAnswer>>, added: Set<string>): string | undefined {
  const key = value.trim().toLowerCase();
  const held = terms.find((term) => term.id.toLowerCase() === key || term.name.trim().toLowerCase() === key);
  if (held !== undefined) return held.id;
  const answer = answers[value.trim()] ?? { action: 'ignore' };
  if (answer.action === 'map') return answer.termId;
  if (answer.action === 'add') {
    added.add(value.trim());
    return value.trim();
  }
  return undefined;
}

const DAY_OFFSET_MIN = -10_000_000;
const DAY_OFFSET_MAX = 10_000_000;

function dayOffsetOf(value: string): number | undefined {
  const day = Number(value.trim());
  return Number.isInteger(day) && day >= DAY_OFFSET_MIN && day <= DAY_OFFSET_MAX ? day : undefined;
}

function hasMappedSceneValue(node: PreviewNode, mapping: Readonly<Record<string, FieldTarget>>, target: 'pov' | 'day'): boolean {
  return Object.entries(node.fields ?? {}).some(([key, raw]) => (mapping[key] ?? 'ignore') === target && asList(raw).length > 0);
}

function mappedSceneValues(node: PreviewNode, mapping: Readonly<Record<string, FieldTarget>>): { readonly pov?: string; readonly dayOffset?: number } {
  let pov: string | undefined;
  let dayOffset: number | undefined;
  let povSeen = false;
  let daySeen = false;
  for (const [key, raw] of Object.entries(node.fields ?? {})) {
    const target = mapping[key] ?? 'ignore';
    const value = asList(raw)[0]?.trim();
    if (value === undefined || value === '') continue;
    if (target === 'pov' && !povSeen) {
      povSeen = true;
      pov = value;
    } else if (target === 'day' && !daySeen) {
      daySeen = true;
      dayOffset = dayOffsetOf(value);
    }
  }
  return { ...(pov === undefined ? {} : { pov }), ...(dayOffset === undefined ? {} : { dayOffset }) };
}

export interface SceneMappingCodexEntry {
  readonly id: string;
  readonly name: string;
  readonly aliases?: readonly string[];
}

/**
 * The losses a field mapping to POV or day would cause, in the same report as the reader's own losses. POV is valid when it names
 * an entry the target project already holds or one this import will add, by id, name or alias; a day must be a whole number inside
 * the coherence limits. Invalid values are left out rather than making the whole commit fail or disappearing without a trace.
 */
export function sceneMappingLosses(
  tree: readonly PreviewNode[],
  edits: PreviewEdits,
  mapping: Readonly<Record<string, FieldTarget>>,
  entries: readonly SceneMappingCodexEntry[],
  rows: readonly PreviewCodexRow[],
  answers: Readonly<Record<string, CodexAnswer>>,
): PreviewLoss[] {
  const ids = new Set<string>();
  const names = new Set<string>();
  const addName = (value: string | undefined): void => {
    const key = value?.trim().toLowerCase();
    if (key !== undefined && key !== '') names.add(key);
  };
  for (const entry of entries) {
    if (entry.id.trim() !== '') ids.add(entry.id);
    addName(entry.name);
    for (const alias of entry.aliases ?? []) addName(alias);
  }
  for (const row of rows) {
    const answer = answers[row.id] ?? (row.initialAction === 'skip' ? { action: 'skip' as const } : { action: 'import' as const });
    if (answer.action === 'skip' || answer.action === 'page') continue;
    if (answer.action === 'rename' && answer.name.trim() === '') continue;
    addName(row.name);
    for (const alias of row.aliases ?? []) addName(alias);
    if (answer.action === 'rename') addName(answer.name);
  }
  const counts = new Map<string, number>();
  const lose = (message: string): void => {
    counts.set(message, (counts.get(message) ?? 0) + 1);
  };
  const walk = (nodes: readonly PreviewNode[], excluded: boolean): void => {
    for (const node of nodes) {
      const out = excluded || edits.excluded.includes(node.id);
      const document = (node.children?.length ?? 0) === 0 && node.role !== 'part' && node.role !== 'chapter';
      if (!out && document) {
        const seen = { pov: false, day: false };
        let mappedPov = false;
        for (const [key, raw] of Object.entries(node.fields ?? {})) {
          if ((mapping[key] ?? 'ignore') === 'pov' && asList(raw).length > 0) mappedPov = true;
        }
        const directPov = node.sceneMeta?.pov?.trim();
        if (!mappedPov && directPov !== undefined && directPov !== '' && !ids.has(directPov) && !names.has(directPov.toLowerCase())) {
          lose(t`POV “${{ value: directPov }}” is not in the codex, so it stays out of the import.`);
        }
        for (const [key, raw] of Object.entries(node.fields ?? {})) {
          const target = mapping[key] ?? 'ignore';
          if (target !== 'pov' && target !== 'day') continue;
          for (const value of asList(raw)) {
            if (target === 'pov') {
              if (seen.pov) lose(t`POV “${{ value }}” stays out because a scene keeps one point of view.`);
              else {
                seen.pov = true;
                if (!ids.has(value) && !names.has(value.toLowerCase())) lose(t`POV “${{ value }}” is not in the codex, so it stays out of the import.`);
              }
            } else {
              if (seen.day) lose(t`Day “${{ value }}” stays out because a scene keeps one day.`);
              else {
                seen.day = true;
                if (dayOffsetOf(value) === undefined) lose(t`Day “${{ value }}” is not a whole number of days, so it stays out of the import.`);
              }
            }
          }
        }
      }
      walk(node.children ?? [], out);
    }
  };
  walk(tree, false);
  return [...counts.entries()].map(([message, count]) => ({ message, ...(count === 1 ? {} : { count }) }));
}

/** The writer's preview as the one command that commits it. Pure: the session stages the pictures and dispatches. */
export function buildCommit(input: CommitInput, helpers: PreviewHelpers): CommitPlan {
  const { plan, edits } = input;
  const tree = applyEdits(plan.tree, edits);
  const nodes: ImportTreeNode[] = [];
  const indexOf = new Map<string, number>();
  const notices: string[] = [];
  const unkept: string[] = [];
  const addedStatuses = new Set<string>();
  const addedLabels = new Set<string>();
  let documents = 0;
  let folders = 0;
  const destination = input.destination;
  const intoManuscript = destination === 'manuscript';

  const metaOf = (node: PreviewNode): Partial<ImportTreeNode> => {
    let synopsis = node.synopsis;
    const keywords = [...(node.keywords ?? [])];
    let status: string | undefined;
    let label: string | undefined;
    const notes: string[] = node.notes === undefined || node.notes === '' ? [] : [node.notes];
    for (const [key, raw] of Object.entries(node.fields ?? {})) {
      const target = input.mapping[key] ?? 'ignore';
      const values = asList(raw);
      if (values.length === 0 || target === 'ignore') continue;
      if (target === 'synopsis') synopsis = [synopsis, values.join(', ')].filter((part) => part !== undefined && part !== '').join('\n\n');
      else if (target === 'keywords') keywords.push(...values);
      else if (target === 'notes') notes.push(`${key}: ${values.join(', ')}`);
      else if (target === 'status') status = resolveTerm(values[0] as string, input.statuses, input.statusAnswers, addedStatuses) ?? status;
      else if (target === 'label') label = resolveTerm(values[0] as string, input.labels, input.labelAnswers, addedLabels) ?? label;
    }
    const uniqueKeywords = [...new Set(keywords.map((keyword) => keyword.slice(0, 64)))].slice(0, 32);
    return {
      ...(synopsis === undefined || synopsis === '' ? {} : { synopsis: [...synopsis].slice(0, 2000).join('') }),
      ...(uniqueKeywords.length === 0 ? {} : { keywords: uniqueKeywords }),
      ...(status === undefined ? {} : { status }),
      ...(label === undefined ? {} : { label }),
      ...(notes.length === 0 ? {} : { notes: [...notes.join('\n\n')].slice(0, 50_000).join('') }),
      ...(node.excludeFromCompile === true ? { excludeFromCompile: true } : {}),
    };
  };

  const push = (node: PreviewNode, parent: number | undefined, place: 'research' | undefined): void => {
    if (edits.excluded.includes(node.id)) return;
    const isFolder = (node.children?.length ?? 0) > 0 || node.role === 'part' || node.role === 'chapter';
    if (node.role === 'front' || node.role === 'back') {
      const where = node.place ?? 'research';
      if (where === 'skip') {
        const title = node.title;
        notices.push(t`“${title}” was left out, as chosen in the preview.`);
        return;
      }
      if (where === 'research') {
        addDocument(node, parent, parent === undefined ? 'research' : undefined);
        return;
      }
      // Into the manuscript: a document needs a chapter there, so it gets a folder of its own name.
      if (intoManuscript && parent === undefined) {
        nodes.push({ type: 'folder', title: node.title });
        folders += 1;
        addDocument(node, nodes.length - 1, undefined);
        return;
      }
      addDocument(node, parent, undefined);
      return;
    }
    if (isFolder) {
      const folderPlace = parent === undefined && node.place === 'research' ? 'research' : place;
      nodes.push({ type: 'folder', title: node.title, ...(node.kind === undefined ? {} : { kind: node.kind }), ...(parent === undefined ? {} : { parent }), ...(folderPlace === undefined ? {} : { place: folderPlace }), ...metaOf(node) });
      folders += 1;
      const at = nodes.length - 1;
      indexOf.set(node.id, at);
      for (const child of node.children ?? []) push(child, at, undefined);
      return;
    }
    if (parent === undefined && intoManuscript && place === undefined) {
      // A scene at the top of an import into the manuscript: a chapter of its own name holds it (the chapter rule).
      nodes.push({ type: 'folder', title: node.title });
      folders += 1;
      addDocument(node, nodes.length - 1, undefined);
      return;
    }
    addDocument(node, parent, place);
  };

  const canonicalProse = (importedBody: string, title: string): string => {
    const canonical = helpers.canonicalizeBodyWithWarnings(importedBody);
    if (canonical.warnings.length > 0 || !helpers.keepsImportedBody(canonical.body, title)) unkept.push(title);
    return canonical.body;
  };

  function addDocument(node: PreviewNode, parent: number | undefined, place: 'research' | undefined): void {
    const importedBody = node.body ?? '';
    const body = node.kind === undefined ? canonicalProse(importedBody, node.title) : importedBody;
    if (node.kind !== undefined && !helpers.keepsImportedBody(body, node.title)) unkept.push(node.title);
    const mappedScene = mappedSceneValues(node, input.mapping);
    const sceneMeta = { ...node.sceneMeta, ...mappedScene };
    if (mappedScene.dayOffset === undefined && hasMappedSceneValue(node, input.mapping, 'day')) delete sceneMeta.dayOffset;
    nodes.push({ type: 'document', title: node.title, body, ...(Object.keys(sceneMeta).length === 0 ? {} : { sceneMeta }), ...(node.kind === undefined ? {} : { kind: node.kind }), ...(parent === undefined ? {} : { parent }), ...(place === undefined ? {} : { place }), ...metaOf(node) });
    indexOf.set(node.id, nodes.length - 1);
    documents += 1;
  }

  for (const node of tree) push(node, undefined, undefined);

  // A renamed imported row is the entity a scene declaration means when it uses the row's source name.
  const renamedCodex = new Map<string, string>();
  for (const row of input.codexRows) {
    const answer = input.codexAnswers[row.id];
    if (answer?.action === 'rename' && answer.name.trim() !== '') renamedCodex.set(row.name.trim().toLowerCase(), answer.name.trim());
  }
  const codexRef = (value: string): string => renamedCodex.get(value.trim().toLowerCase()) ?? value;

  // Stable preview-node payoff refs survive exclusions and reordering; only here do they become the node indexes
  // `binder.importTree` validates. A target the writer excluded drops its thread rather than pointing at another scene.
  for (const [nodeIndex, node] of nodes.entries()) {
    const meta = node.sceneMeta;
    if (meta === undefined) continue;
    const threads = meta.threads?.flatMap((thread) => {
      if (!thread.payoff.startsWith('pending-node:')) return [thread];
      const target = indexOf.get(thread.payoff.slice('pending-node:'.length));
      return target === undefined ? [] : [{ ...thread, payoff: `pending:import:${target}` }];
    });
    const sceneMeta = { ...meta };
    if (sceneMeta.pov !== undefined) sceneMeta.pov = codexRef(sceneMeta.pov);
    if (sceneMeta.expectedPresent !== undefined) sceneMeta.expectedPresent = sceneMeta.expectedPresent.map(codexRef);
    if (sceneMeta.locations !== undefined) sceneMeta.locations = sceneMeta.locations.map(codexRef);
    if (threads !== undefined) {
      if (threads.length === 0) delete sceneMeta.threads;
      else sceneMeta.threads = threads;
    }
    nodes[nodeIndex] = { ...node, sceneMeta };
  }

  // The codex rows, by the writer's answers. Identity-carrying relations resolve here, after skips and renames are known.
  const rowOutcomes = new Map<string, string>();
  for (const row of input.codexRows) {
    const answer = input.codexAnswers[row.id] ?? (row.initialAction === 'skip' ? { action: 'skip' as const } : { action: 'import' as const });
    if (answer.action === 'skip' || answer.action === 'page') continue;
    const name = answer.action === 'rename' ? answer.name.trim() : row.name;
    if (name !== '') rowOutcomes.set(row.id, name);
  }
  let dropped = 0;
  let droppedKeywords = 0;
  const entries: ImportTreeCodexEntry[] = [];
  const pages: { title: string; body: string }[] = [];
  for (const row of input.codexRows) {
    const answer = input.codexAnswers[row.id] ?? (row.initialAction === 'skip' ? { action: 'skip' as const } : { action: 'import' as const });
    if (answer.action === 'skip') continue;
    if (answer.action === 'page') {
      if (row.page !== undefined) pages.push({ title: row.page.title, body: canonicalProse(row.page.body, row.page.title) });
      else { const rowName = row.name; notices.push(t`“${rowName}” has no text of its own, so it was not imported as a page.`); }
      continue;
    }
    const name = answer.action === 'rename' ? answer.name.trim() : row.name;
    if (name === '') continue;
    const rowKeywords = row.keywords === undefined ? [] : [...new Set(row.keywords.map((keyword) => keyword.slice(0, 64)))];
    droppedKeywords += Math.max(0, rowKeywords.length - 32);
    const base = {
      name,
      type: row.type,
      ...(row.description === undefined || row.description === '' ? {} : { description: [...row.description].slice(0, 2000).join('') }),
      ...(rowKeywords.length === 0 ? {} : { keywords: rowKeywords.slice(0, 32) }),
      ...(row.aliases === undefined || row.aliases.length === 0 ? {} : { aliases: [...row.aliases] }),
      ...(row.includePolicy === undefined ? {} : { includePolicy: row.includePolicy }),
      ...(row.visualRefs === undefined || row.visualRefs.length === 0 ? {} : { visualRefs: [...row.visualRefs] }),
      ...(row.relations === undefined || row.relations.length === 0 ? {} : { relations: row.relations.flatMap((relation) => {
        const target = relation.targetRowId === undefined ? codexRef(relation.target) : rowOutcomes.get(relation.targetRowId);
        if (target === undefined) {
          dropped += 1;
          return [];
        }
        return [{ target }];
      }) }),
    };
    const extra = (row.attachmentNodes ?? []).flatMap((id) => {
      const at = indexOf.get(id);
      return at === undefined ? [] : [at];
    });
    const cite = row.preferPage === true ? undefined : citeOf(row, nodes, indexOf, helpers);
    if (cite !== undefined) {
      entries.push({ ...base, ...(extra.length === 0 ? {} : { alsoAttach: extra }), node: cite.node, cite: { from: cite.from, to: cite.to, quote: cite.quote } });
      continue;
    }
    const citeQuote = row.cite?.quote ?? row.name;
    const pageBody = row.page === undefined ? undefined : canonicalProse(row.page.body, row.page.title);
    const canonicalQuote = pageBody === undefined ? '' : canonicalCitation(citeQuote, helpers);
    const pageQuote = pageBody !== undefined && pageBody.includes(citeQuote) ? citeQuote : pageBody !== undefined && canonicalQuote !== '' && pageBody.includes(canonicalQuote) ? canonicalQuote : undefined;
    if (row.page !== undefined && pageBody !== undefined && pageQuote !== undefined) {
      pages.push({ title: row.page.title, body: pageBody });
      const from = pageBody.indexOf(pageQuote);
      entries.push({ ...base, ...(extra.length === 0 ? {} : { alsoAttach: extra }), page: pages.length - 1, cite: { from, to: from + pageQuote.length, quote: pageQuote } });
      continue;
    }
    if (row.allowUnattached === true) {
      entries.push({ ...base, unattached: true, ...(extra.length === 0 ? {} : { alsoAttach: extra }) });
      continue;
    }
    const rowName = row.name;
    notices.push(t`“${rowName}” is not named in the imported text, so its codex entry was not made.`);
  }

  if (droppedKeywords > 0) notices.push(plural(droppedKeywords, { one: '# keyword left out.', other: '# keywords left out.' }));

  // Relations whose target row was skipped, imported as a page only, or dropped for a blank rename go too; a relation never points at nothing.
  const entryTerms = new Set([...entries.map((entry) => entry.name.toLowerCase()), ...input.codexHeld.map((term) => term.toLowerCase())]);
  for (const [index, entry] of entries.entries()) {
    if (entry.relations === undefined) continue;
    const kept = entry.relations.filter((relation) => entryTerms.has(relation.target.trim().toLowerCase()));
    dropped += entry.relations.length - kept.length;
    entries[index] = { ...entry, ...(kept.length === 0 ? {} : { relations: kept }) };
    if (kept.length === 0) delete entries[index]!.relations;
  }

  if (dropped > 0) {
    notices.push(plural(dropped, { one: '# relation left out.', other: '# relations left out.' }));
  }

  // The pictures the kept bodies use, and only those — codex pages' bodies count too, since an entity page carries
  // its picture.
  const bodies = [...nodes.map((node) => node.body ?? ''), ...pages.map((page) => page.body)].join('\n');
  const visualRefs = new Set(entries.flatMap((entry) => entry.visualRefs ?? []));
  const pictures = input.pictures.filter((picture) => bodies.includes(`](${picture.ref}`) || visualRefs.has(picture.ref));
  dropped = input.pictures.length - pictures.length;
  if (dropped > 0) {
    const count = plural(dropped, { one: '# picture', other: '# pictures' });
    notices.push(dropped === 1 ? t`${count} in left-out text was not imported.` : t`${count} in left-out text were not imported.`);
  }

  const vocabulary = {
    ...(addedStatuses.size === 0 ? {} : { statuses: [...addedStatuses] }),
    ...(addedLabels.size === 0 ? {} : { labels: [...addedLabels] }),
  };
  const termColors = {
    ...(addedStatuses.size === 0 ? {} : { statuses: Object.fromEntries([...addedStatuses].flatMap((name) => {
      const color = input.termColors?.statuses?.[name];
      return color === undefined ? [] : [[name, color]];
    })) }),
    ...(addedLabels.size === 0 ? {} : { labels: Object.fromEntries([...addedLabels].flatMap((name) => {
      const color = input.termColors?.labels?.[name];
      return color === undefined ? [] : [[name, color]];
    })) }),
  };
  for (const kind of ['statuses', 'labels'] as const) if (Object.keys(termColors[kind] ?? {}).length === 0) delete termColors[kind];
  const params: Omit<ImportTreeParams, 'pictures'> = {
    parentId: destination,
    nodes,
    ...(Object.keys(vocabulary).length === 0 ? {} : { vocabulary }),
    ...(Object.keys(termColors).length === 0 ? {} : { termColors }),
    ...(entries.length + pages.length === 0 ? {} : { codex: { entries, ...(pages.length === 0 ? {} : { pages }) } }),
    ...(plan.goals === undefined || plan.goals.length === 0 ? {} : { goals: [...plan.goals] }),
  };
  return {
    params,
    pictures: pictures.map((picture) => ({ ref: picture.ref, bytes: picture.data(), ...(picture.alt === undefined ? {} : { alt: picture.alt }) })),
    notices,
    unkept,
    documents,
    folders,
  };
}

/** The quote as the canonical body spells it, without the document-ending newline the canonicalizer adds. */
function canonicalCitation(quote: string, helpers: PreviewHelpers): string {
  return helpers.canonicalizeBody(quote).replace(/\n$/, '');
}

/** Where a codex row's quote is in the imported documents: its own node first, then the first document that holds it. */
function citeOf(row: PreviewCodexRow, nodes: readonly ImportTreeNode[], indexOf: ReadonlyMap<string, number>, helpers: PreviewHelpers): { node: number; from: number; to: number; quote: string } | undefined {
  const quote = (row.cite?.quote ?? row.name).slice(0, 300);
  if (quote === '') return undefined;
  const canonical = canonicalCitation(quote, helpers);
  const quotes = canonical === quote || canonical === '' ? [quote] : [quote, canonical];
  const own = row.cite?.nodeId === undefined ? undefined : indexOf.get(row.cite.nodeId);
  const order = own === undefined ? nodes.keys() : [own, ...nodes.keys()];
  for (const index of order) {
    const node = nodes[index];
    if (node?.type !== 'document' || node.place === 'research') continue;
    for (const candidate of quotes) {
      const from = (node.body ?? '').indexOf(candidate);
      if (from >= 0) return { node: index, from, to: from + candidate.length, quote: candidate };
    }
  }
  return undefined;
}

/** The status line after an import: what was made, and what was left out. */
export function importedSentence(fileName: string, commit: CommitPlan): string {
  const documents = commit.documents + (commit.params.codex?.pages?.length ?? 0);
  const folders = commit.folders;
  const made = t`Imported ${plural(documents, { one: '# document', other: '# documents' })} in ${plural(folders, { one: '# folder', other: '# folders' })} from ${fileName}.`;
  return [made, ...commit.notices].join(' ');
}
