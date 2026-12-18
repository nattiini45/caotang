/**
 * What a narrative gesture on the timeline means (timeline.md §4.2): the scene a chip drop lands beside and the side, and the
 * binder place the drop or keyboard nudge asks for, planned against the tree the rows leave it. Part of the timeline edit
 * model (timeline-edit-model.ts); the pointer-to-day mapping is in axis.ts and drops.ts.
 */
import type { ProjectState } from '@caotang/store';
import { planDrop, planKeyboardMove } from '../binder-model.js';
import { nearestBy, type Rect } from '../timeline-model.js';
import { treeWithMoves, type MoveTarget, type Row } from '../timeline-proposals.js';
import { gapTo } from './axis.js';

/* ------------------------------------------------------------------ *
 * Narrative drops
 * ------------------------------------------------------------------ */

export interface NarrativeDrop {
  readonly nodeId: string;
  readonly zone: 'before' | 'after';
}

/**
 * The scene a narrative drop lands beside and the side: the chip under the pointer (or the nearest in the lane), and "before" when the
 * pointer is on the half toward the reading start. In a book read right to left that half is the drawn right.
 */
export function narrativeDrop(
  chips: readonly { readonly nodeId: string; readonly box: Rect }[],
  pointer: { readonly x: number; readonly y: number },
  direction: 'ltr' | 'rtl',
): NarrativeDrop | undefined {
  const best = nearestBy(chips, ({ box }) => gapTo(box.x, box.x + box.w, pointer.x) + gapTo(box.y, box.y + box.h, pointer.y) * 4);
  if (best === undefined) return undefined;
  const middle = best.box.x + best.box.w / 2;
  const early = direction === 'ltr' ? pointer.x < middle : pointer.x >= middle;
  return { nodeId: best.nodeId, zone: early ? 'before' : 'after' };
}

/** A move plan's place as a row's target: right after the sibling before `index`, with the moving scene left out. */
export function targetOfPlan(
  tree: readonly { readonly id: string; readonly parentId: string | null; readonly order: number }[],
  nodeId: string,
  plan: { readonly newParentId: string; readonly index: number },
): { parentId: string; anchorId: string | null } {
  const siblings = tree
    .filter((node) => node.parentId === plan.newParentId && node.id !== nodeId)
    .sort((a, b) => a.order - b.order)
    .map((node) => node.id);
  return { parentId: plan.newParentId, anchorId: plan.index <= 0 ? null : (siblings[Math.min(plan.index, siblings.length) - 1] ?? null) };
}

/**
 * The binder place a narrative gesture asks for, planned the way the binder plans its own drops and keyboard moves
 * (`planDrop`, `planKeyboardMove`) against the tree **as the rows before it leave it**, so a second nudge starts where the first left off.
 * `same-place` is the scene already being there; `refused` is a drop the binder's own rules do not allow.
 */
export function planNarrativeMove(
  state: ProjectState,
  rows: readonly Row[],
  nodeId: string,
  how: { readonly drop: NarrativeDrop } | { readonly step: 'up' | 'down' },
): MoveTarget | 'same-place' | 'refused' {
  const tree = treeWithMoves(state, rows);
  const planned: ProjectState = { ...state, manifest: { ...state.manifest, tree } };
  const plan = 'drop' in how ? planDrop(planned, nodeId, { nodeId: how.drop.nodeId, zone: how.drop.zone }) : planKeyboardMove(planned, nodeId, how.step);
  if (!plan.ok) return plan.reason === 'same-place' ? 'same-place' : 'refused';
  return targetOfPlan(tree, nodeId, plan);
}
