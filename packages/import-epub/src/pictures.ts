/**
 * The EPUB pictures (#296): a page's picture target resolved to bytes — a `data:` URI decodes through the shared
 * `dataUriBytes` helper (which the AO3 reader also uses), a relative path reads from the zip beside the page, and a
 * remote target is listed, never fetched. Kept apart from the reader so both the reader and the AO3 adapter share it.
 */

import type { ImportArchive } from '@caotang/import-read/zip';

import { dirOf, resolveHref } from './opf.js';

/** The bytes of a `data:` URI's base64 payload, or null when it is not one or is not valid base64. */
export function dataUriBytes(target: string): Uint8Array | null {
  const match = /^data:[^;,]*;base64,(.*)$/i.exec(target);
  if (match === null) return null;
  try {
    const binary = atob(match[1] ?? '');
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** A picture's bytes: a `data:` URI decodes, a relative path reads from the zip beside the page. */
export async function resolvePicture(archive: ImportArchive, pagePath: string, target: string): Promise<{ name: string; bytes: Uint8Array } | null> {
  if (/^data:/i.test(target)) {
    const bytes = dataUriBytes(target);
    return bytes === null ? null : { name: 'picture', bytes };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) return null; // remote: listed, never fetched
  const resolved = resolveHref(dirOf(pagePath), target);
  const read = await archive.read(resolved);
  if (!read.ok) return null;
  return { name: resolved.split('/').pop() ?? resolved, bytes: read.value };
}
