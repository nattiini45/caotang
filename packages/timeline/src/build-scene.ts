/**
 * The scenes every phase of `buildTimeline` reads (timeline.md §3): manuscript documents in binder order, narrowed to the
 * scope, with the declared-span and ordering helpers the phases share.
 */

import { isDayOffset } from '@caotang/bus';
import { isArchived, windowOf, type CoherenceFile, type SceneMeta } from '@caotang/coherence';
import type { ProjectState, TreeNode } from '@caotang/store';

import { adapterFor, attachmentsOf, unitOf, type MediaContext, type StripDraft } from './media.js';
import { knownMode } from './mode-render.js';
import { PART_RANK, type FindingRef, type MeasureUnit, type MediaLink, type Medium, type StoryPart, type TimelineItem, type TimelineMode } from './model.js';

export const MANUSCRIPT_ROOT = 'manuscript';

export interface Scene {
  node: TreeNode;
  id: string;
  parentId: string | null;
  /** Folder ids above the scene, nearest last. */
  ancestors: readonly string[];
  part: StoryPart;
  meta: SceneMeta;
  readingIndex: number;
  day?: number;
  end?: number;
  duration?: number;
  mode: TimelineMode;
  medium: Medium;
  label: string;
  measure: number;
  unit: MeasureUnit;
  /** What the other media hang on the scene (§9.3): a glyph, declared links, and strips under it. */
  glyph: string;
  links: MediaLink[];
  strips: StripDraft[];
  findings: FindingRef[];
}

/** A node's declared span: the day when it is a valid offset, with its window's end, and a whole-day duration. */
export function declaredSpan(meta: SceneMeta): { day?: number; end?: number; duration?: number } {
  const day = isDayOffset(meta.dayOffset) ? meta.dayOffset : undefined;
  const duration = typeof meta.durationDays === 'number' && Number.isInteger(meta.durationDays) && meta.durationDays >= 0 ? meta.durationDays : undefined;
  return {
    ...(day !== undefined ? { day, end: windowOf(day, duration).end } : {}),
    ...(duration !== undefined ? { duration } : {}),
  };
}

/** The first day and the exclusive end of the dated scenes among `scenes`; both absent when none is dated. */
export function extentOf(scenes: readonly Scene[]): { start?: number; end?: number } {
  const extent: { start?: number; end?: number } = {};
  for (const scene of scenes) {
    if (scene.day === undefined || scene.end === undefined) continue;
    if (extent.start === undefined || scene.day < extent.start) extent.start = scene.day;
    if (extent.end === undefined || scene.end > extent.end) extent.end = scene.end;
  }
  return extent;
}

/** The head of the canonical order (§3.1): part, dated before undated, then day. */
export function byPartThenDay(a: TimelineItem, b: TimelineItem): number {
  return PART_RANK[a.part] - PART_RANK[b.part] || (a.start === undefined ? 1 : 0) - (b.start === undefined ? 1 : 0) || (a.start ?? 0) - (b.start ?? 0);
}

export interface SceneInput {
  state: ProjectState;
  file: CoherenceFile;
  /** Children in sibling order. */
  children: ReadonlyMap<string, readonly TreeNode[]>;
  parts: ReadonlyMap<string, StoryPart>;
  media: MediaContext;
  findings: ReadonlyMap<string, FindingRef[]>;
  scope: string | undefined;
}

export interface CollectedScenes {
  scenes: Scene[];
  /** Every folder in the manuscript, in binder order. */
  folderNodes: TreeNode[];
  /** Folders in scope that may carry strips of their own, as a comic book written from its pages does. */
  hostFolders: TreeNode[];
}

/** The scenes in reading order: manuscript documents in binder order, unarchived and in scope, as the snapshot reads them. */
export function collectScenes(input: SceneInput): CollectedScenes {
  const { state, file, children, parts, media, findings, scope } = input;
  const out: CollectedScenes = { scenes: [], folderNodes: [], hostFolders: [] };
  const inScope = (node: TreeNode, ancestors: readonly string[]): boolean =>
    scope === undefined || scope === MANUSCRIPT_ROOT || node.id === scope || ancestors.includes(scope);

  const visit = (node: TreeNode, ancestors: readonly string[], inManuscript: boolean): void => {
    if (node.type === 'document') {
      if (!inManuscript || isArchived(node) || !inScope(node, ancestors)) return;
      const meta = file.sceneMeta[node.id] ?? {};
      const adapter = adapterFor(node);
      const attached = attachmentsOf(node, state, media);
      out.scenes.push({
        node,
        id: node.id,
        parentId: node.parentId,
        ancestors,
        part: parts.get(node.id) ?? 'main',
        meta,
        readingIndex: out.scenes.length,
        mode: knownMode(meta.timelineMode),
        medium: adapter.medium,
        label: adapter.label(node, state),
        measure: adapter.measure(node, state),
        unit: unitOf(adapter, node, state),
        glyph: attached.glyph,
        links: attached.links,
        strips: attached.strips,
        findings: findings.get(node.id) ?? [],
        ...declaredSpan(meta),
      });
      return;
    }
    const member = inManuscript || node.id === MANUSCRIPT_ROOT;
    // The manuscript root is where the book starts, not a folder in it: no band, and not an act or a chapter.
    const isRoot = node.id === MANUSCRIPT_ROOT;
    if (node.type === 'folder' && member && !isRoot) {
      out.folderNodes.push(node);
      if (inScope(node, ancestors)) out.hostFolders.push(node);
    }
    const inner = node.type === 'folder' && !isRoot ? [...ancestors, node.id] : ancestors;
    for (const child of children.get(node.id) ?? []) visit(child, inner, member);
  };
  for (const top of state.manifest.tree) if (top.parentId === null) visit(top, [], false);
  return out;
}
