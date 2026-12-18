/**
 * The timeline batch's one projection ([timeline.md §4.3](docs/architecture/timeline.md)): `projectTimelineBatch` validates a
 * whole batch against the snapshot and returns what it leaves.
 *
 * **One projection serves validate, preview, the what-if run and the store's apply.** `projectTimelineBatch` applies the ops
 * in order to a private copy of the tree (parents, every sibling's `order`) and of the scene declarations, so op N is
 * validated against what ops 1 to N−1 left. It never mutates its input and never reads a clock, so the descriptor's
 * `validate`, the tray and the apply all read the same answer, and the store installs that answer only after every op has
 * passed. Each op has its own handler (`applyPictureWhenOp`, `applyMetaOp`, `applyShiftOp`, `applyMoveOp`) over
 * the shared `ProjectionState`.
 *
 * It reads the op shapes and `opError`/`badOp` from `timeline-ops.ts` and the canonical move order from
 * `timeline-order.ts`. Re-exported from `timeline.ts`.
 */

import { isFixedRootId, type ValidationSnapshot } from './command.js';
import {
  DAY_OFFSET_LIMIT,
  applySceneMetaPatch,
  isDayOffset,
  isEmptySceneMeta,
  type DeclaredStoryPart,
  type SceneMetaContext,
  type SceneMetaRecord,
  type ScenePatch,
} from './coherence.js';
import { isComicFolder, isComicScript } from './descriptors-comic.js';
import { HINT_READ_TREE } from './params.js';
import { ok, type CommandError, type Result } from './result.js';
import { siblingOrderInTree, type OrderedTreeNode } from './timeline-order.js';
import {
  TIMELINE_META_EXPECT_KEYS,
  badOp,
  opError,
  shiftFingerprint,
  type TimelineMetaPatch,
  type TimelineOp,
  type TimelinePictureWhen,
} from './timeline-ops.js';

/* ------------------------------------------------------------------ *
 * The projection
 * ------------------------------------------------------------------ */

/** A node's place in the tree, as a move changes it. */
export interface TimelineNodePlace {
  readonly parentId: string | null;
  readonly order: number;
}

/** What the batch counts: one per field a meta op changes, one per move, one per shift. `shiftedScenes` is the scenes the shifts moved, counted per shift. */
export interface TimelineBatchCounts {
  readonly total: number;
  readonly days: number;
  readonly durations: number;
  readonly modes: number;
  readonly povs: number;
  readonly parts: number;
  readonly orderings: number;
  readonly moves: number;
  readonly shifts: number;
  readonly shiftedScenes: number;
  /** The `picture-when` ops that moved a picture's day pin (§9.1). */
  readonly pins: number;
}

export interface TimelineProjection {
  /** Every tree node after the batch, in the tree's own array order, with the parent and order the moves left. */
  readonly tree: readonly (OrderedTreeNode & { readonly type: string; readonly title: string })[];
  /** The scene declarations of every node a meta or shift op touched, as the batch leaves them. `undefined` is "no declarations". */
  readonly sceneMeta: ReadonlyMap<string, SceneMetaRecord | undefined>;
  /** The touched declarations whose result differs from what they were, each with its before-image. The records are the snapshot's own and are never mutated. */
  readonly metaChanges: readonly { readonly nodeId: string; readonly before: SceneMetaRecord | undefined; readonly after: SceneMetaRecord | undefined }[];
  /** Every node whose parent or order differs after the batch: the moved nodes and the siblings a renormalisation rewrote. */
  readonly nodeChanges: readonly { readonly nodeId: string; readonly before: TimelineNodePlace; readonly after: TimelineNodePlace }[];
  /**
   * The picture placements whose day pin the batch moves (timeline.md §9.1), each with the pin it held. `undefined` is "no pin", so an
   * `after` of `undefined` is a cleared pin. A `picture-when` op whose value the link already holds is accepted and appears here not at all.
   */
  readonly linkChanges: readonly { readonly linkId: string; readonly before: TimelinePictureWhen; readonly after: TimelinePictureWhen }[];
  readonly counts: TimelineBatchCounts;
  /** The ops' scene or node ids, in first-touch order, for the activity row. */
  readonly touchedIds: readonly string[];
  /** The shift ops, each with the scene it moved first and its size, for a one-op summary. */
  readonly shifts: readonly { readonly delta: number; readonly count: number }[];
  /** The `storyPart` meta ops, in order, for a one-op summary ("‘Coda’ is now the epilogue"). */
  readonly partChanges: readonly { readonly nodeId: string; readonly part: DeclaredStoryPart | 'main' | null }[];
}

