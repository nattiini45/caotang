/**
 * `buildTimeline` — the pure layout of [timeline.md §3](../../../docs/architecture/timeline.md).
 *
 * A project and its `coherence.json` go in; a `TimelineModel` in canonical logical order comes out. Nothing is inferred:
 * a day, a part, a lane or an `after` link is read from a declaration, never from a title, the binder position or the
 * text. A scene with no `dayOffset` stays undated and goes to the shelf. Each phase is its own `build-*` module.
 */

import {
  effectiveStoryParts,
  entriesOf,
  isArchived,
  resolveMentions,
  type CoherenceFile,
} from '@caotang/coherence';
import { directionOf } from '@caotang/i18n';
import type { CodexEntry, ProjectState, TreeNode } from '@caotang/store';

import { buildStoryAxis, pxPerDayOf, segmentIndexOf, semanticLevelOf } from './axis.js';
import { bandsOf, blocksOf, partRunsOf, zonesOf } from './build-bands.js';
import { appearancesOf, connectorsOf } from './build-connectors.js';
import { indexFindings } from './build-findings.js';
import { packSameDay, placeItems } from './build-lanes.js';
import { MANUSCRIPT_ROOT, declaredSpan, extentOf, type Scene } from './build-scene.js';
import { buildStrips } from './build-strips.js';
import { dayLens } from './day-lens.js';
import { ENGLISH_LABELS } from './labels.js';
import { adapterFor, attachmentsOf, createMediaContext, unitOf } from './media.js';
import { knownMode } from './mode-render.js';
import {
  MEDIUM_ORDER,
  PART_RANK,
  PRESENCE_DEFAULT_LIMIT,
  WORDS_PER_UNIT,
  type AxisModel,
  type Medium,
  type TimelineItem,
  type TimelineModel,
  type TimelineOptions,
} from './model.js';
import { buildShelf, findCycles } from './shelf.js';
import { pushTo, uniq } from './util.js';

function sortedChildren(tree: readonly TreeNode[]): Map<string, TreeNode[]> {
  const children = new Map<string, TreeNode[]>();
  for (const node of tree) if (node.parentId !== null) pushTo(children, node.parentId, node);
  for (const list of children.values()) list.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return children;
}

