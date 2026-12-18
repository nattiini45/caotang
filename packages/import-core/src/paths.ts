/**
 * Small rules every project reader shares: the result shape a reader returns, the link targets a book may carry, and the folder
 * and file name of a member path inside an archive or folder.
 */

/** What a reader returns: the value, or the reason it refused the input. */
export type ReadResult<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

/**
 * A link target a book may carry: `http`, `https` or `mailto`, or a reference with no scheme. The rule is the editor's paste rule
 * (`isSafeLinkTarget` in packages/editor/src/tiptap/paste.ts); import-rtf repeats it because it may not value-import this package.
 */
export function isSafeLinkTarget(href: string): boolean {
  const target = href.replace(/[\t\n\r]/g, '').trim();
  if (/^(https?:|mailto:)/i.test(target)) return true;
  return !/^[a-z][a-z0-9+.-]*:/i.test(target);
}

/** The folder a `/`-separated member path sits in, `''` at the root. */
export function dirOf(path: string): string {
  const cut = path.lastIndexOf('/');
  return cut < 0 ? '' : path.slice(0, cut);
}

/** The last segment of a `/`-separated member path. */
export function baseOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}
