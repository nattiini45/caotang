/**
 * The splitter (import-core.md §3): one pure function from a reader's `ImportDocument` and a rule set to a proposed binder tree of
 * Part → Chapter → Scene, plus front matter, back matter, the split markers with the reason for each, what was detected (for the
 * preview's rule chips), sanity flags and notices. No DOM, no I/O, no clock: the same input always gives the same output, so the
 * preview re-runs it on every rule change. Block facts are facts.ts, the survey detect.ts, the roles roles.ts and the walk tree.ts;
 * this file holds the result types and Steps E and F (titles and sanity flags).
 */
import { factsOf, runningHeaders, type Fact } from './facts.js';
import type { ImportBlock, ImportDocument, InjectionHit, LossWarning } from './model.js';
import { decide, type Roles } from './roles.js';
import type { ChapterRule, ChunkDestination, PatternFamily, SplitLabels } from './rules.js';
import { DEFAULT_LABELS, resolveRules } from './rules.js';
import { firstWords, matchFamily, numberValue, PART_FAMILIES, specialOf, stripChapterNumber } from './text.js';
import { buildTree, validIndex } from './tree.js';

// ---------------------------------------------------------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------------------------------------------------------

/** Why a split is where it is, shown on the preview's ✂ marker. */
export type SplitReason =
  | { source: 'heading'; level: number }
  | { source: 'style'; styleName: string }
  | { source: 'pattern'; family: PatternFamily | 'special'; score: number }
  | { source: 'unit'; unit: string }
  | { source: 'pagebreak' }
  | { source: 'break'; marker: string }
  | { source: 'empty-run'; count: number }
  | { source: 'back-matter' }
  | { source: 'manual' };

export interface SplitMarker {
  blockIndex: number;
  kind: 'part' | 'chapter' | 'scene' | 'back-matter';
  reason: SplitReason;
}

/** The story part a chapter folder names (`SceneMeta.storyPart`, coherence.md §5.2.2). Interludes are named but carry none. */
export type ProposedStoryPart = 'prologue' | 'epilogue';

export interface ProposedFolder {
  kind: 'folder';
  /** Stable for one input: the role and the first block (`chapter-12`). */
  id: string;
  role: 'part' | 'chapter';
  title: string;
  startBlock: number;
  words: number;
  children: ProposedNode[];
  storyPart?: ProposedStoryPart;
  /** `parts: 'flatten'` puts the part title here. */
  keywords?: string[];
  notes?: string;
}

export interface ProposedDoc {
  kind: 'doc';
  id: string;
  /** `scene` in a chapter; `text` for a part's own text before its first chapter. */
  role: 'scene' | 'text';
  title: string;
  /** Caotang-dialect Markdown, footnote definitions at the end. */
  body: string;
  startBlock: number;
  /** Last block (inclusive). */
  endBlock: number;
  words: number;
  notes?: string;
}

export type ProposedNode = ProposedFolder | ProposedDoc;

/** Front or back matter: never dropped silently (PawCommit Studio's rule), sent where `destination` says. */
export interface ProposedChunk {
  id: string;
  kind: 'front' | 'back';
  title: string;
  body: string;
  startBlock: number;
  endBlock: number;
  words: number;
  destination: ChunkDestination;
  notes?: string;
}

export type SanityFlag =
  | { code: 'chapter-short'; nodeId: string; words: number }
  | { code: 'chapter-long'; nodeId: string; words: number }
  | { code: 'scene-long'; nodeId: string; words: number }
  | { code: 'number-gap'; nodeId: string; expected: number; found: number }
  | { code: 'number-duplicate'; nodeId: string; found: number }
  | { code: 'mixed-families'; families: PatternFamily[] }
  | { code: 'running-header'; text: string; count: number };

export type SplitNotice =
  | { code: 'title-detected'; blockIndex: number }
  | { code: 'toc-skipped'; lines: number }
  | { code: 'front-matter'; destination: ChunkDestination; words: number }
  | { code: 'back-matter'; destination: ChunkDestination; words: number; title: string }
  | { code: 'empty-runs-offered'; count: number }
  | { code: 'no-chapters' }
  | { code: 'parts-flattened'; parts: number }
  /**
   * Footnotes whose `[^label]` reference no block holds, and comments anchored to no block that made it into the tree. Kept, never
   * dropped: written under "Unreferenced notes" in the notes of `nodeId` (the last scene, else the last back-matter or the front
   * chunk). With no chunk at all `nodeId` is absent and the same items are in `losses`.
   */
  | { code: 'unreferenced-notes'; nodeId?: string; footnotes: { blockIndex: number; label: string }[]; comments: number[]; deletions: number[] };

