/**
 * The binder tree's order, for every package that walks the manifest's flat tree: each parent's children sorted by
 * `order` with a tie broken by id, and the depth-first walk that is the binder's reading order.
 */

import type { TreeNode } from '@caotang/store';
import { compareText } from './text.js';

type Ordered = Pick<TreeNode, 'id' | 'parentId' | 'order'>;

/** The children of every parent, in binder order. A tie on `order` is broken by id. */
export function childrenOf<T extends Ordered>(tree: readonly T[]): Map<string | null, T[]> {
  const children = new Map<string | null, T[]>();
  for (const node of tree) {
    const siblings = children.get(node.parentId) ?? [];
    siblings.push(node);
    children.set(node.parentId, siblings);
  }
  for (const siblings of children.values()) siblings.sort((a, b) => a.order - b.order || compareText(a.id, b.id));
  return children;
}

/** Every node reachable from the top of the tree, in binder order: depth-first, each node once, so a cycle cannot loop. */
export function binderOrder<T extends Ordered>(tree: readonly T[]): T[] {
  const children = childrenOf(tree);
  const result: T[] = [];
  const seen = new Set<string>();
  const stack = [...(children.get(null) ?? [])].reverse();
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    result.push(node);
    stack.push(...[...(children.get(node.id) ?? [])].reverse());
  }
  return result;
}