const FIELD_WORDS = {
  dayOffset: 'day',
  durationDays: 'duration',
  timelineMode: 'mode',
  pov: 'POV',
  storyPart: 'story part',
  mainStory: 'main-story mark',
  after: 'order links',
} as const;

function metaOfRecord(map: Readonly<Record<string, SceneMetaRecord>> | undefined, id: string): SceneMetaRecord | undefined {
  return map !== undefined && Object.prototype.hasOwnProperty.call(map, id) ? map[id] : undefined;
}

function sameList(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((value, at) => value === b[at]);
}

function describeValue(value: unknown, titleOf: (id: string) => string): string {
  if (value === null || value === undefined) return 'not set';
  if (Array.isArray(value)) return value.length === 0 ? 'empty' : value.map((id) => `‘${titleOf(String(id))}’`).join(', ');
  return String(value);
}

/** One node of the projection's private tree copy: the tree fields plus the kind a move's checks read. */
type ProjectionNode = OrderedTreeNode & { readonly type: string; readonly kind?: string; readonly title: string };

/** The running counts of one projection; `total` is computed when the batch is returned. */
type ProjectionCounts = {
  days: number;
  durations: number;
  modes: number;
  povs: number;
  parts: number;
  orderings: number;
  moves: number;
  shifts: number;
  shiftedScenes: number;
  pins: number;
};

/** The private working state of one batch projection: the copied tree and declarations, and what the ops changed so far. */
interface ProjectionState {
  readonly snapshot: ValidationSnapshot;
  readonly tree: ProjectionNode[];
  readonly byId: Map<string, ProjectionNode>;
  readonly original: Map<string, TimelineNodePlace>;
  readonly titleOf: (id: string) => string;
  readonly context: SceneMetaContext;
  readonly baseMeta: Readonly<Record<string, SceneMetaRecord>> | undefined;
  readonly first: Map<string, SceneMetaRecord | undefined>;
  readonly current: Map<string, SceneMetaRecord | undefined>;
  readonly pinsBefore: Map<string, TimelinePictureWhen>;
  readonly pinsAfter: Map<string, TimelinePictureWhen>;
  readonly touched: string[];
  readonly seen: Set<string>;
  readonly counts: ProjectionCounts;
  readonly shifts: { delta: number; count: number }[];
  readonly partChanges: { nodeId: string; part: DeclaredStoryPart | 'main' | null }[];
}

function metaOf(state: ProjectionState, id: string): SceneMetaRecord | undefined {
  return state.current.has(id) ? state.current.get(id) : metaOfRecord(state.baseMeta, id);
}

function putMeta(state: ProjectionState, id: string, record: SceneMetaRecord | undefined): void {
  if (!state.first.has(id)) state.first.set(id, metaOfRecord(state.baseMeta, id));
  state.current.set(id, record !== undefined && isEmptySceneMeta(record) ? undefined : record);
}

function touch(state: ProjectionState, id: string): void {
  if (!state.seen.has(id)) {
    state.seen.add(id);
    state.touched.push(id);
  }
}

function pinOf(state: ProjectionState, linkId: string): TimelinePictureWhen {
  return state.pinsAfter.has(linkId) ? state.pinsAfter.get(linkId)! : (state.pinsBefore.get(linkId) ?? null);
}

function noCoherence(index: number): Result<never, CommandError> {
  return opError('not-found', index, 'no coherence file is open for this project, so there are no scene declarations to change', 'open the project with its coherence file loaded');
}

/** The patch keys that count one change each, and the count they bump. */
const PATCH_COUNT_FIELDS: readonly (readonly [keyof TimelineMetaPatch, keyof ProjectionCounts])[] = [
  ['dayOffset', 'days'],
  ['durationDays', 'durations'],
  ['timelineMode', 'modes'],
  ['pov', 'povs'],
];

