/**
 * Owns the export dialog's compile helpers: the file-name helpers (fileName, zipStem), the zip of
 * one compile's files, the comic panel count a status line names, and the sentence the status
 * line says about a finished compile. ExportDialog.tsx calls them from its compile handler.
 */
/* lingui-set comment="The export dialog. Interpolated values: name, title and file are the writer's own names; reason is a failure message; format is a file format name; counts are numbers grouped for the formatter locale." */

import { plural, t } from '@lingui/core/macro';
import type { ExportCommandDigest } from '@caotang/exporter';
import { loadComicPage } from '@caotang/comic';
import { loadZipEngine } from '@caotang/store';

import { comicBookOf, comicPageNodesOf } from '../../media/comic-model.js';
import { holdsOf } from '../export-preview-model.js';
import { formatCount } from '../shared.js';
import type { ProjectSession } from '../../app/session.js';

/** The file's name in `exports/`: the last segment of its path. */
export function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** A file name stem for a zip: the name with the characters a file name cannot carry replaced. */
export function zipStem(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]/g, '-').trim();
  return cleaned === '' ? 'export' : cleaned;
}

/** The files of one compile in a single zip. The archive is built in the browser, from the bytes the session holds. */
export async function zipFiles(files: readonly { readonly name: string; readonly bytes: Uint8Array }[]): Promise<Uint8Array> {
  const { zipSync } = await loadZipEngine();
  const entries: Record<string, Uint8Array> = {};
  for (const file of files) entries[file.name] = file.bytes;
  return zipSync(entries, { level: 6 });
}

/** The panels on the comic pages a selected book or page compiles, or `undefined` when the selection is not a comic. */
export function comicPanelCountOf(session: ProjectSession, selectionId: string): number | undefined {
  const tree = session.state.manifest.tree;
  const book = comicBookOf(tree, selectionId);
  if (book === undefined) return undefined;
  const pages = comicPageNodesOf(tree, book.id).filter((page) => book.id === selectionId || page.id === selectionId);
  return pages.reduce((total, page) => total + loadComicPage(page.comicPage).value.panels.length, 0);
}

/** What the status line says about a finished compile: what it holds, what was skipped, and where it went. */
export function exportedSentence(digest: ExportCommandDigest, alsoInFolder: boolean, comicPanels?: number): string {
  const skipped = digest.skippedDocs.length;
  const file = fileName(digest.output);
  const holds = holdsOf(digest, comicPanels);
  const files = digest.outputs !== undefined && digest.outputs.length > 1 ? digest.outputs.length : 1;
  const parts = [files > 1 ? t`Exported ${file} (${files} files): ${holds}.` : t`Exported ${file}: ${holds}.`];
  if (skipped > 0) {
    const skippedCount = skipped;
    const skippedText = formatCount(skipped);
    parts.push(t`Skipped ${skippedText} empty ${plural(skippedCount, { one: 'document', other: 'documents' })}.`);
  }
  if (alsoInFolder) parts.push(t`It is also in the project folder.`);
  return parts.join(' ');
}

