/**
 * The Modern shell — modern-interface.md §4, §5.3, §6, §9.1. The `modern-shell` chunk: loaded only while Modern is on
 * (app/interface.ts), with its stylesheets, so Classic's first load carries none of it (§12).
 *
 * Since #698 Modern is an **arrangement** of the one workspace tree (shell/tree.tsx): the stage (the wallpaper) around one **page** of
 * paper that holds the centre content — the editor (kept mounted, as in Classic), a media view, the corkboard, the timeline or the
 * pictures — and the rail, which is the binder tab bar and its sidebar or, below 960 px, the drawer. Everything else goes in a slot
 * (slots.ts), in the DOM order of §9.1: the skip link, notices, the top ornament, the binder, the page, the bottom ornament, Scene
 * info, the companion window, the palette. The dialogs are not here: the tree puts them after the stage, in the frame both shells share.
 *
 * A shell never re-implements a feature (§4.3): every control here calls a handler `Workspace` already has.
 */
/* lingui-set comment="Modern interface: the stage and the page." */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { Suspense, lazy, useLayoutEffect, useRef, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';

// The sidebar's stylesheet comes first, before the tokens and the control kit, because that is where it loaded when it rode in the
// shared chunk of the rail's chrome: where the two overlap at equal weight, the kit's rules win.
import './binder-sidebar.css';
import '../../../tokens/modern.css';
import './shell-modern.css';
import './wallpapers.css';
import { applyWallpaper } from '../../../app/wallpaper-boot.js';
import './surfaces-modern.css';
import './controls-modern.css';
import './editor-modern.css';

import { NARROW_QUERY } from '../../../app/narrow-model.js';
import { currentWindows, subscribeWindows } from '../../../app/windows-preference.js';
import { ChunkLoadError, LazyBoundary, lazyView } from '../../lazy-view.js';
import { notifyShellArrangement, noteArrangement, type CentreArrangement, type ShellArrangement } from '../arrangement.js';
import { LazyRegion } from '../center-views.js';
import type { ShellRegions } from '../regions.js';
import { BinderSidebarEffects, modernDrawerRail, modernWideRail } from './binder-sidebar.js';
import { geometryProperties } from './geometry.js';
import { GUTTER, modernLayout, type ModernView } from './layout.js';
import { installMorph, morphPage } from './morph.js';
import { sceneInfoState, subscribeSceneInfo } from './scene-info-store.js';
import { currentBinderPinned, isSidebarTab, subscribeBinderPinned } from './sidebar-model.js';
import { dispatchSidebar, lastAgent, requestSidebarFocus, resetSidebar, seen, setLastAgent, sidebarState } from './sidebar-store.js';
import { MODERN_SLOTS, type ModernSlot } from './slots.js';
import { modernViewOf } from './views.js';
import type * as NarrowPanelsModule from './narrow-panels.js';

// The wallpaper choice is applied as Modern's chunk loads, before Modern paints, so it costs Classic's first load nothing.
applyWallpaper();

export { MODERN_SLOTS, type ModernSlot, type ModernSlotProps, type ModernSlots } from './slots.js';
export { geometryProperties, type StageGeometry } from './geometry.js';
export { modernLayout, type ModernLayout, type ModernView } from './layout.js';

/** The window's size, read as it is needed; the same object until the size changes. */
let viewport = { width: 0, height: 0 };
function readViewport(): { width: number; height: number } {
  if (viewport.width !== window.innerWidth || viewport.height !== window.innerHeight) {
    viewport = { width: window.innerWidth, height: window.innerHeight };
  }
  return viewport;
}

// Dialogs grow out of their openers while Modern is on, on the projects screen as in a project (§8.3).
installMorph();

// The tree reads Modern's arrangement again whenever Modern's own state changes: the pin, Scene info, the windowed desktop's switch
// and the window's size. One listener each, for as long as the chunk is loaded.
subscribeBinderPinned(notifyShellArrangement);
subscribeSceneInfo(notifyShellArrangement);
subscribeWindows(notifyShellArrangement);
if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => {
    const before = viewport;
    readViewport();
    if (viewport !== before) notifyShellArrangement();
  });
}

/**
 * The narrow layout's panels (#312), with narrow-modern.css, are a chunk of their own, loaded below 960 px only, so a wide Modern window
 * does not carry them and Modern's first load stays inside its budget (§12). A failed fetch is a ChunkLoadError, so the boundary around
 * them offers Try again and Reload.
 */
let narrowPanels: Promise<typeof NarrowPanelsModule> | null = null;
let narrowLoaded = false;
function loadNarrowPanels(): Promise<typeof NarrowPanelsModule> {
  narrowPanels ??= import('./narrow-panels.js').then(
    (module) => {
      narrowLoaded = true;
      // The drawer is the tree's rail; now that its stylesheet is in, the tree may draw it.
      notifyShellArrangement();
      return module;
    },
    (error: unknown) => {
      narrowPanels = null;
      throw new ChunkLoadError(error);
    },
  );
  return narrowPanels;
}
const NarrowPanels = lazy(() => loadNarrowPanels().then((module) => ({ default: module.NarrowPanels })));

