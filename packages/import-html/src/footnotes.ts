/**
 * The HTML walker footnote table (#299): joins the note references written inline as [^n] with the aside notes the walker
 * kept out of the text, numbering unreferenced notes after the reader next unused label.
 */

import type { ImportFootnote } from '@caotang/import-core';

import type { HtmlNote, HtmlNoteRef } from './types.js';

/**
 * Join the walker's note references and note bodies into import footnotes. Notes are matched inside one walked page, so two
 * pages may reuse the same element id without one definition overwriting the other. `firstUnreferencedLabel` is the reader's
 * next unused label; labels already written into the text stay untouched.
 */
export function collectHtmlFootnotes(
  noterefs: readonly HtmlNoteRef[],
  notes: readonly HtmlNote[],
  blockOffset = 0,
  firstUnreferencedLabel = 1,
): { footnotes: ImportFootnote[]; nextLabel: number } {
  const byFragment = new Map<string, string>();
  for (const note of notes) if (!byFragment.has(note.fragment)) byFragment.set(note.fragment, note.md);
  let nextLabel = firstUnreferencedLabel;
  for (const ref of noterefs) {
    const label = Number(ref.label);
    if (Number.isInteger(label) && label >= nextLabel) nextLabel = label + 1;
  }

  const footnotes: ImportFootnote[] = [];
  const used = new Set<string>();
  for (const ref of noterefs) {
    if (used.has(ref.fragment)) continue;
    const md = byFragment.get(ref.fragment);
    if (md === undefined) continue;
    used.add(ref.fragment);
    footnotes.push({ blockIndex: ref.blockIndex + blockOffset, label: ref.label, md });
  }
  for (const note of notes) {
    if (used.has(note.fragment)) continue;
    used.add(note.fragment);
    footnotes.push({ blockIndex: note.blockIndex + blockOffset, label: String(nextLabel), md: note.md });
    nextLabel += 1;
  }
  return { footnotes, nextLabel };
}
