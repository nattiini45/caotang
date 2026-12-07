/** Reconstructs where extraction's text items sit inside the projection lines they compose. */

import type { ProjectionTextItem } from '@caotang/sources';

export interface ItemLineOffset {
  readonly start: number;
  readonly end: number;
}

type ItemLike = Pick<ProjectionTextItem, 'line' | 'text'>;

/**
 * Find each item in its line, scanning in extraction order. Extraction inserts spaces between adjacent
 * items when their boxes have a word gap, so raw item text alone is not enough to reconstruct a line.
 */
export function itemLineOffsets(
  lines: readonly string[],
  items: readonly ItemLike[],
): readonly (ItemLineOffset | undefined)[] {
  const cursors = new Map<number, number>();
  return items.map((item) => {
    const line = lines[item.line];
    if (line === undefined) return undefined;
    const from = cursors.get(item.line) ?? 0;
    const start = line.indexOf(item.text, from);
    if (start === -1) return undefined;
    const end = start + item.text.length;
    cursors.set(item.line, end);
    return { start, end };
  });
}

/** Item text plus the whitespace the reconstructed line places immediately after it. */
export function paddedItemText(lines: readonly string[], items: readonly ItemLike[], index: number, allOffsets?: readonly (ItemLineOffset | undefined)[]): string {
  const item = items[index];
  const line = item === undefined ? undefined : lines[item.line];
  const offset = item === undefined ? undefined : (allOffsets ?? itemLineOffsets(lines, items))[index];
  if (item === undefined || line === undefined || offset === undefined) return item?.text ?? '';
  let end = offset.end;
  while (line[end] === ' ') end += 1;
  const text = line.slice(offset.start, end);
  const lastOnLine = items[index + 1]?.line !== item.line;
  return end === line.length && lastOnLine && item.line < lines.length - 1 ? `${text} ` : text;
}

/** Offset in whitespace-collapsed text corresponding to a raw-text offset. */
export function collapsedRawOffset(raw: string, rawOffset: number): number {
  let collapsed = 0;
  let inWhitespace = false;
  for (let index = 0; index < Math.min(rawOffset, raw.length); index += 1) {
    if (/\s/u.test(raw[index] ?? '')) {
      if (!inWhitespace) collapsed += 1;
      inWhitespace = true;
    } else {
      collapsed += 1;
      inWhitespace = false;
    }
  }
  return collapsed;
}


/** Offset in the joined projection for a raw page-text offset, through whitespace collapsing and NFC. */
export function projectionOffset(raw: string, rawOffset: number): number {
  const collapsedAt = collapsedRawOffset(raw, rawOffset);
  const collapsed = raw.replace(/\s+/gu, ' ');
  if (collapsed === collapsed.normalize('NFC')) return collapsedAt;
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  let rawAt = 0;
  let collapsedOut = 0;
  let normalizedOut = 0;
  for (const part of segmenter.segment(collapsed)) {
    const cluster = part.segment;
    const nextRaw = rawAt + cluster.length;
    const normalizedLength = cluster.normalize('NFC').length;
    if (collapsedAt < nextRaw) return normalizedOut + Math.min(collapsedAt - rawAt, normalizedLength);
    collapsedOut += cluster.length;
    normalizedOut += normalizedLength;
    rawAt = nextRaw;
  }
  return normalizedOut + Math.max(0, collapsedAt - collapsedOut);
}

/**
 * Choose the occurrence a browser selection points at. Repeated text is not guessed: without a
 * unique nearest position the caller must refuse rather than pin the wrong passage.
 */
export function chooseOccurrence(text: string, exact: string, approximateStart?: number): number | 'not-found' | 'ambiguous' {
  const occurrences: number[] = [];
  let at = text.indexOf(exact);
  while (at !== -1) {
    occurrences.push(at);
    at = text.indexOf(exact, at + 1);
  }
  if (occurrences.length === 0) return 'not-found';
  if (occurrences.length === 1) return occurrences[0] ?? 'not-found';
  if (approximateStart === undefined) return 'ambiguous';
  let best: number | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  let tied = false;
  for (const occurrence of occurrences) {
    const distance = Math.abs(occurrence - approximateStart);
    if (distance < bestDistance) {
      best = occurrence;
      bestDistance = distance;
      tied = false;
    } else if (distance === bestDistance) {
      tied = true;
    }
  }
  return tied || best === undefined ? 'ambiguous' : best;
}