/**
 * Resolves once what Modern needs for the window's width now has loaded: the narrow panels and their stylesheet below 960 px, nothing
 * otherwise. Shell.tsx waits for it before it lays Modern out, so a narrow window never paints a frame of the wide layout. Never rejects:
 * a failed narrow load is the boundary's to say.
 */
export function modernReady(): Promise<void> {
  const narrow = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NARROW_QUERY).matches;
  return narrow ? loadNarrowPanels().then(() => undefined, () => undefined) : Promise.resolve();
}

/** Focus mode's capsule and fade (§8.8), a chunk of its own that loads the first time focus mode is on. */
const FocusMode = lazyView(() => import('./focus-mode.js').then((module) => ({ default: module.FocusMode })));

/** The windowed desktop (window-manager.md), a chunk of its own that loads the first time Modern's Windows switch is on in a wide window. */
const WindowedDesktop = lazyView(async () => {
  const module = await import('../windows/window-manager.js');
  // The desktop's own catalogue (i18n.md §3.3) is in place before it draws.
  await module.windowsCatalogueReady;
  return { default: module.WindowedDesktop };
});

/** The page's id: the skip link's target, and what a slot names with `aria-controls`. */
export const PAGE_ID = 'modern-page';

/** Which of Modern's two rails the arrangement drew last: the wide sidebar or the narrow drawer, and whether the windowed desktop had it. */
let lastRail: 'wide' | 'narrow' | null = null;
let lastWindowed: boolean | null = null;

