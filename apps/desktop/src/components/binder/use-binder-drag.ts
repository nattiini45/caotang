/**
 * The binder's drag and drop (../Binder.tsx, ui-modules §2.3 and #655): the hover state of the row under the pointer, the
 * row's dragover and drop handlers, and the tree's recovery of a drop the browser delivers to the ancestor rather than the
 * row. Both drop paths end in one binder-model drop move, so a node is moved exactly once and stays selected.
 */
import type { DragEvent } from 'react';
import type { ProjectState, TreeNode } from '@caotang/store';
import { planDrop, resolveZone, type DropPlan, type DropZone } from '../../app/binder-model.js';
import type { ProjectSession } from '../../app/session.js';
import type { Report } from '../shared.js';
import { dropMove } from '../actions.js';
import { useDropHover } from '../use-drop-hover.js';
import type { Hover } from './row-view.js';

export function useBinderDrag(session: ProjectSession, report: Report, state: ProjectState) {
  const drag = useDropHover<Hover>();
  const { dragging, hover } = drag;

  const dropAt = (event: DragEvent<HTMLElement>, node: TreeNode): { zone: DropZone; plan: DropPlan } | null => {
    if (dragging === null) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    const fraction = rect.height === 0 ? 0.5 : (event.clientY - rect.top) / rect.height;
    const zone = resolveZone(node, fraction);
    return { zone, plan: planDrop(state, dragging, { nodeId: node.id, zone }) };
  };

  const onDragOver = (event: DragEvent<HTMLElement>, node: TreeNode): void => {
    const hit = dropAt(event, node);
    if (!hit) return;
    // Only a valid target takes the drop. An invalid one gets no `preventDefault`, so the
    // browser shows its no-drop cursor, which is the whole refusal (ui-modules §2.3).
    if (hit.plan.ok) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
    }
    drag.offer({ nodeId: node.id, zone: hit.zone, refusal: hit.plan.ok ? null : hit.plan.reason });
  };

  // The row's own drop and the tree's recovery of a drop the browser hands to the ancestor above the row both end in one
  // `dropMove`, so a move is dispatched exactly once, and the moved node stays selected.
  const onDrop = (event: DragEvent<HTMLElement>, node: TreeNode): void => {
    const hit = dropAt(event, node);
    const moving = dragging;
    drag.end();
    if (!hit || moving === null || !hit.plan.ok) return;
    event.preventDefault();
    dropMove(session, report, moving, hit.plan);
  };

  /**
   * A drop the browser delivers to the tree rather than to the row whose `dragover` it accepted: Firefox retargets a native
   * release that way, and the row's own handler then never runs (#655). The accepted target is the row the last `dragover`
   * chose, and its plan is worked out again against the state as it is now, so a row that was refused, moved or deleted since
   * the pointer left it cannot be used for a move nobody asked for.
   */
  const onTreeDrop = (event: DragEvent<HTMLDivElement>): void => {
    // A drop a row received has already answered for it, and it bubbles here afterwards.
    if (event.target instanceof Element && event.target.closest('.row') !== null) return;
    const accepted = hover;
    const moving = dragging;
    drag.end();
    if (accepted === null || accepted.refusal !== null || moving === null) return;
    const plan = planDrop(state, moving, { nodeId: accepted.nodeId, zone: accepted.zone });
    if (!plan.ok) return;
    event.preventDefault();
    dropMove(session, report, moving, plan);
  };

  return { drag, dragging, hover, onDragOver, onDrop, onTreeDrop };
}
