/**
 * Strips (timeline.md §9.3, §9.4). A strip under a scene takes that scene's day, part, mode, lane and slot, so it can never
 * disagree with its host; a strip with no scene (a comic book written from its pages) takes the book folder's own span and
 * part, and has no lane and no reading slot, because nothing declares either. They stay out of `items`.
 */

import type { CoherenceFile } from '@caotang/coherence';
import type { ProjectState, TreeNode } from '@caotang/store';

import { declaredSpan, type Scene } from './build-scene.js';
import { folderStripsOf, type MediaContext, type StripDraft } from './media.js';
import { glyphOf } from './mode-render.js';
import { PART_RANK, type StoryPart, type TimelineItem } from './model.js';

/** What a strip inherits from its host: the day, part, mode, lane and slot (§9.3). */
type StripBase = Pick<TimelineItem, 'key' | 'hostId' | 'nodeId' | 'part' | 'lane' | 'row' | 'readingIndex' | 'mode' | 'glyph' | 'folderId'> &
  Pick<Partial<TimelineItem>, 'start' | 'end' | 'dayOffset' | 'durationDays' | 'segment' | 'partNote' | 'partOverride'>;

const INHERITED = ['start', 'end', 'dayOffset', 'durationDays', 'segment', 'partNote', 'partOverride'] as const;

function stripOf(draft: StripDraft, base: StripBase): TimelineItem {
  const strip: TimelineItem = {
    ...base,
    findings: [],
    key: `${base.key}:${draft.kind}`,
    kind: draft.kind,
    medium: draft.medium,
    measure: draft.cells.length,
    measureUnit: draft.kind === 'shot-strip' ? 'shots' : 'pages',
    label: draft.label,
    a11yLabel: draft.label,
    title: draft.label,
    mediumGlyph: draft.glyph,
    sourceId: draft.sourceId,
    cells: draft.cells,
    open: draft.open,
  };
  if (draft.runtimeSec !== undefined) strip.runtimeSec = draft.runtimeSec;
  if (draft.unmeasured !== undefined) strip.unmeasured = draft.unmeasured;
  if (draft.direction !== undefined) strip.direction = draft.direction;
  if (draft.links !== undefined && draft.links.length > 0) strip.links = draft.links;
  return strip;
}

export interface StripInput {
  state: ProjectState;
  file: CoherenceFile;
  scenes: readonly Scene[];
  hostOf: ReadonlyMap<string, TimelineItem>;
  /** Folders in scope that may carry strips of their own. */
  hostFolders: readonly TreeNode[];
  parts: ReadonlyMap<string, StoryPart>;
  media: MediaContext;
}

export function buildStrips(input: StripInput): TimelineItem[] {
  const { state, file, scenes, hostOf, hostFolders, parts, media } = input;
  const strips: TimelineItem[] = [];
  for (const scene of scenes) {
    const host = hostOf.get(scene.id);
    if (host === undefined) continue;
    for (const draft of scene.strips) {
      const base: StripBase = {
        key: host.key,
        hostId: host.nodeId,
        nodeId: host.nodeId,
        part: host.part,
        lane: host.lane,
        row: host.row,
        readingIndex: host.readingIndex,
        mode: host.mode,
        glyph: host.glyph,
        folderId: host.folderId,
      };
      for (const key of INHERITED) if (host[key] !== undefined) Object.assign(base, { [key]: host[key] });
      strips.push(stripOf(draft, base));
    }
  }
  for (const folder of hostFolders) {
    for (const draft of folderStripsOf(folder, state, media)) {
      const { day, end, duration } = declaredSpan(file.sceneMeta[folder.id] ?? {});
      const base: StripBase = {
        key: `${folder.id}@`,
        nodeId: folder.id,
        hostId: folder.id,
        part: parts.get(folder.id) ?? 'main',
        lane: '',
        row: 0,
        readingIndex: -1,
        mode: 'linear',
        glyph: glyphOf('linear', day !== undefined),
        folderId: folder.parentId,
      };
      if (day !== undefined) {
        base.start = day;
        base.end = end;
        base.dayOffset = day;
      }
      if (duration !== undefined) base.durationDays = duration;
      strips.push(stripOf(draft, base));
    }
  }
  // A strip with no scene has no reading slot (-1) and follows the strips that do.
  const slot = (strip: TimelineItem): number => (strip.readingIndex < 0 ? Number.MAX_SAFE_INTEGER : strip.readingIndex);
  return strips.sort(
    (a, b) =>
      PART_RANK[a.part] - PART_RANK[b.part] ||
      (a.start === undefined ? 1 : 0) - (b.start === undefined ? 1 : 0) ||
      (a.start ?? 0) - (b.start ?? 0) ||
      slot(a) - slot(b) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}
