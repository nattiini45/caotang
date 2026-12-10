/**
 * The surfaces the windowed desktop has as windows (window-manager.md §3.1, W-4): which kinds, in which order Start and the taskbar list
 * them, which saved windows a restore keeps, and which window a view or a sidebar tab chosen elsewhere opens. Pure, so the rules are
 * tested without a browser; the desktop (window-manager.tsx) draws them.
 */

import { emptyLayout, minSize, reduceLayout, windowId, type Layout, type Rect, type Size, type SurfaceKind, type WindowAction, type WindowRecord } from '@caotang/windows';

import type { CenterMode } from '../../Binder.js';
import type { RailTab } from '../regions.js';

/** Every kind the desktop opens, in Start's order: the views first, then the panels, then the agent. */
export const DESKTOP_KINDS = ['document', 'board', 'timeline', 'codex', 'pictures', 'sources', 'binder', 'inspector', 'findings', 'activity', 'trace', 'agent'] as const satisfies readonly SurfaceKind[];
export type DesktopKind = (typeof DESKTOP_KINDS)[number];

/** The kinds the taskbar always shows, open or closed, in its order (W-1); any other kind shows while its window is open. */
export const PINNED_KINDS = ['binder', 'document', 'inspector', 'agent'] as const satisfies readonly DesktopKind[];

/** The first document window: the page of the first arrangement. */
export const FIRST_DOCUMENT = windowId('document', '1');

export function isDesktopKind(kind: SurfaceKind): kind is DesktopKind {
  return (DESKTOP_KINDS as readonly SurfaceKind[]).includes(kind);
}

/** The one window of a kind (§3.3 rule 1: one window per id; a second open focuses it). Documents have many; this is the first. */
export function windowOf(kind: DesktopKind): string {
  return kind === 'document' ? FIRST_DOCUMENT : windowId(kind, 'main');
}

/** The kinds that also open one window per thing (§3.1, #1011): a codex entry, a board folder. */
export type PinnableKind = 'codex' | 'board';

/** A window pinned to one codex entry or one board folder, beside the `<kind>:main` window that follows the selection. */
export function pinnedWindow(kind: PinnableKind, key: string): string {
  return windowId(kind, key);
}

/** The entry or folder a window is pinned to, or `null` for every other window. */
export function pinnedOf(w: Pick<WindowRecord, 'id' | 'kind'>): { kind: PinnableKind; key: string } | null {
  if (w.kind !== 'codex' && w.kind !== 'board') return null;
  const key = w.id.slice(w.kind.length + 1);
  if (w.id !== windowId(w.kind, key) || key === 'main' || key === '') return null;
  return { kind: w.kind, key };
}

/** Opens a pinned window (at `rect`, else where the desktop puts a new one); a second open of the same entry or folder focuses it and restores it (§3.3 rule 1). */
export function pinAction(kind: PinnableKind, key: string, rect?: Rect): WindowAction {
  return { type: 'open', kind, key, ...(rect ? { rect } : {}) };
}

/** What a pinned window needs to stay: its codex entry, or its board folder. */
export interface PinnedExists {
  readonly entry: (id: string) => boolean;
  readonly folder: (id: string) => boolean;
}
const NOTHING: PinnedExists = { entry: () => false, folder: () => false };

function pinnedExists(pin: { kind: PinnableKind; key: string }, exists: PinnedExists): boolean {
  return pin.kind === 'codex' ? exists.entry(pin.key) : exists.folder(pin.key);
}

/**
 * Whether a saved window comes back on restore (§8): a kind the desktop has, under the id the desktop gives it, or a window pinned to a
 * codex entry or a board folder that still exists.
 */
export function keepsWindow(w: Pick<WindowRecord, 'id' | 'kind'>, exists: PinnedExists = NOTHING): boolean {
  if (!isDesktopKind(w.kind)) return false;
  if (w.kind === 'document' || w.id === windowOf(w.kind)) return true;
  const pin = pinnedOf(w);
  return pin !== null && pinnedExists(pin, exists);
}

/** The open pinned windows whose entry or folder is gone, which the desktop closes as a deleted scene closes its tab. */
export function goneWindows(windows: readonly Pick<WindowRecord, 'id' | 'kind'>[], exists: PinnedExists): string[] {
  return windows.flatMap((w) => {
    const pin = pinnedOf(w);
    return pin === null || pinnedExists(pin, exists) ? [] : [w.id];
  });
}

