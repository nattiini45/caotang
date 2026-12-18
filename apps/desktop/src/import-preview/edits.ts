/** The writer's corrections to a preview tree, how the tree reads after them, and the virtualised text pane's arithmetic (import-preview.md §3). Pure. */

import type { PreviewBlock, PreviewNode, PreviewOverrides } from './model.js';

// ---------------------------------------------------------------------------------------------------------------------------
// The writer's edits
// ---------------------------------------------------------------------------------------------------------------------------

export interface PreviewEdits {
  readonly overrides: PreviewOverrides;
  /** New titles, by node id. */
  readonly titles: Readonly<Record<string, string>>;
  /** Left out of the import, by node id (and everything under it). */
  readonly excluded: readonly string[];
  /** A sibling order the writer chose, by parent id (`''` for the top level). */
  readonly order: Readonly<Record<string, readonly string[]>>;
}

export const NO_OVERRIDES: PreviewOverrides = { noSplit: [], sceneAt: [], chapterAt: [] };
export const NO_EDITS: PreviewEdits = { overrides: NO_OVERRIDES, titles: {}, excluded: [], order: {} };

/** How many manual edits the writer made: what a rule change asks before it drops. */
export function editCount(edits: PreviewEdits): number {
  const { noSplit, sceneAt, chapterAt } = edits.overrides;
  return noSplit.length + sceneAt.length + chapterAt.length + Object.keys(edits.titles).length + edits.excluded.length + Object.keys(edits.order).length;
}

function without(list: readonly number[], value: number): number[] {
  return list.filter((item) => item !== value);
}

/** `×` on a ✂ marker: the split at this block goes (a manual split is taken back; a rule's split is overridden). */
export function removeSplit(edits: PreviewEdits, blockIndex: number): PreviewEdits {
  const o = edits.overrides;
  if (o.sceneAt.includes(blockIndex) || o.chapterAt.includes(blockIndex)) {
    return { ...edits, overrides: { ...o, sceneAt: without(o.sceneAt, blockIndex), chapterAt: without(o.chapterAt, blockIndex) } };
  }
  return { ...edits, overrides: { ...o, noSplit: [...without(o.noSplit, blockIndex), blockIndex].sort((a, b) => a - b) } };
}

/** "+ split here" (a scene) or "+ chapter here", before this block. */
export function addSplit(edits: PreviewEdits, blockIndex: number, kind: 'scene' | 'chapter'): PreviewEdits {
  const o = edits.overrides;
  const noSplit = without(o.noSplit, blockIndex);
  const sceneAt = without(o.sceneAt, blockIndex);
  const chapterAt = without(o.chapterAt, blockIndex);
  if (kind === 'scene') sceneAt.push(blockIndex);
  else chapterAt.push(blockIndex);
  return { ...edits, overrides: { noSplit, sceneAt: sceneAt.sort((a, b) => a - b), chapterAt: chapterAt.sort((a, b) => a - b) } };
}

/** Merge a chapter (or part) with the next one: the next one's split goes. */
export function mergeWithNext(edits: PreviewEdits, tree: readonly PreviewNode[], nodeId: string): PreviewEdits {
  const siblings = siblingsOf(tree, nodeId);
  if (siblings === undefined) return edits;
  const at = siblings.findIndex((node) => node.id === nodeId);
  const next = siblings[at + 1];
  if (next === undefined) return edits;
  return removeSplit(edits, next.startBlock);
}

/** A sanity flag's one-click fix: its manual splits added to the writer's. */
export function withFix(edits: PreviewEdits, fix: Partial<PreviewOverrides>): PreviewEdits {
  const o = edits.overrides;
  return { ...edits, overrides: { noSplit: [...o.noSplit, ...(fix.noSplit ?? [])], sceneAt: [...o.sceneAt, ...(fix.sceneAt ?? [])], chapterAt: [...o.chapterAt, ...(fix.chapterAt ?? [])] } };
}

export function rename(edits: PreviewEdits, nodeId: string, title: string): PreviewEdits {
  const trimmed = title.trim();
  if (trimmed === '') return edits;
  return { ...edits, titles: { ...edits.titles, [nodeId]: trimmed } };
}

export function toggleExcluded(edits: PreviewEdits, nodeId: string): PreviewEdits {
  const excluded = edits.excluded.includes(nodeId) ? edits.excluded.filter((id) => id !== nodeId) : [...edits.excluded, nodeId];
  return { ...edits, excluded };
}

