/**
 * The novelWriter manuscript reader (#294): the NOVEL documents' segments assembled into parts, chapters and scenes.
 * A level-1 heading opens a part, level 2 a chapter and level 3 a scene; text directly under a part or chapter heading
 * becomes a scene of its own (a loss names why), references the codex cannot hold stay in the scene's notes, and each
 * unkept reference, truncation and ignored line is named as it is met.
 */

import { BODY_CHARS, cleanBodyMeta, convertShortcodes, cut, SYNOPSIS_CHARS } from './body.js';
import { parseDocument, type Segment } from './document.js';
import type { Item } from './tree.js';
import type { NovelWriterChapter, NovelWriterLoss, NovelWriterPart, NovelWriterScene } from './types.js';

export interface ManuscriptContext {
  readonly documents: readonly Item[];
  readonly effectiveClass: (item: Item) => string;
  readonly documentText: (item: Item) => string;
  readonly shortcodes: Map<string, number>;
  readonly losses: NovelWriterLoss[];
  readonly statuses: ReadonlyMap<string, string>;
  readonly importance: ReadonlyMap<string, string>;
  readonly defaultStatus: string | undefined;
  readonly defaultImportance: string | undefined;
  readonly resolve: (value: string, className?: string) => string | undefined;
}

function refsOf(segment: Segment, resolve: (value: string, className?: string) => string | undefined, losses: NovelWriterLoss[], title: string): Pick<NovelWriterScene, 'pov' | 'expectedPresent' | 'locations'> {
  const resolved = (key: string, className?: string): string[] => (segment.refs.get(key) ?? []).flatMap((value) => {
    const name = resolve(value, className);
    if (name === undefined) {
      losses.push({ code: 'field', subject: 'unresolved-reference', title, value, message: `The ${key} reference "${value}" of "${title}" names no note tag.` });
      return [];
    }
    return [name];
  });
  const pov = resolved('pov', 'CHARACTER')[0];
  const people = [...pov === undefined ? [] : [pov], ...resolved('focus', 'CHARACTER'), ...resolved('char', 'CHARACTER'), ...resolved('object', 'OBJECT'), ...resolved('entity', 'ENTITY'), ...resolved('custom', 'CUSTOM')];
  return {
    ...(pov === undefined ? {} : { pov }),
    expectedPresent: [...new Set(people)],
    locations: [...new Set(resolved('location', 'WORLD'))],
  };
}

