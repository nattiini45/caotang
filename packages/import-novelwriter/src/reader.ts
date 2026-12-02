/**
 * The novelWriter project reader (#294), written from the published File Format Specification 1.5-R6 and format
 * documentation only. The upstream application is GPL; none of its code is consulted or copied here. A project is an
 * `nwProject.nwx` XML item tree plus UTF-8 `content/<handle>.nwd` documents (`.md` in older projects), read through the
 * shared archive/XML readers in a Worker.
 */

import { attr, childElements, firstChild, readXml, textOf, type XmlElement } from '@caotang/import-read/xml';
import type { ImportArchive } from '@caotang/import-read/zip';

const BODY_CHARS = 1_000_000;
const NOTE_CHARS = 50_000;
const SYNOPSIS_CHARS = 2_000;
const DESCRIPTION_CHARS = 2_000;

export type NovelWriterClass = 'NOVEL' | 'PLOT' | 'CHARACTER' | 'WORLD' | 'TIMELINE' | 'OBJECT' | 'ENTITY' | 'CUSTOM' | 'ARCHIVE' | 'TRASH' | 'TEMPLATE';

export interface NovelWriterProject {
  readonly name: string;
  readonly author?: string;
}

export interface NovelWriterScene {
  readonly id: string;
  readonly title: string;
  readonly synopsis: string;
  readonly body: string;
  readonly notes: readonly string[];
  readonly status?: string;
  readonly label?: string;
  readonly pov?: string;
  readonly expectedPresent: readonly string[];
  readonly locations: readonly string[];
}

export interface NovelWriterChapter {
  readonly id: string;
  readonly title: string;
  readonly synopsis: string;
  readonly scenes: readonly NovelWriterScene[];
}

export interface NovelWriterPart {
  readonly title?: string;
  readonly synopsis?: string;
  readonly chapters: readonly NovelWriterChapter[];
}

export interface NovelWriterCodexRow {
  readonly id: string;
  readonly tag: string;
  readonly name: string;
  readonly type: 'character' | 'location' | 'object' | 'lore';
  readonly aliases: readonly string[];
  readonly description?: string;
  readonly page: { readonly title: string; readonly body: string };
}

export interface NovelWriterResearch {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly kind: string;
}

export interface NovelWriterSkipped {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly reason: 'archive' | 'trash';
}

export interface NovelWriterLoss {
  readonly code: 'field' | 'shortcode';
  readonly subject?: 'shortcode' | 'unresolved-reference' | 'truncated' | 'inactive' | 'unclassified-note' | 'missing-document' | 'chapter-text' | 'ignored-text' | 'reference-notes' | 'footnote-reference' | 'alignment' | 'duplicate-tag';
  readonly title?: string;
  readonly value?: string;
  readonly detail?: string;
  readonly count?: number;
  readonly message?: string;
}

export interface NovelWriterImport {
  readonly project: NovelWriterProject;
  readonly parts: readonly NovelWriterPart[];
  readonly codex: readonly NovelWriterCodexRow[];
  readonly research: readonly NovelWriterResearch[];
  readonly skipped: readonly NovelWriterSkipped[];
  readonly losses: readonly NovelWriterLoss[];
}

export type NovelWriterError =
  | { readonly kind: 'not-novelwriter' }
  | { readonly kind: 'ambiguous-project' }
  | { readonly kind: 'bad-xml'; readonly message: string }
  | { readonly kind: 'too-large' }
  | { readonly kind: 'empty' };

export type NovelWriterResult = { readonly ok: true; readonly value: NovelWriterImport } | { readonly ok: false; readonly error: NovelWriterError };

interface Item {
  readonly handle: string;
  readonly parent: string;
  readonly type: string;
  readonly className: string;
  readonly layout: string;
  readonly name: string;
  readonly status?: string;
  readonly importance?: string;
  readonly active: boolean;
}

interface Segment {
  level: 0 | 1 | 2 | 3;
  title: string;
  synopsis: string;
  notes: string[];
  refs: Map<string, string[]>;
  footnotes: Map<string, string>;
  ignored: number;
  tag?: { key: string; display?: string };
  bodyLines: string[];
}

const cut = (text: string, chars: number): string => (text.length <= chars ? text : `${text.slice(0, chars - 1).trimEnd()}…`);
const normLines = (text: string): string[] => text.replace(/\r\n?/g, '\n').split('\n');
const decodeUtf8 = (bytes: Uint8Array): string | undefined => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
};

