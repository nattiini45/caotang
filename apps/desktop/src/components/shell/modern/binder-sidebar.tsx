/**
 * Modern's binder tab bar and sidebar (M6, #307; modern-interface.md §6, §7.2, §8.5, §9.1, §9.5, §9.6), and the narrow layout's drawer
 * (#312), as the **rail** of the one workspace tree (shell/tree.tsx).
 *
 * A slim glass **tab bar** at the inline-start edge holds **Binder**, **Findings** (its open count always visible) and **Agent**
 * (the agent's Activity and Trace logs; #479), and a decorative minimap of the scenes' status dots. It grows into the **sidebar** beside it, the page's height, with its own tabs **Binder**, **Findings** (with the open count),
 * **Activity** and **Trace**: Classic's tab list (`RailTabList`), over the same panels Classic's rail shows.
 * The Binder tab is the same `Binder` (toolbar, script import actions, filter bar, tree), and under it the same `BinderFooter` in one
 * disclosure, **Goals and sprint**. Below 960 px the same `nav` is the drawer, with the drawer's own head and the same tabs.
 *
 * Opening (§8.5): a hover held for 140 ms opens it without moving focus; a click, Enter or Space opens it and moves focus to the current
 * row (Binder) or the current tab (Findings, Agent); Ctrl+Alt+F opens it on the filter. It closes 420 ms after the pointer leaves, unless it
 * is pinned or focus is inside; Escape closes it and returns focus to the button that opened it. **Keep open** (`aria-pressed`) pins
 * it, and the page moves over; the pin is kept in this browser (sidebar-model.ts). A scene chosen in an unpinned sidebar closes it on
 * the editor. Nothing is hover-only: a tap opens it as a click does. Closed, the sidebar is `inert`, so Tab never reaches a hidden row.
 *
 * The tree draws the `nav`, the box the tabs and the panel sit in, the tabpanel and the binder footer's place; what is here is the
 * chrome the tree puts on them (the bar, the head, the disclosure), the `nav`'s own handlers, and the effects beside drawing. The
 * state they share lives in sidebar-store.ts, because the `nav` the tree draws for every shell wears it.
 *
 * Words a stopped tab kept are offered in the footer, as in Classic; since that sits in a closed disclosure of a closed sidebar here, they
 * are also announced on the status line, with a link that opens them.
 */
