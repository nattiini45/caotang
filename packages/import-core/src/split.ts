/**
 * The splitter (import-core.md §3): one pure function from a reader's `ImportDocument` and a rule set to a proposed binder tree of
 * Part → Chapter → Scene, plus front matter, back matter, the split markers with the reason for each, what was detected (for the
 * preview's rule chips), sanity flags and notices. No DOM, no I/O, no clock: the same input always gives the same output, so the
 * preview re-runs it on every rule change. Block facts are facts.ts, the survey detect.ts, the roles roles.ts and the walk tree.ts;
 * this file holds the result types and Steps E and F (titles and sanity flags).
 */
import { factsOf, runningHeaders, type Fact } from './facts.js';
import type { ImportBlock, ImportDocument, InjectionHit, LossWarning } from './model.js';
import { decide, type Decisions, type Roles } from './roles.js';
import type { ChapterRule, ChunkDestination, PatternFamily, SplitLabels, SplitRules } from './rules.js';
import { DEFAULT_LABELS, resolveRules } from './rules.js';
import { firstWords, matchFamily, numberValue, PART_FAMILIES, specialOf, stripChapterNumber } from './text.js';
import { buildTree, validIndex, type Built } from './tree.js';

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
  const { blocks } = doc;
  const facts = factsOf(blocks);
  const decisions = decide(blocks, facts, rules, labels);
  const { survey, roles } = decisions;
  const built = buildTree(doc, survey, roles, labels);
  const chapters = nameChapters(built.tree, (scene) => sceneFirstText(blocks, facts, roles, scene), rules, labels);
  const emptyRunsOffered = decisions.emptyRuns >= 5 && decisions.markerCount.size === 0;
  const { titleIndex, toc } = survey;
  const { orphans } = built;

  let title: SplitResult['title'];
  if (titleIndex >= 0) title = { text: (facts[titleIndex] as Fact).text, blockIndex: titleIndex, source: survey.titleSource };
  else if (doc.metadata?.title?.trim()) title = { text: doc.metadata.title.trim(), source: 'metadata' };
  const tocIndices = [...toc].sort((a, b) => a - b);
  let scenes = 0;
  for (const { folder } of chapters) for (const child of folder.children) if (child.kind === 'doc') scenes++;

  return {
    ...(title ? { title } : {}),
    tree: built.tree,
    ...(built.front ? { frontMatter: built.front } : {}),
    backMatter: built.back,
    ...(toc.size > 0 ? { toc: { blockIndices: tocIndices, lines: tocIndices.map((i) => (facts[i] as Fact).text).filter(Boolean) } } : {}),
    splits: roles.flatMap((r, i): SplitMarker[] => (r && built.reached.has(i) ? [{ blockIndex: i, kind: r.type === 'back' ? 'back-matter' : r.type, reason: r.reason }] : [])),
    detected: detectedOf(decisions, emptyRunsOffered),
    flags: [...sanityFlags(chapters), ...runningHeaders(blocks, facts).map((h): SanityFlag => ({ code: 'running-header', ...h }))],
    notices: noticesOf(decisions, built, rules, chapters.length, emptyRunsOffered),
    losses: lossesOf(doc, orphans),
    injection: (doc.injection ?? []).map((h) => {
      const nodeId = validIndex(h.blockIndex, built.owner.length) ? built.owner[h.blockIndex] : undefined;
      return nodeId ? { ...h, nodeId } : { ...h };
    }),
    stats: {
      words: survey.totalWords,
      parts: built.partCount,
      chapters: chapters.length,
      scenes,
      images: blocks.filter((b) => b.kind === 'image').length,
      footnotes: built.placed.footnotes,
      comments: built.placed.comments,
      deletions: built.placed.deletions,
      unreferencedFootnotes: orphans.footnotes.length,
      unreferencedComments: orphans.comments.length,
      unreferencedDeletions: orphans.deletions.length,
    },
  };
}

/** A chapter folder in reading order, with the title its block gave before numbers were removed. */
interface Chapter {
  readonly folder: ProposedFolder;
  /** The first chapter of a Part, where numbering may start again. */
  readonly firstInPart: boolean;
  readonly rawTitle: string;
}