/** Move a node one place up or down among its siblings. */
export function move(edits: PreviewEdits, tree: readonly PreviewNode[], nodeId: string, by: -1 | 1): PreviewEdits {
  const shown = applyEdits(tree, edits);
  const parentId = parentOf(shown, nodeId) ?? '';
  const siblings = (parentId === '' ? shown : findNode(shown, parentId)?.children ?? []).map((node) => node.id);
  const at = siblings.indexOf(nodeId);
  const to = at + by;
  if (at < 0 || to < 0 || to >= siblings.length) return edits;
  const next = [...siblings];
  next.splice(at, 1);
  next.splice(to, 0, nodeId);
  return { ...edits, order: { ...edits.order, [parentId]: next } };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Reading the tree
// ---------------------------------------------------------------------------------------------------------------------------

export function findNode(tree: readonly PreviewNode[], id: string): PreviewNode | undefined {
  for (const node of tree) {
    if (node.id === id) return node;
    const found = findNode(node.children ?? [], id);
    if (found !== undefined) return found;
  }
  return undefined;
}

function siblingsOf(tree: readonly PreviewNode[], id: string): readonly PreviewNode[] | undefined {
  if (tree.some((node) => node.id === id)) return tree;
  for (const node of tree) {
    const found = siblingsOf(node.children ?? [], id);
    if (found !== undefined) return found;
  }
  return undefined;
}

function parentOf(tree: readonly PreviewNode[], id: string, parent: string | null = null): string | null | undefined {
  for (const node of tree) {
    if (node.id === id) return parent;
    const found = parentOf(node.children ?? [], id, node.id);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The tree as the writer sees it: the renames applied and the chosen order kept. Excluded nodes stay (shown unticked). */
export function applyEdits(tree: readonly PreviewNode[], edits: PreviewEdits, parentId = ''): PreviewNode[] {
  const order = edits.order[parentId];
  const nodes = tree.map((node) => {
    const title = edits.titles[node.id] ?? node.title;
    const children = node.children === undefined ? undefined : applyEdits(node.children, edits, node.id);
    return { ...node, title, ...(children === undefined ? {} : { children }) };
  });
  if (order === undefined) return nodes;
  const rank = new Map(order.map((id, index) => [id, index] as const));
  return [...nodes].sort((a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER));
}

export function isExcluded(edits: PreviewEdits, tree: readonly PreviewNode[], nodeId: string): boolean {
  let at: string | null | undefined = nodeId;
  while (at !== null && at !== undefined) {
    if (edits.excluded.includes(at)) return true;
    at = parentOf(tree, at);
  }
  return false;
}

/** One visible row of the binder pane, with what the tree role needs (`aria-level`, `aria-setsize`, `aria-posinset`). */
export interface TreeRow {
  readonly node: PreviewNode;
  readonly level: number;
  readonly setSize: number;
  readonly position: number;
  readonly hasChildren: boolean;
}

export function visibleRows(tree: readonly PreviewNode[], collapsed: ReadonlySet<string>, level = 1): TreeRow[] {
  const rows: TreeRow[] = [];
  tree.forEach((node, index) => {
    const children = node.children ?? [];
    rows.push({ node, level, setSize: tree.length, position: index + 1, hasChildren: children.length > 0 });
    if (children.length > 0 && !collapsed.has(node.id)) rows.push(...visibleRows(children, collapsed, level + 1));
  });
  return rows;
}

/** The deepest node that holds a block: the row the binder selects when the writer clicks in the text. */
export function nodeAtBlock(tree: readonly PreviewNode[], blockIndex: number): PreviewNode | undefined {
  for (const node of tree) {
    if (blockIndex < node.startBlock || blockIndex > node.endBlock) continue;
    return nodeAtBlock(node.children ?? [], blockIndex) ?? node;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------------------
// The virtualised text pane
// ---------------------------------------------------------------------------------------------------------------------------

/** A block's estimated height before it is measured: a line per 90 characters, at the pane's line height, plus its margin. */
export function estimateHeight(block: PreviewBlock, lineHeight = 22, charsPerLine = 90): number {
  const lines = Math.max(1, Math.ceil(block.text.length / charsPerLine));
  return lines * lineHeight + (block.kind === 'heading' ? 16 : 10);
}

/** Prefix sums of the heights: `offsets[i]` is the top of block i, `offsets[n]` the whole height. */
export function offsetsOf(heights: readonly number[]): Float64Array {
  const offsets = new Float64Array(heights.length + 1);
  for (let i = 0; i < heights.length; i += 1) offsets[i + 1] = (offsets[i] as number) + (heights[i] as number);
  return offsets;
}

/** The blocks to render for a scroll position: the ones in view and `overscan` blocks either side. Binary search, so 200k words stay cheap. */
export function visibleRange(offsets: Float64Array, scrollTop: number, viewport: number, overscan = 8): { start: number; end: number } {
  const count = offsets.length - 1;
  if (count <= 0) return { start: 0, end: 0 };
  const find = (y: number): number => {
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((offsets[mid] as number) <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const first = find(Math.max(0, scrollTop));
  const last = find(scrollTop + Math.max(viewport, 1));
  return { start: Math.max(0, first - overscan), end: Math.min(count, last + overscan + 1) };
}