/* lingui-set comment="Modern interface: the binder tab bar and the sidebar beside it." */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import {
  useEffect,
  useSyncExternalStore,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';

import { isImeEnter } from '../../../app/keymap.js';
import { focusEditorWhenReady } from '../../../app/editor-ready.js';
import { useReport } from '../../shared.js';
import { modalOpenedFrom } from '../../modal.js';
import { modalStack } from '../../modal-stack.js';
import { RailTabList, railTabId } from '../ClassicShell.js';
import type { RailArrangement } from '../arrangement.js';
import type { RailTab, ShellRegions, ShellView } from '../regions.js';
import './binder-sidebar.css';
import { Icon, type IconName } from './icons.js';
import { DRAWER_ID } from './narrow-ids.js';
import { narrowPanelsOf } from './narrow-sync.js';
import { sceneInfoState } from './scene-info-store.js';
import {
  CLOSE_DELAY_MS,
  HOVER_OPEN_MS,
  SIDEBAR_TABS,
  currentBinderPinned,
  isSidebarTab,
  agentTab,
  openerOf,
  setBinderPinned,
  sidebarTabFor,
  type SidebarOpener,
  type SidebarTab,
} from './sidebar-model.js';
import {
  AGENT_OPENER_ID,
  FINDINGS_OPENER_ID,
  GOALS_ID,
  MANUSCRIPT_ID,
  SIDEBAR_ID,
  dispatchSidebar,
  focusRequest,
  goalsOpen,
  lastAgent,
  navElement,
  pointerInsideSidebar,
  requestSidebarFocus,
  seen,
  setGoalsOpen,
  setNavElement,
  setPointerInside,
  setSidebarOpener,
  sidebarOpener,
  sidebarState,
  subscribeSidebar,
  type FocusTarget,
  type Opener,
} from './sidebar-store.js';
import { sidebarChannel } from './requests.js';

export { MANUSCRIPT_ID } from './sidebar-store.js';

/** The tab bar's buttons, in order. */
const OPENERS: readonly { readonly opener: SidebarOpener; readonly id: Opener; readonly icon: IconName; readonly label: () => string }[] = [
  { opener: 'binder', id: MANUSCRIPT_ID, icon: 'manuscript', label: () => t`Binder` },
  { opener: 'findings', id: FINDINGS_OPENER_ID, icon: 'findings', label: () => t`Findings` },
  { opener: 'agent', id: AGENT_OPENER_ID, icon: 'agent', label: () => t`Agent` },
];

const byId = (_nav: HTMLElement | null, id: string): HTMLElement | null => document.getElementById(id);

/** Where each focus request lands, but the page's, which waits for the editor. */
const FOCUS_TARGETS: Readonly<Record<Exclude<FocusTarget, 'page'>, (nav: HTMLElement | null, id: string) => HTMLElement | null>> = {
  row: (nav, id) =>
    nav?.querySelector<HTMLElement>('.binder-tree [role="treeitem"][tabindex="0"]') ??
    nav?.querySelector<HTMLElement>('.binder-tree [role="treeitem"]') ??
    document.getElementById(id),
  tab: byId,
  opener: byId,
  kept: (nav) => nav?.querySelector<HTMLElement>('[data-testid="unsent-words"] button') ?? null,
};

/** The stops whose kept words were announced, so a sidebar that is drawn again does not say it twice. */
const announcedStops = new Set<string>();

/** Shows a sidebar tab, as the rail's tabs do (the workspace keeps which one). */
export function chooseSidebarTab(view: ShellView, next: RailTab): void {
  if (!isSidebarTab(next) || next === view.rail) return;
  seen.rail = next;
  view.setRail(next);
}

/** Binder, Findings and Agent: open on their tab and move focus in, or close a sidebar they opened when pressed again. */
export function pressSidebarOpener(view: ShellView, next: SidebarTab, from: Opener, toggle = true): void {
  const event = { type: 'press', toggle: toggle && sidebarTabFor(view.rail) === next } as const;
  if (dispatchSidebar(event).kind === 'closed') return;
  setSidebarOpener(from);
  chooseSidebarTab(view, next);
  requestSidebarFocus(next === 'binder' ? 'row' : 'tab', railTabId(next));
}

/** The tab an opener shows: its own, or the agent log shown last. */
function tabOf(name: SidebarOpener): SidebarTab {
  return name === 'agent' ? agentTab(lastAgent()) : name;
}

/**
 * The wide rail: the tab bar, the sidebar it grows into, and the binder footer in its disclosure. `chrome` is the regions as the slots
 * see them (focus mode keeps the bar and a sidebar it opened, faded).
 */
export function modernWideRail({ chrome }: { chrome: ShellRegions }): RailArrangement {
  const { view } = chrome;
  const pinned = currentBinderPinned();
  const state = sidebarState();
  const shown = state.kind !== 'closed';
  const tab = sidebarTabFor(view.rail);

  const close = (): void => {
    dispatchSidebar({ type: 'escape' });
    requestSidebarFocus('opener', sidebarOpener());
  };

  return {
    nav: {
      ref: setNavElement,
      className: `modern-binder${shown ? ' is-open' : ''}${pinned ? ' is-pinned' : ''}`,
      'aria-label': t`Binder`,
      'data-testid': 'modern-binder',
      'data-state': shown ? 'open' : 'closed',
      onPointerEnter: () => {
        setPointerInside(true);
        dispatchSidebar({ type: 'enter' });
      },
      onPointerLeave: () => {
        setPointerInside(false);
        dispatchSidebar({ type: 'leave' });
      },
      onBlur: (event: ReactFocusEvent<HTMLElement>) => {
        if (navElement()?.contains(event.relatedTarget as Node | null) === true) return;
        if (shown && !pinned) dispatchSidebar({ type: 'leave' });
      },
      // Escape closes an unpinned sidebar and returns focus to its button, after anything inside it (a menu, a rename) has had the key.
      onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
        if (event.key !== 'Escape' || event.isDefaultPrevented() || isImeEnter(event)) return;
        // A dialog inside the sidebar has the key first and alone: it cancels itself, and the sidebar stays.
        if (event.target instanceof Element && event.target.closest('dialog') !== null) return;
        if (!shown || pinned) return;
        event.preventDefault();
        close();
      },
    },
    body: { id: SIDEBAR_ID, className: 'modern-sidebar mat-thick', 'data-testid': 'modern-sidebar', 'data-panel-state': state.kind, inert: !shown },
    chrome: <BinderBar regions={chrome} shown={shown} tab={tab} />,
    tabs: <SidebarHead regions={chrome} tab={tab} pinned={pinned} />,
    panel: { className: 'modern-sidebar-panel', tab },
    footer: { host: { className: 'modern-sidebar-goals' }, chrome: <GoalsDisclosure />, body: { id: GOALS_ID, hidden: !goalsOpen() } },
  };
}

