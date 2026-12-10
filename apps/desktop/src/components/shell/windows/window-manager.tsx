/**
 * The windowed desktop (window-manager.md §4–§6): Modern's regions as windows on the stage, with a taskbar along the bottom. The
 * `window-manager` chunk, loaded only while Modern's Windows switch is on in a wide window, so neither Classic nor Modern without it
 * carries any of this (§11). The layout itself is `@caotang/windows`; use-window-desktop.ts keeps it and turns pointer and keys into its
 * actions, window-frame.tsx draws it, and this file adds what a project brings: its windows, tabs, pinned windows and requests.
 *
 * As everywhere in a shell (modern-interface.md §4.3), a window never re-implements a feature: its body is the region `Workspace`
 * built. Each document window holds tabs and mounts its active tab's own editor, which never moves to another parent (§3.3 rule 1a).
 */
/* lingui-set comment="Windowed desktop: windows and the taskbar." */

import { t } from '@lingui/core/macro';
import { Menu, MenuContent, MenuContextTrigger, MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator } from '@ui-sdk/react/menu';
import { mountedDocuments, openInto, pruneLayout, reduceLayout, toLogical, toPhysical, type NodeId, type SurfaceKind, type WindowRecord } from '@caotang/windows';
import { nodeById } from '@caotang/store';
import { flushSync } from 'react-dom';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import './window-manager.css';

import { onInspectorRequest } from '../../../app/inspector-request.js';
import { onNativeCommand, publishNativeDesktop } from '../../../app/native-os.js';
import { isOpenInEditorChord, isTextFieldTarget, resolveKey } from '../../../app/keymap.js';
import type { PaletteWindowCommand } from '../../../app/palette-model.js';
import { DocumentModeOutlet } from '../../DocumentModes.js';
import { LazyRegion, type LazyRegionName } from '../center-views.js';
import type { ShellRegions } from '../regions.js';
import type { ModernView } from '../modern/layout.js';
import { PageContent } from '../modern/page-content.js';
import { openPalette } from '../modern/requests.js';
import type { ModernSlot } from '../modern/slots.js';
import { PageShown } from '../../page-shown.js';
import { sceneInfoState } from '../modern/scene-info-store.js';
import { resolveScope } from '../../../app/corkboard-model.js';
import {
  DESKTOP_KINDS,
  PAGE_TAB,
  agentRect,
  goneWindows,
  initialLayout,
  keepsWindow,
  openAction,
  kindOfCenter,
  kindOfRail,
  pinAction,
  pinnedOf,
  taskbarOrder,
  windowOf,
  type DesktopKind,
  type PinnedExists,
} from './surfaces.js';
import type { TabDrop } from './tab-strip.js';
import { useWindowDesktop } from './use-window-desktop.js';
import { ARRANGEMENTS, DesktopView, TaskButton, Taskbar, arrangementLabel, direction } from './window-frame.js';

/** The tab strip and its drag, with UI SDK's tabs, load beside the desktop as a chunk of their own (§11). */
const TabStrip = lazy(async () => ({ default: (await import('./tab-strip.js')).TabStrip }));
export { windowsCatalogueReady } from './window-catalogue.js';

/** Each window's title by kind; a document window takes its open document's, a pinned window its entry's or folder's. */
const WINDOW_TITLES: Partial<Record<SurfaceKind, () => string>> = {
  binder: () => t`Binder`,
  inspector: () => t`Scene info`,
  agent: () => t`Agent`,
  board: () => t`Board`,
  timeline: () => t`Timeline`,
  codex: () => t`Codex`,
  pictures: () => t`Pictures`,
  sources: () => t`Sources`,
  findings: () => t`Findings`,
  activity: () => t`Activity`,
  trace: () => t`Trace`,
};

/** The region each window shows; the binder and the document windows draw their own. */
const WINDOW_REGIONS: Partial<Record<SurfaceKind, LazyRegionName>> = {
  inspector: 'inspector',
  agent: 'agentWindow',
  board: 'corkboard',
  timeline: 'timeline',
  pictures: 'pictures',
  sources: 'sources',
  codex: 'codex',
  findings: 'findings',
  activity: 'activity',
  trace: 'trace',
};

