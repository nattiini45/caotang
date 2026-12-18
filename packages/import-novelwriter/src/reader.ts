/**
 * The novelWriter project reader (#294), written from the published File Format Specification 1.5-R6 and format
 * documentation only. The upstream application is GPL; none of its code is consulted or copied here. A project is an
 * `nwProject.nwx` XML item tree plus UTF-8 `content/<handle>.nwd` documents (`.md` in older projects), read through the
 * shared archive/XML readers in a Worker.
 *
 * The reader is the sequence: locate and check the project file, read its index (tree, labels, class inheritance),
 * load the document files, read the notes into codex and Research, then assemble the novel documents into parts,
 * chapters and scenes, and finally name the shortcodes that were dropped.
 */

import { attr, readXml } from '@caotang/import-read/xml';
import type { ImportArchive } from '@caotang/import-read/zip';

import { shortcodeLosses } from './losses.js';
import { readManuscript } from './manuscript.js';
import { readNotes, type TagRow } from './notes.js';
import { readProjectIndex, type Item } from './tree.js';
import type { NovelWriterLoss, NovelWriterResult } from './types.js';

export type {
  NovelWriterChapter,
  NovelWriterClass,
  NovelWriterCodexRow,
  NovelWriterError,
  NovelWriterImport,
  NovelWriterLoss,
  NovelWriterPart,
  NovelWriterProject,
  NovelWriterResearch,
  NovelWriterResult,
  NovelWriterScene,
  NovelWriterSkipped,
} from './types.js';

const decodeUtf8 = (bytes: Uint8Array): string | undefined => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
};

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

  const index = readProjectIndex(root);
  if (!index.ok) return { ok: false, error: index.error };
  const { project, statuses, importance, defaultStatus, defaultImportance, items, effectiveClass } = index.value;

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
  const { tagRows, research, skipped } = readNotes({ documents, effectiveClass, documentText, shortcodes, losses });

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

  const { parts } = readManuscript({ documents, effectiveClass, documentText, shortcodes, losses, statuses, importance, defaultStatus, defaultImportance, resolve });
  losses.push(...shortcodeLosses(shortcodes));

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
