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

/**
 * The indexes of the items a span of the joined projection covers. `from`/`to` count in `joined(lines)` — the
 * whitespace-collapsed, NFC form a citation's span addresses (sources-and-evidence.md §5.1) — while the items sit in
 * the raw page text, so each item's endpoints cross through `projectionOffset` before the intersection test. An item
 * the line reconstruction cannot place never intersects, because a highlight drawn at a guessed position is worse
 * than none.
 */
export function itemsInSpan(
  lines: readonly string[],
  items: readonly ItemLike[],
  offsets: readonly (ItemLineOffset | undefined)[],
  from: number,
  to: number,
): readonly number[] {
  const raw = lines.join(' ');
  const lineStarts: number[] = [];
  let at = 0;
  for (const line of lines) {
    lineStarts.push(at);
    at += line.length + 1;
  }
  const covered: number[] = [];
  items.forEach((item, index) => {
    const offset = offsets[index];
    const lineStart = lineStarts[item.line];
    if (offset === undefined || lineStart === undefined) return;
    const start = projectionOffset(raw, lineStart + offset.start);
    const end = projectionOffset(raw, lineStart + offset.end);
    if (start < to && end > from) covered.push(index);
  });
  return covered;
}

/** Offset in whitespace-collapsed text corresponding to a raw-text offset. */
export function collapsedRawOffset(raw: string, rawOffset: number): number {
  return raw.slice(0, Math.max(0, rawOffset)).replace(/\s+/gu, ' ').length;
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
  const distances = occurrences.map((occurrence) => Math.abs(occurrence - approximateStart));
  const nearest = distances.reduce((least, distance) => Math.min(least, distance), Number.POSITIVE_INFINITY);
  const index = distances.indexOf(nearest);
  return index === -1 || distances.lastIndexOf(nearest) !== index ? 'ambiguous' : (occurrences[index] ?? 'ambiguous');
}