function convertShortcodes(text: string, losses: Map<string, number>): string {
  const parse = (pos: number, closing: string | undefined, depth: number, active: readonly string[]): { out: string; end: number; closed: boolean } => {
    if (depth > 32) return { out: text.slice(pos), end: text.length, closed: false };
    let out = '';
    let index = pos;
    while (index < text.length) {
      const close = closing === undefined ? '' : `[/${closing}]`;
      if (close !== '' && text.slice(index, index + close.length).toLowerCase() === close) return { out, end: index + close.length, closed: true };
      const selfClosing = /^\[(br|vspace(?::\d+)?|new page|field:[^\]]+|footnote:[^\]]+)]/i.exec(text.slice(index));
      if (selfClosing !== null) {
        out += selfClosing[0];
        index += selfClosing[0].length;
        continue;
      }
      const open = /^\[([a-z]+)]/i.exec(text.slice(index));
      if (open === null) {
        out += text[index];
        index += 1;
        continue;
      }
      const tag = (open[1] ?? '').toLowerCase();
      const inner = parse(index + open[0].length, tag, depth + 1, [...active, tag]);
      if (inner.closed) {
        if (tag === 'b' && !active.includes('b')) out += `**${inner.out}**`;
        else if (tag === 'i' && !active.includes('i')) out += `_${inner.out}_`;
        else if (tag === 'b' || tag === 'i') out += inner.out;
        else {
          losses.set(tag, (losses.get(tag) ?? 0) + 1);
          out += inner.out;
        }
      } else out += open[0] + inner.out;
      index = inner.end;
    }
    return { out, end: index, closed: false };
  };
  return parse(0, undefined, 0, []).out;
}

