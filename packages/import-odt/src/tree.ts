/**
 * The OpenDocument reader's local tree helpers (#298): the ODT-specific descendant searches. The shared XML reader's
 * childElements and firstChild cover direct children; these keep the traversal order a document walk has always used,
 * which style and changed-region precedence depend on. Used by styles.ts, inline.ts, body.ts and reader.ts.
 */

import type { XmlElement } from '@caotang/import-read/xml';

/** Every descendant with a local name, in document order. */
export function descendants(element: XmlElement, local: string): XmlElement[] {
  const found: XmlElement[] = [];
  const stack: XmlElement[] = [element];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    for (const child of current.children) {
      if (child.type !== 'element') continue;
      if (child.local === local) found.push(child);
      stack.push(child);
    }
  }
  return found;
}

/** The first descendant with a local name, searched breadth-first so the nearest wins. */
export function firstDescendant(element: XmlElement, local: string): XmlElement | undefined {
  const queue: XmlElement[] = [element];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    for (const child of current.children) {
      if (child.type !== 'element') continue;
      if (child.local === local) return child;
      queue.push(child);
    }
  }
  return undefined;
}