/** A `picture-when` op: checks the placement and the pin the plan read, then records the new pin. */
function applyPictureWhenOp(state: ProjectionState, op: Extract<TimelineOp, { op: 'picture-when' }>, index: number): Result<true, CommandError> {
  // A day pin belongs to the placement, not the scene (pictures.md §2.1, timeline.md §9.1), so moving one never touches a day.
  const link = (state.snapshot.manifest.assetLinks ?? []).find((candidate) => candidate.id === op.linkId);
  if (link === undefined) {
    return opError('not-found', index, `no picture placement with id "${op.linkId}"`, 'read the timeline again and propose the pin from what it shows', 'linkId');
  }
  const held = pinOf(state, op.linkId);
  if (!sameWhen(op.expect.when, held)) {
    return opError(
      'revision-conflict',
      index,
      `the day pin of this placement changed since this was proposed: it was ${describeWhen(op.expect.when)} and is now ${describeWhen(held)}`,
      'read the picture again and propose the pin from its current value',
      'expect.when',
    );
  }
  if (!sameWhen(op.when, held)) {
    state.pinsAfter.set(op.linkId, op.when === null ? null : { ...op.when });
    state.counts.pins += 1;
  }
  return ok(true);
}

/** A `meta` op: checks each `expect` field the plan read, applies the patch, and records the counts and the story-part summary. */
function applyMetaOp(state: ProjectionState, op: Extract<TimelineOp, { op: 'meta' }>, index: number): Result<true, CommandError> {
  const node = state.byId.get(op.nodeId);
  if (node === undefined || (node.type !== 'document' && node.type !== 'folder')) {
    return opError('not-found', index, `no document or folder with id "${op.nodeId}"`, HINT_READ_TREE, 'nodeId');
  }
  if (state.snapshot.coherence === undefined) return noCoherence(index);
  const record = metaOf(state, op.nodeId);
  const read: Record<(typeof TIMELINE_META_EXPECT_KEYS)[number], string | number | string[] | true | null> = {
    dayOffset: record?.dayOffset ?? null,
    durationDays: record?.durationDays ?? null,
    timelineMode: record?.timelineMode === undefined || record.timelineMode === 'linear' ? null : record.timelineMode,
    pov: record?.pov ?? null,
    storyPart: record?.storyPart ?? null,
    mainStory: record?.mainStory ?? null,
    after: record?.after === undefined ? null : [...record.after],
  };
  for (const key of TIMELINE_META_EXPECT_KEYS) {
    const wanted = op.expect[key];
    if (wanted === undefined) continue;
    const expected = key === 'timelineMode' && wanted === 'linear' ? null : wanted;
    const actual = read[key];
    const agrees = key === 'after' ? sameList(expected as string[] | null, actual as string[] | null) : expected === actual;
    if (!agrees) {
      return opError(
        'revision-conflict',
        index,
        `‘${node.title}’ changed since this was proposed: its ${FIELD_WORDS[key]} was ${describeValue(expected, state.titleOf)} and is now ${describeValue(actual, state.titleOf)}`,
        'read the scene again and propose the change from its current values',
        `expect.${key}`,
        { nodeId: op.nodeId, field: key, expected, actual },
      );
    }
  }
  const result = applySceneMetaPatch(op.nodeId, record, op.patch as ScenePatch, state.context);
  if (!result.ok) return badOp(index, `${result.error} (‘${node.title}’)`, undefined, 'patch');
  putMeta(state, op.nodeId, result.meta);
  touch(state, op.nodeId);
  for (const [key, counter] of PATCH_COUNT_FIELDS) {
    if (op.patch[key] !== undefined) state.counts[counter] += 1;
  }
  if (op.patch.storyPart !== undefined || op.patch.mainStory !== undefined) {
    state.counts.parts += 1;
    state.partChanges.push({ nodeId: op.nodeId, part: op.patch.mainStory === true ? 'main' : (op.patch.storyPart ?? null) });
  }
  if (op.patch.after_add !== undefined || op.patch.after_remove !== undefined) state.counts.orderings += 1;
  return ok(true);
}