/** The window a centre view opens (a folder chosen shows the Board); the editor belongs to the document windows, so none. */
const CENTER_KINDS: Readonly<Partial<Record<CenterMode, DesktopKind>>> = { corkboard: 'board', timeline: 'timeline', pictures: 'pictures', sources: 'sources' };

export function kindOfCenter(center: CenterMode): DesktopKind | null {
  return CENTER_KINDS[center] ?? null;
}

/** The window a sidebar tab opens; the binder is always one window and needs no request, so the rail's resting tab is none. */
export function kindOfRail(rail: RailTab): DesktopKind | null {
  return rail === 'binder' ? null : rail;
}

/** The most recently raised of the windows that pass `test`. */
export function topmost(windows: readonly WindowRecord[], test: (w: WindowRecord) => boolean): WindowRecord | undefined {
  return windows.filter(test).sort((a, b) => b.z - a.z)[0];
}

/**
 * The taskbar's buttons in order: the pinned kinds (every document window where the documents go), then every other open window in
 * Start's order.
 */
export function taskbarOrder(windows: readonly Pick<WindowRecord, 'id' | 'kind'>[]): { id: string; kind: DesktopKind }[] {
  const pinned = PINNED_KINDS.flatMap((kind): { id: string; kind: DesktopKind }[] => {
    if (kind !== 'document') return [{ id: windowOf(kind), kind }];
    const docs = windows.filter((w) => w.kind === 'document');
    return docs.length === 0 ? [{ id: FIRST_DOCUMENT, kind }] : docs.map((w) => ({ id: w.id, kind }));
  });
  const others = DESKTOP_KINDS.filter((kind) => !(PINNED_KINDS as readonly DesktopKind[]).includes(kind)).flatMap((kind) => [
    ...windows.filter((w) => w.id === windowOf(kind)).map(() => ({ id: windowOf(kind), kind })),
    ...windows.filter((w) => w.kind === kind && w.id !== windowOf(kind)).map((w) => ({ id: w.id, kind })),
  ]);
  return [...pinned, ...others];
}

/** The first arrangement's page: a placeholder tab that gives way to the first document opened into its window (W-3). */
export const PAGE_TAB = 'page';
const GAP = 16;

export function openAction(kind: DesktopKind, rect?: Rect): WindowAction {
  if (kind === 'document') return { type: 'openDocument', node: PAGE_TAB, ...(rect ? { rect } : {}) };
  return { type: 'open', kind, key: 'main', ...(rect ? { rect } : {}) };
}

/**
 * The first arrangement, when nothing is saved for the project (§8): the binder at the inline start, the page beside it, the agent at the
 * end if it is open, and Scene info beside the page when Modern had it docked, so a Modern writer's arrangement carries over. The page
 * never reaches under the windows at the end; where the desktop is too narrow for all of them it moves over the binder instead.
 */
export function initialLayout(desktop: Size, agentOpen: boolean, sceneInfoDocked: boolean): Layout {
  const binder = { x: GAP, y: GAP, w: 300, h: desktop.h - 2 * GAP };
  const pageX = binder.x + binder.w + GAP;
  const agentW = agentOpen ? AGENT_W + GAP : 0;
  const infoW = sceneInfoDocked ? INFO_W + GAP : 0;
  const pageEnd = desktop.w - GAP - agentW - infoW;
  const pageW = Math.max(minSize('document').w, pageEnd - pageX);
  // On a narrow desktop the page keeps its minimum width by covering the binder, never the agent or Scene info at the end (#998).
  const page = { x: Math.max(GAP, Math.min(pageX, pageEnd - pageW)), y: GAP, w: pageW, h: desktop.h - 2 * GAP };
  const actions: WindowAction[] = [openAction('binder', binder)];
  if (agentOpen) actions.push(openAction('agent', agentRect(desktop)));
  actions.push(openAction('document', page));
  if (sceneInfoDocked) actions.push(openAction('inspector', { x: page.x + page.w + GAP, y: GAP, w: INFO_W, h: Math.round(desktop.h / 2) }));
  return actions.reduce((layout, action) => reduceLayout(layout, action, { desktop }), emptyLayout());
}

const AGENT_W = 380;
const INFO_W = 360;

/** The agent opens at the inline end, as Modern's companion window does. */
export function agentRect(desktop: Size): Rect {
  return { x: desktop.w - AGENT_W - GAP, y: GAP, w: AGENT_W, h: desktop.h - 2 * GAP };
}
