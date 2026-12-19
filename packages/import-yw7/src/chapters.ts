/**
 * The yWriter chapter and part reader (#291): `CHAPTERS > CHAPTER` in document order, each chapter's `Scenes > ScID`
 * references resolved to the scene reader's objects. A `Type` non-zero chapter (notes, to-do, unused) becomes a
 * Research document with its scenes, a `SectionStart` chapter opens a part, and never-placed scenes land in an
 * Unsorted part so none is dropped.
 */

import { childElements, firstChild, textOf, type XmlElement } from '@caotang/import-read/xml';

import { cutReported, cutTitle, field, flag, int, SYNOPSIS_CHARS } from './fields.js';
import { escapePlain } from './markup.js';
import type { Yw7Chapter, Yw7Loss, Yw7Part, Yw7Research, Yw7Scene } from './types.js';

/** What the chapter reader shares with the reader's markup tally and loss list. */
export interface Yw7StructureContext {
  readonly losses: Yw7Loss[];
  readonly markup: (text: string) => string;
  readonly markupPlain: (text: string) => string;
}

const CHAPTER_KINDS = new Map<number, string>([[1, 'notes'], [2, 'to-do'], [3, 'unused']]);

/**
 * The chapter type: a newer `ChapterType` field wins when it holds 0-2; otherwise the older `Type` field and the
 * `Unused` flag decide. 0 is a manuscript chapter, 1 notes, 2 to-do, 3 unused.
 */
function chapterTypeOf(chapterType: number | undefined, legacyType: number | undefined, unused: boolean): number {
  if (chapterType === 2 || chapterType === 1 || chapterType === 0) return chapterType === 0 ? (unused ? 3 : 0) : chapterType;
  if (legacyType === 1) return 1;
  return unused ? 3 : 0;
}

/** Read chapters and parts in document order; a Type != 0 chapter (notes, to-do, unused) goes to Research. */
export function readChapters(root: XmlElement, scenesById: ReadonlyMap<string, Yw7Scene>, context: Yw7StructureContext): { parts: Yw7Part[]; research: Yw7Research[] } {
  const { losses, markup, markupPlain } = context;
  const parts: { title: string; chapters: Yw7Chapter[] }[] = [];
  const research: Yw7Research[] = [];
  const chaptersEl = firstChild(root, 'CHAPTERS');
  const ordered = new Set<string>();
  if (chaptersEl !== undefined) {
    for (const chapter of childElements(chaptersEl, 'CHAPTER')) {
      const title = cutTitle(field(chapter, 'Title') || 'Chapter', losses);
      const desc = field(chapter, 'Desc');
      const scenes: Yw7Scene[] = [];
      const refs = firstChild(chapter, 'Scenes');
      if (refs !== undefined) {
        for (const ref of childElements(refs, 'ScID')) {
          const scene = scenesById.get(textOf(ref).trim());
          if (scene === undefined) continue;
          scenes.push(scene);
          ordered.add(scene.id);
        }
      }
      const unused = firstChild(chapter, 'Unused') !== undefined;
      const type = chapterTypeOf(int(field(chapter, 'ChapterType')), int(field(chapter, 'Type')), unused);
      if (type !== 0) {
        const kind = CHAPTER_KINDS.get(type) ?? 'unused';
        const body = [`# ${title}`, ...(desc === undefined || desc === '' ? [] : [markup(desc)]), ...scenes.flatMap((scene) => [`## ${scene.title}`, ...(scene.synopsis === '' ? [] : [escapePlain(scene.synopsis)]), ...(scene.notes.length === 0 ? [] : [scene.notes.join('\n\n')]), ...(scene.body === '' ? [] : [scene.body])])].join('\n\n');
        research.push({ title, body });
        if (scenes.length > 0) losses.push({ code: 'field', subject: 'research-chapter', title, detail: kind, message: `"${title}" is a ${kind} chapter; its scenes went to Research with it.` });
        continue;
      }
      const chapterRow: Yw7Chapter = {
        id: field(chapter, 'ID') ?? `chapter-${parts.reduce((sum, part) => sum + part.chapters.length, 0) + 1}`,
        title,
        synopsis: desc === undefined ? '' : cutReported(markupPlain(desc), SYNOPSIS_CHARS, losses, title, 'synopsis'),
        scenes,
      };
      const sectionStart = flag(field(chapter, 'SectionStart'));
      if (sectionStart || parts.length === 0) {
        // A part-start chapter opens the part; the scenes it lists stay under its own title as the part's first chapter.
        parts.push({ title: sectionStart ? title : 'Manuscript', chapters: sectionStart && scenes.length === 0 ? [] : [chapterRow] });
        continue;
      }
      parts[parts.length - 1]?.chapters.push(chapterRow);
    }
  }
  const orphans = [...scenesById.values()].filter((scene) => !ordered.has(scene.id));
  if (orphans.length > 0) parts.push({ title: 'Unsorted', chapters: [{ id: 'unsorted', title: 'Unsorted', synopsis: '', scenes: orphans }] });
  return { parts, research };
}