function parseDocument(text: string): Segment[] {
  const segments: Segment[] = [];
  const documentFootnotes = new Map<string, string>();
  for (const line of normLines(text)) {
    const footnote = /^%\s*Footnote\.([^:\s]+)\s*:\s*(.*)$/i.exec(line);
    if (footnote !== null) documentFootnotes.set(footnote[1] ?? '', footnote[2] ?? '');
  }
  let current: Segment = { level: 0, title: '', synopsis: '', notes: [], refs: new Map(), footnotes: new Map(), ignored: 0, bodyLines: [] };
  const push = (): void => {
    if (current.level !== 0 || current.title !== '' || current.bodyLines.some((line) => line.trim() !== '') || current.synopsis !== '' || current.notes.length > 0 || current.refs.size > 0 || current.tag !== undefined || current.ignored > 0) segments.push(current);
  };
  for (const raw of normLines(text)) {
    if (raw.startsWith('%%~')) continue;
    if (/^%~/.test(raw)) {
      current.ignored += 1;
      continue;
    }
    const heading = /^(#{1,3})!?\s+(.+?)\s*$/.exec(raw);
    if (heading !== null) {
      push();
      current = { level: heading[1]!.length as 1 | 2 | 3, title: heading[2]!, synopsis: '', notes: [], refs: new Map(), footnotes: new Map(), ignored: 0, bodyLines: [] };
      continue;
    }
    const reference = /^@([A-Za-z]+)\s*:\s*(.+?)\s*$/.exec(raw);
    if (reference !== null) {
      const key = reference[1]!.toLowerCase();
      const values = reference[2]!.split(',').map((value) => value.trim()).filter((value) => value !== '');
      if (key === 'tag') {
        const [tag, display] = reference[2]!.split('|').map((value) => value.trim());
        if (tag !== undefined && tag !== '') current.tag = { key: tag, ...(display === undefined || display === '' ? {} : { display }) };
      } else if (values.length > 0) current.refs.set(key, values);
      continue;
    }
    const comment = /^%\s*(.*)$/.exec(raw);
    if (comment !== null) {
      const textComment = comment[1] ?? '';
      const footnote = /^Footnote\.([^:\s]+)\s*:\s*(.*)$/i.exec(textComment);
      if (footnote !== null) current.footnotes.set(footnote[1] ?? '', footnote[2] ?? '');
      else {
        const special = /^(Synopsis|Short)\s*:\s*(.*)$/i.exec(textComment);
        if (special !== null) current.synopsis = special[2] ?? '';
        else if (textComment.trim() !== '') current.notes.push(textComment.trim());
      }
      continue;
    }
    current.bodyLines.push(raw);
  }
  push();
  if (documentFootnotes.size > 0) {
    for (const segment of segments) segment.footnotes = new Map([...documentFootnotes, ...segment.footnotes]);
  }
  return segments;
}

const cleanBodyMeta = (lines: readonly string[], losses: Map<string, number>, footnotes: ReadonlyMap<string, string>): { text: string; truncated: boolean } => {
  const aligned = lines.map((line) => {
    let out = line;
    let lost = false;
    if (/^>>\s+/.test(out)) { out = out.replace(/^>>\s+/, ''); lost = true; }
    else if (/^>\s+/.test(out)) { out = out.replace(/^>\s+/, ''); lost = true; }
    if (/\s+<<\s*$/.test(out)) { out = out.replace(/\s+<<\s*$/, ''); lost = true; }
    if (/\s+<\s*$/.test(out)) { out = out.replace(/\s+<\s*$/, ''); lost = true; }
    if (lost) losses.set('alignment', (losses.get('alignment') ?? 0) + 1);
    return out;
  });
  let text = aligned.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  text = convertShortcodes(text, losses)
    .replace(/\[br\]\n?/g, '  \n')
    .replace(/\[(vspace(?::\d+)?|new page)]/g, () => {
      losses.set('layout', (losses.get('layout') ?? 0) + 1);
      return '';
    })
    .replace(/\[field:[^\]]+]/g, () => {
      losses.set('field-shortcode', (losses.get('field-shortcode') ?? 0) + 1);
      return '';
    })
    .replace(/\n{3,}/g, '\n\n');
  const used = new Set<string>();
  text = text.replace(/\[footnote:([^\]]+)]/g, (_match, key: string) => {
    if (!/^[^\]\s]+$/.test(key) || !footnotes.has(key)) {
      losses.set('footnote-reference', (losses.get('footnote-reference') ?? 0) + 1);
      return '';
    }
    used.add(key);
    return `[^${key}]`;
  });
  if (used.size > 0) {
    const definitions = [...used].map((key) => `[^${key}]: ${convertShortcodes(footnotes.get(key) ?? '', losses)}`);
    text = `${text}\n\n${definitions.join('\n')}`;
  }
  return { text: cut(text, BODY_CHARS), truncated: text.length > BODY_CHARS };
};
const cleanBody = (lines: readonly string[], losses: Map<string, number>, footnotes: ReadonlyMap<string, string>): string => cleanBodyMeta(lines, losses, footnotes).text;