/** A `shift` op: checks each scene's day and the fingerprint, checks the landing days, then moves every day. */
function applyShiftOp(state: ProjectionState, op: Extract<TimelineOp, { op: 'shift' }>, index: number): Result<true, CommandError> {
  if (state.snapshot.coherence === undefined) return noCoherence(index);
  const pairs: { nodeId: string; dayOffset: number }[] = [];
  for (const id of op.nodeIds) {
    const node = state.byId.get(id);
    if (node === undefined || (node.type !== 'document' && node.type !== 'folder')) {
      return opError('not-found', index, `no document or folder with id "${id}"`, HINT_READ_TREE, 'nodeIds');
    }
    const day = metaOf(state, id)?.dayOffset;
    if (day === undefined) {
      return badOp(index, `‘${node.title}’ has no day, so a shift cannot move it`, 'a shift moves dated scenes only; leave undated scenes out of the set', 'nodeIds');
    }
    pairs.push({ nodeId: id, dayOffset: day });
  }
  if (shiftFingerprint(pairs) !== op.expect.fingerprint) {
    return opError(
      'revision-conflict',
      index,
      `the days of the ${pairs.length} ${pairs.length === 1 ? 'scene' : 'scenes'} in this shift changed since it was proposed`,
      'read the scenes again and propose the shift from their current days',
      'expect.fingerprint',
      { scenes: pairs.length },
    );
  }
  for (const pair of pairs) {
    const moved = pair.dayOffset + op.delta;
    if (!isDayOffset(moved)) {
      return badOp(
        index,
        `shifting ‘${state.titleOf(pair.nodeId)}’ from day ${pair.dayOffset} by ${op.delta} would land on day ${moved}, outside −${DAY_OFFSET_LIMIT.toLocaleString('en-US')} to ${DAY_OFFSET_LIMIT.toLocaleString('en-US')}`,
        'shift by fewer days, or leave that scene out of the set',
        'delta',
      );
    }
  }
  for (const pair of pairs) {
    const record = metaOf(state, pair.nodeId)!;
    putMeta(state, pair.nodeId, { ...record, dayOffset: pair.dayOffset + op.delta });
    touch(state, pair.nodeId);
  }
  state.counts.shifts += 1;
  state.counts.shiftedScenes += pairs.length;
  state.shifts.push({ delta: op.delta, count: pairs.length });
  return ok(true);
}