/** Step E: every chapter and scene gets a title, and a prologue or epilogue its story part. */
function nameChapters(tree: ProposedNode[], firstText: (scene: ProposedDoc) => string, rules: SplitRules, labels: SplitLabels): Chapter[] {
  const found: { folder: ProposedFolder; firstInPart: boolean }[] = [];
  const visit = (nodes: ProposedNode[], inPart: boolean): void => {
    let first = true;
    for (const node of nodes) {
      if (node.kind !== 'folder') continue;
      if (node.role === 'part') visit(node.children, true);
      else {
        found.push({ folder: node, firstInPart: inPart && first });
        first = false;
      }
    }
  };
  visit(tree, false);
  return found.map(({ folder, firstInPart }, k) => {
    if (!folder.title) folder.title = labels.chapter(k + 1);
    const special = specialOf(folder.title);
    if (special === 'prologue' || special === 'epilogue') folder.storyPart = special;
    const rawTitle = folder.title;
    if (rules.removeChapterNumbers) folder.title = stripChapterNumber(folder.title);
    let n = 0;
    for (const child of folder.children) {
      if (child.kind !== 'doc') continue;
      n++;
      if (child.title) continue;
      const fw = rules.sceneTitles === 'firstWords' ? firstWords(firstText(child)) : '';
      child.title = fw || labels.scene(folder.title, n);
    }
    return { folder, firstInPart, rawTitle };
  });
}

/** Step F: chapters and scenes of an unlikely length, gaps and repeats in chapter numbers, and chapter lines of mixed families. */
function sanityFlags(chapters: readonly Chapter[]): SanityFlag[] {
  const flags: SanityFlag[] = [];
  for (const { folder } of chapters) {
    if (folder.words < 100) flags.push({ code: 'chapter-short', nodeId: folder.id, words: folder.words });
    else if (folder.words > 25_000) flags.push({ code: 'chapter-long', nodeId: folder.id, words: folder.words });
    for (const child of folder.children) {
      if (child.kind === 'doc' && child.words > 10_000) flags.push({ code: 'scene-long', nodeId: child.id, words: child.words });
    }
  }
  const families = new Set<PatternFamily>();
  let prevNum: number | null = null;
  for (const { folder, firstInPart, rawTitle } of chapters) {
    const m = matchFamily(rawTitle);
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
  return flags;
}

function noticesOf({ survey, roles, emptyRuns }: Decisions, built: Built, rules: SplitRules, chapters: number, emptyRunsOffered: boolean): SplitNotice[] {
  const notices: SplitNotice[] = [];
  if (survey.titleIndex >= 0) notices.push({ code: 'title-detected', blockIndex: survey.titleIndex });
  if (survey.toc.size > 0 && rules.skipToc) notices.push({ code: 'toc-skipped', lines: survey.toc.size });
  if (built.front) notices.push({ code: 'front-matter', destination: built.front.destination, words: built.front.words });
  for (const b of built.back) notices.push({ code: 'back-matter', destination: b.destination, words: b.words, title: b.title });
  if (emptyRunsOffered && !rules.scenes.emptyRuns) notices.push({ code: 'empty-runs-offered', count: emptyRuns });
  if (chapters <= 1 && !roles.some((r) => r?.type === 'chapter')) notices.push({ code: 'no-chapters' });
  if (rules.parts === 'flatten' && built.partCount > 0) notices.push({ code: 'parts-flattened', parts: built.partCount });
  const { nodeId, footnotes, comments, deletions } = built.orphans;
  if (footnotes.length > 0 || comments.length > 0 || deletions.length > 0) {
    notices.push({ code: 'unreferenced-notes', ...(nodeId ? { nodeId } : {}), footnotes, comments, deletions });
  }
  return notices;
}

/** The reader's losses, each degraded block's own loss once, and unreferenced notes that had nowhere to go. */
function lossesOf(doc: ImportDocument, orphans: Built['orphans']): LossWarning[] {
  const losses: LossWarning[] = [...(doc.losses ?? [])];
  doc.blocks.forEach((b, i) => {
    if (b.kind === 'other' && b.loss && !losses.some((l) => l.blockIndex === i && l.code === b.loss)) losses.push({ code: b.loss, blockIndex: i });
  });
  // Nowhere to keep them (no chunk at all): the only case an unreferenced note leaves the import, and it is reported, not silent.
  if (!orphans.nodeId) {
    if (orphans.footnotes.length) losses.push({ code: 'footnote', message: 'Footnotes with no reference and no scene to keep them in.', count: orphans.footnotes.length });
    if (orphans.comments.length) losses.push({ code: 'comment', message: 'Comments anchored to no text and no scene to keep them in.', count: orphans.comments.length });
    if (orphans.deletions.length) losses.push({ code: 'tracked-change', message: 'Deleted text with no scene to keep it in.', count: orphans.deletions.length });
  }
  return losses;
}

function detectedOf({ survey, chapterRule, parts, sceneLevel, markerCount, emptyRuns }: Decisions, emptyRunsOffered: boolean): Detected {
  return {
    words: survey.totalWords,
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
}

function sceneFirstText(blocks: ImportBlock[], facts: Fact[], roles: Roles, doc: ProposedDoc): string {
  for (let i = doc.startBlock; i <= doc.endBlock; i++) {
    const f = facts[i] as Fact;
    if (!roles[i]?.consume && (blocks[i] as ImportBlock).kind === 'para' && f.marker === null && f.text) return f.text;
  }
  return '';
}
