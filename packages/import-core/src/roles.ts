/**
 * The splitter's decisions (import-core.md §3 Steps B to D): from the survey, which block starts a Part, a chapter, a scene or back
 * matter, and why. The chapter rule picks its handler from `CHAPTER_ROLES`; manual edits, back matter and scene breaks follow.
 */
import { surveyOf, resolveChapterRule, type Survey } from './detect.js';
import { PATTERN_THRESHOLD, isBreakStart, type Fact } from './facts.js';
import type { ImportBlock } from './model.js';
import type { ChapterRule, PatternFamily, SplitLabels } from './rules.js';
import type { Detected, SplitReason } from './split.js';
import { CHAPTER_FAMILIES, PART_FAMILIES } from './text.js';

export interface Role {
  type: 'part' | 'chapter' | 'scene' | 'back';
  /** The block is the boundary's title or marker, not body text. */
  consume: boolean;
  title?: string;
  reason: SplitReason;
  /** A part's zero-based nesting depth, or the count of open Parts a reader-declared chapter belongs inside. */
  partDepth?: number;
  /** An epilogue when the book has Parts: a chapter at the top level, after the last part, not inside it. */
  topLevel?: boolean;
}

export type Roles = (Role | undefined)[];

type Parts = Detected['parts'];

interface RoleContext {
  readonly s: Survey;
  readonly roles: Roles;
  readonly labels: SplitLabels;
  /** The rule was `auto`, so reader-declared chapters count as chapters at any level. */
  readonly wasAuto: boolean;
}

type ChapterRoles<K extends ChapterRule['kind']> = (ctx: RoleContext, rule: Extract<ChapterRule, { kind: K }>) => Parts;

/** A boundary whose block is its title. */
const titled = (type: Role['type'], f: Fact, reason: SplitReason): Role => ({ type, consume: true, title: f.text, reason });

function unitTitle(unit: string): string {
  const base = unit.split(/[\\/]/u).pop() ?? unit;
  return base.replace(/\.[A-Za-z0-9]{1,6}$/u, '') || unit;
}

const headingRoles: ChapterRoles<'heading'> = ({ s, roles, wasAuto }, rule) => {
  const { facts, usedLevels, levelCount } = s;
  // Reader-declared Parts keep their own nesting depth; generic heading imports still need a repeated level.
  const declaredParts = new Set(facts.filter((fact) => fact.part).map((fact) => fact.level));
  const declared = declaredParts.size > 0;
  const partBase = declared ? Math.min(...declaredParts) : 0;
  const partLevel = declared ? partBase : (usedLevels.filter((l) => l < rule.level && (levelCount.get(l) ?? 0) >= 2).pop() ?? 0);
  for (let i = 0; i < facts.length; i++) {
    const f = facts[i] as Fact;
    if (f.level === 0 || s.excluded(i)) continue;
    const reason: SplitReason = { source: 'heading', level: f.level };
    const topLevel = partLevel && (f.special === 'epilogue' || f.topLevel) ? { topLevel: true } : {};
    if (f.part) roles[i] = { ...titled('part', f, reason), partDepth: f.partDepth ?? Math.max(0, f.level - partBase) };
    else if (f.chapter && wasAuto) {
      roles[i] = { ...titled('chapter', f, reason), ...(declared ? { partDepth: f.partDepth ?? Math.max(0, f.level - partBase - 1) } : {}), ...topLevel };
    } else if (!declared && f.level === partLevel) roles[i] = f.special ? { ...titled('chapter', f, reason), topLevel: true } : titled('part', f, reason);
    else if (f.level <= rule.level) roles[i] = { ...titled('chapter', f, reason), ...topLevel };
  }
  return partLevel ? { level: partLevel } : null;
};

const styleRoles: ChapterRoles<'style'> = ({ s, roles }, { styleName }) => {
  s.facts.forEach((f, i) => {
    if (f.styleName === styleName && f.text && f.marker === null && !s.excluded(i)) roles[i] = titled('chapter', f, { source: 'style', styleName });
  });
  return null;
};

