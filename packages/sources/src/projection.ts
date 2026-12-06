/** The stored reading projection and its two reproducible text forms — sources-and-evidence.md §3.1. */

export interface ProjectionTextItem {
  /** The projection line this item belongs to. */
  readonly line: number;
  readonly text: string;
  /** The item's box in page fractions, unrotated top-left origin. */
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface ProjectionPage {
  readonly width: number;
  readonly height: number;
  readonly lines: readonly string[];
  readonly items?: readonly ProjectionTextItem[];
  readonly [key: string]: unknown;
}

export interface ProjectionBlock {
  readonly id: string;
  readonly heading?: number;
  readonly lines: readonly string[];
  readonly [key: string]: unknown;
}

export interface ReadingProjection {
  readonly version: 1;
  readonly extractor: string;
  readonly pages?: readonly ProjectionPage[];
  readonly blocks?: readonly ProjectionBlock[];
  readonly [key: string]: unknown;
}

export type ProjectionForm = 'joined' | 'dehyphenated';

function collapse(text: string): string {
  return text.replace(/\s+/gu, ' ').normalize('NFC');
}

/** `joined(lines)`: one space between lines, runs of whitespace collapsed, NFC. */
export function joined(lines: readonly string[]): string {
  return collapse(lines.join(' '));
}

function startsLower(line: string): boolean {
  return /^\p{Ll}/u.test(line);
}

function dehyphenatedLines(lines: readonly string[]): string {
  const parts: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index] ?? '';
    let removeBreak = false;
    const next = lines[index + 1];
    if (line.endsWith('-') && next !== undefined && startsLower(next)) {
      line = line.slice(0, -1);
      removeBreak = true;
    }
    parts.push(line);
    if (index < lines.length - 1 && !removeBreak) parts.push(' ');
  }
  return collapse(parts.join(''));
}

/** `dehyphenated(lines)`: the fallback comparison form of §3.1. */
export function dehyphenated(lines: readonly string[]): string {
  return dehyphenatedLines(lines);
}

/**
 * The fallback form plus, for every character in it, that character's offset in
 * the joined form. The two forms differ only where a hyphenated line break was
 * removed, so the map is aligned after whitespace collapsing and NFC rather
 * than derived from raw line offsets (which both normalisations can move).
 */
export function dehyphenatedWithMap(lines: readonly string[]): { text: string; map: number[]; joinedText: string } {
  const joinedText = joined(lines);
  const text = dehyphenatedLines(lines);
  const map: number[] = [];
  let at = 0;
  for (let index = 0; index < text.length; index += 1) {
    while (at < joinedText.length && joinedText[at] !== text[index]) {
      if (joinedText[at] === '-' && joinedText[at + 1] === ' ') at += 2;
      else at += 1;
    }
    if (at >= joinedText.length) return { text, map: [], joinedText };
    map.push(at);
    at += 1;
  }
  return { text, map, joinedText };
}

export function projectionLines(projection: ReadingProjection, address: { page: number } | { block: string }): readonly string[] | undefined {
  if ('page' in address) return projection.pages?.[address.page]?.lines;
  return projection.blocks?.find((block) => block.id === address.block)?.lines;
}

export function projectionText(projection: ReadingProjection, address: { page: number } | { block: string }, form: ProjectionForm = 'joined'): string | undefined {
  const lines = projectionLines(projection, address);
  if (lines === undefined) return undefined;
  return form === 'joined' ? joined(lines) : dehyphenated(lines);
}

/** Every address in projection order: pages first, then blocks. */
export function projectionAddresses(projection: ReadingProjection): readonly ({ page: number } | { block: string })[] {
  return [
    ...(projection.pages ?? []).map((_, page) => ({ page }) as const),
    ...(projection.blocks ?? []).map((block) => ({ block: block.id }) as const),
  ];
}