export function buildTimeline(state: ProjectState, file: CoherenceFile, opts: TimelineOptions): TimelineModel {
  const axisKind = opts.axis;
  const groupBy = opts.groupBy ?? 'none';
  const zoom = opts.zoom ?? (axisKind === 'narrative' ? 'scene' : 'day');
  const lens = opts.lens ?? dayLens;
  const labels = opts.labels ?? ENGLISH_LABELS;
  const compress = opts.compressGaps ?? true;
  const level = semanticLevelOf(zoom);
  const tree = state.manifest.tree;
  const nodes = new Map<string, TreeNode>();
  for (const node of tree) nodes.set(node.id, node);
  const entries = entriesOf(state);
  const entryById = new Map<string, CodexEntry>();
  entries.forEach((entry) => entryById.set(entry.id, entry));
  const nameOf = (id: string): string => entryById.get(id)?.name ?? id;

  const parts = effectiveStoryParts(tree, file.sceneMeta);
  const children = sortedChildren(tree);
  const media = createMediaContext({ tree, sceneMeta: file.sceneMeta, nodes, children });
  const findings = indexFindings(file, (opts.findings ?? 'open') === 'open');

  // The scenes: manuscript documents in binder order, narrowed to the scope, as the snapshot reads them.
  const scenes: Scene[] = [];
  const folderNodes: TreeNode[] = [];
  /** Folders in scope that may carry strips of their own, as a comic book written from its pages does. */
  const hostFolders: TreeNode[] = [];
  const scope = opts.scope;
  const inScope = (node: TreeNode, ancestors: readonly string[]): boolean =>
    scope === undefined || scope === MANUSCRIPT_ROOT || node.id === scope || ancestors.includes(scope);

  const visit = (node: TreeNode, ancestors: readonly string[], inManuscript: boolean): void => {
    if (node.type === 'document') {
      if (!inManuscript || isArchived(node) || !inScope(node, ancestors)) return;
      const meta = file.sceneMeta[node.id] ?? {};
      const adapter = adapterFor(node);
      const attached = attachmentsOf(node, state, media);
      scenes.push({
        node,
        id: node.id,
        parentId: node.parentId,
        ancestors,
        part: parts.get(node.id) ?? 'main',
        meta,
        readingIndex: scenes.length,
        mode: knownMode(meta.timelineMode),
        medium: adapter.medium,
        label: adapter.label(node, state),
        measure: adapter.measure(node, state),
        unit: unitOf(adapter, node, state),
        glyph: attached.glyph,
        links: attached.links,
        strips: attached.strips,
        findings: findings.byDoc.get(node.id) ?? [],
        ...declaredSpan(meta),
      });
      return;
    }
    const member = inManuscript || node.id === MANUSCRIPT_ROOT;
    // The manuscript root is where the book starts, not a folder in it: no band, and not an act or a chapter.
    const isRoot = node.id === MANUSCRIPT_ROOT;
    if (node.type === 'folder' && member && !isRoot) {
      folderNodes.push(node);
      if (inScope(node, ancestors)) hostFolders.push(node);
    }
    const inner = node.type === 'folder' && !isRoot ? [...ancestors, node.id] : ancestors;
    for (const child of children.get(node.id) ?? []) visit(child, inner, member);
  };
  for (const top of tree) if (top.parentId === null) visit(top, [], false);

  const byId = new Map<string, Scene>();
  for (const scene of scenes) byId.set(scene.id, scene);
  const scheduled = scenes.filter((scene) => scene.day !== undefined);

  /** Every scene's `after` targets that are scenes here; the edges keep only the scenes that have some. */
  const afterAll = new Map<string, string[]>();
  const afterEdges = new Map<string, string[]>();
  for (const scene of scenes) {
    const targets = uniq(scene.meta.after).filter((target) => byId.has(target));
    afterAll.set(scene.id, targets);
    if (targets.length > 0) afterEdges.set(scene.id, targets);
  }
  const cyclic = findCycles(afterEdges);

  // Detected mentions are opt-in, and only counted by a detector or cache the caller supplied.
  let hits: ReadonlyMap<string, ReadonlyMap<string, number>> | undefined;
  if (opts.includeDetectedMentions === true && (opts.detector !== undefined || opts.mentions !== undefined) && (groupBy === 'character' || groupBy === 'location')) {
    hits = resolveMentions(
      scenes.map((scene) => ({ docId: scene.id, body: state.documents.get(scene.id)?.body ?? '', revision: state.documents.get(scene.id)?.revision ?? 0, ...(scene.node.kind !== undefined ? { kind: scene.node.kind } : {}) })),
      entries,
      opts.mentions,
      opts.detector,
    ).hits;
  }

  const { items, lanes, hostOf } = placeItems({
    groupBy,
    labels,
    nodes,
    entries,
    nameOf,
    hits,
    scenes,
    byId,
    parts,
    main: extentOf(scenes.filter((scene) => scene.part === 'main')),
    overlapPartners: findings.overlapPartners,
    cyclic,
    lens,
  });
  const simultaneous = axisKind === 'narrative' ? [] : packSameDay(items, lanes);

  // The canonical order: part, dated before undated, day, reading index, lane.
  const laneIndex = new Map<string, number>();
  lanes.forEach((lane, at) => laneIndex.set(lane.id, at));
  items.sort(
    (a, b) =>
      PART_RANK[a.part] - PART_RANK[b.part] ||
      (a.start === undefined ? 1 : 0) - (b.start === undefined ? 1 : 0) ||
      (a.start ?? 0) - (b.start ?? 0) ||
      a.readingIndex - b.readingIndex ||
      (laneIndex.get(a.lane) as number) - (laneIndex.get(b.lane) as number),
  );

  // Axis. One scale for the slots: a scope that counts words and pages together is read in words-equivalent, and a scope
  // that counts one unit is left as it is.
  const pxPerDay = pxPerDayOf(zoom);
  const mixedUnits = new Set(scenes.map((scene) => scene.unit)).size > 1;
  const measures = scenes.map((scene) => (mixedUnits ? scene.measure * WORDS_PER_UNIT[scene.unit] : scene.measure));
  const measureUnit: AxisModel['measureUnit'] = mixedUnits ? 'words-equivalent' : scenes[0]?.unit;
  const measured = measureUnit === undefined ? {} : { measureUnit };
  let axis: AxisModel;
  if (axisKind === 'narrative') {
    axis = { kind: 'narrative', segments: [], breaks: [], folds: [], ticks: [], measures, ...measured, pxPerDay };
  } else {
    const axisScenes = scheduled.map((scene) => ({
      nodeId: scene.id,
      part: scene.part,
      start: scene.day as number,
      end: scene.end as number,
      mode: scene.mode,
      readingIndex: scene.readingIndex,
    }));
    const built = buildStoryAxis({ scenes: axisScenes, compress, lens, labels, pxPerDay, gapFindings: findings.gaps });
    axis = { kind: axisKind, ...built, measures, ...measured, pxPerDay };
    for (const item of items) {
      if (item.start !== undefined) {
        const at = segmentIndexOf(axis.segments, item.part, item.start);
        if (at >= 0) item.segment = at;
      }
    }
  }

  const strips = buildStrips({ state, file, scenes, hostOf, hostFolders, parts, media });

  // The shelf: undated scenes, sequenced by `after` where they have it.
  const datedEarliest = new Map<string, number>();
  for (const scene of scheduled) datedEarliest.set(scene.id, (scene.day as number) + (scene.duration ?? 0));
  const undated = new Map<string, TimelineItem>();
  for (const item of items) if (item.start === undefined && !undated.has(item.nodeId)) undated.set(item.nodeId, item);
  const unscheduled = buildShelf({
    undated: [...undated.values()].sort((a, b) => a.readingIndex - b.readingIndex),
    after: afterAll,
    datedEarliest,
    cyclic,
    lens,
    labels,
  });

  const language = state.manifest.project.language;
  const characters = new Set(scenes.flatMap((scene) => uniq(scene.meta.expectedPresent)));
  const present = new Set<Medium>();
  for (const scene of scenes) {
    present.add(scene.medium);
    for (const link of scene.links) if (link.medium === 'dialogue' && link.broken !== true) present.add('dialogue');
  }
  for (const strip of strips) present.add(strip.medium);

  return {
    axis,
    items,
    strips,
    lanes,
    zones: zonesOf(scenes),
    connectors: connectorsOf({ axis: axisKind, groupBy, scenes, byId, items, lanes, afterEdges, cyclic, pairs: findings.pairs }),
    unscheduled,
    bands: bandsOf(scenes, folderNodes, nodes, file.sceneMeta, parts),
    partRuns: partRunsOf(scenes),
    blocks: blocksOf(scenes, level, nodes),
    appearances: appearancesOf(scheduled, nameOf),
    simultaneous,
    direction: language === undefined || language === '' ? 'ltr' : directionOf(language),
    options: { axis: axisKind, groupBy, zoom, level, ...(scope !== undefined ? { scope } : {}), compressGaps: compress },
    stats: {
      scenes: scenes.length,
      scheduled: scheduled.length,
      share: scenes.length === 0 ? 0 : scheduled.length / scenes.length,
      characters: characters.size,
      presenceDefaultOn: characters.size <= PRESENCE_DEFAULT_LIMIT,
      mediums: MEDIUM_ORDER.filter((medium) => present.has(medium)),
    },
  };
}

/** §3.3: the story axis when at least half the scenes have a day, the narrative axis otherwise. */
export function defaultAxisFor(stats: Pick<TimelineModel['stats'], 'share'>): 'story' | 'narrative' {
  return stats.share >= 0.5 ? 'story' : 'narrative';
}