const unitRoles: ChapterRoles<'unit'> = ({ s, roles }) => {
  let prev: string | undefined;
  let started = false;
  s.facts.forEach((f, i) => {
    if ((s.blocks[i] as ImportBlock).kind === 'pagebreak' || f.empty || s.skipped(i) || (started && f.unit === prev)) return;
    started = true;
    prev = f.unit;
    const unit = f.unit ?? '';
    const useBlock = (f.level > 0 || (f.short && (s.scores[i] ?? 0) >= PATTERN_THRESHOLD)) && f.marker === null;
    roles[i] = { type: 'chapter', consume: useBlock, title: useBlock ? f.text : unitTitle(unit), reason: { source: 'unit', unit } };
  });
  return null;
};

const patternRoles: ChapterRoles<'pattern'> = ({ s, roles }, rule) => {
  const { familyCount, acceptedFamilies } = s;
  const allowed = rule.families ? new Set(rule.families) : null;
  const use = (fam: PatternFamily): boolean => (allowed ? allowed.has(fam) && (familyCount.get(fam) ?? 0) > 0 : acceptedFamilies.has(fam));
  const chapterFams = [...familyCount.keys()].filter((f) => CHAPTER_FAMILIES.has(f) && use(f));
  const partFams = [...familyCount.keys()].filter((f) => PART_FAMILIES.has(f) && use(f));
  const partsAreChapters = chapterFams.length === 0;
  const parts: Parts = !partsAreChapters && partFams.length > 0 ? { families: partFams } : null;
  const live = chapterFams.length > 0 || partFams.length > 0;
  // A chapter line of another family that the repeat rule did not accept still splits when it carries strong signals of its
  // own (a page break, centring, bold): that is a chapter, not a mention, and the mixed families are flagged (Step F).
  const joins = (fam: PatternFamily, score: number): boolean =>
    !allowed && chapterFams.length > 0 && CHAPTER_FAMILIES.has(fam) && !chapterFams.includes(fam) && score >= PATTERN_THRESHOLD + 2;
  s.facts.forEach((f, i) => {
    const score = s.scores[i] ?? 0;
    if (score < PATTERN_THRESHOLD || s.excluded(i)) return;
    if (f.family && (chapterFams.includes(f.family) || joins(f.family, score))) roles[i] = titled('chapter', f, { source: 'pattern', family: f.family, score });
    else if (f.family && partFams.includes(f.family)) roles[i] = titled(partsAreChapters ? 'chapter' : 'part', f, { source: 'pattern', family: f.family, score });
    else if (!f.family && f.special && live) {
      roles[i] = { ...titled('chapter', f, { source: 'pattern', family: 'special', score }), ...(parts && f.special === 'epilogue' ? { topLevel: true } : {}) };
    }
  });
  return parts;
};

const pagebreakRoles: ChapterRoles<'pagebreak'> = ({ s, roles, labels }) => {
  let chapterNo = 0;
  s.facts.forEach((f, i) => {
    if ((s.blocks[i] as ImportBlock).kind === 'pagebreak' || f.empty || !f.afterPageBreak || s.skipped(i) || !isBreakStart(s.blocks, s.facts, i)) return;
    chapterNo++;
    const useBlock = (f.short || f.level > 0) && f.marker === null;
    roles[i] = { type: 'chapter', consume: useBlock, title: useBlock ? f.text : labels.chapter(chapterNo), reason: { source: 'pagebreak' } };
  });
  return null;
};

/** Step B: how each chapter rule marks its chapters (and Parts); returns the Parts it found. */
const CHAPTER_ROLES: { readonly [K in ChapterRule['kind']]: ChapterRoles<K> } = {
  auto: () => null,
  heading: headingRoles,
  style: styleRoles,
  unit: unitRoles,
  pattern: patternRoles,
  pagebreak: pagebreakRoles,
  none: () => null,
};

export interface Decisions {
  readonly survey: Survey;
  readonly roles: Roles;
  readonly chapterRule: ChapterRule;
  readonly parts: Parts;
  readonly sceneLevel: number | null;
  /** Scene-break markers as written (TOC lines left out), with counts. */
  readonly markerCount: Map<string, number>;
  /** Blocks after a run of two or more empty paragraphs. */
  readonly emptyRuns: number;
}

const isBoundary = (r: Role | undefined): boolean => r?.type === 'chapter' || r?.type === 'part';