/**
 * The narrow rail: the same `nav` as the drawer, with the drawer's head and the same tabs over the same panel. `drawn` is false until
 * the narrow layout's own chunk (narrow-panels.tsx, with narrow-modern.css) is in, so the drawer is never painted without its styles.
 */
export function modernDrawerRail({ regions, drawn }: { regions: ShellRegions; drawn: boolean }): RailArrangement {
  const { view } = regions;
  const info = sceneInfoState();
  const { drawerOpen } = narrowPanelsOf({ panel: view.openPanel, agent: view.agentOpen, info: info.open, rail: view.rail }, view.hideRails, info.docked);
  const tab = sidebarTabFor(view.rail);
  return {
    nav: {
      ref: setNavElement,
      id: DRAWER_ID,
      className: `modern-drawer mat-thick${drawerOpen ? ' is-open' : ''}`,
      'aria-label': t`Binder`,
      'data-testid': 'modern-drawer',
      'data-state': drawerOpen ? 'open' : 'closed',
      inert: !drawerOpen,
      hidden: drawn ? undefined : true,
      // The drawer sets a display of its own, which would beat the attribute.
      style: drawn ? undefined : { display: 'none' },
      // Escape closes the drawer after anything inside it (a menu, a rename, a dialog the binder opened) has had the key.
      onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
        if (event.key !== 'Escape' || event.defaultPrevented || isImeEnter(event)) return;
        if (event.target instanceof Element && event.target.closest('dialog') !== null) return;
        event.preventDefault();
        view.setPanel(null);
      },
    },
    body: { className: 'shell-rail-body shell-rail-flat' },
    chrome: (
      <div className="modern-drawer-head">
        <span className="modern-drawer-title" aria-hidden="true">
          {t`Binder`}
        </span>
        <button
          type="button"
          className="modern-capsule is-icon"
          aria-label={t`Close panels`}
          title={t`Close panels`}
          data-testid="modern-drawer-close"
          onClick={() => view.setPanel(null)}
        >
          <Icon name="close" />
        </button>
      </div>
    ),
    tabs: <RailTabList tabs={SIDEBAR_TABS} current={tab} findingsBadge={regions.findingsBadge} onSelect={(next) => chooseSidebarTab(view, next)} className="rail-tabs modern-drawer-tabs" />,
    panel: { className: 'modern-drawer-panel', tab },
    footer: { host: { className: 'modern-sidebar-goals' }, chrome: <GoalsDisclosure />, body: { id: GOALS_ID, hidden: !goalsOpen() } },
  };
}

/** The tab bar: the three openers and the decorative minimap. The chrome the tree puts in the nav before the sidebar. */
function BinderBar({ regions, shown, tab }: { regions: ShellRegions; shown: boolean; tab: SidebarTab }): ReactNode {
  // A hover held over the tab bar opens the sidebar, focus stays where it was. Touch has no hover: a tap is a click.
  const onPointerEnter = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.pointerType === 'touch' || sidebarState().kind !== 'closed') return;
    dispatchSidebar({ type: 'hover' });
  };
  return (
    <div className="modern-binder-bar mat-glass" data-testid="modern-binder-bar" onPointerEnter={onPointerEnter}>
      {OPENERS.map(({ opener: name, id, icon, label }) => (
        <button
          key={id}
          type="button"
          id={id}
          className="modern-binder-button"
          aria-expanded={shown && openerOf(tab) === name}
          aria-controls={SIDEBAR_ID}
          onClick={() => pressSidebarOpener(regions.view, tabOf(name), id)}
        >
          <Icon name={icon} />
          <span className="modern-binder-label">{label()}</span>
          {name === 'findings' && regions.findingsBadge > 0 ? (
            <span className="modern-binder-count" data-testid="modern-binder-findings-count">
              {regions.findingsBadge}
            </span>
          ) : null}
        </button>
      ))}
      {/* Decorative (§9.1): the scenes' status dots, the open scene marked. Hidden from assistive technology. */}
      <div className="modern-minimap" aria-hidden="true" data-testid="modern-minimap">
        {regions.minimap.map((dot) => (
          <span
            key={dot.id}
            className={`modern-minimap-dot${dot.current ? ' is-current' : ''}${dot.color === null ? ' is-empty' : ''}`}
            style={dot.color === null ? undefined : { backgroundColor: dot.color }}
          />
        ))}
      </div>
    </div>
  );
}