/** A `move` op: checks the destination, the cycle rule and the position the plan read, then moves the node. */
function applyMoveOp(state: ProjectionState, op: Extract<TimelineOp, { op: 'move' }>, index: number): Result<true, CommandError> {
  const node = state.byId.get(op.nodeId);
  if (node === undefined) return opError('not-found', index, `no node with id "${op.nodeId}"`, HINT_READ_TREE, 'nodeId');
  if (isFixedRootId(node.id)) {
    return badOp(index, `"${node.id}" is a fixed root and cannot be moved`, 'move the nodes inside the fixed roots instead', 'nodeId');
  }
  const parent = state.byId.get(op.newParentId);
  if (parent === undefined) return opError('not-found', index, `no node with id "${op.newParentId}"`, HINT_READ_TREE, 'newParentId');
  if (parent.id === 'root') {
    return badOp(index, 'the project root is not a place for a node: the binder shows only the manuscript and research', 'move the node under "manuscript" or "research", or under a folder inside one of them', 'newParentId');
  }
  if (parent.type !== 'root' && parent.type !== 'folder') {
    return badOp(index, `new parent "${parent.id}" is a ${parent.type} and cannot hold children`, 'move into a folder or the manuscript, not into a document', 'newParentId');
  }
  const isBoard = parent.type === 'folder' && parent.kind === 'storyboard';
  if (node.type === 'shot' && !isBoard) {
    return badOp(index, `a shot must sit in a storyboard folder, and "${parent.id}" is not one`, 'move the shot into a storyboard folder, or leave it where it is', 'newParentId');
  }
  if (node.type !== 'shot' && isBoard) {
    return badOp(index, `"${parent.id}" is a storyboard, and a storyboard holds only shots, so "${node.id}" (a ${node.type}) cannot move into it`, 'move it beside the storyboard instead', 'newParentId');
  }
  // The comic book's rules binder.move checks (comics.md §2), so a timeline move cannot build a structure binder.move refuses: a
  // comic page stays in a comic book, and a comic book holds only its pages and its comic-script document.
  if (node.type === 'comic-page' && !isComicFolder(parent)) {
    return badOp(index, `a comic page must sit in a comic book, and "${parent.id}" is not one`, 'move the page into a comic book, or leave it where it is', 'newParentId');
  }
  if (isComicFolder(parent) && node.type !== 'comic-page' && !isComicScript(node)) {
    return badOp(
      index,
      `"${parent.id}" is a comic book, and a comic book holds only its pages and its script, so "${node.id}" (a ${node.type}) cannot move into it`,
      'move it beside the comic book instead',
      'newParentId',
    );
  }
  for (let cursor: typeof node | undefined = parent, hops = 0; cursor !== undefined && hops <= state.tree.length; hops += 1) {
    if (cursor.id === node.id) {
      return opError('cycle', index, `cannot move ‘${node.title}’ into "${parent.id}", which is itself or a descendant of it`, 'move the node to a sibling branch', 'newParentId');
    }
    cursor = cursor.parentId === null ? undefined : state.byId.get(cursor.parentId);
  }

  const siblingIds = state.tree.filter((sibling) => sibling.parentId === node.parentId).sort((a, b) => a.order - b.order).map((sibling) => sibling.id);
  const at = siblingIds.indexOf(node.id);
  if (node.parentId !== op.expect.parentId || at !== op.expect.index) {
    const was = op.expect.parentId === null ? 'the top' : `‘${state.titleOf(op.expect.parentId)}’`;
    const now = node.parentId === null ? 'the top' : `‘${state.titleOf(node.parentId)}’`;
    return opError(
      'revision-conflict',
      index,
      `‘${node.title}’ moved since this was proposed: it was at position ${op.expect.index} under ${was} and is now at position ${at} under ${now}`,
      'read the binder again and propose the move from the current order',
      'expect',
      { nodeId: op.nodeId, expected: op.expect, actual: { parentId: node.parentId, index: at } },
    );
  }

  const position = Math.min(op.index, state.tree.filter((sibling) => sibling.parentId === parent.id && sibling.id !== node.id).length);
  const order = siblingOrderInTree(state.tree, parent.id, position, node.id);
  node.parentId = parent.id;
  node.order = order;
  touch(state, node.id);
  state.counts.moves += 1;
  return ok(true);
}

/** Applies one op to the projection: the switch routes each op to its handler, and the first refusal ends the batch. */
function applyTimelineOp(state: ProjectionState, op: TimelineOp, index: number): Result<true, CommandError> {
  switch (op.op) {
    case 'picture-when':
      return applyPictureWhenOp(state, op, index);
    case 'meta':
      return applyMetaOp(state, op, index);
    case 'shift':
      return applyShiftOp(state, op, index);
    case 'move':
      return applyMoveOp(state, op, index);
  }
}

/**
 * Validates a whole batch against the snapshot and returns what it leaves. The first op that fails ends the projection, because every later op
 * is read against the ones before it: the error names the op (`ops[i]`, `details.opIndex`). A stale `expect` is a `revision-conflict` naming the scene
 * and the field; every other refusal is `invalid-params` or `not-found`. The snapshot is read, never written.
 */
