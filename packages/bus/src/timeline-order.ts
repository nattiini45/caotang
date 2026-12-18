/**
 * The timeline batch's sibling order — the canonical gap-encoding (project-format §2), shared with the store.
 *
 * **The store's `siblingOrderAt` delegates to `siblingOrderInTree`, so a projected move and a real `binder.move` cannot
 * disagree.** The harness's `projectedSnapshot` changes a parent without establishing a sibling order; a move's index, its
 * clamping, the exclusion of the moving node and the renormalisation of a crowded sibling set live here, once. Re-exported
 * from `timeline.ts` beside the rest of the timeline batch.
 */

/* ------------------------------------------------------------------ *
 * Sibling order — the canonical gap-encoding (project-format §2)
 * ------------------------------------------------------------------ */

/** project-format §2: renormalize a sibling set only when one of its orders exceeds this. */
export const RENORMALIZE_THRESHOLD = 1_000_000;

/** What the sibling-order algorithm reads and writes of a node. The store's `TreeNode` and the projection's copy both satisfy it. */
export interface OrderedTreeNode {
  readonly id: string;
  parentId: string | null;
  order: number;
}

/** Compacts a sibling set to 10, 20, 30 … in its current order. Ties keep their order in `tree`, which is what the sort's stability gives. */
export function renormalizeTreeSiblings(tree: readonly OrderedTreeNode[], parentId: string | null): void {
  const siblings = tree.filter((node) => node.parentId === parentId).sort((a, b) => a.order - b.order);
  siblings.forEach((node, position) => {
    node.order = (position + 1) * 10;
  });
}

/**
 * The `order` that puts a node at `index` among `parentId`'s children, with all three clauses of project-format §2: an empty set is 10, the end is
 * `max + 10` (renormalizing first when a sibling has passed {@link RENORMALIZE_THRESHOLD}), and between two nodes is the midpoint of the gap,
 * renormalizing the set first when the gap holds no integer. `movingId` is left out of the set it is moving into.
 *
 * A renormalisation **rewrites the orders of `tree`'s nodes in place**, the moving node's included when it is already a child of `parentId`, and the
 * caller sets the moving node's order from the return value afterwards. The projection and the store's apply therefore leave the same orders.
 */
export function siblingOrderInTree(tree: readonly OrderedTreeNode[], parentId: string, index: number, movingId?: string): number {
  const ordered = (): OrderedTreeNode[] =>
    tree.filter((node) => node.parentId === parentId && node.id !== movingId).sort((a, b) => a.order - b.order);

  let siblings = ordered();
  if (siblings.length === 0) return 10;

  if (index >= siblings.length) {
    const last = siblings[siblings.length - 1]!;
    if (last.order < RENORMALIZE_THRESHOLD) return last.order + 10;
    renormalizeTreeSiblings(tree, parentId);
    siblings = ordered();
    return siblings[siblings.length - 1]!.order + 10;
  }

  const gap = (list: OrderedTreeNode[]): { low: number; high: number } => ({
    low: index === 0 ? 0 : list[index - 1]!.order,
    high: list[index]!.order,
  });

  const first = gap(siblings);
  if (first.high - first.low >= 2) return first.low + Math.floor((first.high - first.low) / 2);
  renormalizeTreeSiblings(tree, parentId);
  siblings = ordered();
  const compacted = gap(siblings);
  return compacted.low + Math.floor((compacted.high - compacted.low) / 2);
}