/** Read the NOVEL documents into parts, chapters and scenes. */
export function readManuscript(context: ManuscriptContext): { parts: NovelWriterPart[] } {
  const { documents, effectiveClass, documentText, shortcodes, losses, statuses, importance, defaultStatus, defaultImportance, resolve } = context;
  type MutablePart = { title?: string; synopsis?: string; chapters: NovelWriterChapter[] };
  type MutableChapter = { id: string; title: string; synopsis: string; scenes: NovelWriterScene[] };
  const parts: MutablePart[] = [];
  let part: MutablePart | undefined;
  let chapter: MutableChapter | undefined;
  let sceneCount = 0;
  let chapterCount = 0;
  const ensurePart = (): MutablePart => {
    if (part === undefined) {
      part = { chapters: [] };
      parts.push(part);
    }
    return part;
  };
  const ensureChapter = (title: string): MutableChapter => {
    if (chapter === undefined) {
      chapterCount += 1;
      chapter = { id: `chapter-${chapterCount}`, title, synopsis: '', scenes: [] };
      ensurePart().chapters.push(chapter);
    }
    return chapter;
  };
  const addScene = (segment: Segment, item: Item, title: string, synopsisOverride?: string): void => {
    sceneCount += 1;
    const owningChapter = ensureChapter(chapter?.title ?? item.name);
    const cleaned = cleanBodyMeta(segment.bodyLines, shortcodes, segment.footnotes);
    const body = cleaned.text;
    const notes = [...segment.notes];
    const extraPov = (segment.refs.get('pov') ?? []).slice(1);
    if (extraPov.length > 0) {
      notes.push(`pov: ${extraPov.join(', ')}`);
      losses.push({ code: 'field', subject: 'reference-notes', title, value: 'pov', count: extraPov.length, message: `Caotang keeps one point of view for "${title}"; ${extraPov.length} further point-of-view reference${extraPov.length === 1 ? '' : 's'} stay in its notes.` });
    }
    if (segment.tag !== undefined) {
      const tagText = segment.tag.display === undefined || segment.tag.display === segment.tag.key ? segment.tag.key : `${segment.tag.key} | ${segment.tag.display}`;
      notes.push(`tag: ${tagText}`);
      losses.push({ code: 'field', subject: 'reference-notes', title, value: 'tag', count: 1, message: `The story tag of "${title}" stays in its notes; Caotang has no matching declaration.` });
    }
    for (const key of ['plot', 'time', 'mention', 'story']) {
      const values = segment.refs.get(key) ?? [];
      if (values.length === 0) continue;
      notes.push(`${key}: ${values.join(', ')}`);
      losses.push({ code: 'field', subject: 'reference-notes', title, value: key, count: values.length, message: `The ${key} references of "${title}" stay in its notes; Caotang has no matching declaration.` });
    }
    if (segment.ignored > 0) losses.push({ code: 'field', subject: 'ignored-text', title, count: segment.ignored, message: `${segment.ignored} ignored line${segment.ignored === 1 ? '' : 's'} of "${title}" stayed out.` });
    const synopsis = synopsisOverride ?? convertShortcodes(segment.synopsis, shortcodes);
    if (synopsisOverride === undefined && synopsis.length > SYNOPSIS_CHARS) losses.push({ code: 'field', subject: 'truncated', title, detail: 'synopsis', value: String(SYNOPSIS_CHARS), message: `The synopsis of "${title}" is too long; text after ${SYNOPSIS_CHARS} characters is left out.` });
    if (cleaned.truncated) losses.push({ code: 'field', subject: 'truncated', title, detail: 'body', value: String(BODY_CHARS), message: `The body of "${title}" is too long; text after ${BODY_CHARS} characters is left out.` });
    const scene: NovelWriterScene = {
      id: `scene-${sceneCount}`,
      title,
      synopsis: cut(synopsis, SYNOPSIS_CHARS),
      body,
      notes,
      ...((item.status ?? defaultStatus) === undefined ? {} : { status: statuses.get(item.status ?? defaultStatus ?? '') }),
      ...((item.importance ?? defaultImportance) === undefined ? {} : { label: importance.get(item.importance ?? defaultImportance ?? '') }),
      ...refsOf(segment, resolve, losses, title),
    };
    owningChapter.scenes.push(scene);
  };

  for (const item of documents.filter((entry) => effectiveClass(entry) === 'NOVEL' && entry.layout !== 'NOTE')) {
    if (!item.active) losses.push({ code: 'field', subject: 'inactive', title: item.name, message: `"${item.name}" is inactive in novelWriter; it imports with its text because Caotang has no inactive document flag.` });
    const segments = parseDocument(documentText(item));
    if (!segments.some((segment) => segment.level > 0)) chapter = undefined;
    for (const segment of segments) {
      if (segment.level === 1) {
        const synopsis = convertShortcodes(segment.synopsis, shortcodes);
        if (synopsis.length > SYNOPSIS_CHARS) losses.push({ code: 'field', subject: 'truncated', title: segment.title || item.name, detail: 'synopsis', value: String(SYNOPSIS_CHARS), message: `The synopsis of "${segment.title || item.name}" is too long; text after ${SYNOPSIS_CHARS} characters is left out.` });
        part = { title: segment.title || item.name, ...(synopsis ? { synopsis: cut(synopsis, SYNOPSIS_CHARS) } : {}), chapters: [] };
        parts.push(part);
        chapter = undefined;
        if (segment.bodyLines.some((line) => line.trim() !== '') || segment.notes.length > 0 || segment.ignored > 0) {
          losses.push({ code: 'field', subject: 'chapter-text', title: segment.title, message: `Text under the part heading "${segment.title}" is imported as a scene because Caotang folders hold no text.` });
          addScene(segment, item, segment.title || item.name, '');
        }
      } else if (segment.level === 2) {
        const synopsis = convertShortcodes(segment.synopsis, shortcodes);
        if (synopsis.length > SYNOPSIS_CHARS) losses.push({ code: 'field', subject: 'truncated', title: segment.title || item.name, detail: 'synopsis', value: String(SYNOPSIS_CHARS), message: `The synopsis of "${segment.title || item.name}" is too long; text after ${SYNOPSIS_CHARS} characters is left out.` });
        chapterCount += 1;
        chapter = { id: `chapter-${chapterCount}`, title: segment.title || item.name, synopsis: cut(synopsis, SYNOPSIS_CHARS), scenes: [] };
        ensurePart().chapters.push(chapter);
        if (segment.bodyLines.some((line) => line.trim() !== '') || segment.notes.length > 0 || segment.ignored > 0) {
          losses.push({ code: 'field', subject: 'chapter-text', title: segment.title, message: `Text under the chapter heading "${segment.title}" is imported as a scene because Caotang folders hold no text.` });
          addScene(segment, item, `${segment.title} text`, '');
        }
      } else if (segment.level === 3) addScene(segment, item, segment.title || item.name);
      else addScene(segment, item, item.name);
    }
  }
  return { parts };
}