export interface Detected {
  words: number;
  /** Explicit heading levels in use (title, TOC and back-matter headings left out), with counts. */
  headingLevels: { level: number; count: number }[];
  /** Paragraph styles on short lines used at least twice: the "Style 'X'" chip. */
  styles: { styleName: string; count: number }[];
  /** Pattern families with their candidate counts and whether the repeat rule accepted them. */
  families: { family: PatternFamily; count: number; accepted: boolean }[];
  /** Page breaks with text after them. */
  pageBreaks: number;
  /** Distinct `sourceUnit` values. */
  units: number;
  /** Scene-break markers as written, with counts. */
  markers: { marker: string; count: number }[];
  /** Runs of two or more empty paragraphs. */
  emptyRuns: number;
  /** The weak empty-run signal is worth offering: ≥ 5 runs and no symbol markers. */
  emptyRunsOffered: boolean;
  /** What `auto` resolved to (or the rule as given). */
  chapterRule: ChapterRule;
  /** The heading level that starts scenes, if any. */
  sceneHeadingLevel: number | null;
  /** The heading level or families that make Parts, if any. */
  parts: { level?: number; families?: PatternFamily[] } | null;
}

export interface LocatedInjectionHit extends InjectionHit {
  /** The node or chunk the block ended up in. */
  nodeId?: string;
}

export interface SplitResult {
  /** The book's title: a single top heading or Title style before any other heading, else the reader's metadata. */
  title?: { text: string; blockIndex?: number; source: 'heading' | 'style' | 'metadata' };
  tree: ProposedNode[];
  frontMatter?: ProposedChunk;
  backMatter: ProposedChunk[];
  /** A skipped table of contents, kept here so nothing is lost. */
  toc?: { blockIndices: number[]; lines: string[] };
  splits: SplitMarker[];
  detected: Detected;
  flags: SanityFlag[];
  notices: SplitNotice[];
  losses: LossWarning[];
  injection: LocatedInjectionHit[];
  stats: SplitStats;
}

export interface SplitStats {
  words: number;
  parts: number;
  chapters: number;
  scenes: number;
  images: number;
  /** Footnote definitions written at the end of the scene holding their reference. */
  footnotes: number;
  /** Comments written into the notes of the chunk that owns their block. */
  comments: number;
  /** Footnote definitions with no matching reference: kept under "Unreferenced notes", counted apart (notice `unreferenced-notes`). */
  unreferencedFootnotes: number;
  /** Comments anchored to no block in the result: kept under "Unreferenced notes", counted apart. */
  unreferencedComments: number;
  /** Deleted text written into the notes of the chunk that owns its block (the kept list of an accept-and-list import). */
  deletions: number;
  /** Deleted text anchored to no block in the result: kept under "Unreferenced notes", counted apart. */
  unreferencedDeletions: number;
}

export type SplitRuleInput = Parameters<typeof resolveRules>[0];

export interface SplitOptions {
  labels?: Partial<SplitLabels>;
}

