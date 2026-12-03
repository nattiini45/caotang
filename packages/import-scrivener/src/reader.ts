/**
 * The Scrivener project reader (#275): a `.scrivx` binder plus `Files/Data/<UUID>/content.rtf` documents. Written from the
 * file format only. The shared zip/folder reader owns archive caps; the shared XML and RTF readers own those formats.
 */

import type { ImportAsset, ImportDocument } from '@caotang/import-core';
import { childElements, firstChild, readXml, textOf, type XmlElement } from '@caotang/import-read/xml';
import type { ImportArchive } from '@caotang/import-read/zip';
import { readRtf, type RtfLink } from '@caotang/import-rtf';

const SYNOPSIS_CHARS = 2_000;
const NOTE_CHARS = 50_000;
const BODY_CHARS = 1_000_000;

export interface ScrivenerLoss {
  readonly code: 'truncated' | 'media' | 'compile-metadata' | 'formatting' | 'missing-document' | 'unreadable-document' | 'comments' | 'snapshot' | 'snapshot-index' | 'version';
  readonly subject?: 'synopsis' | 'notes' | 'body' | 'media';
  readonly title?: string;
  readonly count?: number;
  readonly value?: string;
  readonly snapshotKey?: string;
  readonly snapshotOrdinal?: number;
  readonly snapshotCount?: number;
  readonly snapshotDocumentId?: string;
}

export interface ScrivenerCustomValue {
  readonly id: string;
  readonly title: string;
  readonly type: string;
  readonly value: string;
}

export interface ScrivenerReference {
  readonly title: string;
  readonly binderId?: string;
  readonly destination?: string;
}

export interface ScrivenerCollection {
  readonly id: string;
  readonly title: string;
  readonly type: string;
  readonly members: readonly string[];
}

export interface ScrivenerTargets {
  readonly draftWords?: number;
  readonly deadline?: string;
  readonly sessionWords?: number;
}

export interface ScrivenerSnapshot {
  readonly title: string;
  readonly date: string;
  readonly body: string;
  readonly words: number;
  readonly scanKey: string;
  readonly notes?: string;
}

export interface ScrivenerNode {
  readonly id: string;
  readonly type: 'folder' | 'text' | 'media';
  readonly title: string;
  readonly synopsis?: string;
  readonly notes?: string;
  readonly body?: string;
  readonly words: number;
  readonly label?: string;
  readonly status?: string;
  readonly keywords: readonly string[];
  readonly customMetadata: readonly ScrivenerCustomValue[];
  readonly references: readonly ScrivenerReference[];
  readonly collections: readonly string[];
  readonly bookmarked: boolean;
  readonly icon?: string;
  /** The kind of the default child template Scrivener names for this folder, when that template is a sketch sheet. */
  readonly templateKind?: 'character' | 'place' | 'item';
  readonly includeInCompile: boolean;
  readonly snapshots: readonly ScrivenerSnapshot[];
  readonly mediaExtension?: string;
  readonly children: readonly ScrivenerNode[];
}

export interface ScrivenerVocabularyEntry {
  readonly id: string;
  readonly name: string;
  readonly color?: string;
}

export interface ScrivenerImport {
  readonly version: string;
  readonly creator?: string;
  readonly title: string;
  readonly manuscript: readonly ScrivenerNode[];
  readonly research: readonly ScrivenerNode[];
  readonly labels: readonly ScrivenerVocabularyEntry[];
  readonly statuses: readonly ScrivenerVocabularyEntry[];
  readonly templateSheets: number;
  readonly trash: number;
  readonly trashNodes: readonly ScrivenerNode[];
  readonly collections: readonly ScrivenerCollection[];
  readonly savedSearches: number;
  readonly targets?: ScrivenerTargets;
  /** Documents with their own Scrivener target. Per-document targets are reported and skipped in this version. */
  readonly documentTargets: number;
  readonly writingHistory: boolean;
  /** Scrivener `<$…>` placeholders kept as text in imported documents. */
  readonly placeholders: number;
  readonly assets: readonly ImportAsset[];
  readonly assetData: ReadonlyMap<string, Uint8Array>;
  readonly losses: readonly ScrivenerLoss[];
  readonly scanExtra: readonly { readonly where: string; readonly text: string; readonly snapshotKey?: string }[];
}

export type ScrivenerError =
  | { readonly kind: 'not-scrivener' }
  | { readonly kind: 'ambiguous-project'; readonly paths: readonly string[] }
  | { readonly kind: 'unsupported-version'; readonly version: string; readonly creator?: string }
  | { readonly kind: 'bad-xml'; readonly message: string }
  | { readonly kind: 'archive'; readonly message: string }
  | { readonly kind: 'empty' };

export type ScrivenerResult = { readonly ok: true; readonly value: ScrivenerImport } | { readonly ok: false; readonly error: ScrivenerError };

const EMPTY_ELEMENT: XmlElement = { type: 'element', name: '', prefix: null, local: '', ns: null, attributes: [], children: [] };

const wordsIn = (text: string): number => text.split(/\s+/).filter((word) => word !== '').length;
const decodeText = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const cap = (text: string, max: number): { text: string; truncated: boolean } => text.length <= max ? { text, truncated: false } : { text: text.slice(0, max), truncated: true };


function markedStyle(text: string, styleName: string | undefined): string {
  const lower = (styleName ?? '').toLowerCase();
  const render = (content: string): string => {
    if (/heading|title|chapter|part/.test(lower)) return `\n\n## ${content.trim()}\n\n`;
    if (/quote|blockquote|block quote/.test(lower)) return `\n\n> ${content.trim()}\n\n`;
    return content;
  };
  return text
    .replace(/<\$Scr_H::\d+>([\s\S]*?)\\?<!\$Scr_H::\d+>/g, (_match, content: string) => render(content))
    .replace(/<\$Scr_Ps::\d+>([\s\S]*?)\\?<!\$Scr_Ps::\d+>/g, (_match, content: string) => render(content));
}

