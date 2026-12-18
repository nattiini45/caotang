/**
 * The pure half of an approved timeline batch written to the folder — [timeline.md §9.2](../../../docs/architecture/timeline.md), T12.
 * `folder-timeline.ts` writes the batch; this module holds the shapes its answer is built from and the two rules that make a
 * two-writer folder safe:
 *
 * - **the per-scene rule.** `coherence.json` is derived state the desktop app writes too, and it sits outside the folder-drift
 *   check, so the server never writes its copy blind. It re-reads the file, keeps everything the app changed that this batch did
 *   not touch, and writes its own declarations over the fields it did touch. Two writers on one field is where a merge would have
 *   to guess, so that is a **conflict**: nothing is written, and the scene and field are named with the value on disk.
 * - **the read-back rule.** A file that was written is read again and compared with what the batch meant, so `persisted` is only
 *   ever said about values read back from disk.
 *
 * Neither rule closes the window between the check and the write: the folder port has no compare-and-swap (timeline.md §9.2, "what
 * is not closed"). It is narrowed and, when it is crossed, reported as `partial` rather than claimed as a success.
 */

import type { CommandError } from '@caotang/bus';
import type { CoherenceFile, SceneMeta } from '@caotang/coherence';
import { effectiveStoryParts } from '@caotang/coherence';
import type { Manifest, TreeNode } from '@caotang/store';

/** The two project files a timeline batch can change, as its answer names them. */
export type TimelineFile = 'caotang.json' | 'coherence.json';

/**
 * The scene fields a batch can declare. `after` is here because an ordering op changes it, and `mainStory` because a meta op can mark a
 * scene as the main story (or clear the mark) with no other field changed — a batch that did only that is still a change to write.
 */
export const SCENE_FIELDS = ['dayOffset', 'durationDays', 'timelineMode', 'pov', 'storyPart', 'mainStory', 'after'] as const;

export type SceneField = (typeof SCENE_FIELDS)[number];

/** One scene's declaration as the folder holds it after the write: what the caller is told the batch made true. */
export interface SceneReadback {
  readonly nodeId: string;
  readonly title: string;
  /** `null` is "the scene has no day of its own" (undated), never day zero. */
  readonly dayOffset: number | null;
  readonly durationDays: number | null;
  readonly timelineMode: string;
  /** The codex entry id, or `null` when the scene declares no point of view. */
  readonly pov: string | null;
  /** The **effective** part (coherence.md §5.2.2): the nearest declaration above the scene, then the main story. */
  readonly storyPart: string;
}

/** One moved node as the folder holds it: its parent and its position among that parent's children. */
export interface MoveReadback {
  readonly nodeId: string;
  readonly title: string;
  readonly parentId: string;
  readonly parentTitle: string;
  readonly index: number;
}

export interface TimelineReadback {
  readonly scenes: readonly SceneReadback[];
  readonly moved: readonly MoveReadback[];
}

/** One scene field the app changed while the batch was being confirmed, in the words a refusal uses. */
export interface SceneClash {
  readonly nodeId: string;
  readonly title: string;
  readonly field: SceneField;
  /** The value this host held when it proposed the change, in words. */
  readonly expected: string;
  /** The value the folder holds now, in words. */
  readonly current: string;
}

/** Why a batch wrote nothing: the refusal to hand back, and the scenes and fields behind it. */
export interface TimelineConflict {
  readonly error: CommandError;
  readonly scenes: readonly SceneClash[];
}

/**
 * What a host supplies to a batch save: the call that installs it in the session's copy, and whether the harness refused it.
 * `apply` is synchronous on purpose — the save reads what the batch changed by comparing its own copies either side of the call,
 * so nothing may await between them.
 */
export interface TimelineApplied<T> {
  readonly installed: boolean;
  readonly outcome: T;
}

/**
 * The answer of one approved timeline batch. `persisted` alone is success; `partial` is a save that stopped somewhere in the
 * middle and is never reported as success; `conflict` and `refused` wrote nothing.
 */
