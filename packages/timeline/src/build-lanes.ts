/**
 * Lanes and items (timeline.md §3.5, §3.2): which lanes a scene sits in under each group-by, one item per scene and lane,
 * and same-day packing into rows and simultaneous stacks.
 */

import type { CodexEntry, TreeNode } from '@caotang/store';

import { MANUSCRIPT_ROOT, type Scene } from './build-scene.js';
import type { CalendarLens } from './calendar.js';
import type { TimelineLabels } from './labels.js';
import { MODE_LANE_ORDER, MODE_RENDER, glyphOf } from './mode-render.js';
import type { Lane, LaneKey, StoryPart, TimelineItem, TimelineModel } from './model.js';
import { packRows } from './packing.js';
import { pushTo, uniq } from './util.js';

const NONE_ORDER = Number.MAX_SAFE_INTEGER;

interface Member {
  id: string;
  key: LaneKey;
  label: string;
  value?: string;
  order: number;
  inferred: boolean;
}

export interface LaneInput {
  groupBy: LaneKey;
  labels: TimelineLabels;
  nodes: ReadonlyMap<string, TreeNode>;
  entries: readonly CodexEntry[];
  nameOf(id: string): string;
  /** Detected mentions by scene, when the caller opted in. */
  hits: ReadonlyMap<string, ReadonlyMap<string, number>> | undefined;
}

/** The lanes one scene sits in under `groupBy`; a scene with nothing to group by goes to that key's "none" lane. */
function laneMembers(input: LaneInput): (scene: Scene) => Member[] {
  const { labels, nodes, entries, nameOf, hits } = input;
  const codexIndex = new Map<string, number>();
  entries.forEach((entry, at) => codexIndex.set(entry.id, at));
  const orderOf = (id: string, fallback: number): number => codexIndex.get(id) ?? entries.length + fallback;
  const characters = entries.filter((entry) => entry.type === 'character');
  const locations = entries.filter((entry) => entry.type === 'location');
  const placesOf = new Map<string, CodexEntry[]>();
  for (const entry of locations) for (const attached of entry.attachments) pushTo(placesOf, attached, entry);
  let appearance = 0;

  const none = (key: LaneKey, label: string): Member[] => [{ id: `${key}:none`, key, label, order: NONE_ORDER, inferred: false }];
  /** Declared entries first, then the entries the scene only mentions, drawn hollow. */
  const codexLanes = (key: 'character' | 'location', scene: Scene, declared: readonly { id: string; label: string; order: number }[], pool: readonly CodexEntry[], noneLabel: string): Member[] => {
    const out: Member[] = declared.map(({ id, label, order }) => ({ id: `${key}:${id}`, key, label, value: id, order, inferred: false }));
    const seen = hits?.get(scene.id);
    if (seen !== undefined) {
      for (const entry of pool) {
        if ((seen.get(entry.id) ?? 0) > 0 && !declared.some((member) => member.id === entry.id)) {
          out.push({ id: `${key}:${entry.id}`, key, label: entry.name, value: entry.id, order: orderOf(entry.id, 0), inferred: true });
        }
      }
    }
    return out.length > 0 ? out : none(key, noneLabel);
  };

  const byKey: Readonly<Record<LaneKey, (scene: Scene) => Member[]>> = {
    none: () => [{ id: 'all', key: 'none', label: labels.lane.all, order: 0, inferred: false }],
    pov: (scene) => {
      const pov = scene.meta.pov;
      if (pov === undefined || pov === '') return none('pov', labels.lane.noPov);
      return [{ id: `pov:${pov}`, key: 'pov', label: nameOf(pov), value: pov, order: appearance++, inferred: false }];
    },
    character: (scene) => {
      const declared = uniq(scene.meta.expectedPresent).map((id) => ({ id, label: nameOf(id), order: orderOf(id, appearance++) }));
      return codexLanes('character', scene, declared, characters, labels.lane.noCharacter);
    },
    mode: (scene) => {
      const group = MODE_RENDER[scene.mode].laneGroup;
      return [{ id: `mode:${group}`, key: 'mode', label: labels.lane.modeGroup(group), value: group, order: MODE_LANE_ORDER.indexOf(group), inferred: false }];
    },
    folder: (scene) => {
      const parent = scene.parentId === null ? undefined : nodes.get(scene.parentId);
      const id = scene.parentId ?? MANUSCRIPT_ROOT;
      return [{ id: `folder:${id}`, key: 'folder', label: parent?.title ?? id, value: id, order: appearance++, inferred: false }];
    },
    location: (scene) => {
      const declared = (placesOf.get(scene.id) ?? []).map((entry) => ({ id: entry.id, label: entry.name, order: orderOf(entry.id, 0) }));
      return codexLanes('location', scene, declared, locations, labels.lane.noLocation);
    },
    thread: (scene) => {
      const handles = uniq((scene.meta.threads ?? []).map((thread) => thread.id));
      if (handles.length === 0) return none('thread', labels.lane.noThread);
      return handles.map((handle) => ({ id: `thread:${handle}`, key: 'thread' as const, label: handle, value: handle, order: appearance++, inferred: false }));
    },
  };
  return byKey[input.groupBy];
}

