/** Body checks and picture-reference rewrites shared by the import preview and the lazy import commit. */

import { parseDocumentFile, serializeDocumentFile } from './document-file.js';

/** The colour a term the import adds starts with: a neutral grey the writer recolours in the vocabulary editor. */
export const IMPORTED_TERM_COLOR = '#8a8f98';

/** The id the round-trip check gives a body's front matter. Never written. */
const CHECK_ID = 'n_0000000000';

/** Whether the project file keeps a body exactly: the store's own save and parse, as `doc.import` checks it. */
export function keepsImportedBody(body: string, title = 'Imported'): boolean {
  try {
    const file = serializeDocumentFile({ id: CHECK_ID, title, status: null, label: null, keywords: [], synopsis: '' }, body);
    return parseDocumentFile(file).body === body;
  } catch {
    return false;
  }
}

/** A body's `import:` image targets replaced by stored paths, and a map from an old offset to the new one. */
export function rewritePictureRefs(body: string, paths: ReadonlyMap<string, string>): { body: string; map: (offset: number) => number } {
  if (paths.size === 0 || !body.includes('](import:')) return { body, map: (offset) => offset };
  const shifts: { at: number; delta: number }[] = [];
  let out = '';
  let last = 0;
  // A Markdown image or link target: `](ref)` or `](ref "title")`. Refs are tokens (`import:` + safe characters), so the match is exact.
  const pattern = /\]\((import:[A-Za-z0-9._/-]{1,120})(?=[)\s])/g;
  for (let match = pattern.exec(body); match !== null; match = pattern.exec(body)) {
    const ref = match[1] as string;
    const path = paths.get(ref);
    if (path === undefined) continue;
    const start = match.index + 2;
    out += body.slice(last, start) + path;
    last = start + ref.length;
    shifts.push({ at: last, delta: path.length - ref.length });
  }
  out += body.slice(last);
  return {
    body: out,
    map: (offset) => {
      let moved = offset;
      for (const shift of shifts) if (shift.at <= offset) moved += shift.delta;
      return moved;
    },
  };
}
