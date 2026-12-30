/**
 * What a shell arranges — the shape of the one workspace tree (modern-interface.md §4.1, #698).
 *
 * The frame, the stage, the rail's `nav` and the centre's `main` are the same elements in both shells. A shell says which classes,
 * ids and handlers its hosts wear and which chrome it puts around them; the tree (tree.tsx) draws them at fixed, keyed places. A switch
 * between the shells therefore re-renders the arrangement and never remounts the manuscript-scaling regions — the binder and its
 * footer, the rail's panels, the editor and the centre views — which is what the switch cost in #698 was made of.
 *
 * An arrangement is a plain function of the regions, so it runs during the tree's render. Modern's is a function in the
 * `modern-shell` chunk, which keeps Modern's code out of the entry bundle (§12); its own state (the sidebar, the window's size, Scene
 * info, the pin) lives in the chunk's stores, and they call {@link notifyShellArrangement} when they change, so the tree reads the
 * arrangement again.
 */

import type { ComponentProps, ReactNode } from 'react';

import type { CenterMode } from '../Binder.js';
import type { RailTab, ShellRegions } from './regions.js';

/** The props one host element wears, with the `data-*` attributes a shell marks its hosts with. */
type HostProps<Tag extends 'div' | 'nav' | 'main'> = ComponentProps<Tag> & { readonly [key: `data-${string}`]: string | number | boolean | undefined };

/** The rail: Classic's `nav.rail`, Modern's binder tab bar and sidebar, and Modern's narrow drawer, as one `nav`. */
export interface RailArrangement {
  /** The `nav` itself: its id, classes, label, state and handlers. */
  readonly nav: HostProps<'nav'>;
  /** The box the tabs and the panel sit in: Modern's `#modern-sidebar`, a transparent wrapper in Classic and in the narrow drawer. */
  readonly body: HostProps<'div'>;
  /** What the shell puts in the nav before the body: the tab bar, the drawer's head, Classic's narrow panel head. */
  readonly chrome: ReactNode;
  /** The tab list (and Modern's **Keep open**), inside the body and before the panel. */
  readonly tabs: ReactNode;
  /** The tabpanel the rail shows, and the shell's own class on it ('': Classic's plain `rail-panel`). */
  readonly panel: { readonly className: string; readonly tab: RailTab };
  /** The binder footer's place under the binder: Modern's **Goals and sprint** disclosure around it, a transparent wrapper in Classic. */
  readonly footer: { readonly host: HostProps<'div'>; readonly chrome: ReactNode; readonly body: HostProps<'div'> };
}

/** The centre: Classic's `main.center` and Modern's page, as one `main`. */
export interface CentreArrangement {
  /** The box the main sits in: Modern's `.modern-page-area`, a transparent wrapper in Classic. */
  readonly area: HostProps<'div'>;
  /** The `main` itself: its id, classes, label, view and `inert`. */
  readonly main: HostProps<'main'>;
  /** What the shell puts at the top of the centre: Classic's view switch. */
  readonly chrome: ReactNode;
  /** Whether the centre shows the storage banner (Classic; Modern's notices show it). */
  readonly storageBanner: boolean;
  /** Whether the centre shows a media node's own view (Modern hides it while the page shows the Codex). */
  readonly media: boolean;
  /** The box the editor sits in: Modern's `.modern-editor-host` (hidden under the Codex), a transparent wrapper in Classic. */
  readonly editorHost: HostProps<'div'>;
  /** Modern's Codex view on the page, or nothing. */
  readonly codex: ReactNode;
  /** The centre view beside the always-mounted editor, or `null` for none. */
  readonly center: CenterMode | null;
  /** The agent drawer at the foot of the centre, when this shell draws it there. */
  readonly agent: ReactNode;
}

/** One shell's arrangement of the shared tree. */
export interface ShellArrangement {
  /** The workspace element's class (Classic's grid, Modern's frame). */
  readonly frameClassName: string;
  /** The stage: Modern's `.modern-stage` with its geometry, a transparent wrapper in Classic. */
  readonly stage: HostProps<'div'>;
  /** The stage's decorative wallpaper, or nothing. */
  readonly wallpaper: ReactNode;
  /** The shell's chrome before the rail: Classic's toolbar; Modern's skip link, notices, focus mode and top ornament. */
  readonly before: ReactNode;
  /** The shell's chrome between the rail and the centre: Modern's narrow scrim. */
  readonly afterRail: ReactNode;
  readonly rail: RailArrangement;
  readonly centre: CentreArrangement;
  /** The shell's chrome after the centre: Modern's ornaments, Scene info, companion window and palette; Classic's inspector and status. */
  readonly after: ReactNode;
  /**
   * The windowed desktop (window-manager.md §3), which arranges the regions as windows instead of the shared hosts. While it is set
   * the rail and the centre are not drawn, so the regions it shows are never mounted twice; `null` draws the shared hosts.
   */
  readonly windowed: ReactNode | null;
}

/** A shell's arrangement of the shared tree, as a function of the regions. */
export type ShellArrangementProvider = (regions: ShellRegions) => ShellArrangement;

let version = 0;
const listeners = new Set<() => void>();

/** Tells the tree that a shell's own state changed, so it reads the arrangement again. */
export function notifyShellArrangement(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}

/** Calls `listener` whenever a shell's own state changes; returns the unsubscribe. */
export function subscribeShellArrangement(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What changes whenever a shell's own state does, for `useSyncExternalStore`. */
export function shellArrangementVersion(): number {
  return version;
}

let drawn: 'classic' | 'modern' | null = null;

/**
 * Notes which shell's arrangement is being drawn, and answers whether it is not the one drawn before it. A shell that keeps state
 * outside its arrangement (Modern's sidebar, which starts afresh each time it is drawn) reads this to tell a first render from a
 * re-render; an arrangement is a plain function, so it has no other way to know.
 */
export function noteArrangement(shell: 'classic' | 'modern'): boolean {
  const switched = drawn !== shell;
  drawn = shell;
  return switched;
}