export interface ItemInput extends LaneInput {
  scenes: readonly Scene[];
  byId: ReadonlyMap<string, Scene>;
  parts: ReadonlyMap<string, StoryPart>;
  /** The main story's dated extent: a prologue or epilogue dated inside it carries a note. */
  main: { start?: number; end?: number };
  overlapPartners: ReadonlyMap<string, readonly string[]>;
  cyclic: ReadonlyMap<string, number>;
  lens: CalendarLens;
}

export interface PlacedItems {
  items: TimelineItem[];
  lanes: Lane[];
  /** The first item of each scene: the one its strips hang under when a scene sits in several lanes. */
  hostOf: Map<string, TimelineItem>;
}

/** One item per scene and lane, in reading order, and the lanes in their own order. */
export function placeItems(input: ItemInput): PlacedItems {
  const { scenes, byId, parts, main, nodes, nameOf, overlapPartners, cyclic, lens, labels } = input;
  const membersOf = laneMembers(input);
  const laneInfo = new Map<string, { member: Member; count: number; seq: number }>();
  const items: TimelineItem[] = [];
  const hostOf = new Map<string, TimelineItem>();
  const frames = scenes.filter((scene) => scene.mode === 'frame');
  const firstFrame = frames[0];
  const lastFrame = frames[frames.length - 1];

  for (const scene of scenes) {
    const scheduled = scene.day !== undefined;
    const parentPart = scene.parentId === null ? undefined : parts.get(scene.parentId);
    const partOverride = scene.meta.storyPart === undefined && scene.meta.mainStory === true && parentPart !== undefined && parentPart !== 'main';
    let partNote: 'dated-inside-main' | undefined;
    if (scene.day !== undefined) {
      if (scene.part === 'prologue' && main.start !== undefined && scene.day >= main.start) partNote = 'dated-inside-main';
      else if (scene.part === 'epilogue' && main.end !== undefined && scene.day < main.end) partNote = 'dated-inside-main';
    }
    const parent = scene.parentId === null ? undefined : nodes.get(scene.parentId);
    const pov = scene.meta.pov;
    const dayLabel = scene.day === undefined ? undefined : lens.label(scene.day, 'long');
    const a11yLabel = labels.itemName({
      title: scene.label,
      part: scene.part,
      partOverride,
      ...(dayLabel !== undefined ? { dayLabel } : {}),
      ...(scene.day !== undefined && scene.duration !== undefined && scene.duration > 0 ? { endLabel: lens.label(scene.day + scene.duration, 'long') } : {}),
      ...(scene.duration !== undefined ? { durationDays: scene.duration } : {}),
      mode: scene.mode,
      ...(pov !== undefined && pov !== '' ? { povName: nameOf(pov) } : {}),
      ...(parent?.type === 'folder' && !partOverride ? { folderTitle: parent.title } : {}),
      overlaps: (overlapPartners.get(scene.id) ?? []).map((id) => byId.get(id)?.label ?? id),
      openFindings: scene.findings.length,
      partNote: partNote !== undefined,
    });
    const render = MODE_RENDER[scene.mode];
    let bracket: TimelineItem['bracket'];
    if (render.bracket && firstFrame !== undefined && lastFrame !== undefined) {
      if (scene === firstFrame && scene === lastFrame) bracket = 'both';
      else if (scene === firstFrame) bracket = 'open';
      else if (scene === lastFrame) bracket = 'close';
    }

    for (const member of membersOf(scene)) {
      const known = laneInfo.get(member.id);
      if (known === undefined) laneInfo.set(member.id, { member, count: 1, seq: laneInfo.size });
      else known.count += 1;
      const item: TimelineItem = {
        key: `${scene.id}@${member.id}`,
        nodeId: scene.id,
        kind: 'scene',
        medium: scene.medium,
        part: scene.part,
        lane: member.id,
        row: 0,
        readingIndex: scene.readingIndex,
        measure: scene.measure,
        measureUnit: scene.unit,
        mode: scene.mode,
        glyph: glyphOf(scene.mode, scheduled),
        findings: scene.findings,
        label: scene.label,
        a11yLabel,
        title: scene.node.title,
        folderId: scene.parentId,
      };
      if (scene.day !== undefined && scene.end !== undefined) {
        item.start = scene.day;
        item.end = scene.end;
        item.dayOffset = scene.day;
        if (render.tether) item.tetherDay = scene.day;
      }
      if (scene.duration !== undefined) item.durationDays = scene.duration;
      if (partNote !== undefined) item.partNote = partNote;
      if (partOverride) item.partOverride = true;
      if (member.inferred) item.inferred = true;
      if (cyclic.has(scene.id)) item.inCycle = true;
      if (bracket !== undefined) item.bracket = bracket;
      if (pov !== undefined && pov !== '') item.pov = pov;
      if (scene.glyph !== '') item.mediumGlyph = scene.glyph;
      if (scene.links.length > 0) item.links = scene.links;
      if (!hostOf.has(scene.id)) hostOf.set(scene.id, item);
      items.push(item);
    }
  }

  const lanes: Lane[] = [...laneInfo.values()]
    .sort((a, b) => a.member.order - b.member.order || a.seq - b.seq)
    .map(({ member, count }) => ({
      id: member.id,
      key: member.key,
      label: member.label,
      ...(member.value !== undefined ? { value: member.value } : {}),
      rows: 1,
      count,
    }));
  return { items, lanes, hostOf };
}

