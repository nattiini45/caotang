/**
 * What the splitter knows about each block before it decides anything (import-core.md §3): its text, explicit heading level,
 * scene-break marker, pattern family, page breaks and blank lines around it, and the reader's own signals; and the whole-book
 * scans built on those facts (the table of contents, running headers, page-break starts).
 */
import type { ImportBlock } from './model.js';
import type { PatternFamily } from './rules.js';
import type { SpecialKind } from './text.js';
import { breakMarkerOf, countWords, headingStyleLevel, isPartStyle, isShortLine, isTitleStyle, isTocStyle, isTocTitle, matchFamily, PART_FAMILIES, specialOf, tocKey } from './text.js';

export interface Fact {
  text: string;
  words: number;
  empty: boolean;
  /** Explicit heading level (heading kind, outline level, "Heading N" style); 0 for none. */
  level: number;
  titleStyle: boolean;
  /** Strong scene-break marker as written, or null. */
  marker: string | null;
  short: boolean;
  family: PatternFamily | null;
  special: SpecialKind | null;
  afterPageBreak: boolean;
  emptyBefore: number;
  emptyAfter: number;
  unit: string | undefined;
  chapter: boolean;
  part: boolean;
  partDepth: number | undefined;
  topLevel: boolean;
  styleName: string | undefined;
  toc: boolean;
}

/** A block's Markdown: headings, paragraphs and degraded content have one, breaks and pictures none. */
export function blockMd(b: ImportBlock): string {
  return b.kind === 'heading' || b.kind === 'para' || b.kind === 'other' ? b.md : '';
}

function blockText(b: ImportBlock): string {
  return b.kind === 'heading' || b.kind === 'para' ? b.text : blockMd(b);
}

export function factsOf(blocks: ImportBlock[]): Fact[] {
  const facts: Fact[] = new Array(blocks.length);
  let pendingBreak = false;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i] as ImportBlock;
    const src = b.kind === 'pagebreak' ? undefined : b.src;
    const text = blockText(b).trim();
    const textual = b.kind === 'para' || b.kind === 'heading';
    const empty = textual && !text;
    let level = 0;
    if (b.kind === 'heading' && text) level = Math.min(Math.max(Math.round(b.level), 1), 6);
    else if (b.kind === 'para' && text) {
      if (src?.outlineLevel && src.outlineLevel >= 1 && src.outlineLevel <= 9) level = Math.min(Math.round(src.outlineLevel), 6);
      else level = headingStyleLevel(src?.styleName);
    }
    let marker: string | null = null;
    if (b.kind === 'break') marker = b.marker.trim() || '<hr>';
    else if (b.kind === 'heading' && !text) marker = '#';
    else if (b.kind === 'para' && text && level === 0) marker = breakMarkerOf(text, src?.align === 'center');
    // Patterns only matter on a short line (or a heading), so long paragraphs skip the regexes.
    const lineish = textual && !!text && marker === null && text.length <= 80;
    facts[i] = {
      text,
      words: marker === null ? countWords(text) : 0,
      empty,
      level,
      titleStyle: textual && !!text && isTitleStyle(src?.styleName),
      marker,
      short: lineish && isShortLine(text),
      family: lineish ? (matchFamily(text)?.family ?? null) : null,
      special: lineish ? specialOf(text) : null,
      afterPageBreak: pendingBreak || !!src?.pageBreakBefore,
      emptyBefore: src?.emptyBefore ?? 0,
      emptyAfter: src?.emptyAfter ?? 0,
      unit: src?.sourceUnit,
      chapter: src?.chapter === true,
      part: src?.part === true,
      partDepth: src?.partDepth,
      topLevel: src?.topLevel === true,
      styleName: src?.styleName,
      toc: !!src?.toc || (b.kind === 'para' && isTocStyle(src?.styleName)),
    };
    if (b.kind === 'pagebreak') pendingBreak = true;
    else if (!empty) pendingBreak = false;
  }
  // Empty paragraphs around each block, counted from the blocks themselves for readers that emit empty paragraphs.
  countEmpties(facts, 'emptyBefore', 0, 1);
  countEmpties(facts, 'emptyAfter', facts.length - 1, -1);
  return facts;
}

function countEmpties(facts: Fact[], field: 'emptyBefore' | 'emptyAfter', from: number, step: 1 | -1): void {
  let run = 0;
  for (let i = from; i >= 0 && i < facts.length; i += step) {
    const f = facts[i] as Fact;
    if (f.empty) run++;
    else {
      f[field] = Math.max(f[field], run);
      run = 0;
    }
  }
}

/** The score a pattern candidate needs (§3 Step A). */
export const PATTERN_THRESHOLD = 4;

