/**
 * Where an AO3 preface's regions sit in the work (#297, epic #263): the shared HTML walker and the EPUB reader keep
 * the tag list, summary and notes out of the prose, and this places each kept-out region at the block it sat before
 * as a note the preview can attach to the right node. A chapter heading's own link back to the site is stripped too,
 * since the anchor points nowhere in a download. No DOM, no dependency.
 */

import type { ImportDocument } from '@caotang/import-core';

import type { Ao3Meta } from './preface.js';
import type { Ao3Note } from './types.js';

/** The last heading at or before a block: the chapter a note belongs to, or none for the work's own notes. */
function headingBefore(document: ImportDocument, blockIndex: number): string | null {
  for (let i = Math.min(blockIndex, document.blocks.length) - 1; i >= 0; i -= 1) {
    const block = document.blocks[i];
    if (block?.kind === 'heading') return block.text;
  }
  return null;
}

/**
 * The preface regions the walker kept out, as placed notes. The preface parser already knows which text is the
 * work's summary, its notes, its end notes and each chapter's, so a region is matched to it; a region the parser did
 * not name falls back to the heading it sits under.
 */
export function notesOf(document: ImportDocument, regions: readonly { selector: string; blockIndex: number; text: string }[], meta: Ao3Meta): Ao3Note[] {
  const notes: Ao3Note[] = [];
  for (const region of regions) {
    const text = region.text;
    if (text === '') continue;
    if (region.selector === '#work_endnotes' || (meta.endNotes !== '' && text === meta.endNotes)) {
      notes.push({ blockIndex: region.blockIndex, kind: 'end-notes', text });
      continue;
    }
    if (meta.summary !== '' && text === meta.summary) {
      notes.push({ blockIndex: region.blockIndex, kind: 'work-summary', text });
      continue;
    }
    if (meta.notes !== '' && text === meta.notes) {
      notes.push({ blockIndex: region.blockIndex, kind: 'work-notes', text });
      continue;
    }
    if (region.selector !== '.summary' && region.selector !== '.notes') continue;
    const inChapter = headingBefore(document, region.blockIndex) !== null;
    const kind = region.selector === '.summary' ? (inChapter ? 'chapter-summary' : 'work-summary') : inChapter ? 'chapter-notes' : 'work-notes';
    notes.push({ blockIndex: region.blockIndex, kind, text });
  }
  return notes;
}

/**
 * A chapter heading's own link to the work on the site (`[Chapter 1](#)`) is not a title: the text is kept and the
 * anchor, which points nowhere in a download, is dropped.
 */
export function plainHeadings(blocks: ImportDocument['blocks']): ImportDocument['blocks'] {
  return blocks.map((block) => {
    if (block.kind !== 'heading') return block;
    const md = block.md.replace(/\[([^\]]*)\]\((?:#|https?:\/\/[^)]*)\)/g, '$1').trim();
    return md === block.md ? block : { ...block, md };
  });
}
