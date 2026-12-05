/** The stored reading projection and its two reproducible text forms — sources-and-evidence.md §3.1. */

export interface ProjectionPage {
  readonly width: number;
  readonly height: number;
  readonly lines: readonly string[];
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
  return /^\s*\p{Ll}/u.test(line);
}

/** `dehyphenated(lines)`: the fallback comparison form of §3.1. */
export function dehyphenated(lines: readonly string[]): string {
  return dehyphenatedWithMap(lines).text;
}

/**
 * The fallback form plus, for every character in it, that character's offset in
 * the joined form. The map is what lets a fallback match be written back in the
 * coordinates the anchor format stores.
 */
export function dehyphenatedWithMap(lines: readonly string[]): { text: string; map: number[]; joinedText: string } {
  const joinedText = joined(lines);
  const parts: string[] = [];
  const map: number[] = [];
  let joinedOffset = 0;
  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index] ?? '';
    let removeHyphen = false;
    const next = lines[index + 1];
    if (line.endsWith('-') && next !== undefined && startsLower(next)) {
      line = line.slice(0, -1);
      removeHyphen = true;
    }
    for (let charIndex = 0; charIndex < line.length; charIndex += 1) {
      parts.push(line[charIndex] ?? '');
      map.push(joinedOffset + charIndex);
    }
    joinedOffset += (lines[index] ?? '').length;
    if (index < lines.length - 1) {
      if (!removeHyphen) {
        parts.push(' ');
        map.push(joinedOffset);
      }
      joinedOffset += 1;
    }
  }
  // The joined form collapses whitespace before NFC. Input lines are extractor
  // lines and ordinarily carry no leading/trailing whitespace; when one does,
  // offsets after that whitespace cannot be mapped faithfully, so verification
  // uses this map only for the extractor's ordinary shape.
  return { text: collapse(parts.join('')), map, joinedText };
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
