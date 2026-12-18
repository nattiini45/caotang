/**
 * The timeline batch's entry point ([timeline.md §4.3](docs/architecture/timeline.md)): the public names for the op shapes
 * `timeline.apply` takes, their shape check, and the pure projection that validates a whole batch.
 *
 * **The implementation lives in four responsibility modules, and this file re-exports their public names:**
 * - `timeline-order.ts` — the canonical sibling-order gap-encoding (project-format §2), which the store's
 *   `siblingOrderAt` delegates to: a move's index, its clamping, the exclusion of the moving node and the renormalisation
 *   of a crowded sibling set are `siblingOrderInTree`, once.
 * - `timeline-ops.ts` — the op shapes, the per-op shape check (`parseTimelineOps`) and the shift fingerprint.
 * - `timeline-projection.ts` — `projectTimelineBatch`, the one projection that serves the descriptor's `validate`, the
 *   tray and the store's apply: it applies the ops in order to a private copy of the tree (parents, every sibling's
 *   `order`) and of the scene declarations, so op N is validated against what ops 1 to N−1 left, never mutating its
 *   input and never reading a clock.
 * - `timeline-summary.ts` — the activity row's words (`timelineBatchSummary`).
 *
 * The harness's `projectedSnapshot` changes a parent without establishing a sibling order and carries no scene declarations,
 * so the projection lives here and a second copy of the gap-encoding would drift.
 */

export { RENORMALIZE_THRESHOLD, renormalizeTreeSiblings, siblingOrderInTree, type OrderedTreeNode } from './timeline-order.js';
export {
  TIMELINE_LABEL_MAX,
  TIMELINE_META_EXPECT_KEYS,
  TIMELINE_META_PATCH_KEYS,
  TIMELINE_OPS_MAX,
  TIMELINE_SHIFT_NODES_MAX,
  parseTimelineOps,
  shiftFingerprint,
  type TimelineApplyParams,
  type TimelineMetaExpect,
  type TimelineMetaPatch,
  type TimelineOp,
  type TimelinePictureWhen,
} from './timeline-ops.js';
export {
  projectTimelineBatch,
  projectedSceneMeta,
  type TimelineBatchCounts,
  type TimelineNodePlace,
  type TimelineProjection,
} from './timeline-projection.js';
export { timelineBatchSummary } from './timeline-summary.js';
