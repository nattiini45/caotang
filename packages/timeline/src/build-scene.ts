/** The scene record every phase of `buildTimeline` reads, and the declared-span helpers they share (timeline.md §3). */

import { isDayOffset } from '@caotang/bus';
import { windowOf, type SceneMeta } from '@caotang/coherence';
import type { TreeNode } from '@caotang/store';

import type { StripDraft } from './media.js';
import type { FindingRef, MeasureUnit, MediaLink, Medium, StoryPart, TimelineMode } from './model.js';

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
