/**
 * The no-project desktop's surfaces (window-manager.md §7, W-5): with Windows on and no project open, the desktop holds the **Projects**
 * window and the home **Agent** window, side by side. Pure, so the first arrangement and the restore's rules are tested without a
 * browser; home-desktop.tsx draws them. Its layout is kept on this device under its own key (layout-store.ts, HOME), never a project's.
 */

import { emptyLayout, pruneLayout, reduceLayout, windowId, type Layout, type Rect, type Size, type WindowRecord } from '@caotang/windows';

import type { StoredLayout } from './layout-store.js';

/** The kinds the no-project desktop has, in Start's and the taskbar's order. */
export const HOME_KINDS = ['projects', 'agent'] as const;
export type HomeKind = (typeof HOME_KINDS)[number];

/** Each home kind is one window: the projects screen, and the home agent (§3.1: the agent's key is "home" without a project). */
export function homeWindowOf(kind: HomeKind): string {
  return kind === 'agent' ? windowId('agent', 'home') : windowId('projects', 'main');
}

/** Whether a saved window comes back on the no-project desktop: one of its kinds, under the id it gives that kind. */
export function keepsHomeWindow(w: Pick<WindowRecord, 'id' | 'kind'>): boolean {
  return (HOME_KINDS as readonly string[]).includes(w.kind) && w.id === homeWindowOf(w.kind as HomeKind);
}

const GAP = 16;
const AGENT_W = 380;

/** The window action that opens a home kind, at its place in the first arrangement when a desktop is given. */
export function openHome(kind: HomeKind, desktop?: Size): { type: 'open'; kind: HomeKind; key: string; rect?: Rect } {
  const key = kind === 'agent' ? 'home' : 'main';
  if (desktop === undefined) return { type: 'open', kind, key };
  const h = desktop.h - 2 * GAP;
  const rect =
    kind === 'agent'
      ? { x: desktop.w - AGENT_W - GAP, y: GAP, w: AGENT_W, h }
      : { x: GAP, y: GAP, w: Math.max(360, desktop.w - AGENT_W - 3 * GAP), h };
  return { type: 'open', kind, key, rect };
}

/** The first arrangement (§7): Projects at the inline start, the agent beside it at the end; Projects in front. */
export function initialHomeLayout(desktop: Size): Layout {
  const agent = reduceLayout(emptyLayout(), openHome('agent', desktop), { desktop });
  return reduceLayout(agent, openHome('projects', desktop), { desktop });
}

/**
 * The layout the no-project desktop opens with (§8): the saved one, without windows it does not have, scaled to this desktop; the
 * first arrangement when nothing is saved or the record could not be read. "dropped" counts the windows left out.
 */
export function restoreHomeLayout(stored: StoredLayout | null, desktop: Size): { layout: Layout; dropped: number } {
  if (stored === null) return { layout: initialHomeLayout(desktop), dropped: 0 };
  const pruned = pruneLayout(stored.layout, keepsHomeWindow, () => false);
  return { layout: reduceLayout(pruned.layout, { type: 'viewport', from: stored.desktop }, { desktop }), dropped: pruned.dropped };
}
