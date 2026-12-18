/**
 * From proposed rows to one `timeline.apply` batch ([timeline.md §4.3](docs/architecture/timeline.md)): the rows are read
 * from the original base, in tray order, and each selected row's ops are built against the projection of the selected
 * rows before it, so an unselected predecessor is never part of what a later row was validated against. Pure over
 * `ProjectState`; the row shapes live in rows.ts, the project reads in reading.ts and the staleness rule in propose.ts.
 */
import { t } from '@lingui/core/macro';
import {
  TIMELINE_OPS_MAX,
  projectTimelineBatch,
  shiftFingerprint,
  type TimelineMetaExpect,
  type TimelineMetaPatch,
  type TimelineOp,
  type TimelineProjection,
} from '@caotang/bus';
import type { ProjectState } from '@caotang/store';
import { staleFields } from './propose.js';
import { type Declared, childrenIn, declaredFrom, declaredOf, pinNow } from './reading.js';
import type { Row } from './rows.js';

/* ------------------------------------------------------------------ *
 * From rows to one batch
 * ------------------------------------------------------------------ */

export type RowState = 'ok' | 'skipped' | 'stale' | 'invalid';

export interface RowStatus {
  readonly state: RowState;
  /** The bus's own refusal text, for an invalid row. */
  readonly message?: string;
  readonly stale?: ReturnType<typeof staleFields>;
}

export interface Built {
  readonly ops: readonly TimelineOp[];
  readonly status: ReadonlyMap<string, RowStatus>;
  /** The projection of exactly these ops; `undefined` when no row was accepted. */
  readonly projection: TimelineProjection | undefined;
  /** The ids of the rows the ops came from, in order. */
  readonly accepted: readonly string[];
}

function projectedDeclared(state: ProjectState, projection: TimelineProjection | undefined, nodeId: string): Declared {
  if (projection !== undefined && projection.sceneMeta.has(nodeId)) return declaredFrom(projection.sceneMeta.get(nodeId));
  return declaredOf(state, nodeId);
}

function opsOf(state: ProjectState, projection: TimelineProjection | undefined, row: Row): { ops: TimelineOp[] } | { error: string } {
  if (row.kind === 'pin') {
    // The expectation is the pin the project holds now, which is the row's base unless the row is stale, and a stale row is never built.
    const held = pinNow(state, row.linkId);
    if (held === undefined) return { error: t`the picture is no longer placed there` };
    return { ops: [{ op: 'picture-when', linkId: row.linkId, when: row.to === null ? null : { ...row.to }, expect: { when: held === null ? null : { ...held } } }] };
  }
  if (row.kind === 'shift') {
    const days = row.nodeIds.map((nodeId) => ({ nodeId, dayOffset: projectedDeclared(state, projection, nodeId).day }));
    if (days.some((entry) => entry.dayOffset === null)) return { error: t`one of its scenes has no day now` };
    return {
      ops: [{ op: 'shift', delta: row.delta, nodeIds: [...row.nodeIds], expect: { fingerprint: shiftFingerprint(days as { nodeId: string; dayOffset: number }[]) } }],
    };
  }
  if (row.kind === 'move') {
    const tree = projection === undefined ? state.manifest.tree : projection.tree;
    const node = tree.find((candidate) => candidate.id === row.nodeId);
    if (node === undefined || node.parentId === null) return { error: t`the scene is no longer in the binder` };
    const at = childrenIn(tree, node.parentId).indexOf(node.id);
    const siblings = childrenIn(tree, row.to.parentId).filter((id) => id !== node.id);
    let index = 0;
    if (row.to.anchorId !== null) {
      const anchor = siblings.indexOf(row.to.anchorId);
      if (anchor === -1) return { error: t`the scene it was placed after is not there any more` };
      index = anchor + 1;
    }
    return { ops: [{ op: 'move', nodeId: row.nodeId, newParentId: row.to.parentId, index, expect: { parentId: node.parentId, index: at } }] };
  }
  const read = projectedDeclared(state, projection, row.nodeId);
  const patch: TimelineMetaPatch = {};
  const expect: TimelineMetaExpect = {};
  if (row.day !== undefined) {
    patch.dayOffset = row.day.to;
    expect.dayOffset = read.day;
  }
  if (row.duration !== undefined) {
    patch.durationDays = row.duration.to;
    expect.durationDays = read.duration;
  }
  if (row.mode !== undefined && row.mode.to !== null) {
    patch.timelineMode = row.mode.to as NonNullable<TimelineMetaPatch['timelineMode']>;
    expect.timelineMode = read.mode === 'linear' ? null : (read.mode as TimelineMetaExpect['timelineMode']);
  }
  if (row.pov !== undefined) {
    patch.pov = row.pov.to;
    expect.pov = read.pov;
  }
  if (row.part !== undefined) {
    // `main` is the main-story mark, not a part: the patch clears the part and sets the mark, and a part clears the mark.
    const to = row.part.to;
    patch.storyPart = to === 'main' ? null : to;
    patch.mainStory = to === 'main' ? true : null;
    expect.storyPart = read.part === 'main' ? null : read.part;
    expect.mainStory = read.part === 'main' ? true : null;
  }
  if (row.after !== undefined) {
    if (row.after.add.length > 0) patch.after_add = [...row.after.add];
    if (row.after.remove.length > 0) patch.after_remove = [...row.after.remove];
    expect.after = read.after === null ? null : [...read.after];
  }
  return { ops: [{ op: 'meta', nodeId: row.nodeId, patch, expect }] };
}

/**
 * The batch for the selected rows. Rows are read **from the original base, in tray order**: each selected row's ops are built against
 * the projection of the selected rows before it, so an unselected predecessor is never part of what a later row was validated
 * against. A stale row is not built; a row the bus refuses (a move whose anchor is gone, a day out of range) is marked with the bus's
 * reason and left out, and the rows around it stay applicable.
 */
export function buildBatch(state: ProjectState, rows: readonly Row[], selected: ReadonlySet<string>): Built {
  const status = new Map<string, RowStatus>();
  const ops: TimelineOp[] = [];
  const accepted: string[] = [];
  let projection: TimelineProjection | undefined;
  for (const row of rows) {
    const stale = staleFields(state, row);
    if (typeof stale === 'string' || stale.length > 0) {
      status.set(row.id, { state: 'stale', stale });
      continue;
    }
    if (!selected.has(row.id)) {
      status.set(row.id, { state: 'skipped' });
      continue;
    }
    if (ops.length >= TIMELINE_OPS_MAX) {
      status.set(row.id, { state: 'invalid', message: t({ message: `a batch takes at most ${TIMELINE_OPS_MAX} changes`, comment: 'The value is the maximum number of proposed timeline changes in one batch.' }) });
      continue;
    }
    const built = opsOf(state, projection, row);
    if ('error' in built) {
      status.set(row.id, { state: 'invalid', message: built.error });
      continue;
    }
    const next = projectTimelineBatch(state, [...ops, ...built.ops]);
    if (!next.ok) {
      status.set(row.id, { state: 'invalid', message: next.error.message.replace(/^ops\[\d+\]: /u, '') });
      continue;
    }
    ops.push(...built.ops);
    accepted.push(row.id);
    projection = next.value;
    status.set(row.id, { state: 'ok' });
  }
  return { ops, status, projection, accepted };
}
