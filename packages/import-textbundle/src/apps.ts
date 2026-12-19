/**
 * The TextBundle app mappings (#282): names the writing app from `info.json`, turns Ulysses comments into notes,
 * collects Bear tags (stripping a leading H1 equal to the title), and reads Bear's or TextBundle's dates. Used by
 * bundles.ts and re-exported by index.ts.
 */

import type { TextBundleApp } from './types.js';

/** Name the app from info.json's creatorIdentifier, falling back to the bundle's shape. */
export function appOf(info: Record<string, unknown>): TextBundleApp {
  const creator = typeof info['creatorIdentifier'] === 'string' ? (info['creatorIdentifier'] as string).toLowerCase() : '';
  if (creator.includes('ulysses')) return 'ulysses';
  if (creator.includes('bear')) return 'bear';
  if (creator.includes('iawriter') || creator.includes('ia-writer') || creator.includes('pro.writer')) return 'ia-writer';
  return 'generic';
}

/** Ulysses: `%%` comments (a whole line or inline, to the line's end) and `++inline++` comments become notes, never dropped. */
export function ulyssesComments(text: string): { body: string; notes: string[] } {
  const notes: string[] = [];
  let body = text.replace(/%%([^\n]*)/g, (_whole, inner: string) => {
    const clean = inner.trim();
    if (clean !== '') notes.push(clean);
    return '';
  });
  body = body.replace(/\+\+([^+\n]+)\+\+/g, (_whole, inner: string) => {
    const clean = inner.trim();
    if (clean !== '') notes.push(clean);
    return '';
  });
  return { body, notes };
}

/** Bear: `#tag`, `#nested/tag`, closed `#multi word tag#` collected as keywords in the order written; a leading H1 equal to the title is stripped. */
export function bearTags(text: string, title: string): { body: string; keywords: string[] } {
  const keywords: string[] = [];
  const seen = new Set<string>();
  const add = (tag: string): void => {
    const clean = tag.trim();
    if (clean !== '' && !seen.has(clean)) {
      seen.add(clean);
      keywords.push(clean);
    }
  };
  // Scan once, so a closed multi-word tag and an open tag keep the order the note wrote them in, with no backtracking over untrusted text.
  let body = '';
  let at = 0;
  while (at < text.length) {
    const hash = text.indexOf('#', at);
    if (hash < 0) {
      body += text.slice(at);
      break;
    }
    body += text.slice(at, hash);
    if ((hash !== 0 && !/\s/.test(text[hash - 1] as string)) || hash + 1 >= text.length) {
      body += '#';
      at = hash + 1;
      continue;
    }
    const close = text.slice(hash + 1).search(/[#\n]/);
    const closedEnd = close < 0 ? -1 : hash + 1 + close;
    if (closedEnd > hash + 1 && text[closedEnd] === '#') {
      const closed = text.slice(hash + 1, closedEnd);
      if (/\s/.test(closed) && closed.trim() !== '' && !/^\s|\s$/.test(closed)) {
        add(closed);
        at = closedEnd + 1;
        continue;
      }
    }
    const first = text[hash + 1] as string;
    if (!/[\p{L}\p{N}\p{M}_]/u.test(first)) {
      body += '#';
      at = hash + 1;
      continue;
    }
    let end = hash + 1;
    while (end < text.length && /[\p{L}\p{N}\p{M}_/-]/u.test(text[end] as string)) end += 1;
    add(text.slice(hash + 1, end));
    at = end;
  }
  if (title !== '') {
    body = body.replace(new RegExp(`^\\s*#\\s+${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\n`), '');
  }
  return { body, keywords };
}

export const stringOf = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

/** The dates `info.json` carries: the TextBundle fields, or Bear's own dictionary in a `.bear2bk`. */
export function bundleDates(info: Record<string, unknown>): { created?: string; modified?: string } {
  const bear = info['net.shinyfrog.bear'];
  const own = typeof bear === 'object' && bear !== null ? (bear as Record<string, unknown>) : {};
  const created = stringOf(info['creationDate']) ?? stringOf(own['creationDate']);
  const modified = stringOf(info['modificationDate']) ?? stringOf(own['modificationDate']);
  return { ...(created === undefined ? {} : { created }), ...(modified === undefined ? {} : { modified }) };
}
