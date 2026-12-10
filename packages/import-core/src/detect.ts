/**
 * The splitter's survey of a book (import-core.md §3 Steps A, B and D): the table of contents, the book title, the heading levels
 * in use, the pattern candidates and the families the repeat rule accepts, chapter styles, source units and page breaks, and
 * from those the chapter rule `auto` resolves to. Nothing here assigns a split; roles.ts does, from this survey.
 */
import { findToc, isBreakStart, levelLooksLikeParts, PATTERN_THRESHOLD, scoreOf, type Fact } from './facts.js';
import type { ImportBlock } from './model.js';
import type { ChapterRule, PatternFamily, SplitRules } from './rules.js';
import { isBackMatterTitle, isChapterStyle, PART_FAMILIES } from './text.js';

export interface Survey {
  readonly blocks: ImportBlock[];
  readonly facts: Fact[];
  readonly rules: SplitRules;
  readonly totalWords: number;
  readonly toc: Set<number>;
  /** The book title's block, or -1. */
  readonly titleIndex: number;
  readonly titleSource: 'heading' | 'style';
  /** Explicit heading levels in use (title, TOC and back-matter headings left out), with counts; `usedLevels` in order. */
  readonly levelCount: Map<number, number>;
  readonly usedLevels: number[];
  /** Each block's pattern score (§3 Step A). */
  readonly scores: Int8Array;
  readonly familyCount: Map<PatternFamily, number>;
  readonly acceptedFamilies: Set<PatternFamily>;
  /** Paragraph styles on short lines used at least twice. */
  readonly styles: { styleName: string; count: number }[];
  /** Distinct `sourceUnit` values, in order. */
  readonly units: string[];
  readonly pageBreaksWithText: number;
  /** The block is the book title or part of the table of contents, which no rule splits at. */
  skipped(i: number): boolean;
  /** The block reads as a back-matter heading ("Acknowledgements"), which Step D handles. */
  backName(i: number): boolean;
  /** Skipped, or a back-matter heading. */
  excluded(i: number): boolean;
}

export function surveyOf(blocks: ImportBlock[], facts: Fact[], rules: SplitRules): Survey {
  const n = blocks.length;
  let totalWords = 0;
  for (const f of facts) totalWords += f.words;
  const toc = findToc(blocks, facts);
  const backName = (i: number): boolean => {
    const f = facts[i] as Fact;
    return (f.level > 0 || f.short || f.titleStyle) && isBackMatterTitle(f.text);
  };
  const { titleIndex, titleSource } = bookTitle(facts, rules, toc, backName);
  const skipped = (i: number): boolean => i === titleIndex || toc.has(i);
  const excluded = (i: number): boolean => skipped(i) || backName(i);

  const levelCount = new Map<number, number>();
  const scores = new Int8Array(n);
  const familyCount = new Map<PatternFamily, number>();
  const styleCount = new Map<string, number>();
  const units: string[] = [];
  const unitSeen = new Set<string>();
  let pageBreaksWithText = 0;
  for (let i = 0; i < n; i++) {
    const f = facts[i] as Fact;
    if (!excluded(i)) {
      if (f.level > 0) levelCount.set(f.level, (levelCount.get(f.level) ?? 0) + 1);
      const s = scoreOf(f, blocks[i] as ImportBlock);
      scores[i] = s;
      if (s >= PATTERN_THRESHOLD && f.family) familyCount.set(f.family, (familyCount.get(f.family) ?? 0) + 1);
    }
    if (f.styleName && f.short && f.level === 0 && !f.titleStyle && !f.toc && i !== titleIndex) styleCount.set(f.styleName, (styleCount.get(f.styleName) ?? 0) + 1);
    if (f.unit !== undefined && !unitSeen.has(f.unit)) {
      unitSeen.add(f.unit);
      units.push(f.unit);
    }
    if ((blocks[i] as ImportBlock).kind !== 'pagebreak' && !f.empty && f.afterPageBreak && (i === 0 || isBreakStart(blocks, facts, i))) pageBreaksWithText++;
  }
  const repeatOk = (family: PatternFamily, count: number): boolean => (PART_FAMILIES.has(family) ? count >= 2 : count >= 3 || (count >= 2 && totalWords < 20_000));
  return {
    blocks,
    facts,
    rules,
    totalWords,
    toc,
    titleIndex,
    titleSource,
    levelCount,
    usedLevels: [...levelCount.keys()].sort((a, b) => a - b),
    scores,
    familyCount,
    acceptedFamilies: new Set([...familyCount].filter(([family, count]) => repeatOk(family, count)).map(([family]) => family)),
    styles: [...styleCount].filter(([, c]) => c >= 2).map(([styleName, count]) => ({ styleName, count })),
    units,
    pageBreaksWithText,
    skipped,
    backName,
    excluded,
  };
}

