/**
 * The HTML walker mutable state (#299): the tables a walk fills while it reads a page — blocks, losses, pictures, anchors,
 * notes and the ids waiting for the next block — and the helpers every walk step uses to write into them.
 */

import type { Align, ImportBlock, LossWarning } from '@caotang/import-core';
import { attr, type XmlElement } from '@caotang/import-read/xml';

import type { HtmlDropped, HtmlNote, HtmlNoteRef, HtmlSkipped } from './types.js';

/** A class's resolved text-align and font-weight, from the `<style>` rules. */
export interface ClassStyle {
  align?: Align;
  bold?: boolean;
}

export interface WalkState {
  blocks: ImportBlock[];
  losses: LossWarning[];
  images: Map<string, string>;
  remoteImages: string[];
  dropped: HtmlDropped;
  styles: Map<string, ClassStyle>;
  unit: string;
  refPrefix: string;
  anchors: Map<string, number>;
  /** The ids of the elements entered since the last block, all naming the next block. */
  pendingAnchors: string[];
  noterefs: HtmlNoteRef[];
  notes: HtmlNote[];
  noteLabels: Map<string, string>;
  skip: readonly string[];
  skipped: HtmlSkipped[];
  firstNoteLabel: number;
}

/** Whether an element matches one of the reader's `.class` / `#id` skip selectors. */
export function skippedBy(element: XmlElement, selectors: readonly string[]): string | undefined {
  if (selectors.length === 0) return undefined;
  const classes = (attr(element, 'class') ?? '').split(/\s+/);
  const id = attr(element, 'id') ?? '';
  for (const selector of selectors) {
    if (selector.startsWith('#') ? selector.slice(1) === id : classes.includes(selector.slice(1))) return selector;
  }
  return undefined;
}

/** Add a block, giving it the ids of the elements it came from. */
export function pushBlock(state: WalkState, block: ImportBlock): void {
  for (const id of state.pendingAnchors) if (!state.anchors.has(id)) state.anchors.set(id, state.blocks.length);
  state.pendingAnchors.length = 0;
  state.blocks.push(block);
}
