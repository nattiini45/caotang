/**
 * The timeline view's remembered state: the axis, group-by, zoom, scope, gap compression, overlays and agenda flag a project
 * remembers in memory, the zoom tables for each axis, and the rule for switching axis. Part of the timeline model
 * (timeline-model.ts); pure, with no storage and no React.
 */
import { defaultAxisFor, type LaneKey, type TimelineAxis, type Zoom } from '@caotang/timeline';

/* ------------------------------------------------------------------ *
 * View state: remembered per project, in memory, never a command
 * ------------------------------------------------------------------ */

export interface TimelineOverlays {
  /** `after` arrows; a violated one is drawn as an error. */
  readonly after: boolean;
  readonly thread: boolean;
  /** Pair connectors and gap bands of open findings. */
  readonly findings: boolean;
  /** The subway overlay: one polyline per character lane. */
  readonly presence: boolean;
}

export interface TimelineViewState {
  readonly axis: TimelineAxis;
  readonly groupBy: LaneKey;
  readonly zoom: Zoom;
  /** A folder id: only the scenes under it. `null` is the whole manuscript. */
  readonly scope: string | null;
  readonly compressGaps: boolean;
  readonly overlays: TimelineOverlays;
  /** The timeline marks and scrolls to the scene the editor has open (§4.6). */
  readonly followEditor: boolean;
  /** `true` or `false` once the writer has chosen; `null` leaves it to forced colours and reduced motion. */
  readonly agenda: boolean | null;
}

export const STORY_ZOOMS: readonly Zoom[] = ['day', 'week', 'month', 'fit'];
export const NARRATIVE_ZOOMS: readonly Zoom[] = ['scene', 'chapter', 'act'];

export function zoomsOf(axis: TimelineAxis): readonly Zoom[] {
  return axis === 'narrative' ? NARRATIVE_ZOOMS : STORY_ZOOMS;
}

/** What a zoom shows as blocks (timeline.md §3.1): Day and Week keep scenes, Month and Chapter are chapters, Fit and Act are acts. */
export type ZoomLevel = 'scene' | 'chapter' | 'act';

const LEVEL_OF_ZOOM: Readonly<Record<Zoom, ZoomLevel>> = { day: 'scene', week: 'scene', scene: 'scene', month: 'chapter', chapter: 'chapter', fit: 'act', act: 'act' };

/** The story-axis zoom that shows a level; on the narrative axis the level is its own zoom. */
const STORY_ZOOM_OF_LEVEL: Readonly<Record<ZoomLevel, Zoom>> = { scene: 'day', chapter: 'month', act: 'fit' };

export function levelOfZoom(zoom: Zoom): ZoomLevel {
  return LEVEL_OF_ZOOM[zoom];
}

/** The zoom an axis uses to show the same level, so a switch between axes keeps what the writer was looking at. */
export function zoomForAxis(axis: TimelineAxis, zoom: Zoom): Zoom {
  if (zoomsOf(axis).includes(zoom)) return zoom;
  const level = levelOfZoom(zoom);
  return axis === 'narrative' ? level : STORY_ZOOM_OF_LEVEL[level];
}

export function defaultZoom(axis: TimelineAxis): Zoom {
  return axis === 'narrative' ? 'scene' : 'day';
}

/** One step in or out through the axis's zooms, clamped at the ends. */
export function stepZoom(axis: TimelineAxis, zoom: Zoom, direction: 'in' | 'out'): Zoom {
  const zooms = zoomsOf(axis);
  const at = zooms.indexOf(zoom);
  if (at === -1) return defaultZoom(axis);
  const next = direction === 'in' ? at - 1 : at + 1;
  return zooms[Math.min(zooms.length - 1, Math.max(0, next))] ?? zoom;
}

/** §3.3: the story axis when at least half the scenes have a day, the narrative axis otherwise, decided once per project. */
export function initialViewState(share: number): TimelineViewState {
  const axis = defaultAxisFor({ share });
  return {
    axis,
    groupBy: 'none',
    zoom: defaultZoom(axis),
    scope: null,
    compressGaps: true,
    overlays: { after: true, thread: false, findings: true, presence: false },
    followEditor: true,
    agenda: null,
  };
}

const remembered = new Map<string, TimelineViewState>();

export function rememberedViewState(projectId: string): TimelineViewState | undefined {
  return remembered.get(projectId);
}

export function rememberViewState(projectId: string, state: TimelineViewState): void {
  remembered.set(projectId, state);
}

/** Switching axis keeps the zoom's level, drops a group-by the axis cannot show, and keeps scope and overlays. */
export function withAxis(state: TimelineViewState, axis: TimelineAxis): TimelineViewState {
  return { ...state, axis, zoom: zoomForAxis(axis, state.zoom) };
}
