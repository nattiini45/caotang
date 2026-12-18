/**
 * The TextBundle container text files (#282): reads the archive's text files for iA Writer Content Blocks only when
 * a body names one, and scopes the lookup to the bundle that names it before falling back to the container. Used by
 * index.ts.
 */

import { baseOf } from '@caotang/import-core';
import { decodePlainText } from '@caotang/import-read/text';
import type { ImportArchive } from '@caotang/import-read/zip';

/** The archive's text files by path, for Content Blocks: read only when a body actually names one. */
export async function textFilesOf(archive: ImportArchive, paths: readonly string[]): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const path of paths) {
    if (!/\.(md|markdown|mdown|mkd|txt|csv|tsv)$/i.test(path)) continue;
    const read = await archive.read(path);
    if (!read.ok) continue;
    const decoded = decodePlainText(read.value);
    if (decoded.status !== 'decoded') continue;
    files.set(path, decoded.text);
    // A block is rooted at its bundle, so `Book.textbundle/chapters/one.md` answers to `/chapters/one.md`; the basename still
    // answers for the common flat export, without hiding the deeper exact path.
    const marker = '.textbundle/';
    const bundleAt = path.toLowerCase().lastIndexOf(marker);
    if (bundleAt >= 0) {
      const inside = path.slice(bundleAt + marker.length);
      if (!files.has(inside)) files.set(inside, decoded.text);
    }
    const base = baseOf(path);
    if (!files.has(base)) files.set(base, decoded.text);
  }
  return files;
}

/** A Content Block lookup first answers inside the bundle that names it; only a path absent there falls back to the container. */
export function scopedTextFiles(files: ReadonlyMap<string, string>, paths: readonly string[], dir: string): Map<string, string> {
  const scoped = new Map(files);
  const prefix = dir === '' ? '' : `${dir}/`;
  for (const path of paths) {
    if (dir !== '' && !path.startsWith(prefix)) continue;
    const text = files.get(path);
    if (text === undefined) continue;
    const inside = dir === '' ? path : path.slice(prefix.length);
    if (inside !== '') scoped.set(inside, text);
    scoped.set(baseOf(inside), text);
  }
  return scoped;
}