export function projectTimelineBatch(snapshot: ValidationSnapshot, ops: readonly TimelineOp[]): Result<TimelineProjection, CommandError> {
  const rank = new Map<string | null, number>();
  const tree: ProjectionNode[] = snapshot.manifest.tree.map((node) => {
    const position = (rank.get(node.parentId) ?? 0) + 1;
    rank.set(node.parentId, position);
    // A snapshot that carries no orders (a test fixture) reads each sibling set in tree order.
    return { id: node.id, parentId: node.parentId, type: node.type, kind: node.kind, title: node.title, order: node.order ?? position * 10 };
  });
  const byId = new Map(tree.map((node) => [node.id, node]));
  const original = new Map(tree.map((node) => [node.id, { parentId: node.parentId, order: node.order }]));
  const titleOf = (id: string): string => byId.get(id)?.title ?? id;

  const baseMeta = snapshot.coherence?.sceneMeta;
  const documentIds = new Set(tree.filter((node) => node.type === 'document').map((node) => node.id));
  const context: SceneMetaContext = {
    entries: snapshot.manifest.codex ?? [],
    facts: snapshot.coherence?.knowledge ?? [],
    documentIds,
  };

  // The picture pins the batch moves (timeline.md §9.1): the link's `when` as the snapshot holds it, and as the batch leaves it. The
  // links are read here and never written — the apply owns the manifest, as it does for every other op.
  const pinsBefore = new Map<string, TimelinePictureWhen>();
  for (const link of snapshot.manifest.assetLinks ?? []) pinsBefore.set(link.id, link.when ?? null);

  const state: ProjectionState = {
    snapshot,
    tree,
    byId,
    original,
    titleOf,
    context,
    baseMeta,
    first: new Map(),
    current: new Map(),
    pinsBefore,
    pinsAfter: new Map(),
    touched: [],
    seen: new Set(),
    counts: { days: 0, durations: 0, modes: 0, povs: 0, parts: 0, orderings: 0, moves: 0, shifts: 0, shiftedScenes: 0, pins: 0 },
    shifts: [],
    partChanges: [],
  };

  for (const [index, op] of ops.entries()) {
    const applied = applyTimelineOp(state, op, index);
    if (!applied.ok) return applied;
  }

  const nodeChanges: { nodeId: string; before: TimelineNodePlace; after: TimelineNodePlace }[] = [];
  for (const node of tree) {
    const was = original.get(node.id)!;
    if (was.parentId !== node.parentId || was.order !== node.order) {
      nodeChanges.push({ nodeId: node.id, before: was, after: { parentId: node.parentId, order: node.order } });
    }
  }
  const metaChanges: { nodeId: string; before: SceneMetaRecord | undefined; after: SceneMetaRecord | undefined }[] = [];
  for (const [nodeId, before] of state.first) {
    const after = state.current.get(nodeId);
    if (JSON.stringify(before ?? null) !== JSON.stringify(after ?? null)) metaChanges.push({ nodeId, before, after });
  }
  const linkChanges: { linkId: string; before: TimelinePictureWhen; after: TimelinePictureWhen }[] = [];
  for (const [linkId, after] of state.pinsAfter) {
    const before = pinsBefore.get(linkId) ?? null;
    if (!sameWhen(before, after)) linkChanges.push({ linkId, before, after });
  }

  return ok({
    tree,
    sceneMeta: state.current,
    metaChanges,
    nodeChanges,
    linkChanges,
    counts: {
      ...state.counts,
      total: state.counts.days + state.counts.durations + state.counts.modes + state.counts.povs + state.counts.parts + state.counts.orderings + state.counts.moves + state.counts.shifts + state.counts.pins,
    },
    touchedIds: state.touched,
    shifts: state.shifts,
    partChanges: state.partChanges,
  });
}

/** Whether two day pins say the same thing: both empty, or the same day and the same label. */
function sameWhen(left: TimelinePictureWhen, right: TimelinePictureWhen): boolean {
  if (left === null || right === null) return left === right;
  return left.dayOffset === right.dayOffset && left.label === right.label;
}

/** A pin in the words a refusal quotes: its day and label, or "no pin". */
function describeWhen(when: TimelinePictureWhen): string {
  if (when === null) return 'no pin';
  const parts: string[] = [];
  if (when.dayOffset !== undefined) parts.push(`day ${when.dayOffset}`);
  if (when.label !== undefined) parts.push(`“${when.label}”`);
  return parts.length === 0 ? 'a pin with no day' : parts.join(', ');
}

/** The scene declarations after a batch: `base` with every touched node's result written over it. A copy; `base` is not changed. */
export function projectedSceneMeta(base: Readonly<Record<string, SceneMetaRecord>>, projection: TimelineProjection): Record<string, SceneMetaRecord> {
  const next: Record<string, SceneMetaRecord> = { ...base };
  for (const [id, record] of projection.sceneMeta) {
    if (record === undefined) delete next[id];
    else next[id] = record;
  }
  return next;
}