/** §3 Step B.2: a single Title-style paragraph before any heading, else a single top heading the chapter rule does not use. */
function bookTitle(facts: Fact[], rules: SplitRules, toc: Set<number>, isBackName: (i: number) => boolean): { titleIndex: number; titleSource: 'heading' | 'style' } {
  let firstHeading = -1;
  let titleStyleIdx = -1;
  let titleStyleCount = 0;
  for (let i = 0; i < facts.length; i++) {
    if (toc.has(i)) continue;
    const f = facts[i] as Fact;
    if (f.titleStyle) {
      titleStyleCount++;
      if (titleStyleIdx < 0) titleStyleIdx = i;
    }
    if (f.level > 0 && firstHeading < 0 && !isBackName(i)) firstHeading = i;
  }
  if (titleStyleCount === 1 && (firstHeading < 0 || titleStyleIdx <= firstHeading)) return { titleIndex: titleStyleIdx, titleSource: 'style' };
  if (firstHeading < 0) return { titleIndex: -1, titleSource: 'heading' };
  const top = (facts[firstHeading] as Fact).level;
  let minLevel = 7;
  let countAtTop = 0;
  for (let i = 0; i < facts.length; i++) {
    const f = facts[i] as Fact;
    if (f.level === 0 || toc.has(i) || isBackName(i)) continue;
    if (f.level < minLevel) minLevel = f.level;
    if (f.level === top) countAtTop++;
  }
  const chosenLevel = rules.chapters.kind === 'heading' ? rules.chapters.level : 0;
  const titled = !facts.some((fact) => fact.chapter) && top === minLevel && countAtTop === 1 && chosenLevel !== top;
  return { titleIndex: titled ? firstHeading : -1, titleSource: 'heading' };
}

/** §3 Step B: what `auto` resolves to (a rule other than `auto` is used as given). */
export function resolveChapterRule(s: Survey): ChapterRule {
  const rule = s.rules.chapters;
  if (rule.kind !== 'auto') return rule;
  const { facts, usedLevels, levelCount } = s;
  const declared = usedLevels.find((level) => facts.some((fact, index) => index !== s.titleIndex && !s.toc.has(index) && fact.level === level && fact.chapter));
  if (declared !== undefined) return { kind: 'heading', level: declared };
  const repeated = usedLevels.filter((l) => (levelCount.get(l) ?? 0) >= 2);
  const l0 = repeated[0];
  if (l0 !== undefined) {
    const l1 = repeated.find((l) => l > l0);
    return { kind: 'heading', level: l1 !== undefined && levelLooksLikeParts(facts, l0, s.titleIndex) ? l1 : l0 };
  }
  const chapterStyle = s.styles.filter((style) => isChapterStyle(style.styleName)).sort((a, b) => b.count - a.count)[0];
  if (chapterStyle) return { kind: 'style', styleName: chapterStyle.styleName };
  if (s.units.length >= 2) return { kind: 'unit' };
  if (s.acceptedFamilies.size > 0) return { kind: 'pattern' };
  if (s.pageBreaksWithText >= 3) return { kind: 'pagebreak' };
  return { kind: 'none' };
}