/** Turn a reader's document into a proposed binder tree. Pure: re-run it on every rule change. */
export function splitImport(doc: ImportDocument, ruleInput?: SplitRuleInput, options?: SplitOptions): SplitResult {
  const rules = resolveRules(ruleInput);
  const labels: SplitLabels = { ...DEFAULT_LABELS, ...(options?.labels ?? {}) };
  const blocks = doc.blocks;
  const n = blocks.length;
  const facts = factsOf(blocks);
  const { survey, roles, chapterRule, parts, sceneLevel, markerCount, emptyRuns } = decide(blocks, facts, rules, labels);
  const { titleIndex, toc: tocSet, totalWords } = survey;
  const notices: SplitNotice[] = [];
  const flags: SanityFlag[] = [];
  const built = buildTree(doc, survey, roles, labels);

  // --- Step E: titles. ---
  const allChapters: { folder: ProposedFolder; firstInPart: boolean }[] = [];
  const visitChapters = (nodes: ProposedNode[], inPart: boolean): void => {
    let first = true;
    for (const node of nodes) {
      if (node.kind !== 'folder') continue;
      if (node.role === 'part') visitChapters(node.children, true);
      else {
        allChapters.push({ folder: node, firstInPart: inPart && first });
        first = false;
      }
    }
  };
  visitChapters(built.tree, false);
  allChapters.forEach(({ folder }, k) => {
    if (!folder.title) folder.title = labels.chapter(k + 1);
  });
  for (const { folder } of allChapters) {
    const special = specialOf(folder.title);
    if (special === 'prologue' || special === 'epilogue') folder.storyPart = special;
  }
  const rawTitles = new Map(allChapters.map(({ folder }) => [folder.id, folder.title]));
  if (rules.removeChapterNumbers) for (const { folder } of allChapters) folder.title = stripChapterNumber(folder.title);
  const titleScenes = (folder: ProposedFolder): void => {
    let k = 0;
    for (const child of folder.children) {
      if (child.kind !== 'doc') continue;
      k++;
      if (child.title) continue;
      const fw = rules.sceneTitles === 'firstWords' ? firstWords(sceneFirstText(blocks, facts, roles, child)) : '';
      child.title = fw || labels.scene(folder.title, k);
    }
  };
  for (const { folder } of allChapters) titleScenes(folder);

  // --- Step F: sanity flags. ---
  let sceneTotal = 0;
  for (const { folder } of allChapters) {
    if (folder.words < 100) flags.push({ code: 'chapter-short', nodeId: folder.id, words: folder.words });
    else if (folder.words > 25_000) flags.push({ code: 'chapter-long', nodeId: folder.id, words: folder.words });
    for (const child of folder.children) {
      if (child.kind !== 'doc') continue;
      sceneTotal++;
      if (child.words > 10_000) flags.push({ code: 'scene-long', nodeId: child.id, words: child.words });
    }
  }
  const families = new Set<PatternFamily>();
  let prevNum: number | null = null;
  for (const { folder, firstInPart } of allChapters) {
    const raw = rawTitles.get(folder.id) ?? folder.title;
    const m = matchFamily(raw);
    if (!m || PART_FAMILIES.has(m.family)) continue;
    families.add(m.family);
    const value = m.num ? numberValue(m.num) : null;
    if (value === null) continue;
    if (prevNum !== null && !(firstInPart && value === 1)) {
      if (value === prevNum) flags.push({ code: 'number-duplicate', nodeId: folder.id, found: value });
      else if (value !== prevNum + 1) flags.push({ code: 'number-gap', nodeId: folder.id, expected: prevNum + 1, found: value });
    }
    prevNum = value;
  }
  if (families.size > 1) flags.push({ code: 'mixed-families', families: [...families].sort() });
  for (const h of runningHeaders(blocks, facts)) flags.push({ code: 'running-header', ...h });

  // --- Notices. ---
  if (titleIndex >= 0) notices.push({ code: 'title-detected', blockIndex: titleIndex });
  if (tocSet.size > 0 && rules.skipToc) notices.push({ code: 'toc-skipped', lines: tocSet.size });
  if (built.front) notices.push({ code: 'front-matter', destination: built.front.destination, words: built.front.words });
  for (const b of built.back) notices.push({ code: 'back-matter', destination: b.destination, words: b.words, title: b.title });
  const emptyRunsOffered = emptyRuns >= 5 && markerCount.size === 0;
  if (emptyRunsOffered && !rules.scenes.emptyRuns) notices.push({ code: 'empty-runs-offered', count: emptyRuns });
  if (allChapters.length <= 1 && !roles.some((r) => r?.type === 'chapter')) notices.push({ code: 'no-chapters' });
  if (rules.parts === 'flatten' && built.partCount > 0) notices.push({ code: 'parts-flattened', parts: built.partCount });
  const orphans = built.orphans;
  if (orphans.footnotes.length > 0 || orphans.comments.length > 0 || orphans.deletions.length > 0) {
    notices.push({
      code: 'unreferenced-notes',
      ...(orphans.nodeId ? { nodeId: orphans.nodeId } : {}),
      footnotes: orphans.footnotes,
      comments: orphans.comments,
      deletions: orphans.deletions,
    });
  }

  // --- Splits list. ---
  const splits: SplitMarker[] = [];
  for (let i = 0; i < n; i++) {
    const r = roles[i];
    if (!r) continue;
    if (!built.reached.has(i)) continue;
    splits.push({ blockIndex: i, kind: r.type === 'back' ? 'back-matter' : r.type, reason: r.reason });
  }

  // --- Title. ---
  let title: SplitResult['title'];
  if (titleIndex >= 0) title = { text: (facts[titleIndex] as Fact).text, blockIndex: titleIndex, source: survey.titleSource };
  else if (doc.metadata?.title?.trim()) title = { text: doc.metadata.title.trim(), source: 'metadata' };

  const toc =
    tocSet.size > 0
      ? { blockIndices: [...tocSet].sort((a, b) => a - b), lines: [...tocSet].sort((a, b) => a - b).map((i) => (facts[i] as Fact).text).filter(Boolean) }
      : undefined;

  const losses: LossWarning[] = [...(doc.losses ?? [])];
  for (let i = 0; i < n; i++) {
    const b = blocks[i] as ImportBlock;
    if (b.kind === 'other' && b.loss && !losses.some((l) => l.blockIndex === i && l.code === b.loss)) losses.push({ code: b.loss, blockIndex: i });
  }
  // Nowhere to keep them (no chunk at all): the only case an unreferenced note leaves the import, and it is reported, not silent.
  if (!orphans.nodeId) {
    if (orphans.footnotes.length) losses.push({ code: 'footnote', message: 'Footnotes with no reference and no scene to keep them in.', count: orphans.footnotes.length });
    if (orphans.comments.length) losses.push({ code: 'comment', message: 'Comments anchored to no text and no scene to keep them in.', count: orphans.comments.length });
    if (orphans.deletions.length) losses.push({ code: 'tracked-change', message: 'Deleted text with no scene to keep it in.', count: orphans.deletions.length });
  }

  const detected: Detected = {
    words: totalWords,
    headingLevels: survey.usedLevels.map((level) => ({ level, count: survey.levelCount.get(level) ?? 0 })),
    styles: survey.styles,
    families: [...survey.familyCount]
      .map(([family, count]) => ({ family, count, accepted: survey.acceptedFamilies.has(family) }))
      .sort((a, b) => b.count - a.count || a.family.localeCompare(b.family)),
    pageBreaks: survey.pageBreaksWithText,
    units: survey.units.length,
    markers: [...markerCount].map(([marker, count]) => ({ marker, count })).sort((a, b) => b.count - a.count),
    emptyRuns,
    emptyRunsOffered,
    chapterRule,
    sceneHeadingLevel: sceneLevel,
    parts,
  };

  let images = 0;
  for (const b of blocks) if (b.kind === 'image') images++;

  return {
    ...(title ? { title } : {}),
    tree: built.tree,
    ...(built.front ? { frontMatter: built.front } : {}),
    backMatter: built.back,
    ...(toc ? { toc } : {}),
    splits,
    detected,
    flags,
    notices,
    losses,
    injection: (doc.injection ?? []).map((h) => {
      const nodeId = ownerAt(built.owner, h.blockIndex);
      return nodeId ? { ...h, nodeId } : { ...h };
    }),
    stats: {
      words: totalWords,
      parts: built.partCount,
      chapters: allChapters.length,
      scenes: sceneTotal,
      images,
      footnotes: built.placed.footnotes,
      comments: built.placed.comments,
      deletions: built.placed.deletions,
      unreferencedFootnotes: orphans.footnotes.length,
      unreferencedComments: orphans.comments.length,
      unreferencedDeletions: orphans.deletions.length,
    },
  };
}

function sceneFirstText(blocks: ImportBlock[], facts: Fact[], roles: Roles, doc: ProposedDoc): string {
  for (let i = doc.startBlock; i <= doc.endBlock; i++) {
    const f = facts[i] as Fact;
    if (!roles[i]?.consume && (blocks[i] as ImportBlock).kind === 'para' && f.marker === null && f.text) return f.text;
  }
  return '';
}

function ownerAt(owner: (string | undefined)[], i: number): string | undefined {
  return validIndex(i, owner.length) ? owner[i] : undefined;
}