function markdownOf(document: ImportDocument): string {
  const parts: string[] = [];
  const notes: string[] = [];
  for (const block of document.blocks) {
    if (block.kind === 'heading' || block.kind === 'para' || block.kind === 'other') parts.push(markedStyle(block.md, block.src?.styleName));
    else if (block.kind === 'break') parts.push('***');
    else if (block.kind === 'image') parts.push(`![${block.alt}](${block.assetRef})`);
  }
  for (const footnote of document.footnotes ?? []) {
    const at = footnote.blockIndex;
    const label = `[^${footnote.label}]`;
    const definition = `${label}: ${footnote.md.trim()}`;
    if (at >= 0 && at < parts.length) notes.push(definition);
    else notes.push(definition);
  }
  const body = parts.filter((part) => part.trim() !== '').join('\n\n');
  return notes.length === 0 ? body : `${body}${body === '' ? '' : '\n\n'}${notes.join('\n')}`;
}

function commentsOf(document: ImportDocument): string {
  return (document.comments ?? []).map((comment) => comment.author === undefined ? comment.md : `${comment.author}: ${comment.md}`).filter((text) => text.trim() !== '').join('\n\n');
}

async function readUtf8(archive: ImportArchive, path: string): Promise<string | undefined> {
  if (archive.entry(path) === undefined) return undefined;
  const read = await archive.read(path);
  return read.ok ? decodeText(read.value) : undefined;
}

async function readRtfFile(archive: ImportArchive, path: string, assetPrefix: string): Promise<{ markdown: string; comments: string; losses: readonly ScrivenerLoss[]; scan: readonly { where: string; text: string }[]; links: readonly RtfLink[]; blockTexts: readonly string[]; placeholders: number; assets: readonly ImportAsset[]; assetData: ReadonlyMap<string, Uint8Array> } | undefined> {
  if (archive.entry(path) === undefined) return undefined;
  const read = await archive.read(path);
  if (!read.ok) return undefined;
  const parsed = readRtf(read.value, { assetPrefix });
  if (!parsed.ok) return undefined;
  const markdown = markdownOf(parsed.value.document);
  const scan = parsed.value.scanExtra.map((extra) => ({ where: extra.where, text: extra.text }));
  const losses: ScrivenerLoss[] = markdown.length > BODY_CHARS ? [{ code: 'truncated', subject: 'body' }] : [];
  if ((parsed.value.document.losses ?? []).length > 0) losses.push({ code: 'formatting', count: parsed.value.document.losses?.length });
  return { markdown: cap(markdown, BODY_CHARS).text, placeholders: (markdown.match(/<\$(?!Scr_)[A-Za-z][^>]*>/g) ?? []).length, comments: commentsOf(parsed.value.document), losses, scan, links: parsed.value.links, blockTexts: parsed.value.document.blocks.map((block) => 'text' in block ? block.text : ''), assets: parsed.value.document.assets ?? [], assetData: parsed.value.assetData };
}


interface LinkedScrivenerComment {
  readonly id: string;
  readonly footnote: boolean;
  readonly md: string;
}

