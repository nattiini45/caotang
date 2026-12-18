/**
 * The novelWriter note reader (#294): every document that is not a manuscript file becomes either a codex entry
 * (a typed document holding an `@tag:` segment), Research (an untagged note or a tagged document's untagged segments)
 * or an Archive/Trash document. Each loss is named as it is met — an inactive note, a typed note with no usable tag,
 * an unreadable document, text cut at its cap — in the order the documents are walked.
 */

import { convertShortcodes, cut, DESCRIPTION_CHARS, NOTE_CHARS, renderSegment } from './body.js';
import { parseDocument, type Segment } from './document.js';
import type { Item } from './tree.js';
import type { NovelWriterClass, NovelWriterCodexRow, NovelWriterLoss, NovelWriterResearch, NovelWriterSkipped } from './types.js';

/** One codex entry read from a tagged segment, before the reader numbers it. */
export interface TagRow {
  key: string;
  display: string;
  type: NovelWriterCodexRow['type'];
  className: string;
  item: Item;
  page: { title: string; body: string };
  description?: string;
  aliases: string[];
}

export interface NotesContext {
  readonly documents: readonly Item[];
  readonly effectiveClass: (item: Item) => string;
  readonly documentText: (item: Item) => string;
  readonly shortcodes: Map<string, number>;
  readonly losses: NovelWriterLoss[];
}

/** The codex kind a document class names; a document with no class to read is undefined. */
const CLASS_TYPES = new Map<string, NovelWriterCodexRow['type']>([
  ['CHARACTER', 'character'],
  ['WORLD', 'location'],
  ['OBJECT', 'object'],
  ['ENTITY', 'lore'],
  ['CUSTOM', 'lore'],
]);

/** Read the non-manuscript documents into codex rows, Research documents and skipped Archive/Trash documents. */
export function readNotes(context: NotesContext): { tagRows: TagRow[]; research: NovelWriterResearch[]; skipped: NovelWriterSkipped[] } {
  const { documents, effectiveClass, documentText, shortcodes, losses } = context;
  const tagRows: TagRow[] = [];
  const research: NovelWriterResearch[] = [];
  const skipped: NovelWriterSkipped[] = [];
  const noteCut = (body: string, title: string): string => {
    if (body.length > NOTE_CHARS) losses.push({ code: 'field', subject: 'truncated', title, detail: 'note', value: String(NOTE_CHARS), message: `The note "${title}" is too long; text after ${NOTE_CHARS} characters is left out.` });
    return cut(body, NOTE_CHARS);
  };

  for (const item of documents) {
    const className = effectiveClass(item) as NovelWriterClass;
    if (className === 'NOVEL' && item.layout !== 'NOTE') continue;
    const text = documentText(item);
    const segments = parseDocument(text);
    const type = CLASS_TYPES.get(className);
    const piece = (segment: Segment, withHeading = true, withSummary = true): string => renderSegment(segment, shortcodes, withHeading, withSummary);
    if (!item.active && className !== 'ARCHIVE' && className !== 'TRASH') losses.push({ code: 'field', subject: 'inactive', title: item.name, message: `"${item.name}" is inactive in novelWriter; it imports with its text because Caotang has no inactive document flag.` });
    if (className === 'ARCHIVE' || className === 'TRASH') {
      const body = segments.map((segment) => piece(segment)).filter((partText) => partText !== '').join('\n\n');
      skipped.push({ id: item.handle, title: item.name, body: noteCut(body, item.name), reason: className.toLowerCase() as 'archive' | 'trash' });
      continue;
    }
    const tagged = segments.filter((segment) => segment.tag !== undefined);
    if (type !== undefined && tagged.length > 0) {
      tagged.forEach((segment) => {
        const tag = segment.tag;
        if (tag === undefined) return;
        const display = tag.display ?? tag.key;
        const description = convertShortcodes(segment.synopsis, shortcodes);
        if (description.length > DESCRIPTION_CHARS) losses.push({ code: 'field', subject: 'truncated', title: display, detail: 'description', value: String(DESCRIPTION_CHARS), message: `The short description of "${display}" is too long; text after ${DESCRIPTION_CHARS} characters is left out.` });
        tagRows.push({
          key: tag.key,
          display,
          type,
          className,
          item,
          aliases: tag.key.toLowerCase() === display.toLowerCase() ? [] : [tag.key],
          page: { title: tagged.length === 1 ? item.name : `${item.name} — ${display}`, body: noteCut(`# ${display}\n\n${piece(segment, false, false)}`, tagged.length === 1 ? item.name : display) },
          ...(description === '' ? {} : { description: cut(description, DESCRIPTION_CHARS) }),
        });
      });
      const untagged = segments.filter((segment) => segment.tag === undefined).map((segment) => piece(segment)).filter((partText) => partText !== '').join('\n\n');
      if (untagged !== '') research.push({ id: `${item.handle}-untagged`, title: `${item.name} — untagged notes`, body: noteCut(untagged, `${item.name} — untagged notes`), kind: className.toLowerCase() });
    } else {
      if (type !== undefined) losses.push({ code: 'field', subject: 'unclassified-note', title: item.name, message: `"${item.name}" has no usable @tag, so it is a Research document instead of a codex entry.` });
      const body = segments.map((segment) => piece(segment)).filter((partText) => partText !== '').join('\n\n');
      research.push({ id: item.handle, title: item.name, body: noteCut(body, item.name), kind: className.toLowerCase() });
    }
  }
  return { tagRows, research, skipped };
}