export type TimelineWriteResult<T> =
  | {
      readonly status: 'persisted';
      readonly outcome: T;
      readonly readback: TimelineReadback;
      /** The files the batch changed, read back above: `coherence.json` alone for declarations, both for a move. */
      readonly files: readonly TimelineFile[];
    }
  | { readonly status: 'conflict'; readonly conflict: TimelineConflict }
  | {
      readonly status: 'partial';
      readonly outcome: T;
      readonly written: readonly TimelineFile[];
      readonly unwritten: readonly TimelineFile[];
      /** What the folder holds now, so the caller can say which fields are durable and which are not. */
      readonly readback: TimelineReadback;
      /** What to do about it, in words: re-read the project, then propose again what is not on disk. */
      readonly recovery: string;
    }
  | {
      readonly status: 'refused';
      /** The harness's own refusal, which wrote nothing: an invalid op, an unknown node, a stale expectation. */
      readonly outcome: T;
    };

/** A tree node's place, as the before-image of a move: the parent it sat under and its order among the siblings. */
export interface TreePlace {
  readonly parentId: string | null;
  readonly order: number;
}

/** One field's value as the compare reads it: `mainStory` is `true` or `null` (only the mark is stored). */
export type FieldValue = string | number | boolean | string[] | null;

/** The names a conflict quotes a value by: node titles, and codex entry names for a point of view. */
interface Names {
  readonly titles: ReadonlyMap<string, string>;
  readonly entryNames: ReadonlyMap<string, string>;
}

/** How each field is read from a declaration, and how its value reads in a refusal: its noun, its absence, and a value. */
interface FieldRule {
  read(record: SceneMeta): FieldValue;
  readonly noun: string;
  readonly none: string;
  words(value: Exclude<FieldValue, null>, names: Names): string;
}

/**
 * An absent field and a clear are the same thing, `linear` is no mode at all, and an empty `after` list is no list. The bus reads
 * `expect` the same way (`parseMetaExpect`, timeline.ts), so a comparison here cannot disagree with the one the apply makes.
 */
const FIELD_RULES: { readonly [F in SceneField]: FieldRule } = {
  dayOffset: { read: (record) => record.dayOffset ?? null, noun: 'day', none: 'no day', words: (value) => `day ${String(value)}` },
  durationDays: {
    read: (record) => record.durationDays ?? null,
    noun: 'duration',
    none: 'no duration of its own',
    words: (value) => `${String(value)} ${value === 1 ? 'day' : 'days'}`,
  },
  timelineMode: {
    read: (record) => (record.timelineMode === undefined || record.timelineMode === 'linear' ? null : record.timelineMode),
    noun: 'mode',
    none: 'linear',
    words: String,
  },
  pov: { read: (record) => record.pov ?? null, noun: 'point of view', none: 'no point of view', words: (value, names) => names.entryNames.get(String(value)) ?? String(value) },
  storyPart: { read: (record) => record.storyPart ?? null, noun: 'story part', none: 'inherited', words: String },
  mainStory: { read: (record) => (record.mainStory === true ? true : null), noun: 'main-story mark', none: 'not marked', words: () => 'marked as the main story' },
  after: {
    read: (record) => (record.after === undefined || record.after.length === 0 ? null : [...record.after]),
    noun: '“after” list',
    none: 'no “after” list',
    words: (value, names) => (value as string[]).map((id) => `‘${names.titles.get(id) ?? id}’`).join(', '),
  },
};

/** A field's name in the words a refusal uses, as the harness's own card names it. */
export const FIELD_WORDS = Object.fromEntries(SCENE_FIELDS.map((field) => [field, FIELD_RULES[field].noun])) as Readonly<Record<SceneField, string>>;

/** A declaration's value for one field, as the compare reads it (see {@link FIELD_RULES}). */
export function fieldValue(record: SceneMeta | undefined, field: SceneField): FieldValue {
  return record === undefined ? null : FIELD_RULES[field].read(record);
}

/** Whether two declarations agree on one field. */
function sameField(left: SceneMeta | undefined, right: SceneMeta | undefined, field: SceneField): boolean {
  return JSON.stringify(fieldValue(left, field)) === JSON.stringify(fieldValue(right, field));
}