function itemOf(element: XmlElement): Item | undefined {
  const handle = attr(element, 'handle') ?? '';
  const nameEl = firstChild(element, 'name');
  if (!/^[0-9a-fA-F]{13}$/.test(handle) || nameEl === undefined) return undefined;
  return {
    handle,
    parent: attr(element, 'parent') ?? '',
    type: attr(element, 'type') ?? '',
    className: attr(element, 'class') ?? '',
    layout: attr(element, 'layout') ?? '',
    name: textOf(nameEl).trim(),
    ...(attr(nameEl, 'status') === undefined ? {} : { status: attr(nameEl, 'status') }),
    ...(attr(nameEl, 'import') === undefined ? {} : { importance: attr(nameEl, 'import') }),
    active: !['no', 'false', 'off'].includes((attr(nameEl, 'active') ?? 'yes').toLowerCase()),
  };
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

/** Read one opened zip or folder as a novelWriter project. */
export async function readNovelWriter(archive: ImportArchive): Promise<NovelWriterResult> {
  const projectEntries = archive.entries.filter((entry) => entry.path === 'nwProject.nwx' || (entry.path.endsWith('/nwProject.nwx') && entry.path.split('/').length === 2));
  if (projectEntries.length === 0) return { ok: false, error: { kind: 'not-novelwriter' } };
  if (projectEntries.length > 1) return { ok: false, error: { kind: 'ambiguous-project' } };
  const projectEntry = projectEntries[0]!;
  const prefix = projectEntry.path.slice(0, -'nwProject.nwx'.length);
  const projectRead = await archive.read(projectEntry.path);
  if (!projectRead.ok) return { ok: false, error: { kind: 'not-novelwriter' } };
  const xml = readXml(projectRead.value);
  if (!xml.ok) return { ok: false, error: xml.error.code === 'too-large' ? { kind: 'too-large' } : { kind: 'bad-xml', message: xml.error.message } };
  const root = xml.document.root;
  if (root.local !== 'novelWriterXML') return { ok: false, error: { kind: 'not-novelwriter' } };
  const fileVersion = attr(root, 'fileVersion');
  if (fileVersion === undefined || !['1.0', '1.1', '1.2', '1.3', '1.4', '1.5'].includes(fileVersion)) return { ok: false, error: { kind: 'bad-xml', message: `The project file version "${fileVersion ?? 'missing'}" is not a novelWriter 1.x project format.` } };

  const projectEl = firstChild(root, 'project');
  const projectName = projectEl === undefined ? '' : textOf(firstChild(projectEl, 'name') ?? projectEl).trim();
  const authorEl = projectEl === undefined ? undefined : firstChild(projectEl, 'author');
  const project = { name: projectName, ...(authorEl === undefined || textOf(authorEl).trim() === '' ? {} : { author: textOf(authorEl).trim() }) };
  const settings = firstChild(root, 'settings');
  const labels = (kind: 'status' | 'importance'): Map<string, string> => {
    const out = new Map<string, string>();
    const parent = settings === undefined ? undefined : firstChild(settings, kind);
    for (const entry of childElements(parent ?? root, kind === 'status' ? 'entry' : 'entry')) {
      if (parent === undefined) break;
      const key = attr(entry, 'key');
      if (key !== undefined) out.set(key, textOf(entry).trim());
    }
    return out;
  };
  const statuses = labels('status');
  const importance = labels('importance');
  const defaultStatus = statuses.keys().next().value as string | undefined;
  const defaultImportance = importance.keys().next().value as string | undefined;

  const content = firstChild(root, 'content');
  if (content === undefined) return { ok: false, error: { kind: 'empty' } };
  const itemElements = childElements(content, 'item');
  const items = itemElements.flatMap((element) => {
    const item = itemOf(element);
    return item === undefined ? [] : [item];
  });
  if (items.length !== itemElements.length) return { ok: false, error: { kind: 'bad-xml', message: 'A project item is missing its required 13-character hexadecimal handle or name.' } };
  if (new Set(items.map((item) => item.handle)).size !== items.length) return { ok: false, error: { kind: 'bad-xml', message: 'A project item handle is used more than once.' } };
  if (items.length === 0) return { ok: false, error: { kind: 'empty' } };
  const byHandle = new Map(items.map((item) => [item.handle, item]));
  const classOf = new Map<string, string>();
  const effectiveClass = (item: Item): string => {
    const known = classOf.get(item.handle);
    if (known !== undefined) return known;
    let cursor: Item | undefined = item;
    const seen = new Set<string>();
    while (cursor !== undefined && !seen.has(cursor.handle)) {
      if (cursor.className !== '') {
        classOf.set(item.handle, cursor.className);
        return cursor.className;
      }
      seen.add(cursor.handle);
      cursor = byHandle.get(cursor.parent);
    }
    classOf.set(item.handle, item.className);
    return item.className;
  };

  const losses: NovelWriterLoss[] = [];
  const files = new Map<string, string>();
  const documents = items.filter((item) => item.type === 'FILE');
  for (const item of documents) {
    const nwd = `${prefix}content/${item.handle}.nwd`;
    const md = `${prefix}content/${item.handle}.md`;
    const path = archive.entry(nwd) !== undefined ? nwd : archive.entry(md) !== undefined ? md : undefined;
    if (path === undefined) continue;
    const read = await archive.read(path);
    if (!read.ok) continue;
    const decoded = decodeUtf8(read.value);
    if (decoded !== undefined) files.set(path, decoded);
  }
  const documentText = (item: Item): string => {
    const nwd = `${prefix}content/${item.handle}.nwd`;
    const md = `${prefix}content/${item.handle}.md`;
    const text = files.get(nwd) ?? files.get(md);
    if (text === undefined) losses.push({ code: 'field', subject: 'missing-document', title: item.name, message: `"${item.name}" names no readable document file, so it is empty.` });
    return text ?? '';
  };

  const shortcodes = new Map<string, number>();

  interface TagRow { key: string; display: string; type: NovelWriterCodexRow['type']; className: string; item: Item; page: { title: string; body: string }; description?: string; aliases: string[] }
  const tagRows: TagRow[] = [];
  const research: NovelWriterResearch[] = [];
  const skipped: NovelWriterSkipped[] = [];
  const typeOf = (className: string): NovelWriterCodexRow['type'] | undefined => className === 'CHARACTER' ? 'character' : className === 'WORLD' ? 'location' : className === 'OBJECT' ? 'object' : className === 'ENTITY' || className === 'CUSTOM' ? 'lore' : undefined;

  for (const item of documents) {
    const className = effectiveClass(item) as NovelWriterClass;
    if (className === 'NOVEL' && item.layout !== 'NOTE') continue;
    const text = documentText(item);
    const segments = parseDocument(text);
    const type = typeOf(className);
    const piece = (segment: Segment, withHeading = true, withSummary = true): string => {
      const heading = withHeading && segment.level > 0 ? `${'#'.repeat(segment.level)} ${segment.title}` : '';
      const summaryText = withSummary ? convertShortcodes(segment.synopsis, shortcodes) : segment.synopsis;
      const summary = withSummary && summaryText !== '' ? `## Synopsis\n\n${summaryText}` : '';
      const prose = cleanBody(segment.bodyLines, shortcodes, segment.footnotes);
      const comments = segment.notes.length === 0 ? '' : `## Comments\n\n${segment.notes.join('\n\n')}`;
      const references = [...segment.refs.entries()].flatMap(([key, values]) => values.length === 0 ? [] : [`${key}: ${values.join(', ')}`]).join('\n');
      const referenceText = references === '' ? '' : `## References\n\n${references}`;
      return [heading, summary, prose, comments, referenceText].filter((partText) => partText !== '').join('\n\n').trim();
    };
    const noteCut = (body: string, title: string): string => {
      if (body.length > NOTE_CHARS) losses.push({ code: 'field', subject: 'truncated', title, detail: 'note', value: String(NOTE_CHARS), message: `The note "${title}" is too long; text after ${NOTE_CHARS} characters is left out.` });
      return cut(body, NOTE_CHARS);
    };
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
  const byTag = new Map<string, TagRow>();
  for (const row of tagRows) {
    const key = row.key.toLowerCase();
    if (byTag.has(key)) losses.push({ code: 'field', subject: 'duplicate-tag', title: row.item.name, value: row.key, message: `The tag "${row.key}" is defined more than once; references use the first note.` });
    else byTag.set(key, row);
  }
  const resolve = (value: string, className?: string): string | undefined => {
    const row = byTag.get(value.trim().toLowerCase());
    return row !== undefined && (className === undefined || row.className === className) ? row.display : undefined;
  };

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

  for (const [tag, count] of shortcodes) {
    if (tag === 'alignment') losses.push({ code: 'field', subject: 'alignment', count, message: `${count} alignment or indentation marker${count === 1 ? '' : 's'} kept their text but not their placement.` });
    else if (tag === 'layout') losses.push({ code: 'shortcode', subject: 'shortcode', value: 'layout', count, message: `${count} vertical-space or page-break shortcode${count === 1 ? '' : 's'} were left out.` });
    else if (tag === 'field-shortcode') losses.push({ code: 'shortcode', subject: 'shortcode', value: 'field', count, message: `${count} word-count field shortcode${count === 1 ? '' : 's'} were left out.` });
    else if (tag === 'footnote-reference') losses.push({ code: 'field', subject: 'footnote-reference', count, message: `${count} footnote reference${count === 1 ? '' : 's'} had no matching footnote comment and were left out.` });
    else losses.push({ code: 'shortcode', subject: 'shortcode', value: tag, count, message: `${count} ${tag} shortcode${count === 1 ? '' : 's'} kept their text but not their formatting.` });
  }
  const codex = tagRows.map((row, index) => ({
    id: `nw-${row.type}-${index}`,
    tag: row.key,
    name: row.display,
    type: row.type,
    aliases: row.aliases,
    ...(row.description === undefined ? {} : { description: row.description }),
    page: row.page,
  }));
  if (parts.every((entry) => entry.chapters.every((entryChapter) => entryChapter.scenes.length === 0)) && codex.length === 0 && research.length === 0 && skipped.length === 0) return { ok: false, error: { kind: 'empty' } };
  return { ok: true, value: { project, parts, codex, research, skipped, losses } };
}