/**
 * Same-day packing, per lane and per part zone: a start-sorted sweep with an interval-end min-heap. Sets each dated item's
 * row and its lane's row count, and stacks the stacked modes' same-day items into one column.
 */
export function packSameDay(items: readonly TimelineItem[], lanes: readonly Lane[]): TimelineModel['simultaneous'] {
  const laneById = new Map<string, Lane>();
  for (const lane of lanes) laneById.set(lane.id, lane);
  const groups = new Map<string, TimelineItem[]>();
  const stacks = new Map<string, TimelineItem[]>();
  for (const item of items) {
    if (item.start === undefined) continue;
    pushTo(groups, `${item.lane}|${item.part}`, item);
    if (MODE_RENDER[item.mode].stacked) pushTo(stacks, `simultaneous:${item.lane}:${item.part}:${item.start}`, item);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => (a.start as number) - (b.start as number) || a.readingIndex - b.readingIndex);
    const packed = packRows(list as { start: number; end: number }[]);
    const lane = laneById.get((list[0] as TimelineItem).lane) as Lane;
    if (packed.rowCount > lane.rows) lane.rows = packed.rowCount;
    list.forEach((item, at) => {
      item.row = packed.rows[at] as number;
    });
  }
  const simultaneous: TimelineModel['simultaneous'] = [];
  for (const [id, list] of stacks) {
    if (list.length < 2) continue;
    for (const item of list) item.group = id;
    const head = list[0] as TimelineItem;
    simultaneous.push({ id, part: head.part, day: head.start as number, keys: list.map((item) => item.key) });
  }
  return simultaneous;
}
