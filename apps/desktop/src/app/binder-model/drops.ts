/**
 * The pre-dispatch drop check and the index a drop lands at (ui-modules §2.3): a subset of `binder.move`'s own validation,
 * never a second copy of it; the zone a pointer position resolves to; and the keyboard moves planned with the same index
 * convention and refusals (ui-modules §2.5). Part of the binder model (binder-model.ts); the row readers live in rows.ts.
 */
import type { ProjectState, TreeNode } from '@caotang/store';
import { childrenOf, isContainer, isMovable, nodeById, subtreeIds } from './rows.js';

/* ------------------------------------------------------------------ *
 * Drops (ui-modules §2.3)
 * ------------------------------------------------------------------ */

/**
 * Where a drag is hovering, relative to a row. `before` and `after` place the dragged
 * node as a sibling of the target; `into` places it at the end of a container target.
 * Dropping onto a document row is always `after` (§2.3: "document nodes cannot become
 * parents"), which is why `resolveZone` never returns `into` for a document.
 */
export type DropZone = 'before' | 'after' | 'into';

export type DropPlan =
  | { readonly ok: true; readonly newParentId: string; readonly index: number }
  | { readonly ok: false; readonly reason: DropRefusal };

/** Why a drop is not allowed. `same-place` is not an error: the node is already there. */
export type DropRefusal =
  | 'fixed-root'
  | 'no-target'
  | 'not-a-container'
  | 'section-edge'
  | 'cycle'
  | 'same-place'
  | 'chapterless';

/**
 * Turn a pointer position into a zone. The top and bottom quarters of a row are
 * `before`/`after`; the middle half is `into` for a container and `after` otherwise.
 * A section header accepts only `into`: a sibling of a section would sit directly
 * under the project root, which the binder never shows.
 */
export function resolveZone(node: TreeNode, fraction: number): DropZone {
  if (!isMovable(node)) return 'into';
  if (fraction < 0.25) return 'before';
  if (fraction > 0.75) return 'after';
  return isContainer(node) ? 'into' : 'after';
}

/**
 * The tree's shape rules for a move (ui-modules §2.4, project-format §2): a manuscript child is a chapter or a part, so a document
 * never lands directly under the manuscript. A folder may go into a folder, which makes that folder a part (Part → Chapter →
 * Scene), at any depth. Research takes its documents directly, as its board does. The drop and keyboard checks run this after
 * their cycle checks; the bus keeps the storyboard rule (a storyboard holds shots only) for itself.
 */
function shapeRefusal(moving: TreeNode, parent: TreeNode): DropRefusal | undefined {
  // The two sections are stored as folders, so a section is told apart by its id, and a chapter is a folder that is not one.
  return parent.id === 'manuscript' && moving.type === 'document' ? 'chapterless' : undefined;
}

const refused = (reason: DropRefusal): DropPlan => ({ ok: false, reason });

/** A move to the end of `container`, after the same cycle and shape checks a drop into it gets. */
function planInto(state: ProjectState, moving: TreeNode, container: TreeNode): DropPlan {
  if (!isContainer(container)) return refused('not-a-container');
  if (subtreeIds(state, moving.id).has(container.id)) return refused('cycle');
  const shape = shapeRefusal(moving, container);
  if (shape !== undefined) return refused(shape);
  const inside = childrenOf(state, container.id).filter((child) => child.id !== moving.id);
  return placeAt(state, moving, container.id, inside.length);
}

/**
 * The pre-dispatch check, and the index a drop lands at.
 *
 * `index` counts siblings **excluding the moving node**, because `binder.move` (and
 * `siblingOrderAt`) place a node among the others. So dropping `after` the third of
 * [A, B, C] while moving A lands at index 2, and the resulting order is B, C, A.
 */