/** §3 Step A score for a pattern candidate. Pattern signals count only on a short line; 0 when the line cannot be a candidate. */
export function scoreOf(f: Fact, b: ImportBlock): number {
  if (!f.short || (!f.family && !f.special)) return 0;
  const src = b.kind === 'heading' || b.kind === 'para' ? b.src : undefined;
  let s = 1; // short line
  s += f.family === 'number' ? 2 : 3;
  if (f.afterPageBreak) s += 2;
  if (src?.align === 'center') s += 1;
  if (src?.allBold || src?.allCaps || (src?.fontSizeRel ?? 0) >= 1.2 || f.level > 0) s += 1;
  if (f.emptyBefore >= 1 && f.emptyAfter >= 1) s += 1;
  return s;
}

/** The first non-empty block after a page break (or a `pageBreakBefore` block). */
export function isBreakStart(blocks: ImportBlock[], facts: Fact[], i: number): boolean {
  const b = blocks[i] as ImportBlock;
  if (b.kind === 'pagebreak' || !(facts[i] as Fact).afterPageBreak) return false;
  if ((b.kind === 'heading' || b.kind === 'para') && b.src?.pageBreakBefore) return true;
  for (let j = i - 1; j >= 0; j--) {
    if ((blocks[j] as ImportBlock).kind === 'pagebreak') return true;
    if (!(facts[j] as Fact).empty) return false;
  }
  return false;
}

/** Heading level `l0` names Parts when most of its headings read as parts ("Part One", "Teil 2", "第一部") or carry a part style. */
export function levelLooksLikeParts(facts: Fact[], l0: number, titleIndex: number): boolean {
  let total = 0;
  let parts = 0;
  for (let i = 0; i < facts.length; i++) {
    const f = facts[i] as Fact;
    if (f.level !== l0 || i === titleIndex) continue;
    total++;
    if ((f.family && PART_FAMILIES.has(f.family)) || isPartStyle(f.styleName)) parts++;
  }
  return total > 0 && parts / total >= 0.5;
}

/** §3 Step D: a run of ≥ 3 short lines near the start whose texts re-occur later, or blocks marked/styled as a TOC field. */
export function findToc(blocks: ImportBlock[], facts: Fact[]): Set<number> {
  const set = new Set<number>();
  const n = blocks.length;
  for (let i = 0; i < n; i++) if ((facts[i] as Fact).toc) set.add(i);
  const horizon = Math.max(40, Math.floor(n * 0.15));
  const lineLike = (i: number): boolean => {
    const f = facts[i] as Fact;
    const b = blocks[i] as ImportBlock;
    if ((b.kind !== 'para' && b.kind !== 'heading') || !f.text || f.marker !== null || f.text.length > 100) return false;
    const key = tocKey(f.text);
    return key.length > 0 && key.length <= 80;
  };
  const blank = (i: number): boolean => (facts[i] as Fact).empty || (blocks[i] as ImportBlock).kind === 'pagebreak';
  // Keys of every line-like block, by position, so a TOC line can be matched with a later heading.
  const lastAt = new Map<string, number>();
  for (let i = 0; i < n; i++) if (lineLike(i)) lastAt.set(tocKey((facts[i] as Fact).text), i);
  let i = 0;
  while (i < Math.min(horizon, n)) {
    if (!lineLike(i)) {
      i++;
      continue;
    }
    const run: number[] = [];
    for (let j = i; j < n; j++) {
      if (blank(j)) continue;
      if (!lineLike(j)) break;
      const later = lastAt.get(tocKey((facts[j] as Fact).text));
      if (later === undefined || later <= j) break;
      run.push(j);
    }
    if (run.length < 3) {
      i++;
      continue;
    }
    // A "Contents" heading right before the run belongs to it.
    for (let k = (run[0] as number) - 1; k >= 0; k--) {
      if (blank(k)) continue;
      if (isTocTitle((facts[k] as Fact).text)) set.add(k);
      break;
    }
    for (const r of run) set.add(r);
    i = (run[run.length - 1] as number) + 1;
  }
  return set;
}

/** Identical short lines just after or just before ≥ 3 page breaks: likely running headers from a PDF conversion. */
export function runningHeaders(blocks: ImportBlock[], facts: Fact[]): { text: string; count: number }[] {
  const counts = new Map<string, number>();
  const bump = (from: number, step: 1 | -1): void => {
    for (let j = from; j >= 0 && j < blocks.length; j += step) {
      const f = facts[j] as Fact;
      if (f.empty) continue;
      if ((blocks[j] as ImportBlock).kind !== 'pagebreak' && f.text && f.short && f.marker === null) counts.set(f.text, (counts.get(f.text) ?? 0) + 1);
      return;
    }
  };
  for (let i = 0; i < blocks.length; i++) {
    if ((blocks[i] as ImportBlock).kind !== 'pagebreak') continue;
    bump(i + 1, 1);
    bump(i - 1, -1);
  }
  return [...counts]
    .filter(([, c]) => c >= 3)
    .map(([text, count]) => ({ text, count }))
    .sort((a, b) => b.count - a.count || a.text.localeCompare(b.text));
}
