/**
 * The Scrivener project reader (#275): a `.scrivx` binder plus `Files/Data/<UUID>/content.rtf` documents. Written from the
 * file format only. The shared zip/folder reader owns archive caps; the shared XML and RTF readers own those formats. The
 * project settings are binder.ts, member files files.ts, inline marks markers.ts and snapshots snapshots.ts.
 */

import { baseOf } from '@caotang/import-core';
import { readXml, type XmlElement } from '@caotang/import-read/xml';
import type { ImportArchive } from '@caotang/import-read/zip';
import { attrOf, child, childText, children, collectionsOf, customFields, customValues, keywordNames, referencesOf, targetsOf, templateKindOf, textIn, vocabulary, wordTarget } from './binder.js';
import { Collected, NOTE_CHARS, SYNOPSIS_CHARS, cap, placeholdersIn, readLinkedComments, readRtfFile, readUtf8, wordsIn } from './files.js';
import { resolveMarks } from './markers.js';
import { projectPath, readSnapshots } from './snapshots.js';
import type { ScrivenerNode, ScrivenerResult } from './types.js';

export type * from './types.js';

/** Binder roots that hold items but no text of their own. */
const ROOT_FOLDERS = new Set(['DraftFolder', 'ResearchFolder', 'TrashFolder']);

function nodesDepth(nodes: readonly ScrivenerNode[]): number {
  return nodes.reduce((sum, node) => sum + 1 + nodesDepth(node.children), 0);
}

function trashItemCount(nodes: readonly ScrivenerNode[]): number {
  return nodes.reduce((sum, node) => sum + (node.type !== 'folder' || node.body !== undefined ? 1 : 0) + trashItemCount(node.children), 0);
}

/** A folder or text item with both text and children becomes a folder plus a first child document, Scrivener's export rule. */
function normaliseNode(node: ScrivenerNode): ScrivenerNode {
  const kids = node.children.map(normaliseNode);
  if ((node.body ?? '') === '' || kids.length === 0) return { ...node, children: kids };
  const text: ScrivenerNode = {
    ...node,
    id: `${node.id}-text`,
    type: 'text',
    title: node.synopsis?.split('\n')[0]?.trim() || node.body?.split(/\s+/).slice(0, 8).join(' ') || node.title,
    children: [],
  };
  return { ...node, type: 'folder', body: undefined, customMetadata: [], references: [], collections: [], bookmarked: false, snapshots: [], children: [text, ...kids] };
}