export function planDrop(
  state: ProjectState,
  movingId: string,
  target: { readonly nodeId: string; readonly zone: DropZone } | null,
): DropPlan {
  const moving = nodeById(state, movingId);
  if (!moving || !isMovable(moving)) return refused('fixed-root');
  if (target === null) return refused('no-target');
  const targetNode = nodeById(state, target.nodeId);
  if (!targetNode) return refused('no-target');
  if (target.zone === 'into') return planInto(state, moving, targetNode);

  // A section is a fixed root: nothing is ever placed beside one (see `resolveZone`).
  if (!isMovable(targetNode)) return refused('section-edge');

  // `before` and `after` are siblings of the target, so the parent is the target's.
  const parentId = targetNode.parentId;
  if (parentId === null) return refused('no-target');
  const parent = nodeById(state, parentId);
  if (!parent || !isContainer(parent)) return refused('not-a-container');
  if (subtreeIds(state, movingId).has(parentId)) return refused('cycle');
  if (targetNode.id === movingId) return refused('same-place');
  const shape = shapeRefusal(moving, parent);
  if (shape !== undefined) return refused(shape);

  const siblings = childrenOf(state, parentId).filter((node) => node.id !== movingId);
  const position = siblings.findIndex((node) => node.id === targetNode.id);
  if (position === -1) return refused('no-target');
  return placeAt(state, moving, parentId, target.zone === 'before' ? position : position + 1);
}

/**
 * Refuses a drop that would leave the node exactly where it already is.
 *
 * The node's current position is its index in the full sibling list, which is also
 * the number of siblings before it — the same count `index` uses, since the node
 * itself is never one of the siblings `index` is taken against.
 */
function placeAt(state: ProjectState, moving: TreeNode, parentId: string, index: number): DropPlan {
  const currentIndex = childrenOf(state, moving.parentId).findIndex((node) => node.id === moving.id);
  if (moving.parentId === parentId && currentIndex === index) return refused('same-place');
  return { ok: true, newParentId: parentId, index };
}

/** One keyboard move (ui-modules §2.5, §3.2): a place up or down among the siblings, out of the folder, or into the folder before. */
export type KeyboardStep = 'up' | 'down' | 'out' | 'in';

/**
 * The keyboard's move, planned the way a drop is: the same index convention as `planDrop` (an index counts the siblings that
 * are not moving), and the same refusals. `up` and `down` swap a node with its neighbour; `out` puts it after its folder, and
 * `in` puts it at the end of the folder before it. A node that is already at the edge it would move past is `same-place`.
 * The shape rules of `shapeRefusal` apply: a scene never lands directly under the manuscript, so `out` of a chapter that sits in
 * the manuscript is refused for a scene, while `out` of a chapter inside a part puts the scene in the part. A folder may go `in`
 * to the folder above, which makes that folder a part, and `out` of a part, which makes it a chapter of the level above.
 */
export function planKeyboardMove(state: ProjectState, nodeId: string, step: KeyboardStep): DropPlan {
  const node = nodeById(state, nodeId);
  if (!node || !isMovable(node) || node.parentId === null) return refused('fixed-root');
  const parentId = node.parentId;

  if (step !== 'out') {
    const siblings = childrenOf(state, parentId);
    const position = siblings.findIndex((sibling) => sibling.id === node.id);
    if (step === 'in') {
      const previous = position > 0 ? siblings[position - 1] : undefined;
      return previous === undefined ? refused('no-target') : planInto(state, node, previous);
    }
    // Past the neighbour: up lands before it, at its index; down lands after it, one further on.
    const next = step === 'up' ? position - 1 : position + 1;
    if (next < 0 || next >= siblings.length) return refused('same-place');
    return placeAt(state, node, parentId, next);
  }

  // `out`: the folder the node is in must be a movable container, or the node would land directly under a section or the project.
  const parent = nodeById(state, parentId);
  if (!parent || !isMovable(parent) || parent.parentId === null) return refused('section-edge');
  const grandparentId = parent.parentId;
  const grandparent = nodeById(state, grandparentId);
  if (grandparent === undefined) return refused('no-target');
  const shape = shapeRefusal(node, grandparent);
  if (shape !== undefined) return refused(shape);
  const uncles = childrenOf(state, grandparentId);
  const parentPosition = uncles.findIndex((uncle) => uncle.id === parent.id);
  if (parentPosition === -1) return refused('no-target');
  return placeAt(state, node, grandparentId, parentPosition + 1);
}
