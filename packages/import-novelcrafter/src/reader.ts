/**
 * The NovelCrafter export reader (#292, epic #263): reads a NovelCrafter export (a folder or its zip) over the
 * Markdown reader. Each folder holding an `entry.md` is a codex entry (its `metadata.json` relations and `notes.md`
 * kept, a thumbnail resolved); every Markdown file outside a codex folder is the manuscript. No DOM, no third-party
 * dependencies, so it runs on the main thread, in a 'self' Worker and in Node.
 */

import { dirOf, type ImportDocument } from '@caotang/import-core';
import { naturalCompare, readMarkdownArchive, type MarkdownFileFacts } from '@caotang/import-markdown';
import { isArchiveResidue, type ImportArchive } from '@caotang/import-read/zip';

import type { NovelCrafterCodexEntry } from './codex.js';
import { readCodexEntry } from './entry.js';
import { manuscriptMessage } from './errors.js';
import { ENTRY_MD, MARKDOWN_EXT } from './files.js';
import type { NovelCrafterManuscript, NovelCrafterResult } from './types.js';
import { withPickedManuscript, withoutCodex } from './views.js';

/** Read a NovelCrafter export: its codex entries and any manuscript Markdown outside the codex folders. */
export async function readNovelCrafterExport(archive: ImportArchive, manuscript?: NovelCrafterManuscript): Promise<NovelCrafterResult> {
  const paths = archive.entries.map((entry) => entry.path).filter((path) => !isArchiveResidue(path));
  const entryMdPaths = paths.filter((path) => ENTRY_MD.test(path)).sort(naturalCompare);
  const codexDirs = new Set(entryMdPaths.map(dirOf));

  const codex: NovelCrafterCodexEntry[] = [];
  const assetData = new Map<string, Uint8Array>();
  const thumbnails: { ref: string; name: string; bytes: number }[] = [];
  const unreadable: string[] = [];
  let progressions = 0;
  for (const entryMdPath of entryMdPaths) {
    const read = await readCodexEntry(archive, entryMdPath, paths, assetData, thumbnails);
    if (read === null) {
      unreadable.push(entryMdPath);
      continue;
    }
    codex.push(read.entry);
    progressions += read.progressions;
  }

  // The manuscript is every Markdown file outside a codex folder, read by the Markdown reader — or the one file the writer
  // picked beside the zip, in which case the export's own Markdown is left out and named.
  const outside = withoutCodex(archive, codexDirs);
  const leftOut =
    manuscript === undefined ? [] : outside.entries.map((entry) => entry.path).filter((path) => MARKDOWN_EXT.test(path) && path !== manuscript.path);
  const manuscriptView = manuscript === undefined ? outside : withPickedManuscript(outside, manuscript);
  const read = await readMarkdownArchive(manuscriptView);
  let document: ImportDocument;
  let frontMatter: Record<string, MarkdownFileFacts>;
  let title: string;
  if (read.ok) {
    document = read.value.document;
    frontMatter = read.value.frontMatter;
    title = read.value.title;
    for (const [ref, bytes] of read.value.assetData) assetData.set(ref, bytes);
  } else if (read.error.kind === 'no-markdown') {
    document = { blocks: [] };
    frontMatter = {};
    title = '';
  } else {
    return { ok: false, error: { kind: 'archive', message: manuscriptMessage(read.error) } };
  }

  // Codex thumbnails are assets too, so the preview counts them and the commit keeps them.
  if (thumbnails.length > 0) document.assets = [...(document.assets ?? []), ...thumbnails];

  if (codex.length === 0 && document.blocks.length === 0) return { ok: false, error: { kind: 'empty' } };
  return { ok: true, value: { document, frontMatter, title, assetData, codex, lost: { progressions }, leftOut, unreadable } };
}

export type { NovelCrafterImport, NovelCrafterManuscript, NovelCrafterError, NovelCrafterResult } from './types.js';
