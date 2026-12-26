/**
 * Block-kind projections — sources-and-evidence.md §2.5. An imported kind's reader (the plain-text reader, the XHTML walker, the
 * EPUB and RTF readers) answers import-core's block list; the shelf stores what it returned as the projection's `blocks`, so a quote
 * addresses "block 14" a year later. The input is structural: `@caotang/sources` does not depend on `@caotang/import-core`, and any
 * reader's blocks satisfy it.
 */

import type { ProjectionBlock, ReadingProjection } from './projection.js';

/** The part of an import-core block the projection keeps: its plain text and, on a heading, the level. */
export interface ProjectionSourceBlock {
  readonly kind: 'heading' | 'para' | 'break' | 'pagebreak' | 'image' | 'other';
  readonly text?: string;
  readonly level?: number;
}

/**
 * The reading projection of a block list: one projection block per non-empty text block, ids `b_1…` in reading order — the order
 * `projectionAddresses` walks them, so a citation's candidates list reads as the page does. Breaks, page breaks and images carry no
 * quotable text and are skipped; a heading's level rides as `heading`, as §3.1's example shows it.
 */
export function projectionFromBlocks(blocks: readonly ProjectionSourceBlock[], extractor: string): ReadingProjection {
  const out: ProjectionBlock[] = [];
  for (const block of blocks) {
    if (block.kind !== 'para' && block.kind !== 'heading' && block.kind !== 'other') continue;
    const text = (block.text ?? '').trim();
    if (text === '') continue;
    out.push({
      id: `b_${out.length + 1}`,
      ...(block.kind === 'heading' && block.level !== undefined ? { heading: block.level } : {}),
      lines: [text],
    });
  }
  return { version: 1, extractor, blocks: out };
}