function markerText(text: string): string {
  return text.replace(/\\\\/g, '\\').replace(/\\([[\]`*_~!])/g, '$1').trim();
}

function stripScrivenerMarkers(markdown: string, startFootnote: number): { body: string; notes: string[]; nextFootnote: number } {
  let body = markdown;
  const notes: string[] = [];
  const definitions: string[] = [];
  let nextFootnote = startFootnote;

  body = body.replace(/\\_(?:annot|comm|inl)[\s\S]*?_Scrv_(?:annot|comm|inl)[ \t]?/g, (match, offset: number, whole: string) => {
    const inner = match.replace(/^\\_(?:annot|comm|inl)/, '').replace(/_Scrv_(?:annot|comm|inl)\s?$/, '');
    const at = inner.lastIndexOf('=');
    const text = at < 0 ? inner : inner.slice(at + 1);
    const before = whole.slice(0, offset).replace(/[*_`\\[\]]/g, '');
    const anchor = before.trim().split(/\s+/).slice(-8).join(' ');
    const note = markerText(text);
    if (note !== '') notes.push(`> Annotation${anchor === '' ? '' : ` (near "${anchor}")`}: ${note}`);
    return '';
  });

  body = body.replace(/\\_fn=([\s\S]*?)_Scrv_fn/g, (_match, text: string) => {
    const label = `[^${nextFootnote}]`;
    nextFootnote += 1;
    const note = markerText(text);
    if (note !== '') definitions.push(`${label}: ${note}`);
    return label;
  });

  body = body.replace(/\\\\Scrv_(?:annot|comm|inl)[\s\S]*?\\\\end_Scrv_(?:annot|comm|inl)[ \t]?/g, (match, offset: number, whole: string) => {
    const text = /\\\\text=([\s\S]*?)\\\\end_Scrv/.exec(match)?.[1] ?? '';
    const before = whole.slice(0, offset).replace(/[*_`\\[\]]/g, '');
    const anchor = before.trim().split(/\s+/).slice(-8).join(' ');
    const note = markerText(text);
    if (note !== '') notes.push(`> Annotation${anchor === '' ? '' : ` (near "${anchor}")`}: ${note}`);
    return '';
  });

  body = body.replace(/\\\\Scrv_fn=([\s\S]*?)\\\\end_Scrv_fn/g, (_match, text: string) => {
    const label = `[^${nextFootnote}]`;
    nextFootnote += 1;
    const note = markerText(text);
    if (note !== '') definitions.push(`${label}: ${note}`);
    return label;
  });

  body = body.replace(/\\?<!\$Scr_[^>]+>/g, '').replace(/<\$Scr_[^>]+>/g, '');
  body = body.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (definitions.length > 0) body = `${body}${body === '' ? '' : '\n\n'}${definitions.join('\n')}`;
  return { body, notes, nextFootnote };
}

async function readLinkedComments(archive: ImportArchive, path: string): Promise<LinkedScrivenerComment[]> {
  if (archive.entry(path) === undefined) return [];
  const read = await archive.read(path);
  if (!read.ok) return [];
  const xml = readXml(read.value);
  if (!xml.ok) return [];
  const out: LinkedScrivenerComment[] = [];
  for (const element of childElements(xml.document.root, 'Comment')) {
    const id = element.attributes.find((attribute) => attribute.local === 'ID')?.value ?? '';
    const rtf = textOf(element).trim();
    if (id === '' || rtf === '') continue;
    const parsed = readRtf(new TextEncoder().encode(rtf), { assetPrefix: 'import:scrivener-comment-' });
    if (!parsed.ok) continue;
    out.push({ id, footnote: (element.attributes.find((attribute) => attribute.local === 'Footnote')?.value ?? '').toLowerCase() === 'yes', md: markdownOf(parsed.value.document).trim() });
  }
  return out;
}


function anchorEnd(markdown: string, anchor: string, occurrence: number): number {
  if (anchor === '') return -1;
  let direct = -1;
  let searchFrom = 0;
  for (let count = 0; count < occurrence; count += 1) {
    direct = markdown.indexOf(anchor, searchFrom);
    if (direct < 0) break;
    searchFrom = direct + 1;
  }
  const extend = (end: number): number => {
    let at = end;
    while (at < markdown.length && ['*', '_', '~', '`'].includes(markdown[at] as string)) at += 1;
    return at;
  };
  if (direct >= 0) return extend(direct + anchor.length);
  const visible: { readonly ch: string; readonly end: number }[] = [];
  for (let at = 0; at < markdown.length; at += 1) {
    const ch = markdown[at] as string;
    if (ch === '\\' && at + 1 < markdown.length) {
      visible.push({ ch: markdown[at + 1] as string, end: at + 2 });
      at += 1;
    } else if (!['*', '_', '~', '`'].includes(ch)) {
      visible.push({ ch, end: at + 1 });
    }
  }
  const plain = visible.map((part) => part.ch).join('');
  let found = -1;
  let plainFrom = 0;
  for (let count = 0; count < occurrence; count += 1) {
    found = plain.indexOf(anchor, plainFrom);
    if (found < 0) break;
    plainFrom = found + 1;
  }
  if (found < 0) return -1;
  const last = visible[found + anchor.length - 1];
  return last === undefined ? -1 : extend(last.end);
}


function appendFootnoteReference(body: string, label: string): string {
  const match = /(?:^|\n+)(\[\^\d+\]:[\s\S]*)$/.exec(body);
  if (match === null) return `${body}${body.endsWith(' ') || body === '' ? '' : ' '}${label}`;
  const definitionStart = match.index + match[0].length - (match[1] ?? '').length;
  const separator = body.slice(match.index, definitionStart);
  const prose = body.slice(0, definitionStart).replace(/[\s]+$/u, '');
  return `${prose}${prose === '' ? '' : ' '}${label}${separator}${body.slice(definitionStart)}`;
}


const occurrencesIn = (text: string, needle: string): number => {
  if (needle === '') return 0;
  let count = 0;
  let at = 0;
  while ((at = text.indexOf(needle, at)) >= 0) {
    count += 1;
    at += needle.length;
  }
  return count;
};

function anchorOccurrence(blockTexts: readonly string[], link: RtfLink): number {
  const anchor = link.text.trim();
  if (anchor === '') return 1;
  let occurrence = 0;
  for (let index = 0; index < link.blockIndex && index < blockTexts.length; index += 1) occurrence += occurrencesIn(blockTexts[index] ?? '', anchor);
  const current = (blockTexts[link.blockIndex] ?? '').slice(0, link.plainOffset + link.text.length);
  return occurrence + Math.max(1, occurrencesIn(current, anchor));
}

function applyLinkedComments(markdown: string, links: readonly RtfLink[], blockTexts: readonly string[], comments: readonly LinkedScrivenerComment[], startFootnote: number): { body: string; notes: string[]; nextFootnote: number; missing: number } {
  let body = markdown;
  const notes: string[] = [];
  const definitions: string[] = [];
  let nextFootnote = startFootnote;
  let missing = 0;
  const byId = new Map(comments.map((comment) => [comment.id.toLowerCase(), comment]));
  for (const link of links) {
    const match = /^scrivcmt:\/\/([^/?#]+)/i.exec(link.target);
    if (match === null) continue;
    const comment = byId.get((match[1] ?? '').toLowerCase());
    if (comment === undefined) { missing += 1; continue; }
    if (comment.md === '') continue;
    const anchor = link.text.trim();
    if (comment.footnote) {
      const label = `[^${nextFootnote}]`;
      nextFootnote += 1;
      definitions.push(`${label}: ${comment.md.replace(/\n{2,}/g, '\n')}`);
      const end = anchorEnd(body, anchor, anchorOccurrence(blockTexts, link));
      body = end < 0 ? appendFootnoteReference(body, label) : `${body.slice(0, end)}${label}${body.slice(end)}`;
    } else {
      notes.push(`> Comment${anchor === '' ? '' : ` (near "${anchor.replace(/\n+/g, ' ')}")`}: ${comment.md.replace(/\n+/g, ' ')}`);
    }
  }
  if (definitions.length > 0) body = `${body}${body === '' ? '' : '\n\n'}${definitions.join('\n')}`;
  return { body, notes, nextFootnote, missing };
}

function directText(element: XmlElement | undefined): string {
  return element === undefined ? '' : textOf(element).trim();
}

function vocabulary(root: XmlElement, container: string, item: string): ScrivenerVocabularyEntry[] {
  const top = firstChild(root, container);
  const list = top === undefined ? undefined : firstChild(top, `${container === 'LabelSettings' ? 'Labels' : 'StatusItems'}`);
  return childElements(list ?? EMPTY_ELEMENT, item).flatMap((entry) => {
    const id = entry.attributes.find((attribute) => attribute.local === 'ID')?.value ?? '';
    const name = directText(entry);
    if (id === '' || id === '-1' || name === '') return [];
    const color = entry.attributes.find((attribute) => attribute.local === 'Color')?.value;
    return [{ id, name, ...(color === undefined ? {} : { color }) }];
  });
}

function keywordNames(root: XmlElement): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (element: XmlElement, prefix: string): void => {
    for (const keyword of childElements(element, 'Keyword')) {
      const id = keyword.attributes.find((attribute) => attribute.local === 'ID')?.value;
      const title = directText(firstChild(keyword, 'Title'));
      if (id !== undefined && title !== '') {
        const name = prefix === '' ? title : `${prefix}/${title}`;
        out.set(id, name);
        walk(keyword, name);
      } else walk(keyword, prefix);
    }
  };
  const top = firstChild(root, 'Keywords');
  if (top !== undefined) walk(top, '');
  return out;
}

function customFields(root: XmlElement): Map<string, { title: string; type: string; options: Map<string, string> }> {
  const out = new Map<string, { title: string; type: string; options: Map<string, string> }>();
  for (const field of childElements(firstChild(root, 'CustomMetaDataSettings') ?? EMPTY_ELEMENT, 'MetaDataField')) {
    const id = field.attributes.find((attribute) => attribute.local === 'ID')?.value ?? '';
    const title = directText(firstChild(field, 'Title'));
    if (id === '' || title === '') continue;
    const options = new Map<string, string>();
    for (const option of childElements(firstChild(field, 'ListOptions') ?? EMPTY_ELEMENT, 'Option')) {
      const optionId = option.attributes.find((attribute) => attribute.local === 'ID')?.value ?? '';
      const label = directText(option);
      if (optionId !== '' && label !== '') options.set(optionId, label);
    }
    out.set(id, { title, type: field.attributes.find((attribute) => attribute.local === 'Type')?.value ?? 'Text', options });
  }
  return out;
}

function customValues(meta: XmlElement | undefined, fields: ReadonlyMap<string, { title: string; type: string; options: ReadonlyMap<string, string> }>): ScrivenerCustomValue[] {
  const out: ScrivenerCustomValue[] = [];
  const custom = firstChild(meta ?? EMPTY_ELEMENT, 'CustomMetaData');
  for (const item of childElements(custom ?? EMPTY_ELEMENT, 'MetaDataItem')) {
    const id = directText(firstChild(item, 'FieldID'));
    const field = fields.get(id);
    if (id === '' || field === undefined) continue;
    const raw = directText(firstChild(item, 'Value')).trim();
    if (raw === '') continue;
    out.push({ id, title: field.title, type: field.type, value: field.type === 'List' ? field.options.get(raw) ?? raw : raw });
  }
  return out;
}

function referencesOf(element: XmlElement): ScrivenerReference[] {
  return childElements(firstChild(element, 'References') ?? EMPTY_ELEMENT, 'Reference').flatMap((reference) => {
    const title = directText(reference);
    const binderId = reference.attributes.find((attribute) => attribute.local === 'BinderID')?.value;
    const rawDestination = reference.attributes.find((attribute) => attribute.local === 'Destination')?.value;
    const destination = rawDestination === '[Internal Link]' ? undefined : rawDestination;
    return title === '' && binderId === undefined && destination === undefined ? [] : [{ title, ...(binderId === undefined ? {} : { binderId }), ...(destination === undefined ? {} : { destination }) }];
  });
}

function collectionsOf(root: XmlElement): { collections: ScrivenerCollection[]; savedSearches: number } {
  const collections: ScrivenerCollection[] = [];
  let savedSearches = 0;
  for (const collection of childElements(firstChild(root, 'Collections') ?? EMPTY_ELEMENT, 'Collection')) {
    const type = collection.attributes.find((attribute) => attribute.local === 'Type')?.value ?? '';
    if (type === 'Binder') continue;
    if (type === 'RecentSearch' || firstChild(collection, 'SearchSettings') !== undefined) {
      savedSearches += 1;
      continue;
    }
    const title = directText(firstChild(collection, 'Title'));
    if (title === '') continue;
    collections.push({
      id: collection.attributes.find((attribute) => attribute.local === 'ID')?.value ?? title,
      title,
      type: type === '' ? 'Arbitrary' : type,
      members: [
        ...childElements(firstChild(collection, 'BinderIDs') ?? EMPTY_ELEMENT, 'BinderID').map((member) => directText(member)),
        ...directText(firstChild(collection, 'BinderUUIDs')).split(',').map((member) => member.trim()),
      ].filter((member) => member !== ''),
    });
  }
  return { collections, savedSearches };
}

function targetsOf(root: XmlElement): ScrivenerTargets | undefined {
  const targets = firstChild(root, 'ProjectTargets');
  const draft = firstChild(targets ?? EMPTY_ELEMENT, 'DraftTarget');
  const session = firstChild(targets ?? EMPTY_ELEMENT, 'SessionTarget');
  const numberOf = (element: XmlElement | undefined): number | undefined => {
    const type = element?.attributes.find((attribute) => attribute.local === 'Type')?.value;
    if (type !== undefined && type !== 'Words') return undefined;
    const value = Number.parseInt(directText(element), 10);
    return Number.isFinite(value) && value > 0 ? value : undefined;
  };
  const deadlineRaw = draft?.attributes.find((attribute) => attribute.local === 'Deadline')?.value;
  const ignoreDeadline = draft?.attributes.find((attribute) => attribute.local === 'IgnoreDeadline')?.value;
  const deadlineText = deadlineRaw === undefined ? undefined : /^(\d{4}-\d{2}-\d{2})/.exec(deadlineRaw)?.[1];
  const deadlineAt = deadlineText === undefined ? Number.NaN : Date.parse(`${deadlineText}T00:00:00Z`);
  const deadline = deadlineRaw !== undefined && ignoreDeadline !== 'Yes' && deadlineText !== undefined && Number.isFinite(deadlineAt) && new Date(deadlineAt).toISOString().slice(0, 10) === deadlineText ? deadlineText : undefined;
  const draftWords = numberOf(draft);
  const sessionWords = numberOf(session);
  return draftWords === undefined && sessionWords === undefined && deadline === undefined ? undefined : { ...(draftWords === undefined ? {} : { draftWords }), ...(deadline === undefined ? {} : { deadline }), ...(sessionWords === undefined ? {} : { sessionWords }) };
}

function templateKindOf(text: string): 'character' | 'place' | 'item' | undefined {
  const clean = text.toLowerCase();
  if (clean.includes('character')) return 'character';
  if (clean.includes('location') || clean.includes('setting') || clean.includes('place')) return 'place';
  if (clean.includes('item') || clean.includes('object')) return 'item';
  return undefined;
}

function projectPath(scrivx: string, tail: string): string {
  const slash = scrivx.lastIndexOf('/');
  const root = slash < 0 ? '' : scrivx.slice(0, slash);
  return root === '' ? tail : `${root}/${tail}`;
}


function snapshotFileName(date: string): string | undefined {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-]\d{4})$/.exec(date);
  return match === null ? undefined : `${match[1]}-${match[2]}-${match[3]}-${match[4]}${match[5]}.rtf`;
}

function snapshotTime(date: string): number {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-])(\d{2})(\d{2})$/.exec(date);
  if (match === null) return Number.NaN;
  return Date.parse(`${match[1]}T${match[2]}${match[3]}${match[4]}:${match[5]}`);
}

