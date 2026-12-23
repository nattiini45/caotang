/**
 * Reading the writer's passage out of the browser's selection over the source reader's text layer (sources-and-evidence.md §5):
 * the text as a normalized quote, the rectangles it covers relative to the layer, and the approximate start offset in the page's
 * projection when the selection's endpoints land on a projected item. Pure over the DOM selection and the selection model; the
 * reader only listens for selection changes and stores the answer.
 */

import type { SourceRect } from '@caotang/sources';
import type { ItemLineOffset } from '../source-pdf/text-items.js';
import { projectionOffset } from '../source-pdf/text-items.js';

/** The page's lines, projected items and their line offsets, with the raw page text the offsets count in. */
export interface SourceSelectionModel {
  readonly lines: readonly string[];
  readonly items: readonly { readonly line: number; readonly text: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number }[];
  readonly offsets: readonly (ItemLineOffset | undefined)[];
  readonly raw: string;
}

/** The selected passage: its quote, the boxes it covers and, when known, where it starts in the page's text. */
export interface CapturedPassage {
  readonly exact: string;
  readonly rects: readonly SourceRect[];
  readonly approximateStart?: number;
}

/**
 * What a selection change asks of the reader: keep the passage it holds, clear it because the selection left the layer, or hold
 * this new one.
 */
export type PassageCapture =
  | { readonly action: 'keep' }
  | { readonly action: 'clear' }
  | { readonly action: 'set'; readonly passage: CapturedPassage };

const KEEP: PassageCapture = { action: 'keep' };
const CLEAR: PassageCapture = { action: 'clear' };

/** The selection's start as an offset in the page's projection, or undefined when it sits outside any item. */
function endpointOffset(container: Node, offset: number, selectionModel: SourceSelectionModel | undefined): number | undefined {
  if (selectionModel === undefined) return undefined;
  const itemSpan = container.nodeType === Node.TEXT_NODE
    ? container.parentElement?.closest<HTMLElement>('[data-source-item]')
    : container instanceof HTMLElement ? container.closest<HTMLElement>('[data-source-item]') : null;
  const itemIndex = Number(itemSpan?.dataset.sourceItem);
  const item = selectionModel.items[itemIndex];
  const itemOffset = selectionModel.offsets[itemIndex];
  if (itemSpan === null || itemSpan === undefined || item === undefined || itemOffset === undefined) return undefined;
  let characterOffset = 0;
  if (container.nodeType === Node.TEXT_NODE) characterOffset = offset;
  else if (container instanceof HTMLElement) {
    for (let index = 0; index < offset; index += 1) characterOffset += container.childNodes[index]?.textContent?.length ?? 0;
  }
  const lineStart = selectionModel.lines.slice(0, item.line).reduce((sum, line) => sum + line.length + 1, 0);
  return projectionOffset(selectionModel.raw, lineStart + itemOffset.start + characterOffset);
}

/** The selection's boxes as fractions of the text layer, dropping boxes a browser reports with no size. */
function rectsInLayer(layer: HTMLElement, range: Range): readonly SourceRect[] {
  const box = layer.getBoundingClientRect();
  return [...range.getClientRects()].flatMap((rect) => {
    const x = (rect.left - box.left) / box.width, y = (rect.top - box.top) / box.height, w = rect.width / box.width, h = rect.height / box.height;
    return Number.isFinite(x + y + w + h) && w > 0 && h > 0 ? [{ x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)), w: Math.max(0, Math.min(1, w)), h: Math.max(0, Math.min(1, h)) }] : [];
  });
}

/**
 * What the current browser selection means for the reader's held passage. Opening the passage menu or pressing Highlight can
 * collapse the browser selection before the action runs; a collapsed selection therefore keeps the last passage the writer chose.
 * A selection that moved outside the layer, or a non-empty one whose text normalizes to nothing, clears it.
 */
export function capturePassage(layer: HTMLElement | null, selection: Selection | null, selectionModel: SourceSelectionModel | undefined): PassageCapture {
  if (layer === null || selection === null || selection.rangeCount === 0) return KEEP;
  if (selection.isCollapsed) return KEEP;
  const range = selection.getRangeAt(0);
  if (!layer.contains(range.commonAncestorContainer)) return CLEAR;
  const exact = selection.toString().replace(/\s+/gu, ' ').trim().normalize('NFC');
  if (exact === '') return CLEAR;
  const approximateStart = endpointOffset(range.startContainer, range.startOffset, selectionModel);
  return { action: 'set', passage: { exact, rects: rectsInLayer(layer, range), ...(approximateStart === undefined ? {} : { approximateStart }) } };
}