/** The sidebar's head: one row (#360) with the four tabs as one segmented control and Keep open as an icon toggle at its end. */
function SidebarHead({ regions, tab, pinned }: { regions: ShellRegions; tab: SidebarTab; pinned: boolean }): ReactNode {
  return (
    <div className="modern-sidebar-head">
      <RailTabList tabs={SIDEBAR_TABS} current={tab} findingsBadge={regions.findingsBadge} onSelect={(next) => chooseSidebarTab(regions.view, next)} className="rail-tabs modern-sidebar-tabs" />
      <button
        type="button"
        className="modern-sidebar-pin k-icon-button"
        aria-pressed={pinned}
        aria-label={t`Keep open`}
        title={t`Keep open`}
        data-testid="modern-binder-pin"
        // Unpinned with focus on the button, the sidebar stays until focus or the pointer leaves it.
        onClick={() => setBinderPinned(!pinned)}
      >
        <Icon name="pin" />
      </button>
    </div>
  );
}

/** The **Goals and sprint** disclosure over the binder footer; the tree draws the footer itself in the box it names. */
function GoalsDisclosure(): ReactNode {
  const open = goalsOpen();
  return (
    <button type="button" className="modern-sidebar-disclosure" aria-expanded={open} aria-controls={GOALS_ID} onClick={() => setGoalsOpen(!open)}>
      <Trans>Goals and sprint</Trans>
    </button>
  );
}

/**
 * What the wide sidebar does beside drawing: the hover and close timers, the requests from outside it, the focus moves and the
 * kept-words notice. Drawn nowhere; the tree mounts it with the wide rail.
 */
export function BinderSidebarEffects({ regions, pageId }: { regions: ShellRegions; pageId: string }): null {
  const { view } = regions;
  const report = useReport();
  const state = useSyncExternalStore(subscribeSidebar, sidebarState);
  const focus = useSyncExternalStore(subscribeSidebar, focusRequest);

  useEffect(() => modalStack.subscribe(() => {
    if (modalOpenedFrom(navElement())) dispatchSidebar({ type: 'open' });
  }), []);

  useEffect(() => {
    if (state.kind === 'closed' && state.intent === 'hover') {
      const timer = setTimeout(() => dispatchSidebar({ type: 'hover-elapsed' }), HOVER_OPEN_MS);
      return () => clearTimeout(timer);
    }
    if (state.kind === 'closing') {
      const timer = setTimeout(() => dispatchSidebar({
        type: 'close-elapsed',
        focusInside: navElement()?.contains(document.activeElement) === true || modalOpenedFrom(navElement()),
        pointerInside: pointerInsideSidebar(),
      }), CLOSE_DELAY_MS);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [state]);

  useEffect(() => sidebarChannel.listen(({ tab: requested }) => {
    const next = requested === 'agent' ? agentTab(lastAgent()) : requested;
    if (!isSidebarTab(next)) return;
    pressSidebarOpener(view, next, OPENERS.find((entry) => entry.opener === openerOf(next))!.id, false);
  }));

  // Focus moves after the render that made its target reachable.
  useEffect(() => {
    if (focus === null) return;
    const nav = navElement();
    if (focus.target !== 'page') {
      FOCUS_TARGETS[focus.target](nav, focus.id)?.focus();
      return undefined;
    }
    const page = document.getElementById(pageId);
    return page === null ? undefined : focusEditorWhenReady(page, nav);
  }, [focus, pageId]);

  // Kept words from a stopped tab: announced once on the status line, with a link that opens them (§7.2).
  const tab = sidebarTabFor(view.rail);
  const setRail = view.setRail;
  useEffect(() => {
    if (tab !== 'binder') return;
    const stops = Array.from(navElement()?.querySelectorAll('[data-testid="unsent-words"] [data-stop]') ?? [])
      .map((element) => element.getAttribute('data-stop'))
      .filter((stop): stop is string => stop !== null);
    if (stops.every((stop) => announcedStops.has(stop))) return;
    for (const stop of stops) announcedStops.add(stop);
    report({
      text: t`A stopped tab kept some words. They are in the binder, under Goals and sprint: `,
      tone: 'info',
      link: {
        label: t`show them`,
        after: '.',
        onClick: () => {
          seen.rail = 'binder';
          setRail('binder');
          dispatchSidebar({ type: 'open' });
          setGoalsOpen(true);
          requestSidebarFocus('kept');
        },
      },
    });
  }, [tab, report, setRail]);

  return null;
}