/** Modern's arrangement of the shared tree, as a plain function of the regions: the tree calls it as it renders. */
export function modernArrangement(regions: ShellRegions): ShellArrangement {
  const { view } = regions;
  const railKind = view.narrow ? 'narrow' : 'wide';
  const windowed = currentWindows() && !view.narrow;
  const pinned = currentBinderPinned();

  // The sidebar starts afresh each time it is drawn: Modern is switched on, the window crosses 960 px, where the wide sidebar and the
  // drawer take turns, or the windowed desktop takes the rail away and gives it back. What it answered meanwhile is kept, so a filter
  // chord pressed while another layout was showing still opens it; the tabs and the chosen documents it has not seen are its own
  // from here on.
  if (noteArrangement('modern') || railKind !== lastRail || windowed !== lastWindowed) {
    lastRail = railKind;
    lastWindowed = windowed;
    resetSidebar(pinned);
    seen.rail = view.rail;
    seen.railRequest = view.railRequest;
    seen.choice = view.binderChoice;
  }
  if (pinned !== (sidebarState().kind === 'pinned')) dispatchSidebar({ type: 'pin', pinned });
  if ((view.rail === 'activity' || view.rail === 'trace') && view.rail !== lastAgent()) setLastAgent(view.rail);
  // Ctrl+Alt+F: a new request opens the sidebar in the same render that shows the binder, so the field Workspace focuses after that
  // render is reachable (a closed sidebar is inert).
  if (view.filterRequest !== seen.filter) {
    seen.filter = view.filterRequest;
    if (view.filterRequest > 0) dispatchSidebar({ type: 'open' });
  }
  // A sidebar tab chosen from outside (a timeline fact's "Open in Findings", the screenplay's section route) opens the sidebar on it.
  // A request counts too (Scene info's Show in Findings, the section route), so a tab that is already the current one still opens.
  if (view.rail !== seen.rail || view.railRequest !== seen.railRequest) {
    seen.rail = view.rail;
    seen.railRequest = view.railRequest;
    if (isSidebarTab(view.rail)) dispatchSidebar({ type: 'open' });
  }
  // A scene chosen in an unpinned sidebar closes it on the editor (§8.5), as the narrow drawer closes.
  if (view.binderChoice !== seen.choice) {
    seen.choice = view.binderChoice;
    if (!pinned && sidebarState().kind !== 'closed') {
      dispatchSidebar({ type: 'scene-chosen' });
      requestSidebarFocus('page');
    }
  }

  const slots = MODERN_SLOTS;
  const sidebar = slots.sidebar && !view.hideRails && !view.narrow;
  const current = modernViewOf(view.rail, view.center);
  const size = readViewport();
  // The windows at the inline-end edge, as their own components decide whether they show (focus mode hides both): the agent window
  // (#309) while the workspace's agentOpen is set, exactly CompanionWindow's `open`; a docked Scene info (#308). The stage's inline
  // geometry is the one source of the page's room, so the stylesheets' own --area-end rules never apply; modernLayout stacks the two.
  const sceneInfo = sceneInfoState();
  const agent = slots.companion !== null && view.agentOpen && !view.hideRails;
  const info = slots.sceneInfo !== null && sceneInfo.open && sceneInfo.docked && !view.hideRails;
  // Focus mode fades the tab bar (and a pinned sidebar) but keeps them, so the page keeps their room and never jumps sideways (#358).
  const bar = slots.sidebar && !view.narrow;
  const layout = modernLayout({ viewport: size, view: current, sidebar: bar && pinned, binderBar: bar, agent, info });
  const placed = layout.geometry;
  const ornamentWidth = size.width - (placed.areaStart ?? 0) - (placed.areaEnd ?? 0) - 2 * GUTTER;
  // Focus mode (§8.8) fades the ornaments, the binder, Scene info and the agent window rather than taking them away (focus-mode.tsx), so
  // they get the view as if the rails were shown; the page keeps focus mode's room above.
  const chrome: ShellRegions = view.hideRails ? { ...regions, view: { ...view, hideRails: false } } : regions;
  const slot = (Slot: ModernSlot | null): ReactNode => (Slot === null ? null : <Slot regions={chrome} pageId={PAGE_ID} lastAgent={lastAgent()} />);
  const focusMode = view.focusMode ? (
    <LazyBoundary label={t`Focus mode`} variant="toast">
      <Suspense fallback={null}>
        <FocusMode regions={regions} pageId={PAGE_ID} />
      </Suspense>
    </LazyBoundary>
  ) : null;
  const skip = (event: ReactMouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault();
    document.getElementById(PAGE_ID)?.focus();
  };
  const rail = view.narrow ? modernDrawerRail({ regions, drawn: narrowLoaded }) : modernWideRail({ chrome });
  const codex = current === 'codex';
  const centre: CentreArrangement = {
    area: { className: 'modern-page-area' },
    main: { id: PAGE_ID, className: 'modern-page mat-paper', 'aria-label': regions.projectName, 'data-view': current, tabIndex: -1 },
    chrome: null,
    storageBanner: false,
    media: !codex,
    editorHost: { className: 'modern-editor-host', hidden: codex },
    codex: codex ? (
      <div className="modern-codex-view">
        <LazyRegion name="codex" regions={regions} />
      </div>
    ) : null,
    center: codex ? null : view.center,
    // The agent drawer stays at the page's foot while the companion slot is empty.
    agent: slots.companion === null && !view.hideRails ? <LazyRegion name="agent" regions={regions} /> : null,
  };
  const wallpaper = <div className="modern-wallpaper" aria-hidden="true" data-testid="modern-wallpaper" />;

  if (windowed) {
    return {
      frameClassName: 'modern-frame',
      stage: { className: 'modern-stage', 'data-testid': 'modern-stage' },
      wallpaper,
      before: focusMode,
      afterRail: null,
      rail,
      centre,
      after: null,
      windowed: (
        <LazyBoundary label={t`the windows`}>
          <Suspense fallback={null}>
            <WindowedDesktop regions={chrome} view={current} notices={slot(slots.notices)} palette={slots.palette} />
          </Suspense>
        </LazyBoundary>
      ),
    };
  }

  return {
    frameClassName: 'modern-frame',
    stage: {
      className: `modern-stage${sidebar ? ' has-sidebar' : ''}`,
      'data-testid': 'modern-stage',
      'data-compact-ornaments': !layout.narrow && (placed.areaEnd ?? 0) > 0 && ornamentWidth < 944 ? '' : undefined,
      style: geometryProperties(placed),
    },
    wallpaper,
    before: (
      <>
        <a className="modern-skip" href={`#${PAGE_ID}`} onClick={skip}>
          <Trans>Skip to the page</Trans>
        </a>
        {slot(slots.notices)}
        {focusMode}
        {slot(slots.topOrnament)}
        {bar ? <BinderSidebarEffects regions={chrome} pageId={PAGE_ID} /> : null}
      </>
    ),
    // Below 960 px (§13, #312): the binder's button and drawer, the one scrim, and the one-panel-at-a-time rule.
    afterRail: view.narrow ? (
      <LazyBoundary label={t`the binder`} variant="toast">
        <NarrowPanels regions={regions} pageId={PAGE_ID} />
      </LazyBoundary>
    ) : null,
    rail,
    centre,
    after: (
      <>
        <PageMorph view={current} />
        {slot(slots.bottomOrnament)}
        {slot(slots.sceneInfo)}
        {slot(slots.companion)}
        {slot(slots.palette)}
      </>
    ),
    windowed: null,
  };
}

/**
 * The page's morph on a view change (§8.3): the new view fades and scales in while the page's width follows modernLayout's
 * `--page-w`. Nothing on the first render, and nothing under reduced motion (the tokens' durations are 0).
 */
function PageMorph({ view }: { view: ModernView }): null {
  const last = useRef(view);
  useLayoutEffect(() => {
    if (last.current === view) return;
    last.current = view;
    const page = document.getElementById(PAGE_ID);
    if (page !== null) morphPage(page);
  }, [view]);
  return null;
}
