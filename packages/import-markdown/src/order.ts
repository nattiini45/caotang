/**
 * The Markdown reader's file order and image targets (#280): numeric-prefix natural sort, the archive's Markdown
 * paths in order, the archive members left outside the import, a title from a file name, and which image targets
 * are internet addresses. Used by index.ts and images.ts.
 */

import { baseOf } from '@caotang/import-core';
import { isArchiveResidue, type ImportArchive } from '@caotang/import-read/zip';

const MD_EXT = /\.(md|markdown|mdown|mkd)$/i;
const PICTURE_EXT = /\.(png|jpe?g|webp|gif|bmp|tiff?|svg|avif)$/i;

/** Numeric-prefix natural sort: `2.md` before `10.md`, case-insensitive. */
export function naturalCompare(a: string, b: string): number {
  const ax = a.toLowerCase();
  const bx = b.toLowerCase();
  const re = /(\d+)|(\D+)/g;
  const ap = ax.match(re) ?? [];
  const bp = bx.match(re) ?? [];
  for (let i = 0; i < Math.max(ap.length, bp.length); i += 1) {
    const as = ap[i];
    const bs = bp[i];
    if (as === undefined) return -1;
    if (bs === undefined) return 1;
    const an = /^\d/.test(as) ? Number(as) : NaN;
    const bn = /^\d/.test(bs) ? Number(bs) : NaN;
    if (!Number.isNaN(an) && !Number.isNaN(bn)) {
      if (an !== bn) return an - bn;
    } else if (as !== bs) {
      return as < bs ? -1 : 1;
    }
  }
  return 0;
}

export const titleFromName = (name: string): string => {
  const base = baseOf(name);
  return base.replace(MD_EXT, '').replace(/^\d+[ \t._-]+/, '').trim() || base;
};

export const isInternetImage = (target: string): boolean => /^https?:\/\//i.test(target) || target.startsWith('//');

/** Every http(s) image target in the map, once each, in first-seen order. */
export function internetImages(imageTargets: ReadonlyMap<string, string>): readonly string[] {
  return [...new Set([...imageTargets.values()].filter(isInternetImage))];
}

/** The refs in the map whose target is an internet image address. */
export function internetRefs(imageTargets: ReadonlyMap<string, string>): ReadonlySet<string> {
  return new Set([...imageTargets.entries()].filter(([, target]) => isInternetImage(target)).map(([ref]) => ref));
}

/** The Markdown files of an archive, in natural order, residue and non-Markdown left out. */
export function markdownPaths(archive: ImportArchive): string[] {
  return archive.entries
    .map((e) => e.path)
    .filter((p) => MD_EXT.test(p) && !isArchiveResidue(p))
    .sort(naturalCompare);
}

/** Archive members outside the import: neither a Markdown document nor a picture a relative reference may resolve to. */
export function leftOutPaths(archive: ImportArchive): readonly string[] {
  return archive.entries
    .map((entry) => entry.path)
    .filter((path) => !isArchiveResidue(path) && !MD_EXT.test(path) && !PICTURE_EXT.test(path))
    .sort(naturalCompare);
}