/** The fields two declarations disagree on, in {@link SCENE_FIELDS} order. */
function changedFields(left: SceneMeta | undefined, right: SceneMeta | undefined): SceneField[] {
  return SCENE_FIELDS.filter((field) => !sameField(left, right, field));
}

/** The scenes whose declaration differs between two copies of the project, in id order: the batch touched these. */
export function declarationChanges(
  before: Readonly<Record<string, SceneMeta>>,
  after: Readonly<Record<string, SceneMeta>>,
): string[] {
  const ids = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...ids].filter((id) => changedFields(before[id], after[id]).length > 0).sort();
}

/** The scenes whose parent or position differs between two copies of the tree, in tree order: the batch moved these. */
export function movedSince(before: ReadonlyMap<string, TreePlace>, tree: readonly TreeNode[]): string[] {
  return tree.filter((node) => {
    const place = before.get(node.id);
    return place !== undefined && (place.parentId !== node.parentId || place.order !== node.order);
  }).map((node) => node.id);
}

/** Every node's place, for the before-image of a batch's moves. */
export function placesOf(tree: readonly TreeNode[]): Map<string, TreePlace> {
  return new Map(tree.map((node) => [node.id, { parentId: node.parentId, order: node.order }]));
}

/** Puts back what a batch changed in the session's copy: the declarations it changed and the places of the nodes it moved. */
export function takeBack(
  sceneMeta: Record<string, SceneMeta>,
  tree: readonly TreeNode[],
  heldMeta: Readonly<Record<string, SceneMeta>>,
  heldPlaces: ReadonlyMap<string, TreePlace>,
  declarations: readonly string[],
  moves: readonly string[],
): void {
  for (const nodeId of declarations) {
    const held = heldMeta[nodeId];
    if (held === undefined) delete sceneMeta[nodeId];
    else sceneMeta[nodeId] = structuredClone(held);
  }
  for (const nodeId of moves) {
    const node = tree.find((candidate) => candidate.id === nodeId);
    const place = heldPlaces.get(nodeId);
    if (node !== undefined && place !== undefined) {
      node.parentId = place.parentId;
      node.order = place.order;
    }
  }
}

/** How a value reads in words, for a conflict: days, durations, modes and parts as a writer says them. */
function wordsOf(field: SceneField, value: FieldValue, names: Names): string {
  const rule = FIELD_RULES[field];
  return value === null ? rule.none : rule.words(value, names);
}

/**
 * The scenes and fields where the folder disagrees with what this host proposed, for the scenes a batch changes. Only the fields the
 * batch changes are compared: the app is free to have set a scene's point of view while the batch sets its day, and that is a merge.
 */
export function declarationClashes(
  held: Readonly<Record<string, SceneMeta>>,
  next: Readonly<Record<string, SceneMeta>>,
  disk: Readonly<Record<string, SceneMeta>>,
  titles: ReadonlyMap<string, string>,
  entryNames: ReadonlyMap<string, string>,
): SceneClash[] {
  const names: Names = { titles, entryNames };
  const clashes: SceneClash[] = [];
  for (const nodeId of declarationChanges(held, next)) {
    const changed = changedFields(held[nodeId], next[nodeId]);
    // A story part and the main-story mark are one decision (they exclude each other), so a batch that writes either is compared on
    // both: an app-side mark is not silently dropped by a batch-declared part, nor an app-side part by a batch-written mark.
    const compared = changed.some((field) => field === 'storyPart' || field === 'mainStory')
      ? SCENE_FIELDS.filter((field) => changed.includes(field) || field === 'storyPart' || field === 'mainStory')
      : changed;
    for (const field of compared) {
      if (sameField(disk[nodeId], held[nodeId], field)) continue;
      clashes.push({
        nodeId,
        title: titles.get(nodeId) ?? nodeId,
        field,
        expected: wordsOf(field, fieldValue(held[nodeId], field), names),
        current: wordsOf(field, fieldValue(disk[nodeId], field), names),
      });
    }
  }
  return clashes;
}

/** The codex entry names of a manifest, by id, for the words a point of view is quoted by. */
export function entryNamesOf(manifest: Manifest): Map<string, string> {
  return new Map((manifest.codex ?? []).map((entry) => [entry.id, entry.name]));
}

