/**
 * What the project holds, read in the shape the proposal rows use: a scene's declared metadata, its place in the binder,
 * the tree with the rows' moves applied, the dated scenes, and picture pins and their placements. Pure readers over
 * `ProjectState`; the row shapes live in rows.ts and timeline-proposals.ts re-exports this module's public names.
 */
import type { SceneMetaRecord } from '@caotang/bus';
import type { ProjectState, TreeNode } from '@caotang/store';
import { normalPin, type Place, type PinWhen, type ProposalPart, type Row } from './rows.js';

/* ------------------------------------------------------------------ *
 * Reading the project
 * ------------------------------------------------------------------ */

/** What a scene declares, in the shape the rows use. `mode` is `linear` when absent, like the bus's own reading. */
export interface Declared {
  readonly day: number | null;
  readonly duration: number | null;
  readonly mode: string;
  readonly pov: string | null;
  readonly part: ProposalPart | null;
  readonly after: readonly string[] | null;
}

type MetaMap = Readonly<Record<string, SceneMetaRecord | undefined>>;

export function declaredFrom(record: SceneMetaRecord | undefined): Declared {
  return {
    day: record?.dayOffset ?? null,
    duration: record?.durationDays ?? null,
    mode: record?.timelineMode ?? 'linear',
    pov: record?.pov ?? null,
    part: record?.storyPart ?? (record?.mainStory === true ? 'main' : null),
    after: record?.after === undefined ? null : [...record.after],
  };
}

export const metaOf = (state: ProjectState): MetaMap => (state.coherence?.sceneMeta ?? {}) as MetaMap;

export function declaredOf(state: ProjectState, nodeId: string): Declared {
  return declaredFrom(metaOf(state)[nodeId]);
}

export function sameList(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((value, at) => value === b[at]);
}

/** The children of a parent in binder order. Ties keep the tree's own order. */
export function childrenIn(tree: readonly Pick<TreeNode, 'id' | 'parentId' | 'order'>[], parentId: string | null): string[] {
  return tree
    .filter((node) => node.parentId === parentId)
    .sort((a, b) => a.order - b.order)
    .map((node) => node.id);
}

export function placeOf(tree: readonly Pick<TreeNode, 'id' | 'parentId' | 'order'>[], nodeId: string): Place | undefined {
  const node = tree.find((candidate) => candidate.id === nodeId);
  if (node === undefined || node.parentId === null) return undefined;
  const siblings = childrenIn(tree, node.parentId);
  const at = siblings.indexOf(nodeId);
  return { parentId: node.parentId, predecessorId: at > 0 ? (siblings[at - 1] as string) : null };
}

/** The tree as the binder would show it with `target` applied: `planKeyboardMove` and `planDrop` read this, so a second nudge starts where the first left off. */
export function treeWithMoves(state: ProjectState, rows: readonly Row[]): TreeNode[] {
  const tree = state.manifest.tree.map((node) => ({ ...node }));
  for (const row of rows) {
    if (row.kind !== 'move') continue;
    const node = tree.find((candidate) => candidate.id === row.nodeId);
    if (node === undefined) continue;
    const siblings = tree.filter((candidate) => candidate.parentId === row.to.parentId && candidate.id !== node.id).sort((a, b) => a.order - b.order);
    const at = row.to.anchorId === null ? 0 : siblings.findIndex((candidate) => candidate.id === row.to.anchorId) + 1;
    siblings.splice(at, 0, node);
    node.parentId = row.to.parentId;
    siblings.forEach((candidate, position) => {
      candidate.order = (position + 1) * 10;
    });
  }
  return tree;
}

/** The dated scenes among `nodeIds`, and how many were left out for having no day. */
export function datedAmong(state: ProjectState, nodeIds: readonly string[]): { dated: string[]; undated: number } {
  const meta = metaOf(state);
  const dated = nodeIds.filter((id) => meta[id]?.dayOffset !== undefined);
  return { dated, undated: nodeIds.length - dated.length };
}

/** The day each of the dated scenes `nodeIds` holds now. */
export function daysOf(state: ProjectState, nodeIds: readonly string[]): Record<string, number> {
  const meta = metaOf(state);
  return Object.fromEntries(nodeIds.map((id) => [id, meta[id]?.dayOffset as number]));
}

/** The placement as the project holds it, or `undefined` when it is gone. */
export const linkOf = (state: ProjectState, linkId: string) => (state.manifest.assetLinks ?? []).find((candidate) => candidate.id === linkId);

/** The pin a placement holds now, in the row's shape; `undefined` when the placement is not in the project. */
export function pinNow(state: ProjectState, linkId: string): PinWhen | undefined {
  const link = linkOf(state, linkId);
  return link === undefined ? undefined : normalPin(link.when);
}