async function snapshotMeta(archive: ImportArchive, base: string): Promise<{ title: string; date: string; text: string }[]> {
  const parse = async (name: string): Promise<{ title: string; date: string; text: string }[]> => {
    const path = `${base}/${name}`;
    if (archive.entry(path) === undefined) return [];
    const read = await archive.read(path);
    if (!read.ok) return [];
    const xml = readXml(read.value);
    if (!xml.ok) return [];
    const out: { title: string; date: string; text: string }[] = [];
    for (const snapshot of childElements(xml.document.root, 'Snapshot')) {
      const date = directText(firstChild(snapshot, 'Date')) || snapshot.attributes.find((attribute) => attribute.local === 'Date')?.value || '';
      if (date === '') continue;
      const title = directText(firstChild(snapshot, 'Title')).trim() || snapshot.attributes.find((attribute) => attribute.local === 'Title')?.value.trim() || 'Untitled snapshot';
      out.push({ title, date, text: directText(firstChild(snapshot, 'Text')) });
    }
    return out;
  };
  const index = await parse('index.xml');
  const indexes = await parse('snapshot.indexes');
  if (index.length === 0) return indexes;
  return index.map((item) => ({ ...item, text: indexes.find((candidate) => candidate.date === item.date && candidate.title === item.title)?.text ?? item.text }));
}