function withInheritedExclusion(node: ScrivenerNode, inherited: boolean): ScrivenerNode {
  const excluded = inherited || !node.includeInCompile;
  return { ...node, includeInCompile: !excluded, children: node.children.map((kid) => withInheritedExclusion(kid, excluded)) };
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
  const scrivx = chosenProject !== undefined && projects.includes(chosenProject) ? chosenProject : (projects[0] as string);
  const xmlBytes = await archive.read(scrivx);
  if (!xmlBytes.ok) return { ok: false, error: { kind: 'archive', message: xmlBytes.error.message } };
  const xml = readXml(xmlBytes.value);
  if (!xml.ok) return { ok: false, error: { kind: 'bad-xml', message: xml.error.message } };
  const root = xml.document.root;
  if (root.local !== 'ScrivenerProject') return { ok: false, error: { kind: 'not-scrivener' } };
  const version = attrOf(root, 'Version') ?? '';
  const creator = attrOf(root, 'Creator');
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
  const bookmarks = new Set(children(child(root, 'ProjectBookmarks'), 'Bookmark').flatMap((bookmark) => {
    const id = attrOf(bookmark, 'BinderUUID');
    return id === undefined || id === '' ? [] : [id];
  }));
  const targets = targetsOf(root);
  const templateKinds = new Map<string, 'character' | 'place' | 'item'>();
  let documentTargets = 0;
  const into = new Collected();
  const { losses } = into;

  const readNode = async (element: XmlElement): Promise<ScrivenerNode> => {
    const id = attrOf(element, 'UUID') ?? '';
    const legacyId = attrOf(element, 'ID') ?? '';
    const binderType = attrOf(element, 'Type') ?? 'Text';
    const declaredTitle = childText(element, 'Title');
    const meta = child(element, 'MetaData');
    const includeElement = child(meta, 'IncludeInCompile');
    // Windows can omit IncludeInCompile instead of writing No when the box is cleared; in that serialization the rest of
    // MetaData stays behind. An absent or empty MetaData block is ambiguous, so it keeps the safer default: included.
    const include = includeElement !== undefined ? textIn(includeElement) !== 'No' : meta === undefined || !meta.children.some((node) => node.type === 'element');
    const label = labelOf.get(childText(meta, 'LabelID'));
    const status = statusOf.get(childText(meta, 'StatusID'));
    const customMetadata = customValues(meta, fields);
    // A positive word target of the document's own (a target with no type counts words).
    if ((wordTarget(child(child(element, 'TextSettings'), 'Target')) ?? 0) > 0) documentTargets += 1;
    const references = referencesOf(element);
    const keywords = children(child(element, 'Keywords'), 'KeywordID')
      .flatMap((key) => {
        const name = keywordsOf.get(textIn(key));
        return name === undefined ? [] : [name];
      })
      .slice(0, 32)
      .map((keyword) => keyword.slice(0, 64));
    const data = projectPath(scrivx, `Files/Data/${id}`);
    const synopsisCap = cap(((await readUtf8(archive, `${data}/synopsis.txt`)) ?? '').trim(), SYNOPSIS_CHARS);
    if (synopsisCap.truncated) losses.push({ code: 'truncated', subject: 'synopsis', title: declaredTitle });
    const notesRead = await readRtfFile(archive, `${data}/notes.rtf`, `import:scrivener-${id}-notes-`);
    const notesCap = cap(notesRead?.markdown ?? '', NOTE_CHARS);
    if (notesCap.truncated) losses.push({ code: 'truncated', subject: 'notes', title: declaredTitle });
    if (notesRead !== undefined) {
      into.placeholders += notesRead.placeholders;
      into.absorb(notesRead, (loss) => ({ ...loss, subject: loss.subject === 'body' ? ('notes' as const) : loss.subject, title: declaredTitle }), `${declaredTitle}: notes: `);
    }
    const typeLower = binderType.toLowerCase();
    const extension = childText(meta, 'FileExtension');
    const media = typeLower === 'image' || typeLower === 'pdf' || child(meta, 'FileExtension') !== undefined;
    let body = '';
    let rtfComments = '';
    if (!media && !ROOT_FOLDERS.has(binderType)) {
      const content = await readRtfFile(archive, `${data}/content.rtf`, `import:scrivener-${id}-`);
      if (content !== undefined) {
        const resolved = resolveMarks(content, await readLinkedComments(archive, `${data}/content.comments`));
        body = resolved.body;
        if (resolved.missing > 0) losses.push({ code: 'comments', title: declaredTitle, count: resolved.missing });
        rtfComments = resolved.notes;
        into.placeholders += placeholdersIn(body);
        into.absorb(content, (loss) => ({ ...loss, title: declaredTitle }), `${declaredTitle}: `);
      } else if (archive.entry(`${data}/content.rtf`) !== undefined) losses.push({ code: 'unreadable-document', subject: 'body', title: declaredTitle });
      else if (binderType === 'Text') losses.push({ code: 'missing-document', subject: 'body', title: declaredTitle });
    }
    const kids = await Promise.all(children(child(element, 'Children'), 'BinderItem').map(readNode));
    const title = declaredTitle !== '' ? declaredTitle : synopsisCap.text.split('\n')[0]?.trim() || body.split(/\s+/).slice(0, 8).join(' ') || 'Untitled';
    const snapshots = ROOT_FOLDERS.has(binderType) ? [] : await readSnapshots(archive, scrivx, into, { id, legacyId, data, title });
    if (media) losses.push({ code: 'media', subject: 'media', title });
    const templateKind = templateKinds.get(childText(element, 'DefaultChildTemplateUUID'));
    const notes = [notesCap.text, rtfComments].filter((part) => part !== '').join('\n\n');
    const icon = childText(meta, 'IconFileName');
    return {
      id,
      type: media ? 'media' : binderType === 'Text' ? 'text' : 'folder',
      title,
      ...(synopsisCap.text === '' ? {} : { synopsis: synopsisCap.text }),
      ...(notes === '' ? {} : { notes }),
      ...(body === '' ? {} : { body }),
      words: wordsIn(body),
      ...(label === undefined ? {} : { label }),
      ...(status === undefined ? {} : { status }),
      keywords,
      customMetadata,
      references,
      collections: [...new Set([...(collectionNamesByMember.get(id) ?? []), ...(collectionNamesByMember.get(legacyId) ?? [])])],
      bookmarked: bookmarks.has(id),
      ...(icon === '' ? {} : { icon }),
      ...(templateKind === undefined ? {} : { templateKind }),
      includeInCompile: include,
      snapshots,
      ...(extension === '' ? {} : { mediaExtension: extension }),
      children: kids,
    };
  };

  const binder = child(root, 'Binder');
  if (binder === undefined) return { ok: false, error: { kind: 'empty' } };
  const collectTemplates = (element: XmlElement): void => {
    const id = attrOf(element, 'UUID') ?? '';
    const kind = templateKindOf(`${childText(element, 'Title')}\n${childText(child(element, 'MetaData'), 'IconFileName')}`);
    if (id !== '' && kind !== undefined) templateKinds.set(id, kind);
    for (const kid of children(child(element, 'Children'), 'BinderItem')) collectTemplates(kid);
  };
  for (const item of children(binder, 'BinderItem')) {
    if (childText(item, 'Title') === 'Template Sheets') collectTemplates(item);
  }
  const manuscript: ScrivenerNode[] = [];
  const research: ScrivenerNode[] = [];
  let templateSheets = 0;
  let trash = 0;
  const trashNodes: ScrivenerNode[] = [];
  for (const item of children(binder, 'BinderItem')) {
    const type = attrOf(item, 'Type') ?? '';
    const node = await readNode(item);
    if (type === 'TrashFolder') {
      trash = trashItemCount(node.children);
      trashNodes.push(...node.children);
    } else if (childText(item, 'Title') === 'Template Sheets') templateSheets = nodesDepth(node.children);
    else if (type === 'DraftFolder') manuscript.push(...node.children.map((kid) => withInheritedExclusion(kid, !node.includeInCompile)));
    else research.push(node);
  }
  losses.push({ code: 'compile-metadata', count: 1 });
  if (manuscript.length === 0 && research.length === 0) return { ok: false, error: { kind: 'empty' } };
  const base = baseOf(scrivx).replace(/\.scrivx$/i, '');
  const writingHistory = archive.entries.some((entry) => /(^|\/)Files\/writing\.history(\.xml)?$/i.test(entry.path));
  return { ok: true, value: { version, ...(creator === undefined ? {} : { creator }), title: base, manuscript: manuscript.map(normaliseNode), research: research.map(normaliseNode), labels, statuses, templateSheets, trash, trashNodes: trashNodes.map(normaliseNode), collections: collectionInfo.collections, savedSearches: collectionInfo.savedSearches, ...(targets === undefined ? {} : { targets }), documentTargets, writingHistory, placeholders: into.placeholders, assets: into.assets, assetData: into.assetData, losses, scanExtra: into.scanExtra } };
}