/** Steps A to D: survey the book and give each block that starts something its role. */
export function decide(blocks: ImportBlock[], facts: Fact[], rules: Survey['rules'], labels: SplitLabels): Decisions {
  const s = surveyOf(blocks, facts, rules);
  const n = blocks.length;
  const roles: Roles = new Array(n);
  const chapterRule = resolveChapterRule(s);
  const parts = (CHAPTER_ROLES[chapterRule.kind] as ChapterRoles<ChapterRule['kind']>)({ s, roles, labels, wasAuto: rules.chapters.kind === 'auto' }, chapterRule);

  // Manual chapter edits.
  const ov = rules.overrides ?? {};
  const noSplit = new Set(ov.noSplit ?? []);
  for (const i of ov.chapterAt ?? []) {
    if (i < 0 || i >= n || i === s.titleIndex) continue;
    const f = facts[i] as Fact;
    const consume = f.marker !== null || (blocks[i] as ImportBlock).kind === 'heading';
    roles[i] = { type: 'chapter', consume, title: consume && f.text ? f.text : '', reason: { source: 'manual' } };
  }
  for (const i of noSplit) if (roles[i] && roles[i]!.type !== 'scene') roles[i] = undefined;

  // Step D: back matter after the first chapter.
  const firstBoundary = roles.findIndex(isBoundary);
  if (firstBoundary >= 0) {
    for (let i = firstBoundary + 1; i < n; i++) {
      if (s.backName(i) && !noSplit.has(i) && !s.toc.has(i)) roles[i] = titled('back', facts[i] as Fact, { source: 'back-matter' });
    }
  }

  const sceneLevel = sceneLevelOf(s, roles, chapterRule.kind === 'heading' ? chapterRule.level : 0);

  // Step C: scene breaks.
  const markerCount = new Map<string, number>();
  let emptyRuns = 0;
  facts.forEach((f, i) => {
    if (f.marker !== null && !s.toc.has(i)) markerCount.set(f.marker, (markerCount.get(f.marker) ?? 0) + 1);
    if (!f.empty && f.emptyBefore >= 2 && i > 0) emptyRuns++;
  });
  facts.forEach((f, i) => {
    if (roles[i] || s.skipped(i)) return;
    if (sceneLevel !== null && f.level === sceneLevel) roles[i] = titled('scene', f, { source: 'heading', level: f.level });
    else if (f.marker !== null && rules.scenes.breaks) roles[i] = { type: 'scene', consume: true, reason: { source: 'break', marker: f.marker } };
    else if (rules.scenes.emptyRuns && !f.empty && f.emptyBefore >= 2 && i > 0 && (blocks[i] as ImportBlock).kind !== 'pagebreak') {
      roles[i] = { type: 'scene', consume: false, reason: { source: 'empty-run', count: f.emptyBefore } };
    }
  });
  for (const i of ov.sceneAt ?? []) {
    if (i < 0 || i >= n || isBoundary(roles[i]) || roles[i]?.type === 'back') continue;
    roles[i] = { type: 'scene', consume: (facts[i] as Fact).marker !== null, reason: { source: 'manual' } };
  }
  for (const i of noSplit) if (roles[i]?.type === 'scene') roles[i] = undefined;

  return { survey: s, roles, chapterRule, parts, sceneLevel, markerCount, emptyRuns };
}

/** The heading level that starts scenes: as given, or under `auto` the first level below chapters used often enough. */
function sceneLevelOf(s: Survey, roles: Roles, chapterLevel: number): number | null {
  const { headingLevel } = s.rules.scenes;
  if (typeof headingLevel === 'number') return headingLevel;
  if (headingLevel !== 'auto') return null;
  const candidate = s.usedLevels.find((l) => l > chapterLevel);
  if (candidate === undefined) return null;
  const chaptersWith = new Set<number>();
  let chapterCount = 0;
  let total = 0;
  let c = -1;
  s.facts.forEach((f, i) => {
    if (roles[i]?.type === 'chapter') {
      c = i;
      chapterCount++;
    }
    if (f.level === candidate && !roles[i] && !s.skipped(i)) {
      total++;
      chaptersWith.add(c);
    }
  });
  return total >= 3 || (total >= 2 && chaptersWith.size / Math.max(chapterCount, 1) >= 0.5) ? candidate : null;
}