function nodesDepth(children: readonly ScrivenerNode[]): number {
  return children.reduce((sum, node) => sum + 1 + nodesDepth(node.children), 0);
}

function trashItemCount(children: readonly ScrivenerNode[]): number {
  return children.reduce((sum, node) => sum + (node.type !== 'folder' || node.body !== undefined ? 1 : 0) + trashItemCount(node.children), 0);
}

/** A folder or text item with both text and children becomes a folder plus a first child document, Scrivener's export rule. */
function normaliseNode(node: ScrivenerNode): ScrivenerNode {
  const children = node.children.map(normaliseNode);
  if ((node.body ?? '') === '' || children.length === 0) return { ...node, children };
  const child: ScrivenerNode = {
    ...node,
    id: `${node.id}-text`,
    type: 'text',
    title: node.synopsis?.split('\n')[0]?.trim() || node.body?.split(/\s+/).slice(0, 8).join(' ') || node.title,
    children: [],
  };
  return { ...node, type: 'folder', body: undefined, customMetadata: [], references: [], collections: [], bookmarked: false, snapshots: [], children: [child, ...children] };
}


function withInheritedExclusion(node: ScrivenerNode, inherited: boolean): ScrivenerNode {
  const excluded = inherited || !node.includeInCompile;
  return { ...node, includeInCompile: !excluded, children: node.children.map((child) => withInheritedExclusion(child, excluded)) };
}

function normaliseTree(nodes: readonly ScrivenerNode[]): ScrivenerNode[] {
  return nodes.map(normaliseNode);
}

