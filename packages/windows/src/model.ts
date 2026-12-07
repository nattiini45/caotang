/**
 * The windowed desktop's layout as pure data (docs/architecture/window-manager.md §3). No DOM and no React: the app renders a
 * `Layout` and sends `WindowAction`s to {@link reduceLayout}. Rectangles are CSS pixels relative to the desktop, in logical
 * coordinates: `x` is measured from the inline-start edge, so a right-to-left desktop mirrors them when it paints (see geometry.ts).
 */

export type SurfaceKind =
  | 'document'
  | 'board'
  | 'timeline'
  | 'codex'
  | 'pictures'
  | 'sources'
  | 'binder'
  | 'inspector'
  | 'findings'
  | 'activity'
  | 'trace'
  | 'agent'
  | 'settings'
  | 'projects';

export const SURFACE_KINDS: readonly SurfaceKind[] = [
  'document',
  'board',
  'timeline',
  'codex',
  'pictures',
  'sources',
  'binder',
  'inspector',
  'findings',
  'activity',
  'trace',
  'agent',
  'settings',
  'projects',
];

export type WindowId = string;
export type NodeId = string;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
  w: number;
  h: number;
}

export type WindowState = 'normal' | 'minimised' | 'maximised' | 'snapped';

/** Logical snap zones: `start` is the inline-start side, which is the right in a right-to-left desktop. */
export type SnapZone =
  | 'start-half'
  | 'end-half'
  | 'start-third'
  | 'middle-third'
  | 'end-third'
  | 'top-start'
  | 'top-end'
  | 'bottom-start'
  | 'bottom-end'
  | 'start-main'
  | 'end-side';

export const SNAP_ZONES: readonly SnapZone[] = [
  'start-half',
  'end-half',
  'start-third',
  'middle-third',
  'end-third',
  'top-start',
  'top-end',
  'bottom-start',
  'bottom-end',
  'start-main',
  'end-side',
];

export type PresetId = 'side-by-side' | 'three-columns' | 'grid' | 'write-agent' | 'write-reference' | 'cascade' | 'single';

export const PRESETS: readonly PresetId[] = ['side-by-side', 'three-columns', 'grid', 'write-agent', 'write-reference', 'cascade', 'single'];

/** The tabs of a document window (W3): `tabs` in strip order, `active` is one of them. */
export interface DocTabs {
  tabs: NodeId[];
  active: NodeId;
}

export interface WindowRecord {
  id: WindowId;
  kind: SurfaceKind;
  key: string;
  rect: Rect;
  /** The rect before maximise or snap, which restore returns to. */
  restoreRect?: Rect;
  state: WindowState;
  snap?: SnapZone;
  /** Stacking order, higher on top; renormalised to 1..n by every action. */
  z: number;
  /** The state a minimised window restores to. */
  minimisedFrom?: Exclude<WindowState, 'minimised'>;
  alwaysOnTop?: boolean;
  /** Document windows only. */
  doc?: DocTabs;
}

export interface Layout {
  version: 1;
  /** In open order, which is also the DOM order the app renders (stable for screen readers). */
  windows: WindowRecord[];
  focused?: WindowId;
  preset?: PresetId;
  /** The highest document window number ever minted, so a closed window's id is never handed out again (a stale load can trust it). */
  documentSeq?: number;
  taskbar: { pinned: SurfaceKind[] };
}

export const LAYOUT_VERSION = 1;

export function emptyLayout(): Layout {
  return { version: 1, windows: [], taskbar: { pinned: [] } };
}

/** Minimum window sizes (§3.3 rule 2). */
export function minSize(kind: SurfaceKind): Size {
  if (kind === 'document') return { w: 360, h: 240 };
  if (kind === 'agent') return { w: 320, h: 320 };
  return { w: 280, h: 200 };
}

/** How much of a window's title bar stays on the desktop after any move or viewport change. */
export const REACHABLE = 48;
export const TITLE_BAR = 32;
/** A desktop narrower than this shows one surface at a time (§1 non-goals); presets that need columns fall back below it. */
export const THREE_COLUMN_MIN = 1280;
/** The mounted-editor cap (W9). */
export const EDITOR_CAP = 6;

export function windowId(kind: SurfaceKind, key: string): WindowId {
  return `${kind}:${key}`;
}
