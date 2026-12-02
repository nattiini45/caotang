import type { Direction } from './geometry.js';
import type { Layout, NodeId } from './model.js';
import { reduceLayout, type DesktopEnv } from './reducer.js';

/**
 * Where a dragged tab lands in a strip (window-manager.md §3.3 rule 1a): the number of tabs whose middle lies before the pointer in
 * reading order. `middles` are the physical x of each tab's centre, in strip order, without the dragged tab itself; on a right-to-left
 * desktop the strip runs from the right, so "before" is to the right of the pointer.
 */
export function tabDropIndex(middles: readonly number[], x: number, dir: Direction): number {
  return middles.filter((middle) => (dir === 'rtl' ? middle > x : middle < x)).length;
}

/**
 * Opens a binder node as a tab (rule 1, `openDocument`), then drops `placeholder` from the window that now holds the node: a placeholder tab
 * (the first arrangement's empty page) gives way to the first real document opened into its window. Returns the identical layout when
 * nothing changed.
 */
export function openInto(layout: Layout, node: NodeId, options: { newWindow?: boolean; placeholder?: NodeId }, env: DesktopEnv): Layout {
  const opened = reduceLayout(layout, { type: 'openDocument', node, ...(options.newWindow === true ? { newWindow: true } : {}) }, env);
  const { placeholder } = options;
  if (placeholder === undefined || placeholder === node) return opened;
  const holder = opened.windows.find((w) => w.doc?.tabs.includes(node));
  if (holder?.doc?.tabs.includes(placeholder) !== true) return opened;
  return reduceLayout(opened, { type: 'closeTab', node: placeholder }, env);
}