/** Read a Scrivener 3 project from an opened folder or zip. */
export async function readScrivener(archive: ImportArchive, chosenProject?: string): Promise<ScrivenerResult> {
  const projects = archive.entries.filter((entry) => /\.scrivx$/i.test(entry.path)).map((entry) => entry.path);
  if (projects.length === 0) {
    return archive.entries.some((entry) => /\.scrivproj$/i.test(entry.path))
      ? { ok: false, error: { kind: 'unsupported-version', version: '1' } }
      : { ok: false, error: { kind: 'not-scrivener' } };
  }
  if (projects.length > 1 && chosenProject === undefined) return { ok: false, error: { kind: 'ambiguous-project', paths: projects } };
  const scrivx = chosenProject !== undefined && projects.includes(chosenProject) ? chosenProject : projects[0] as string;
  const xmlBytes = await archive.read(scrivx);
  if (!xmlBytes.ok) return { ok: false, error: { kind: 'archive', message: xmlBytes.error.message } };
  const xml = readXml(xmlBytes.value);
  if (!xml.ok) return { ok: false, error: { kind: 'bad-xml', message: xml.error.message } };
  const root = xml.document.root;
  if (root.local !== 'ScrivenerProject') return { ok: false, error: { kind: 'not-scrivener' } };
  const version = root.attributes.find((attribute) => attribute.local === 'Version')?.value ?? '';
  const creator = root.attributes.find((attribute) => attribute.local === 'Creator')?.value;
  if (version !== '2.0') return { ok: false, error: { kind: 'unsupported-version', version, ...(creator === undefined ? {} : { creator }) } };

  const labels = vocabulary(root, 'LabelSettings', 'Label');
  const statuses = vocabulary(root, 'StatusSettings', 'Status');
  const labelOf = new Map(labels.map((entry) => [entry.id, entry.name]));
  const statusOf = new Map(statuses.map((entry) => [entry.id, entry.name]));
  const keywordsOf = keywordNames(root);
  const fields = customFields(root);
  const collectionInfo = collectionsOf(root);
  const collectionNamesByMember = new Map<string, string[]>();
  for (const collection of collectionInfo.collections) {
    for (const member of collection.members) collectionNamesByMember.set(member, [...(collectionNamesByMember.get(member) ?? []), collection.title]);
  }
  const bookmarks = new Set(childElements(firstChild(root, 'ProjectBookmarks') ?? EMPTY_ELEMENT, 'Bookmark').flatMap((bookmark) => {
    const id = bookmark.attributes.find((attribute) => attribute.local === 'BinderUUID')?.value;
    return id === undefined || id === '' ? [] : [id];
  }));
  const targets = targetsOf(root);
  const templateKinds = new Map<string, 'character' | 'place' | 'item'>();
  let documentTargets = 0;
  const losses: ScrivenerLoss[] = [];
  const scanExtra: { where: string; text: string; snapshotKey?: string }[] = [];
  const assets: ImportAsset[] = [];
  const assetData = new Map<string, Uint8Array>();
  let placeholders = 0;
  let snapshotSequence = 0;

  const readSnapshots = async (id: string, legacyId: string, data: string, declaredTitle: string): Promise<readonly ScrivenerSnapshot[]> => {
    const snapshotIds = [...new Set([id, legacyId].filter((part) => part !== ''))];
    const bases = [
      `${data}/snapshots`,
      ...snapshotIds.flatMap((snapshotId) => [projectPath(scrivx, `Snapshots/${snapshotId}.snapshots`), projectPath(scrivx, `Snapshots/${snapshotId}`)]),
    ];
    const base = bases.find((candidate) => archive.entries.some((entry) => entry.path.startsWith(`${candidate}/`)));
    if (base === undefined) return [];
    const meta = await snapshotMeta(archive, base);
    if (meta.length === 0) return [];
    const rtfPaths = archive.entries.map((entry) => entry.path).filter((path) => path.startsWith(`${base}/`) && /\.rtf$/i.test(path)).sort();
    const usedPaths = new Set<string>();
    const exactDates = meta.map((item) => snapshotFileName(item.date)).filter((name) => name !== undefined);
    // Some serialisations do not use date filenames. Only then pair the complete ordered RTF set by index;
    // when date-named members are partly present, a missing exact name is a loss rather than a guessed mismatch.
    const exactMatches = exactDates.filter((name) => rtfPaths.some((path) => path.endsWith(`/${name}`))).length;
    const ordinalByIndex = new Map(meta.map((item, index) => ({ item, index })).sort((a, b) => {
      const at = snapshotTime(a.item.date);
      const bt = snapshotTime(b.item.date);
      if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return at - bt;
      return a.index - b.index;
    }).map((entry, ordinal) => [entry.index, ordinal] as const));
    const keyedLoss = (loss: ScrivenerLoss, scanKey: string, index: number): ScrivenerLoss => ({ ...loss, snapshotKey: scanKey, snapshotOrdinal: ordinalByIndex.get(index), snapshotCount: meta.length, snapshotDocumentId: id });
    const out: ScrivenerSnapshot[] = [];
    const indexFallback = (item: { title: string; date: string; text: string }, scanKey: string, index: number): ScrivenerSnapshot | undefined => {
      if (item.text === '') return undefined;
      const capped = cap(item.text, BODY_CHARS);
      const body = capped.text;
      losses.push(keyedLoss({ code: 'snapshot-index', title: `${declaredTitle} / ${item.title}` }, scanKey, index));
      if (capped.truncated) losses.push(keyedLoss({ code: 'truncated', subject: 'body', title: `${declaredTitle} / ${item.title}` }, scanKey, index));
      return { title: item.title, date: item.date, body, words: wordsIn(body), scanKey };
    };
    for (const [index, item] of meta.entries()) {
      const scanKey = `snapshot-${snapshotSequence++}`;
      const named = snapshotFileName(item.date);
      const exact = named === undefined ? undefined : rtfPaths.find((candidate) => !usedPaths.has(candidate) && candidate.endsWith(`/${named}`));
      const path = named === undefined
        ? rtfPaths.find((candidate) => !usedPaths.has(candidate))
        : exact ?? (exactMatches === 0 && rtfPaths.length === meta.length ? rtfPaths[index] : undefined);
      if (path === undefined) {
        const fallback = indexFallback(item, scanKey, index);
        if (fallback !== undefined) out.push(fallback);
        else losses.push(keyedLoss({ code: 'snapshot', title: `${declaredTitle} / ${item.title}` }, scanKey, index));
        continue;
      }
      usedPaths.add(path);
      const read = await readRtfFile(archive, path, `import:scrivener-${id}-snapshot-${index}-`);
      if (read === undefined) {
        const fallback = indexFallback(item, scanKey, index);
        if (fallback !== undefined) out.push(fallback);
        else losses.push(keyedLoss({ code: 'snapshot', title: `${declaredTitle} / ${item.title}` }, scanKey, index));
        continue;
      }
      const used = [...read.markdown.matchAll(/\[\^(\d+)\]/g)].reduce((max, match) => Math.max(max, Number(match[1])), 0);
      const stripped = stripScrivenerMarkers(read.markdown, used + 1);
      const linked = applyLinkedComments(stripped.body, read.links, read.blockTexts, [], stripped.nextFootnote);
      const body = linked.body;
      if (linked.missing > 0) losses.push(keyedLoss({ code: 'comments', title: `${declaredTitle} snapshot “${item.title}”`, count: linked.missing }, scanKey, index));
      const notes = [read.comments, ...stripped.notes, ...linked.notes].filter((part) => part !== '').join('\n\n');
      placeholders += read.placeholders;
      losses.push(...read.losses.map((loss) => keyedLoss({ ...loss, title: `${declaredTitle} snapshot “${item.title}”` }, scanKey, index)));
      scanExtra.push(...read.scan.map((extra) => ({ where: `${declaredTitle}: snapshot “${item.title}”: ${extra.where}`, text: extra.text, snapshotKey: scanKey })));
      assets.push(...read.assets);
      for (const [ref, bytes] of read.assetData) assetData.set(ref, bytes);
      out.push({ title: item.title, date: item.date, body, words: wordsIn(body), scanKey, ...(notes === '' ? {} : { notes }) });
    }
    return out.map((snapshot, index) => ({ snapshot, index })).sort((a, b) => {
      const at = snapshotTime(a.snapshot.date);
      const bt = snapshotTime(b.snapshot.date);
      if (Number.isFinite(at) && Number.isFinite(bt) && at !== bt) return at - bt;
      return a.index - b.index;
    }).map((entry) => entry.snapshot);
  };

  const readNode = async (element: XmlElement): Promise<ScrivenerNode> => {
    const id = element.attributes.find((attribute) => attribute.local === 'UUID')?.value ?? '';
    const legacyId = element.attributes.find((attribute) => attribute.local === 'ID')?.value ?? '';
    const binderType = element.attributes.find((attribute) => attribute.local === 'Type')?.value ?? 'Text';
    const declaredTitle = directText(firstChild(element, 'Title'));
    const meta = firstChild(element, 'MetaData');
    const includeElement = firstChild(meta ?? EMPTY_ELEMENT, 'IncludeInCompile');
    const includeValue = directText(includeElement);
    // Windows can omit IncludeInCompile instead of writing No when the box is cleared; in that serialization the rest of
    // MetaData stays behind. An absent or empty MetaData block is ambiguous, so it keeps the safer default: included.
    const include = includeElement !== undefined
      ? includeValue !== 'No'
      : meta === undefined || !meta.children.some((child) => child.type === 'element');
    const label = labelOf.get(directText(firstChild(meta ?? EMPTY_ELEMENT, 'LabelID')));
    const status = statusOf.get(directText(firstChild(meta ?? EMPTY_ELEMENT, 'StatusID')));
    const customMetadata = customValues(meta, fields);
    const ownTarget = firstChild(firstChild(element, 'TextSettings') ?? EMPTY_ELEMENT, 'Target');
    const targetType = ownTarget?.attributes.find((attribute) => attribute.local === 'Type')?.value;
    if ((targetType === undefined || targetType === 'Words') && Number.parseInt(directText(ownTarget), 10) > 0) documentTargets += 1;
    const references = referencesOf(element);
    const keywords = childElements(firstChild(element, 'Keywords') ?? EMPTY_ELEMENT, 'KeywordID')
      .flatMap((key) => {
        const name = keywordsOf.get(directText(key));
        return name === undefined ? [] : [name];
      })
      .slice(0, 32)
      .map((keyword) => keyword.slice(0, 64));
    const data = projectPath(scrivx, `Files/Data/${id}`);
    const rawSynopsis = await readUtf8(archive, `${data}/synopsis.txt`);
    const synopsisCap = cap((rawSynopsis ?? '').trim(), SYNOPSIS_CHARS);
    if (synopsisCap.truncated) losses.push({ code: 'truncated', subject: 'synopsis', title: declaredTitle });
    const notesRead = await readRtfFile(archive, `${data}/notes.rtf`, `import:scrivener-${id}-notes-`);
    const notesCap = cap(notesRead?.markdown ?? '', NOTE_CHARS);
    if (notesCap.truncated) losses.push({ code: 'truncated', subject: 'notes', title: declaredTitle });
    if (notesRead !== undefined) {
      losses.push(...notesRead.losses.map((loss) => ({ ...loss, subject: loss.subject === 'body' ? 'notes' as const : loss.subject, title: declaredTitle })));
      placeholders += notesRead.placeholders;
      scanExtra.push(...notesRead.scan.map((extra) => ({ where: `${declaredTitle}: notes: ${extra.where}`, text: extra.text })));
      assets.push(...notesRead.assets);
      for (const [ref, bytes] of notesRead.assetData) assetData.set(ref, bytes);
    }
    const typeLower = binderType.toLowerCase();
    const media = typeLower === 'image' || typeLower === 'pdf' || firstChild(meta ?? EMPTY_ELEMENT, 'FileExtension') !== undefined;
    let body = '';
    let rtfComments = '';
    if (!media && binderType !== 'DraftFolder' && binderType !== 'ResearchFolder' && binderType !== 'TrashFolder') {
      const content = await readRtfFile(archive, `${data}/content.rtf`, `import:scrivener-${id}-`);
      if (content !== undefined) {
        const used = [...content.markdown.matchAll(/\[\^(\d+)\]/g)].reduce((max, match) => Math.max(max, Number(match[1])), 0);
        const stripped = stripScrivenerMarkers(content.markdown, used + 1);
        const linkedComments = await readLinkedComments(archive, `${data}/content.comments`);
        const linked = applyLinkedComments(stripped.body, content.links, content.blockTexts, linkedComments, stripped.nextFootnote);
        body = linked.body;
        if (linked.missing > 0) losses.push({ code: 'comments', title: declaredTitle, count: linked.missing });
        rtfComments = [content.comments, ...stripped.notes, ...linked.notes].filter((part) => part !== '').join('\n\n');
        placeholders += (linked.body.match(/<\$(?!Scr_)[A-Za-z][^>]*>/g) ?? []).length;
        losses.push(...content.losses.map((loss) => ({ ...loss, title: declaredTitle })));
        scanExtra.push(...content.scan.map((extra) => ({ where: `${declaredTitle}: ${extra.where}`, text: extra.text })));
        assets.push(...content.assets);
        for (const [ref, bytes] of content.assetData) assetData.set(ref, bytes);
      } else if (archive.entry(`${data}/content.rtf`) !== undefined) losses.push({ code: 'unreadable-document', subject: 'body', title: declaredTitle });
      else if (binderType === 'Text') losses.push({ code: 'missing-document', subject: 'body', title: declaredTitle });
    }
    const children = await Promise.all(childElements(firstChild(element, 'Children') ?? EMPTY_ELEMENT, 'BinderItem').map(readNode));
    const title = declaredTitle !== '' ? declaredTitle : (synopsisCap.text.split('\n')[0]?.trim() || body.split(/\s+/).slice(0, 8).join(' ') || 'Untitled');
    const snapshots = binderType === 'DraftFolder' || binderType === 'ResearchFolder' || binderType === 'TrashFolder' ? [] : await readSnapshots(id, legacyId, data, title);
    if (media) losses.push({ code: 'media', subject: 'media', title });
    const extension = directText(firstChild(meta ?? EMPTY_ELEMENT, 'FileExtension'));
    const templateKind = templateKinds.get(directText(firstChild(element, 'DefaultChildTemplateUUID')));
    return {
      id,
      type: media ? 'media' : binderType === 'Text' ? 'text' : 'folder',
      title,
      ...(synopsisCap.text === '' ? {} : { synopsis: synopsisCap.text }),
      ...(() => {
        const notes = [notesCap.text, rtfComments].filter((part) => part !== '').join('\n\n');
        return notes === '' ? {} : { notes };
      })(),
      ...(body === '' ? {} : { body }),
      words: wordsIn(body),
      ...(label === undefined ? {} : { label }),
      ...(status === undefined ? {} : { status }),
      keywords,
      customMetadata,
      references,
      collections: [...new Set([...(collectionNamesByMember.get(id) ?? []), ...(collectionNamesByMember.get(legacyId) ?? [])])],
      bookmarked: bookmarks.has(id),
      ...(() => {
        const icon = directText(firstChild(meta ?? EMPTY_ELEMENT, 'IconFileName'));
        return icon === '' ? {} : { icon };
      })(),
      ...(templateKind === undefined ? {} : { templateKind }),
      includeInCompile: include,
      snapshots,
      ...(extension === '' ? {} : { mediaExtension: extension }),
      children,
    };
  };

  const binder = firstChild(root, 'Binder');
  if (binder === undefined) return { ok: false, error: { kind: 'empty' } };
  const collectTemplates = (element: XmlElement): void => {
    const id = element.attributes.find((attribute) => attribute.local === 'UUID')?.value ?? '';
    const meta = firstChild(element, 'MetaData');
    const hint = `${directText(firstChild(element, 'Title'))}\n${directText(firstChild(meta ?? EMPTY_ELEMENT, 'IconFileName'))}`;
    const kind = templateKindOf(hint);
    if (id !== '' && kind !== undefined) templateKinds.set(id, kind);
    for (const child of childElements(firstChild(element, 'Children') ?? EMPTY_ELEMENT, 'BinderItem')) collectTemplates(child);
  };
  for (const item of childElements(binder, 'BinderItem')) {
    if (directText(firstChild(item, 'Title')) === 'Template Sheets') collectTemplates(item);
  }
  const manuscript: ScrivenerNode[] = [];
  const research: ScrivenerNode[] = [];
  let templateSheets = 0;
  let trash = 0;
  const trashNodes: ScrivenerNode[] = [];
  for (const item of childElements(binder, 'BinderItem')) {
    const type = item.attributes.find((attribute) => attribute.local === 'Type')?.value ?? '';
    const title = directText(firstChild(item, 'Title'));
    if (type === 'TrashFolder') {
      const skipped = await readNode(item);
      trash = trashItemCount(skipped.children);
      trashNodes.push(...skipped.children);
      continue;
    }
    const node = await readNode(item);
    if (title === 'Template Sheets') {
      templateSheets = nodesDepth(node.children);
      continue;
    }
    if (type === 'DraftFolder') manuscript.push(...node.children.map((child) => withInheritedExclusion(child, !node.includeInCompile)));
    else research.push(node);
  }
  losses.push({ code: 'compile-metadata', count: 1 });
  if (manuscript.length === 0 && research.length === 0) return { ok: false, error: { kind: 'empty' } };
  const base = scrivx.slice(scrivx.lastIndexOf('/') + 1).replace(/\.scrivx$/i, '');
  const writingHistory = archive.entries.some((entry) => /(^|\/)Files\/writing\.history(\.xml)?$/i.test(entry.path));
  return { ok: true, value: { version, ...(creator === undefined ? {} : { creator }), title: base, manuscript: normaliseTree(manuscript), research: normaliseTree(research), labels, statuses, templateSheets, trash, trashNodes: normaliseTree(trashNodes), collections: collectionInfo.collections, savedSearches: collectionInfo.savedSearches, ...(targets === undefined ? {} : { targets }), documentTargets, writingHistory, placeholders, assets, assetData, losses, scanExtra } };
}
