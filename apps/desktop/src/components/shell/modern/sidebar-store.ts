/**
 * The binder sidebar's state, kept above the components that draw it (modern-interface.md §8.5, #698).
 *
 * The sidebar's open state is sidebar-model.ts's machine; the tab bar's opener, the **Goals and sprint** disclosure, the focus
 * requests and the agent log shown last are small values beside it. They live here because the shared tree's `nav` wears the
 * sidebar's state (its classes, its `data-state`, its `inert`), and the tree draws one `nav` for every shell: a component's own
 * state could not reach it.
 *
 * A change made while the tree renders — a request from outside the sidebar (the filter chord, **Open in Findings**, a scene chosen)
 * — is applied at once, so everything that renders after it in the same pass sees it; the notification waits for the microtask, so
 * React is never told to update a component that is still rendering.
 */

import { notifyShellArrangement } from '../arrangement.js';
import type { RailTab } from '../regions.js';
import { sidebarReducer, type SidebarEvent, type SidebarState, type SidebarTab } from './sidebar-model.js';

/** The sidebar's id, which the tab bar's buttons control. */
export const SIDEBAR_ID = 'modern-sidebar';
/** The tab bar's openers (#479). Binder keeps the id Manuscript had, so a link or a test that found it still does. */
export const MANUSCRIPT_ID = 'modern-binder-manuscript';
export const FINDINGS_OPENER_ID = 'modern-binder-findings';
export const AGENT_OPENER_ID = 'modern-binder-agent';
export const GOALS_ID = 'modern-binder-goals';

export type Opener = typeof MANUSCRIPT_ID | typeof FINDINGS_OPENER_ID | typeof AGENT_OPENER_ID;

/** Where a focus request lands: the binder's row, a tab, the opener that opened the sidebar, the page, or the kept words. */
export type FocusTarget = 'row' | 'tab' | 'opener' | 'page' | 'kept';

export interface FocusRequest {
  readonly target: FocusTarget;
  /** The element id a `tab` or `opener` request focuses. */
  readonly id: string;
  readonly serial: number;
}

let state: SidebarState = { kind: 'closed', intent: 'none' };
let opener: Opener = MANUSCRIPT_ID;
let goals = false;
let focus: FocusRequest | null = null;
let agent: SidebarTab | null = null;
let nav: HTMLElement | null = null;
let pointer = false;
let serial = 0;
let version = 0;
let scheduled = false;
const listeners = new Set<() => void>();

function publish(): void {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    version += 1;
    for (const listener of [...listeners]) listener();
    notifyShellArrangement();
  });
}

/** Calls `listener` whenever the sidebar's state changes; returns the unsubscribe. */
export function subscribeSidebar(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What changes whenever the sidebar's state does, for `useSyncExternalStore`. */
export function sidebarVersion(): number {
  return version;
}

/** The sidebar's open state. */
export function sidebarState(): SidebarState {
  return state;
}

/** Applies one event of the sidebar's machine and answers the state it leaves. */
export function dispatchSidebar(event: SidebarEvent): SidebarState {
  const next = sidebarReducer(state, event);
  if (next !== state) {
    state = next;
    publish();
  }
  return state;
}

/**
 * Starts the sidebar afresh, as a mount did: closed, or pinned when the pin is on, with no opener, no open disclosure and no focus
 * request. The tree calls it when the shell, or the layout that shows the sidebar, changes.
 *
 * The Agent log shown last goes with `keepAgent`. The wide sidebar and the drawer take turns while the shell stays mounted, and the
 * log a writer was reading is still the one they find after the window crosses 960 px or the windowed desktop gives the rail back
 * (e2e/navigation-finish.spec.ts); only a shell drawn afresh forgets it.
 */
export function resetSidebar(pinned: boolean, options: { readonly keepAgent?: boolean } = {}): void {
  state = pinned ? { kind: 'pinned' } : { kind: 'closed', intent: 'none' };
  opener = MANUSCRIPT_ID;
  goals = false;
  focus = null;
  if (options.keepAgent !== true) agent = null;
  pointer = false;
  publish();
}

/** The tab bar's button the sidebar was last opened from: where Escape gives focus back. */
export function sidebarOpener(): Opener {
  return opener;
}

export function setSidebarOpener(next: Opener): void {
  if (opener === next) return;
  opener = next;
  publish();
}

/** Whether the **Goals and sprint** disclosure under the binder is open. */
export function goalsOpen(): boolean {
  return goals;
}

export function setGoalsOpen(next: boolean): void {
  if (goals === next) return;
  goals = next;
  publish();
}

/** The focus request to carry out, or `null`. */
export function focusRequest(): FocusRequest | null {
  return focus;
}

/** Asks for focus to move once the sidebar is drawn where the request can land. */
export function requestSidebarFocus(target: FocusTarget, id = ''): void {
  serial += 1;
  focus = { target, id, serial };
  publish();
}

/** The agent log the **Agent** opener shows: the one shown last, or Activity the first time. */
export function lastAgent(): SidebarTab | null {
  return agent;
}

export function setLastAgent(next: SidebarTab | null): void {
  if (agent === next) return;
  agent = next;
  publish();
}

/** The tree's `nav` while Modern draws it: the sidebar's own element, or `null` in another shell. */
export function navElement(): HTMLElement | null {
  return nav;
}

/** The ref the tree's `nav` registers itself with. */
export function setNavElement(element: HTMLElement | null): void {
  nav = element;
}

/** Whether the pointer is over the sidebar, which keeps an unpinned one open. */
export function pointerInsideSidebar(): boolean {
  return pointer;
}

export function setPointerInside(next: boolean): void {
  pointer = next;
}

/**
 * What the sidebar has already answered, so a request from outside it is applied once: the filter chord's last request (kept across
 * a remount, as it always was, so a chord pressed while another layout was showing still opens the sidebar), the rail tab and rail
 * request last seen, and the last document chosen in the binder.
 */
export const seen = {
  filter: 0,
  rail: 'binder' as RailTab,
  railRequest: 0,
  choice: 0,
};