/** The titles of a manifest's nodes, by id. */
export function titlesOf(manifest: Manifest): Map<string, string> {
  return new Map(manifest.tree.map((node) => [node.id, node.title]));
}

/**
 * The `coherence.json` a batch writes: `disk` (the file the folder holds now, with this host's own unsaved findings delta already
 * merged onto it) with, for exactly the scenes the batch changed, the **fields** the batch changed taken from `mine`.
 *
 * Every other part of `disk` is kept as it is, because a timeline batch changes none of it. The same holds inside a scene the batch
 * touched: a field the batch did not change (`held` and `mine` agree on it) keeps the folder's value. `declarationClashes` has
 * already refused a batch whose changed fields the app changed too.
 *
 * A story part and the main-story mark exclude each other (coherence.md §5.2.2): when the batch wrote one of them, the other is
 * dropped from the merged record. A scene whose merged record is empty loses its record entirely, as the store's apply does.
 */
export function declarationsWritten(
  disk: CoherenceFile,
  mine: CoherenceFile,
  changed: readonly string[],
  held: Readonly<Record<string, SceneMeta>>,
): CoherenceFile {
  const written: CoherenceFile = structuredClone(disk);
  for (const nodeId of changed) {
    const to = mine.sceneMeta[nodeId];
    const record: Record<string, unknown> = structuredClone((written.sceneMeta[nodeId] ?? {}) as Record<string, unknown>);
    const proposed = (to ?? {}) as Record<string, unknown>;
    const fields = changedFields(held[nodeId], to);
    for (const field of fields) {
      if (fieldValue(to, field) === null) delete record[field];
      else record[field] = structuredClone(proposed[field]);
    }
    if (fields.includes('storyPart') && record['storyPart'] !== undefined) delete record['mainStory'];
    if (fields.includes('mainStory') && record['mainStory'] === true) delete record['storyPart'];
    if (Object.keys(record).length === 0) delete written.sceneMeta[nodeId];
    else written.sceneMeta[nodeId] = record as SceneMeta;
  }
  return written;
}

/**
 * What the folder holds for the scenes and nodes a batch changed, read from the files as they are now.
 *
 * A scene the batch cleared has no declaration and reads as undated, `linear`, with no point of view; its effective part is the
 * nearest declaration above it or the main story, as the app and the checks compute it. A node that is no longer in the tree is
 * left out of `moved` rather than reported at a place it does not hold: the read-back says what is there, not what was meant.
 */
export function readbackOf(
  manifest: Manifest,
  file: CoherenceFile,
  scenes: readonly string[],
  moved: readonly string[],
): TimelineReadback {
  const titles = titlesOf(manifest);
  const parts = effectiveStoryParts(manifest.tree, file.sceneMeta);
  const siblings = new Map<string, TreeNode[]>();
  for (const node of manifest.tree) {
    const key = node.parentId ?? '';
    const list = siblings.get(key) ?? [];
    list.push(node);
    siblings.set(key, list);
  }
  const readScenes: SceneReadback[] = [];
  for (const nodeId of scenes) {
    const title = titles.get(nodeId);
    if (title === undefined) continue;
    const record = file.sceneMeta[nodeId];
    readScenes.push({
      nodeId,
      title,
      dayOffset: fieldValue(record, 'dayOffset') as number | null,
      durationDays: fieldValue(record, 'durationDays') as number | null,
      timelineMode: String(fieldValue(record, 'timelineMode') ?? 'linear'),
      pov: fieldValue(record, 'pov') as string | null,
      storyPart: parts.get(nodeId) ?? 'main',
    });
  }
  const readMoved: MoveReadback[] = [];
  for (const nodeId of moved) {
    const node = manifest.tree.find((candidate) => candidate.id === nodeId);
    if (node === undefined || node.parentId === null) continue;
    const list = (siblings.get(node.parentId) ?? []).slice().sort((a, b) => a.order - b.order);
    readMoved.push({
      nodeId,
      title: node.title,
      parentId: node.parentId,
      parentTitle: titles.get(node.parentId) ?? node.parentId,
      index: list.findIndex((sibling) => sibling.id === nodeId),
    });
  }
  return { scenes: readScenes, moved: readMoved };
}