/** `palette` is Modern's palette slot: the desktop draws it with its own window commands (§6.1). */
type DesktopProps = { regions: ShellRegions; view: ModernView; notices: ReactNode; palette: ModernSlot | null };

/** One desktop per project: opening another project in place mounts a fresh one, so a layout is only ever saved under its own project (§8). */
export function WindowedDesktop(props: DesktopProps): ReactNode {
  return <ProjectDesktop key={props.regions.search.state.manifest.project.id} {...props} />;
}

function ProjectDesktop({ regions, notices, palette: Palette }: DesktopProps): ReactNode {
  /** The window whose taskbar button opened the context menu. */
  const [taskMenuFor, setTaskMenuFor] = useState<string | null>(null);
  /** Bumped by each **Open in a window of its own** on the codex, so a pinned codex window shows its entry again. */
  const [codexSerial, setCodexSerial] = useState(1);
  const { activeDocId } = regions.search;
  const { agentOpen, setAgentOpen, binderChoice, rail, center, setRail, setCenter } = regions.view;
  /** The binder choice and open document the desktop last answered, so only a new one opens a tab (rule 1). */
  const opened = useRef({ choice: binderChoice, doc: activeDocId });

  const title = useCallback(
    (w: WindowRecord): string => {
      const pin = pinnedOf(w);
      if (pin !== null) {
        const name =
          pin.kind === 'codex'
            ? (regions.search.state.manifest.codex ?? []).find((e) => e.id === pin.key)?.name
            : nodeById(regions.search.state, pin.key)?.title;
        return name || (pin.kind === 'codex' ? t`Codex` : t`Board`);
      }
      if (w.kind === 'document') {
        const id = w.doc === undefined ? regions.search.activeDocId : w.doc.active;
        const node = id === null || id === PAGE_TAB ? undefined : nodeById(regions.search.state, id);
        return node?.title || regions.projectName;
      }
      return WINDOW_TITLES[w.kind]?.() ?? t`Window`;
    },
    [regions.search.activeDocId, regions.search.state, regions.projectName],
  );
  const titleOf = (kind: DesktopKind): string => title({ id: windowOf(kind), kind, key: 'main', rect: { x: 0, y: 0, w: 0, h: 0 }, state: 'normal', z: 0 });

  const desktop = useWindowDesktop({
    owner: regions.search.state.manifest.project.id,
    title,
    focusField: true,
    presets: ARRANGEMENTS,
    // The saved arrangement for this project, without windows or scenes that are gone (§8); the first arrangement when nothing is saved
    // or the record cannot be read.
    restore: (stored, size) => {
      const state = regions.search.state;
      opened.current = { choice: binderChoice, doc: activeDocId };
      if (stored === null) {
        const info = sceneInfoState();
        const first = initialLayout(size, agentOpen, info.open && info.docked);
        const open = activeDocId !== null && nodeById(state, activeDocId)?.type === 'document';
        return { layout: open ? openInto(first, activeDocId, { placeholder: PAGE_TAB }, { desktop: size }) : first, dropped: 0 };
      }
      const pruned = pruneLayout(
        stored.layout,
        (w) => keepsWindow(w, existsIn(state)),
        (node) => node === PAGE_TAB || nodeById(state, node) !== undefined,
      );
      return { layout: reduceLayout(pruned.layout, { type: 'viewport', from: stored.desktop }, { desktop: size }), dropped: pruned.dropped };
    },
    restored: (layout, size) => {
      const agentWindow = layout.windows.some((w) => w.kind === 'agent');
      if (agentWindow && !agentOpen) setAgentOpen(true);
      else if (!agentWindow && agentOpen) desktop.dispatch(openAction('agent', agentRect(size)));
    },
    beforeArrange: (preset) => {
      const size = desktop.sizeRef.current;
      if (preset !== 'write-agent' || desktop.layoutRef.current?.windows.some((w) => w.kind === 'agent') !== false || size === null) return;
      desktop.dispatch(openAction('agent', agentRect(size)));
      setAgentOpen(true);
    },
    onClose: (id) => {
      if (id === windowOf('agent')) setAgentOpen(false);
      // Closing the Timeline window leaves the timeline, so the next request for it opens the window again.
      if (id === windowOf('timeline') && regions.view.center === 'timeline') setCenter('editor');
    },
    menu: {
      'detach-tab': (w) => {
        if (w.doc !== undefined) detach(w.doc.active);
      },
      pin: (w) => pin(w),
    },
    key: (event, facts, action) => {
      const target = event.target;
      // Ctrl+J toggles the agent here as Modern's companion does (modern-interface.md §8.11), before the text-field rule.
      if (resolveKey(facts, { inTextField: false, inBinder: false, shell: 'modern' }) === 'agent-toggle') {
        event.preventDefault();
        setAgentOpen(!agentOpen);
        return true;
      }
      // Ctrl+Enter on a binder row opens that document in a new document window (rule 1); the binder's own open still runs after.
      if (isOpenInEditorChord(facts, { inTextField: isTextFieldTarget(target), inBinder: false, shell: 'modern' }) && target instanceof Element && target.closest('[data-kind="binder"]') !== null) {
        const id = target.closest<HTMLElement>('[data-node-id]')?.dataset['nodeId'];
        if (id !== undefined && nodeById(regions.search.state, id)?.type === 'document') {
          desktop.dispatch((l, size) => openInto(l, id, { newWindow: true, placeholder: PAGE_TAB }, { desktop: size }), { focus: true });
        }
        return true;
      }
      if (action === null || desktop.layoutRef.current === null) return false;
      if (action === 'tab-next' || action === 'tab-previous' || action === 'tab-detach') {
        const w = documentWindow();
        if (w?.doc === undefined) return true;
        event.preventDefault();
        if (action === 'tab-detach') {
          detach(w.doc.active);
          return true;
        }
        const { tabs, active } = w.doc;
        const next = tabs[(tabs.indexOf(active) + (action === 'tab-next' ? 1 : -1) + tabs.length) % tabs.length]!;
        if (next !== active) activate(next);
        return true;
      }
      const preset = ARRANGEMENTS.find((p) => action === `preset-${p}`);
      if (preset === undefined) return false;
      event.preventDefault();
      desktop.arrange(preset);
      return true;
    },
  });
  const { layout, layoutRef, sizeRef, dispatch, announce } = desktop;

  // The agent window follows the workspace's agentOpen both ways (Ctrl+J, the agent's own Close, the taskbar).
  const agentWindowOpen = layout?.windows.some((w) => w.kind === 'agent') ?? false;
  useEffect(() => {
    if (layout === null) return;
    if (agentOpen && !agentWindowOpen && sizeRef.current !== null) dispatch(openAction('agent', agentRect(sizeRef.current)), { focus: true });
    else if (!agentOpen && agentWindowOpen) dispatch({ type: 'close', id: windowOf('agent') }, { focus: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentOpen]);

  // A document chosen anywhere (a binder row, Search, New) opens as a tab (rule 1): in the focused document window, else the most recent
  // one, else a new one; a document already open brings its tab and window forward instead.
  useEffect(() => {
    if (layout === null) return;
    const prev = opened.current;
    opened.current = { choice: binderChoice, doc: activeDocId };
    if (activeDocId === null || (prev.choice === binderChoice && prev.doc === activeDocId)) return;
    if (nodeById(regions.search.state, activeDocId)?.type !== 'document') return;
    dispatch((current, size) => openInto(current, activeDocId, { placeholder: PAGE_TAB }, { desktop: size }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDocId, binderChoice, layout === null]);

  // A scene deleted from the project closes its tab, and its window with its last tab (§3.3).
  useEffect(() => {
    const current = layoutRef.current;
    if (current === null) return;
    const gone = current.windows.flatMap((w) => (w.doc?.tabs ?? []).filter((n) => n !== PAGE_TAB && nodeById(regions.search.state, n) === undefined));
    if (gone.length > 0) dispatch({ type: 'removeNodes', nodes: gone });
  }, [regions.search.state, layout, layoutRef, dispatch]);

  // A codex entry or a folder deleted from the project closes the window pinned to it (§5.10).
  // The project state can change in place, so the effect runs on the list of gone windows, worked out on every render.
  const gonePinned = layout === null ? '' : goneWindows(layout.windows, existsIn(regions.search.state)).join('\n');
  useEffect(() => {
    const current = layoutRef.current;
    if (current === null || gonePinned === '') return;
    for (const id of gonePinned.split('\n')) dispatch({ type: 'close', id }, { focus: current.focused === id });
  }, [gonePinned, layoutRef, dispatch]);

  /** A closed kind opens, announced; a document opens the open document, if there is one, in a window of its own. */
  const openNew = (kind: DesktopKind): void => {
    const doc = activeDocId !== null && nodeById(regions.search.state, activeDocId)?.type === 'document' ? activeDocId : null;
    if (kind === 'agent') setAgentOpen(true);
    else if (kind === 'document' && doc !== null) dispatch((l, size) => openInto(l, doc, {}, { desktop: size }), { focus: true });
    else dispatch(openAction(kind), { focus: true });
    const name = titleOf(kind);
    announce(t`${name} opened`);
  };
  /**
   * Start's and the palette's open (§4): a closed kind opens, an open one comes to the front (restored if minimised), as a second open of
   * the same id does (§3.3 rule 1). Documents go to the most recently raised document window.
   */
  const openKind = (kind: DesktopKind): void => {
    const current = layoutRef.current;
    if (current === null) return;
    const existing =
      kind === 'document'
        ? [...current.windows].filter((w) => w.kind === 'document').sort((a, b) => b.z - a.z)[0]
        : current.windows.find((w) => w.id === windowOf(kind));
    if (existing === undefined) openNew(kind);
    else desktop.raise(existing);
  };

  // A view or a sidebar tab asked for anywhere (a mention chip shows the codex, Show in Findings, Open in timeline) opens its window
  // (§3.1), and the workspace's view state goes back to the page, so the next request is a change again. Each request is its own:
  // a sidebar tab never brings the timeline forward, nor the timeline a tab. The timeline stays chosen while its window is open,
  // because leaving it can ask about waiting timeline changes; closing its window leaves it (`onClose` above).
  useEffect(() => {
    if (layout === null) return;
    const fromRail = kindOfRail(rail);
    if (fromRail === null) return;
    openKind(fromRail);
    setRail('binder');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rail, layout === null]);
  useEffect(() => {
    if (layout === null) return;
    const fromCenter = kindOfCenter(center);
    if (fromCenter === null) return;
    // A folder chosen in the binder (or a new chapter) brings an open Board forward on its cards; it never opens one over the page.
    if (fromCenter !== 'board' || layoutRef.current?.windows.some((w) => w.kind === 'board') === true) openKind(fromCenter);
    if (center !== 'timeline') setCenter('editor');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [center, layout === null]);

  // Scene info's requests (the palette's Scene info, the binder's Edit synopsis, the synopsis chord) open the Scene info window before
  // the route focuses its field, so they answer here as Modern's popover does (#998).
  const openKindRef = useRef(openKind);
  useLayoutEffect(() => {
    openKindRef.current = openKind;
  });
  useEffect(
    () =>
      onInspectorRequest((_detail, event) => {
        if (layoutRef.current === null) return;
        event.preventDefault();
        flushSync(() => openKindRef.current('inspector'));
      }),
    [layoutRef],
  );

  const tabTitle = (node: NodeId): string => {
    if (node === PAGE_TAB) return t`Page`;
    return nodeById(regions.search.state, node)?.title || t`Untitled`;
  };
  /** Brings a tab forward in its window; a document tab also becomes the open document, so Scene info and the views follow it. */
  const activate = (node: NodeId): void => {
    dispatch({ type: 'activateTab', node }, { focus: true });
    if (node !== PAGE_TAB) regions.search.openNode(node);
  };
  const closeTab = (node: NodeId): void => {
    const name = tabTitle(node);
    dispatch({ type: 'closeTab', node }, { focus: true });
    announce(t`${name} closed`);
  };
  /** The keyboard path for a drag out (§6.1): the tab opens in a window of its own, offset from its source. */
  const detach = (node: NodeId): void => {
    const before = layoutRef.current;
    const lone = before?.windows.find((w) => w.doc?.tabs.includes(node))?.doc?.tabs.length === 1;
    dispatch({ type: 'detachTab', node }, { focus: true });
    const name = tabTitle(node);
    if (layoutRef.current !== before) announce(lone ? t`${name} moved` : t`${name} moved to a new window`);
  };
  const dropTab = (drop: TabDrop): void => {
    const size = sizeRef.current;
    const host = desktop.desktopRef.current;
    if (size === null || host === null) return;
    const name = tabTitle(drop.node);
    const holder = layoutRef.current?.windows.find((w) => w.doc?.tabs.includes(drop.node));
    if (holder === undefined) return;
    if ('target' in drop) {
      if (holder.id === drop.target) {
        dispatch({ type: 'moveTab', node: drop.node, index: drop.index });
        return;
      }
      dispatch({ type: 'attachTab', node: drop.node, target: drop.target, index: drop.index }, { focus: true });
      announce(t`${name} moved to another window`);
      return;
    }
    const box = host.getBoundingClientRect();
    const physical = toPhysical(holder.rect, size, direction());
    const rect = toLogical({ x: Math.round(drop.at.x - box.left - 24), y: Math.round(drop.at.y - box.top - 12), w: physical.w, h: physical.h }, size, direction());
    dispatch({ type: 'detachTab', node: drop.node, rect }, { focus: true });
    if ((holder.doc?.tabs.length ?? 0) > 1) announce(t`${name} moved to a new window`);
  };
  /** The document window tab keys act on: the focused window when it is one, else the most recently raised. */
  const documentWindow = (): WindowRecord | undefined => {
    const current = layoutRef.current;
    if (current === null) return undefined;
    const focused = desktop.focused();
    if (focused?.doc !== undefined) return focused;
    return [...current.windows].filter((w) => w.doc !== undefined && w.state !== 'minimised').sort((a, b) => b.z - a.z)[0];
  };

  // The desktop app's native Window menu (§10, W-6): it lists these windows and the arrangements, and its items come back here.
  useEffect(() => {
    if (layout === null) return;
    const open = taskbarOrder(layout.windows).flatMap(({ id }) => layout.windows.filter((w) => w.id === id));
    publishNativeDesktop({
      windows: open.map((w) => ({ id: w.id, title: title(w), focused: w.id === layout.focused && w.state !== 'minimised' })),
      arrangements: ARRANGEMENTS.map((preset) => ({ preset, label: arrangementLabel(preset) })),
      windowMenu: t`Window menu`,
    });
  }, [layout, title]);
  useEffect(() => () => publishNativeDesktop(undefined), []);
  useEffect(() =>
    onNativeCommand((command) => {
      const current = layoutRef.current;
      if (current === null) return;
      if (command.kind === 'arrange') desktop.arrange(command.preset);
      if (command.kind === 'focus-window' && current.windows.some((w) => w.id === command.id)) dispatch({ type: 'focus', id: command.id }, { focus: true });
      if (command.kind === 'window-menu' && current.focused !== undefined) desktop.openWindowMenu(current.focused);
    }),
  );

  /** What the Codex or Board window that follows the selection shows now, which **Open in a window of its own** pins (§5.10). */
  const followed = (w: WindowRecord): string | null => {
    if (w.id === windowOf('codex')) return regions.following?.codexEntry ?? null;
    if (w.id === windowOf('board')) return resolveScope(regions.search.state, regions.following?.boardScope ?? null).id;
    return null;
  };
  const pin = (w: WindowRecord): void => {
    const key = followed(w);
    if (key === null || (w.kind !== 'codex' && w.kind !== 'board')) return;
    const id = `${w.kind}:${key}`;
    const existed = layoutRef.current?.windows.some((x) => x.id === id) === true;
    if (w.kind === 'codex') setCodexSerial((n) => n + 1);
    dispatch(pinAction(w.kind, key, { ...w.rect, x: w.rect.x + 32, y: w.rect.y + 32 }), { focus: true });
    const shown = layoutRef.current?.windows.find((x) => x.id === id);
    if (shown === undefined) return;
    const n = title(shown);
    announce(existed ? t`${n} focused` : t`${n} opened in a window of its own`);
  };

  const editors = layout === null ? new Set<string>() : mountedDocuments(layout);
  // A media node's own view (a screenplay, a storyboard, a dialogue) shows in the window that holds the open document, else in the most
  // recent document window; Board, Timeline, Codex and Pictures are windows of their own (W-4).
  const mediaWindow =
    layout === null
      ? undefined
      : (layout.windows.find((w) => activeDocId !== null && w.doc?.tabs.includes(activeDocId) === true) ??
        [...layout.windows].filter((w) => w.doc !== undefined).sort((a, b) => b.z - a.z)[0]);
  /**
   * One document window's body: its active tab's own editor, which stays under this window for as long as the window lives (hidden, never
   * moved, while the window is minimised), or the open media node's view in the window that shows it. A minimised window past the
   * mounted-editor cap (W9) mounts nothing and reopens its document from disk when it comes back.
   */
  const documentBody = (w: WindowRecord): ReactNode => {
    const active = w.doc?.active ?? PAGE_TAB;
    if (!editors.has(w.id)) return <p className="wm-unloaded">{t`This window reopens its document when you bring it back.`}</p>;
    const views = mediaWindow?.id === w.id;
    const node = active === PAGE_TAB ? undefined : nodeById(regions.search.state, active);
    const ownMedia = views && regions.media !== null && (active === PAGE_TAB || active === activeDocId);
    if (node !== undefined && regions.isMedia?.(active) === true && !ownMedia) {
      const name = tabTitle(active);
      return (
        <div className="wm-empty-tab">
          <button type="button" className="button" onClick={() => activate(active)}>
            {t`Show ${name}`}
          </button>
        </div>
      );
    }
    const pageRegions: ShellRegions = {
      ...regions,
      editor: regions.editorFor === undefined ? regions.editor : regions.editorFor(node === undefined ? null : active, !ownMedia),
      media: ownMedia ? regions.media : null,
      view: { ...regions.view, center: 'editor' },
    };
    return (
      <PageShown.Provider value={w.state !== 'minimised'}>
        {/* A media view's mode switch (Script / Source, Graph / Ink), which Modern puts in its top ornament. */}
        {ownMedia ? <DocumentModeOutlet /> : null}
        <PageContent regions={pageRegions} view="write" agentOnPage={false} />
      </PageShown.Provider>
    );
  };

  const body = (w: WindowRecord): ReactNode => {
    if (w.doc !== undefined) {
      return (
        <Suspense fallback={null}>
          <TabStrip
            windowId={w.id}
            tabs={w.doc.tabs.map((node) => ({ node, title: tabTitle(node) }))}
            active={w.doc.active}
            dir={direction}
            onActivate={activate}
            onClose={closeTab}
            onDetach={detach}
            onDrop={dropTab}
          >
            {documentBody(w)}
          </TabStrip>
        </Suspense>
      );
    }
    const pinned = pinnedOf(w);
    if (pinned?.kind === 'codex') return <LazyRegion name="codex">{regions.codexFor?.(pinned.key, codexSerial)}</LazyRegion>;
    if (pinned?.kind === 'board') return <LazyRegion name="corkboard">{regions.corkboardFor?.(pinned.key)}</LazyRegion>;
    if (w.kind === 'binder') {
      return (
        <div className="wm-binder">
          {regions.binder}
          {regions.binderFooter}
        </div>
      );
    }
    const region = WINDOW_REGIONS[w.kind];
    return region === undefined ? null : <LazyRegion name={region} regions={regions} />;
  };

  /** A kind by name, as Start lists it: the document window is **Write**, as Modern's view is. */
  const kindName = (kind: DesktopKind): string => (kind === 'document' ? t`Write` : titleOf(kind));

  /** The taskbar button's context menu (§4): the window it names, as its state allows; a closed window's button only opens it. */
  const taskMenuItems = (): ReactNode => {
    const w = layout?.windows.find((x) => x.id === taskMenuFor);
    if (w === undefined) return <MenuItem value="open">{t`Open`}</MenuItem>;
    return (
      <>
        {w.state === 'normal' ? null : <MenuItem value="restore">{t`Restore`}</MenuItem>}
        {w.state === 'minimised' ? null : <MenuItem value="minimise">{t`Minimise`}</MenuItem>}
        {w.state === 'maximised' ? null : <MenuItem value="maximise">{t`Maximise`}</MenuItem>}
        <MenuItem value="snap-start">{t`Snap to the start half`}</MenuItem>
        <MenuItem value="snap-end">{t`Snap to the end half`}</MenuItem>
        <MenuSeparator />
        <MenuItem value="close">{t`Close`}</MenuItem>
        {(layout?.windows.length ?? 0) > 1 ? <MenuItem value="close-others">{t`Close the others`}</MenuItem> : null}
      </>
    );
  };
  const taskMenuAction = (value: string): void => {
    const id = taskMenuFor;
    if (id === null) return;
    const w = layoutRef.current?.windows.find((x) => x.id === id);
    if (w === undefined) {
      const entry = taskbarOrder(layoutRef.current?.windows ?? []).find((e) => e.id === id);
      if (value === 'open' && entry !== undefined) openNew(entry.kind);
    } else if (value === 'restore') {
      if (w.state === 'minimised') desktop.raise(w);
      else desktop.restoreWindow(id);
    } else if (value === 'close-others') {
      for (const other of layoutRef.current?.windows ?? []) if (other.id !== id) desktop.close(other.id);
      dispatch({ type: 'focus', id }, { focus: true });
    } else {
      desktop.menuAction(w, value);
    }
  };

  const windowCommands: PaletteWindowCommand[] = [
    ...DESKTOP_KINDS.map((kind) => {
      const name = kindName(kind);
      return { id: `open-${kind}`, label: t`${name} window`, words: [t`Open`] };
    }),
    ...ARRANGEMENTS.map((preset) => ({ id: `arrange-${preset}`, label: arrangementLabel(preset) })),
    { id: 'next', label: t`Next window` },
    { id: 'previous', label: t`Previous window` },
    { id: 'minimise', label: t`Minimise the window in front` },
    { id: 'maximise', label: t`Maximise the window in front` },
    { id: 'close', label: t`Close the window in front` },
  ];
  /** The palette's window commands, by id: the open and arrange ones by their kind or preset, the rest on the window in front. */
  const onFront: Readonly<Record<string, (id: string) => void>> = { minimise: desktop.minimise, maximise: desktop.maximise, close: desktop.close };
  const runWindowCommand = (command: string): void => {
    const kind = DESKTOP_KINDS.find((k) => command === `open-${k}`);
    const preset = ARRANGEMENTS.find((p) => command === `arrange-${p}`);
    const front = desktop.focused();
    if (kind !== undefined) openKind(kind);
    else if (preset !== undefined) desktop.arrange(preset);
    else if (command === 'next' || command === 'previous') desktop.cycle(command === 'next' ? 1 : -1);
    else if (front !== undefined) onFront[command]?.(front.id);
  };
  /**
   * The palette on the desktop (§6.1): the window commands, and a view or a sidebar tab chosen in it opens its window instead of changing
   * the page, so choosing a closed window's view again opens it again.
   */
  const paletteRegions: ShellRegions = {
    ...regions,
    view: {
      ...regions.view,
      setCenter: (mode) => openKind(kindOfCenter(mode) ?? 'document'),
      setRail: (tab) => openKind(kindOfRail(tab) ?? 'binder'),
    },
    windows: { commands: windowCommands, run: runWindowCommand },
  };

  const documentOpen = layout?.windows.some((w) => w.kind === 'document') ?? false;
  return (
    <DesktopView
      desktop={desktop}
      before={notices}
      body={body}
      extras={(w) => ({ editor: w.doc === undefined ? undefined : editors.has(w.id) ? 'mounted' : 'unloaded', pinnable: regions.codexFor !== undefined && followed(w) !== null })}
      empty={documentOpen ? null : { text: t`The page is closed. Your work is saved.`, action: t`Open the page`, run: () => openNew('document') }}
      kinds={DESKTOP_KINDS.map((kind) => ({ kind, label: kindName(kind), open: () => openKind(kind) }))}
      start={
        <>
          <MenuGroup>
            <MenuGroupLabel>{t`Arrange`}</MenuGroupLabel>
            {ARRANGEMENTS.map((preset) => (
              <MenuItem key={preset} value={preset} onSelect={() => desktop.arrange(preset)}>
                {arrangementLabel(preset)}
              </MenuItem>
            ))}
          </MenuGroup>
          <MenuSeparator />
          <MenuItem value="search" onSelect={() => openPalette()}>{t`Search…`}</MenuItem>
          {regions.actions
            .filter((action) => action.id === 'settings' || action.id === 'projects')
            .map((action) => (
              <MenuItem key={action.id} value={action.id} onSelect={() => action.run()}>
                {action.label}
              </MenuItem>
            ))}
        </>
      }
      taskbar={
        <Menu onAction={(value) => taskMenuAction(value)}>
          <MenuContextTrigger
            className="wm-taskbar-trigger"
            onContextMenuCapture={(event) => setTaskMenuFor(taskOf(event.target))}
            onKeyDownCapture={(event) => {
              if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
              const button = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-wm-task]') : null;
              if (button === null) return;
              setTaskMenuFor(button.dataset['wmTask'] ?? null);
              // WebKit sends no contextmenu event for these keys, so the button asks for its menu itself, in every engine alike.
              event.preventDefault();
              const box = button.getBoundingClientRect();
              button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + box.width / 2, clientY: box.top }));
            }}
          >
            <Taskbar disabled={layout === null}>
              {taskbarOrder(layout?.windows ?? []).map(({ id, kind }) => {
                const w = layout?.windows.find((x) => x.id === id);
                return (
                  <TaskButton key={id} id={id} kind={kind} window={w} front={layout?.focused} onPress={() => desktop.press(id, () => openNew(kind))} onClose={() => desktop.close(id)}>
                    {w === undefined ? titleOf(kind) : title(w)}
                  </TaskButton>
                );
              })}
            </Taskbar>
          </MenuContextTrigger>
          <MenuContent className="modern-popover mat-thick wm-menu" aria-label={t`Window`}>
            {taskMenuItems()}
          </MenuContent>
        </Menu>
      }
      tray={<div className="wm-tray">{regions.saveState}</div>}
      after={Palette === null ? null : <Palette regions={paletteRegions} pageId="modern-page" />}
    />
  );
}

/** Whether a pinned window's codex entry or board folder still exists (§5.10). */
function existsIn(state: Parameters<typeof resolveScope>[0]): PinnedExists {
  return {
    entry: (id) => (state.manifest.codex ?? []).some((e) => e.id === id),
    folder: (id) => nodeById(state, id) !== undefined && resolveScope(state, id).id === id,
  };
}

/** The taskbar button an event came from, by the window id it names. */
function taskOf(target: EventTarget): string | null {
  return target instanceof Element ? (target.closest<HTMLElement>('[data-wm-task]')?.dataset['wmTask'] ?? null) : null;
}
