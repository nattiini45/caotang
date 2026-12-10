/** The reading-range aggregates of timeline.md §3.4: part zones, folder bands, part runs and the semantic-zoom blocks. */

import { isDayOffset } from '@caotang/bus';
import { windowOf, type SceneMeta } from '@caotang/coherence';
import type { TreeNode } from '@caotang/store';

import { MANUSCRIPT_ROOT, extentOf, type Scene } from './build-scene.js';
import { PART_ORDER, PART_RANK, type AggregateBlock, type FolderBand, type PartRun, type PartZone, type SemanticLevel, type StoryPart } from './model.js';

export function zonesOf(scenes: readonly Scene[]): PartZone[] {
  const zones: PartZone[] = [];
  for (const part of PART_ORDER) {
    const mine = scenes.filter((scene) => scene.part === part);
    if (mine.length === 0) continue;
    const zone: PartZone = {
      part,
      firstReading: mine[0]?.readingIndex as number,
      lastReading: mine[mine.length - 1]?.readingIndex as number,
      count: mine.length,
    };
    const { start, end } = extentOf(mine);
    if (start !== undefined) zone.startDay = start;
    if (end !== undefined) zone.endDay = end;
    zones.push(zone);
  }
  return zones;
}

/** A band per folder that holds scenes, in binder order, with the folder's own declared span when it has one. */
export function bandsOf(
  scenes: readonly Scene[],
  folderNodes: readonly TreeNode[],
  nodes: ReadonlyMap<string, TreeNode>,
  sceneMeta: Readonly<Record<string, SceneMeta>>,
  parts: ReadonlyMap<string, StoryPart>,
): FolderBand[] {
  const bandAt = new Map<string, FolderBand>();
  for (const scene of scenes) {
    scene.ancestors.forEach((folderId, depth) => {
      const band = bandAt.get(folderId);
      if (band !== undefined) {
        band.lastReading = scene.readingIndex;
        band.count += 1;
        return;
      }
      const folder = nodes.get(folderId) as TreeNode;
      const meta = sceneMeta[folderId] ?? {};
      const start = isDayOffset(meta.dayOffset) ? meta.dayOffset : undefined;
      bandAt.set(folderId, {
        nodeId: folderId,
        title: folder.title,
        parentId: folder.parentId,
        depth,
        part: parts.get(folderId) ?? 'main',
        firstReading: scene.readingIndex,
        lastReading: scene.readingIndex,
        count: 1,
        ...(start !== undefined ? { start, end: windowOf(start, meta.durationDays).end } : {}),
      });
    });
  }
  return folderNodes.map((folder) => bandAt.get(folder.id)).filter((band): band is FolderBand => band !== undefined);
}

/** Runs of consecutive reading slots in one declared part other than the main story. */
export function partRunsOf(scenes: readonly Scene[]): PartRun[] {
  const runs: PartRun[] = [];
  for (const scene of scenes) {
    const run = runs[runs.length - 1];
    if (scene.part === 'main') continue;
    if (run !== undefined && run.part === scene.part && run.lastReading === scene.readingIndex - 1) {
      run.lastReading = scene.readingIndex;
      run.count += 1;
    } else {
      runs.push({ part: scene.part, firstReading: scene.readingIndex, lastReading: scene.readingIndex, count: 1 });
    }
  }
  return runs;
}

/** Semantic zoom: chapters are the nearest folder, acts the top-level folder under the manuscript root. */
export function blocksOf(scenes: readonly Scene[], level: SemanticLevel, nodes: ReadonlyMap<string, TreeNode>): AggregateBlock[] {
  if (level === 'scene') return [];
  const groups = new Map<string, { folderId: string; members: Scene[] }>();
  for (const scene of scenes) {
    const folderId = level === 'act' ? (scene.ancestors[0] ?? scene.parentId ?? MANUSCRIPT_ROOT) : (scene.parentId ?? MANUSCRIPT_ROOT);
    const id = `block:${level}:${scene.part}:${folderId}`;
    const group = groups.get(id);
    if (group === undefined) groups.set(id, { folderId, members: [scene] });
    else group.members.push(scene);
  }
  const blocks: AggregateBlock[] = [];
  for (const [id, { folderId, members }] of groups) {
    const first = members[0] as Scene;
    const { start, end } = extentOf(members);
    blocks.push({
      id,
      nodeId: folderId,
      label: nodes.get(folderId)?.title ?? folderId,
      part: first.part,
      level,
      count: members.length,
      firstReading: first.readingIndex,
      lastReading: (members[members.length - 1] as Scene).readingIndex,
      openFindings: new Set(members.flatMap((scene) => scene.findings.map((finding) => finding.id))).size,
      ...(start !== undefined ? { start } : {}),
      ...(end !== undefined ? { end } : {}),
    });
  }
  return blocks.sort((a, b) => PART_RANK[a.part] - PART_RANK[b.part] || a.firstReading - b.firstReading);
}
