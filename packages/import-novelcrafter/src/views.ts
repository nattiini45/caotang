/**
 * The archive views the NovelCrafter reader hands the Markdown reader (#292, epic #263): one drops the codex folders
 * so only the manuscript remains, and one puts the writer's picked manuscript in place of the export's Markdown
 * while its pictures stay readable. Both are read-only views over the opened archive.
 */

import { ImportArchiveError, type ImportArchive } from '@caotang/import-read/zip';

import { MARKDOWN_EXT } from './files.js';
import type { NovelCrafterManuscript } from './types.js';


/** A view of the archive with the codex folders removed, so the Markdown reader sees only the manuscript. */
export function withoutCodex(archive: ImportArchive, codexDirs: ReadonlySet<string>): ImportArchive {
  const underCodex = (path: string): boolean => {
    for (const dir of codexDirs) {
      if (dir === '') return true;
      if (path === dir || path.startsWith(`${dir}/`)) return true;
    }
    return false;
  };
  const entries = archive.entries.filter((entry) => !underCodex(entry.path));
  return {
    kind: archive.kind,
    entries,
    ignored: archive.ignored,
    entry: (path) => (underCodex(path) ? undefined : archive.entry(path)),
    read: async (path) => (underCodex(path) ? { ok: false, error: new ImportArchiveError('not-found', `${path} is a codex entry`, path) } : archive.read(path)),
    readMany: async (paths) => archive.readMany(paths.filter((path) => !underCodex(path))),
  };
}

/**
 * The same view with the writer's picked manuscript as its only Markdown: the export's other Markdown is hidden (and named in
 * `leftOut`), while its pictures stay readable so a manuscript that references them still resolves. The picked file's bytes
 * come from the pick, not the archive, and its size is the Markdown reader's own cap to judge.
 */
export function withPickedManuscript(archive: ImportArchive, file: NovelCrafterManuscript): ImportArchive {
  const entry = { path: file.path, size: file.bytes.length, compressedSize: file.bytes.length };
  const hidden = (path: string): boolean => path !== file.path && MARKDOWN_EXT.test(path);
  const entries = [...archive.entries.filter((held) => !hidden(held.path) && held.path !== file.path), entry];
  const notFound = (path: string): { ok: false; error: ImportArchiveError } => ({
    ok: false,
    error: new ImportArchiveError('not-found', `${path} was left out for the picked manuscript`, path),
  });
  return {
    kind: archive.kind,
    entries,
    ignored: archive.ignored,
    entry: (path) => (path === file.path ? entry : hidden(path) ? undefined : archive.entry(path)),
    read: async (path) => (path === file.path ? { ok: true, value: file.bytes } : hidden(path) ? notFound(path) : archive.read(path)),
    readMany: async (paths) => {
      const own = paths.filter((path) => path === file.path);
      const rest = paths.filter((path) => path !== file.path);
      if (rest.some(hidden)) return notFound(rest.find(hidden) ?? file.path);
      const read = rest.length === 0 ? { ok: true as const, value: new Map<string, Uint8Array>() } : await archive.readMany(rest);
      if (!read.ok) return read;
      const merged = new Map(read.value);
      if (own.length > 0) merged.set(file.path, file.bytes);
      return { ok: true as const, value: merged };
    },
  };
}
