/**
 * The Scrivener project reader (#275): a `.scrivx` binder plus `Files/Data/<UUID>/content.rtf` documents. Written from the
 * file format only. The shared zip/folder reader owns archive caps; the shared XML and RTF readers own those formats.
 */

import type { ImportAsset, ImportDocument } from '@caotang/import-core';
import { childElements, firstChild, readXml, textOf, type XmlElement } from '@caotang/import-read/xml';
import type { ImportArchive } from '@caotang/import-read/zip';
import { readRtf } from '@caotang/import-rtf';

const SYNOPSIS_CHARS = 2_000;
const NOTE_CHARS = 50_000;
const BODY_CHARS = 1_000_000;

export interface ScrivenerLoss {
  readonly code: 'truncated' | 'media' | 'compile-metadata' | 'formatting' | 'missing-document' | 'unreadable-document' | 'version';
  readonly subject?: 'synopsis' | 'notes' | 'body' | 'media';
  readonly title?: string;
  readonly count?: number;
  readonly value?: string;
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
  readonly includeInCompile: boolean;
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
  readonly assets: readonly ImportAsset[];
  readonly assetData: ReadonlyMap<string, Uint8Array>;
  readonly losses: readonly ScrivenerLoss[];
  readonly scanExtra: readonly { readonly where: string; readonly text: string }[];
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

function markdownOf(document: ImportDocument): string {
  const parts: string[] = [];
  const notes: string[] = [];
  for (const block of document.blocks) {
    if (block.kind === 'heading' || block.kind === 'para' || block.kind === 'other') parts.push(block.md);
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

async function readRtfFile(archive: ImportArchive, path: string, assetPrefix: string): Promise<{ markdown: string; comments: string; losses: readonly ScrivenerLoss[]; scan: readonly { where: string; text: string }[]; assets: readonly ImportAsset[]; assetData: ReadonlyMap<string, Uint8Array> } | undefined> {
  if (archive.entry(path) === undefined) return undefined;
  const read = await archive.read(path);
  if (!read.ok) return undefined;
  const parsed = readRtf(read.value, { assetPrefix });
  if (!parsed.ok) return undefined;
  const markdown = markdownOf(parsed.value.document);
  const scan = parsed.value.scanExtra.map((extra) => ({ where: extra.where, text: extra.text }));
  const losses: ScrivenerLoss[] = markdown.length > BODY_CHARS ? [{ code: 'truncated', subject: 'body' }] : [];
  if ((parsed.value.document.losses ?? []).length > 0) losses.push({ code: 'formatting', count: parsed.value.document.losses?.length });
  return { markdown: cap(markdown, BODY_CHARS).text, comments: commentsOf(parsed.value.document), losses, scan, assets: parsed.value.document.assets ?? [], assetData: parsed.value.assetData };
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

function projectPath(scrivx: string, tail: string): string {
  const slash = scrivx.lastIndexOf('/');
  const root = slash < 0 ? '' : scrivx.slice(0, slash);
  return root === '' ? tail : `${root}/${tail}`;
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
  return { ...node, type: 'folder', body: undefined, children: [child, ...children] };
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
  const losses: ScrivenerLoss[] = [];
  const scanExtra: { where: string; text: string }[] = [];
  const assets: ImportAsset[] = [];
  const assetData = new Map<string, Uint8Array>();

  const readNode = async (element: XmlElement): Promise<ScrivenerNode> => {
    const id = element.attributes.find((attribute) => attribute.local === 'UUID')?.value ?? '';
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
        body = content.markdown;
        rtfComments = content.comments;
        losses.push(...content.losses.map((loss) => ({ ...loss, title: declaredTitle })));
        scanExtra.push(...content.scan.map((extra) => ({ where: `${declaredTitle}: ${extra.where}`, text: extra.text })));
        assets.push(...content.assets);
        for (const [ref, bytes] of content.assetData) assetData.set(ref, bytes);
      } else if (archive.entry(`${data}/content.rtf`) !== undefined) losses.push({ code: 'unreadable-document', subject: 'body', title: declaredTitle });
      else if (binderType === 'Text') losses.push({ code: 'missing-document', subject: 'body', title: declaredTitle });
    }
    const children = await Promise.all(childElements(firstChild(element, 'Children') ?? EMPTY_ELEMENT, 'BinderItem').map(readNode));
    const title = declaredTitle !== '' ? declaredTitle : (synopsisCap.text.split('\n')[0]?.trim() || body.split(/\s+/).slice(0, 8).join(' ') || 'Untitled');
    if (media) losses.push({ code: 'media', subject: 'media', title });
    const extension = directText(firstChild(meta ?? EMPTY_ELEMENT, 'FileExtension'));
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
      includeInCompile: include,
      ...(extension === '' ? {} : { mediaExtension: extension }),
      children,
    };
  };

  const binder = firstChild(root, 'Binder');
  if (binder === undefined) return { ok: false, error: { kind: 'empty' } };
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
  return { ok: true, value: { version, ...(creator === undefined ? {} : { creator }), title: base, manuscript: normaliseTree(manuscript), research: normaliseTree(research), labels, statuses, templateSheets, trash, trashNodes: normaliseTree(trashNodes), assets, assetData, losses, scanExtra } };
}
