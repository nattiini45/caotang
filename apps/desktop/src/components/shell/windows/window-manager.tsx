/**
 * The windowed desktop (window-manager.md §4–§6): Modern's regions as windows on the stage, with a taskbar along the bottom. The
 * `window-manager` chunk, loaded only while Modern's Windows switch is on in a wide window, so neither Classic nor Modern without it
 * carries any of this (§11). The layout itself is `@caotang/windows`; this file draws it and turns pointer and keys into its actions.
 *
 * As everywhere in a shell (modern-interface.md §4.3), a window never re-implements a feature: its body is the region `Workspace`
 * built. Each document window holds tabs and mounts its active tab's own editor, which never moves to another parent (§3.3 rule 1a).
 */
/* lingui-set comment="Windowed desktop: windows and the taskbar." */

import { t } from '@lingui/core/macro';
import { Menu, MenuContent, MenuContextTrigger, MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator, MenuTrigger } from '@ui-sdk/react/menu';
import { Toolbar, ToolbarButton } from '@ui-sdk/react/toolbar';
import {
  mountedDocuments,
  openInto,
  pruneLayout,
  reduceLayout,
  toLogical,
  toPhysical,
  type Layout,
  type NodeId,
  type PresetId,
  type Size,
  type SnapZone,
  type WindowAction,
  type WindowRecord,
} from '@caotang/windows';
import { nodeById } from '@caotang/store';
import { flushSync } from 'react-dom';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import './window-manager.css';

import { onInspectorRequest } from '../../../app/inspector-request.js';
import { onNativeCommand, publishNativeDesktop } from '../../../app/native-os.js';
import { MODAL_DIALOG_SELECTOR, isImeEnter, isOpenInEditorChord, isTextFieldTarget, keyFacts, resolveKey } from '../../../app/keymap.js';
import type { PaletteWindowCommand } from '../../../app/palette-model.js';
import { resolveWindowKey } from '../../../app/window-keys.js';
import { DocumentModeOutlet } from '../../DocumentModes.js';
import { LazyBoundary } from '../../lazy-view.js';
import type { ShellRegions } from '../regions.js';
import type { ModernView } from '../modern/layout.js';
import { PageContent } from '../modern/page-content.js';
import { openPalette } from '../modern/requests.js';
import type { ModernSlot } from '../modern/slots.js';
import { PageShown } from '../../page-shown.js';
import { sceneInfoState } from '../modern/scene-info-store.js';
import { layoutSaver, loadLayout } from './layout-store.js';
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
import { direction, frameId, minimiseMotion, SnapPreview, useFrameInteractions, WindowFrame } from './window-frame.js';

/** The tab strip and its drag, with UI SDK's tabs, load beside the desktop as a chunk of their own (§11). */
const TabStrip = lazy(async () => ({ default: (await import('./tab-strip.js')).TabStrip }));
export { windowsCatalogueReady } from './window-catalogue.js';

const PRESET_KEYS = {
  'preset-side-by-side': 'side-by-side',
  'preset-three-columns': 'three-columns',
  'preset-grid': 'grid',
  'preset-write-agent': 'write-agent',
} as const satisfies Record<string, PresetId>;

/** The arrangements Start, the window menu, the palette and Ctrl+Alt+1..4 offer (§5.5). */
const ARRANGEMENTS = ['side-by-side', 'three-columns', 'grid', 'write-agent'] as const satisfies readonly PresetId[];
type Arrangement = (typeof ARRANGEMENTS)[number];

/** `palette` is Modern's palette slot: the desktop draws it with its own window commands (§6.1). */
type DesktopProps = { regions: ShellRegions; view: ModernView; notices: ReactNode; palette: ModernSlot | null };

/** One desktop per project: opening another project in place mounts a fresh one, so a layout is only ever saved under its own project (§8). */
export function WindowedDesktop(props: DesktopProps): ReactNode {
  return <ProjectDesktop key={props.regions.search.state.manifest.project.id} {...props} />;
}

function ProjectDesktop({ regions, notices, palette: Palette }: DesktopProps): ReactNode {
  const desktopRef = useRef<HTMLDivElement>(null);
  const sizeRef = useRef<Size | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const layoutRef = useRef<Layout | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const lastFocus = useRef(new Map<string, HTMLElement>());
  /** The window whose taskbar button opened the context menu. */
  const [taskMenuFor, setTaskMenuFor] = useState<string | null>(null);
  /** Bumped by each **Open in a window of its own** on the codex, so a pinned codex window shows its entry again. */
  const [codexSerial, setCodexSerial] = useState(1);
  const moveFocus = useRef(false);
  const { agentOpen, setAgentOpen } = regions.view;
  const agentOpenRef = useRef(agentOpen);
  const { activeDocId } = regions.search;
  const { binderChoice } = regions.view;
  const latest = useRef({ activeDocId, binderChoice });
  useLayoutEffect(() => {
    agentOpenRef.current = agentOpen;
    latest.current = { activeDocId, binderChoice };
  });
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
      switch (w.kind) {
        case 'binder':
          return t`Binder`;
        case 'inspector':
          return t`Scene info`;
        case 'agent':
          return t`Agent`;
        case 'board':
          return t`Board`;
        case 'timeline':
          return t`Timeline`;
        case 'codex':
          return t`Codex`;
        case 'pictures':
          return t`Pictures`;
        case 'sources':
          return t`Sources`;
        case 'findings':
          return t`Findings`;
        case 'activity':
          return t`Activity`;
        case 'trace':
          return t`Trace`;
        case 'document': {
          const id = w.doc === undefined ? regions.search.activeDocId : w.doc.active;
          const node = id === null || id === PAGE_TAB ? undefined : nodeById(regions.search.state, id);
          return node?.title || regions.projectName;
        }
        default:
          return t`Window`;
      }
    },
    [regions.search.activeDocId, regions.search.state, regions.projectName],
  );
  const titleOf = (kind: DesktopKind): string => title({ id: windowOf(kind), kind, key: 'main', rect: { x: 0, y: 0, w: 0, h: 0 }, state: 'normal', z: 0 });

  const dispatch = useCallback(
    (action: WindowAction | ((layout: Layout, desktop: Size) => Layout), options: { focus?: boolean; say?: (w: string) => string } = {}): void => {
      const size = sizeRef.current;
      const prev = layoutRef.current;
      if (size === null || prev === null) return;
      const next = typeof action === 'function' ? action(prev, size) : reduceLayout(prev, action, { desktop: size });
      if (next === prev) return;
      layoutRef.current = next;
      setLayout(next);
      if (options.focus === true) moveFocus.current = true;
      if (options.say !== undefined && typeof action !== 'function' && 'id' in action) {
        const w = prev.windows.find((x) => x.id === action.id) ?? next.windows.find((x) => x.id === action.id);
        if (w) setAnnouncement(options.say(title(w)));
      }
    },
    [title],
  );

  const projectId = regions.search.state.manifest.project.id;
  // The desktop's data-layout-save is 'pending' from a change until its debounced write lands, then 'saved' (§8).
  const [savedLayout, setSavedLayout] = useState<Layout | null>(null);
  const saver = useMemo(() => layoutSaver(projectId, undefined, (stored) => setSavedLayout(stored.layout)), [projectId]);
  const [dropped, setDropped] = useState(0);

  // The saved arrangement for this project, scaled to this desktop, without windows or scenes that are gone (§8); the first
  // arrangement when nothing is saved or the record cannot be read.
  // A restore that lands after the desktop has gone (Windows turned off, a narrow window) changes nothing.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const restore = (size: Size): void => {
    const state = regions.search.state;
    void loadLayout(projectId).then((stored) => {
      if (!mounted.current || layoutRef.current !== null) return;
      const desktop = sizeRef.current ?? size;
      let next: Layout;
      if (stored === null) {
        const info = sceneInfoState();
        next = initialLayout(desktop, agentOpenRef.current, info.open && info.docked);
        const open = latest.current.activeDocId;
        if (open !== null && nodeById(state, open)?.type === 'document') next = openInto(next, open, { placeholder: PAGE_TAB }, { desktop });
      } else {
        const pruned = pruneLayout(
          stored.layout,
          (w) => keepsWindow(w, existsIn(state)),
          (node) => node === PAGE_TAB || nodeById(state, node) !== undefined,
        );
        next = reduceLayout(pruned.layout, { type: 'viewport', from: stored.desktop }, { desktop });
        if (pruned.dropped > 0) setDropped(pruned.dropped);
      }
      layoutRef.current = next;
      opened.current = { choice: latest.current.binderChoice, doc: latest.current.activeDocId };
      setLayout(next);
      const agentWindow = next.windows.some((w) => w.kind === 'agent');
      if (agentWindow && !agentOpenRef.current) setAgentOpen(true);
      else if (!agentWindow && agentOpenRef.current) dispatch(openAction('agent', agentRect(desktop)));
    });
  };

  useEffect(() => {
    if (layout !== null && size !== null) saver.schedule({ layout, desktop: size });
  }, [layout, size, saver]);
  useEffect(() => {
    window.addEventListener('pagehide', saver.flush);
    return () => {
      window.removeEventListener('pagehide', saver.flush);
      saver.flush();
    };
  }, [saver]);

  useLayoutEffect(() => {
    const node = desktopRef.current;
    if (node === null) return;
    const measure = (): void => {
      const size = { w: Math.round(node.clientWidth), h: Math.round(node.clientHeight) };
      if (size.w === 0 || size.h === 0) return;
      const from = sizeRef.current;
      sizeRef.current = size;
      setSize(size);
      if (from === null) {
        restore(size);
      } else if (layoutRef.current === null) {
        return;
      } else if (from !== null && (from.w !== size.w || from.h !== size.h)) {
        const next = reduceLayout(layoutRef.current, { type: 'viewport', from }, { desktop: size });
        layoutRef.current = next;
        setLayout(next);
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
    // The first layout reads agentOpen once; later changes go through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    dispatch((current, desktop) => openInto(current, activeDocId, { placeholder: PAGE_TAB }, { desktop }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDocId, binderChoice, layout === null]);

  // A scene deleted from the project closes its tab, and its window with its last tab (§3.3).
  useEffect(() => {
    const current = layoutRef.current;
    if (current === null) return;
    const gone = current.windows.flatMap((w) => (w.doc?.tabs ?? []).filter((n) => n !== PAGE_TAB && nodeById(regions.search.state, n) === undefined));
    if (gone.length > 0) dispatch({ type: 'removeNodes', nodes: gone });
  }, [regions.search.state, layout, dispatch]);

  // A codex entry or a folder deleted from the project closes the window pinned to it (§5.10).
  // The project state can change in place, so the effect runs on the list of gone windows, worked out on every render.
  const gonePinned = layout === null ? '' : goneWindows(layout.windows, existsIn(regions.search.state)).join('\n');
  useEffect(() => {
    const current = layoutRef.current;
    if (current === null || gonePinned === '') return;
    for (const id of gonePinned.split('\n')) dispatch({ type: 'close', id }, { focus: current.focused === id });
  }, [gonePinned, dispatch]);

  // After a close, a minimise or a switch, focus goes to the window that now has it, at the element it last had (§6.3).
  useEffect(() => {
    if (!moveFocus.current || layout === null) return;
    moveFocus.current = false;
    const id = layout.focused;
    if (id === undefined) {
      desktopRef.current?.parentElement?.querySelector<HTMLElement>('[data-wm-taskbar] button')?.focus();
      return;
    }
    const remembered = lastFocus.current.get(id);
    if (remembered?.isConnected === true) {
      remembered.focus();
      return;
    }
    const frame = document.getElementById(frameId(id));
    (frame?.querySelector<HTMLElement>('.wm-body :is(textarea, input:not([type="hidden"]), [contenteditable="true"])') ?? frame)?.focus();
  }, [layout]);

  const close = (id: string): void => {
    if (id === windowOf('agent')) setAgentOpen(false);
    // Closing the Timeline window leaves the timeline, so the next request for it opens the window again.
    if (id === windowOf('timeline') && regions.view.center === 'timeline') regions.view.setCenter('editor');
    dispatch({ type: 'close', id }, { focus: true, say: (n) => t`${n} closed` });
  };
  const minimise = (id: string): void => {
    minimiseMotion(id);
    dispatch({ type: 'minimise', id }, { focus: true, say: (n) => t`${n} minimised` });
  };
  const toggleMaximise = (w: WindowRecord): void =>
    dispatch({ type: 'toggleMaximise', id: w.id }, { say: (n) => (w.state === 'maximised' ? t`${n} restored` : t`${n} maximised`) });
  const snap = (id: string, zone: SnapZone): void =>
    dispatch({ type: 'snap', id, zone }, { say: (n) => (zone === 'start-half' ? t`${n} snapped to the start half` : t`${n} snapped to the end half`) });

  const launch = (kind: DesktopKind, id: string = windowOf(kind)): void => {
    const current = layoutRef.current;
    const w = current?.windows.find((x) => x.id === id);
    if (w === undefined) {
      const doc = activeDocId !== null && nodeById(regions.search.state, activeDocId)?.type === 'document' ? activeDocId : null;
      if (kind === 'agent') setAgentOpen(true);
      else if (kind === 'document' && doc !== null) dispatch((l, desktop) => openInto(l, doc, {}, { desktop }), { focus: true });
      else dispatch(openAction(kind), { focus: true });
      const name = titleOf(kind);
      setAnnouncement(t`${name} opened`);
      return;
    }
    if (current?.focused === w.id && w.state !== 'minimised') minimise(w.id);
    else dispatch({ type: 'focus', id: w.id }, { focus: true, say: (n) => (w.state === 'minimised' ? t`${n} restored` : t`${n} focused`) });
  };
  /**
   * Start's and the palette's open (§4): a closed kind opens, an open one comes to the front (restored if minimised), as a second open of
   * the same id does (§3.3 rule 1). Documents go to the most recently raised document window.
   */
  const openKind = (kind: DesktopKind): void => {
    const current = layoutRef.current;
    if (current === null) return;
    const name = titleOf(kind);
    const existing =
      kind === 'document'
        ? [...current.windows].filter((w) => w.kind === 'document').sort((a, b) => b.z - a.z)[0]
        : current.windows.find((w) => w.id === windowOf(kind));
    if (existing !== undefined) {
      if (current.focused === existing.id && existing.state !== 'minimised') {
        document.getElementById(frameId(existing.id))?.focus();
        return;
      }
      dispatch({ type: 'focus', id: existing.id }, { focus: true, say: (n) => (existing.state === 'minimised' ? t`${n} restored` : t`${n} focused`) });
      return;
    }
    launch(kind);
    setAnnouncement(t`${name} opened`);
  };

  // A view or a sidebar tab asked for anywhere (a mention chip shows the codex, Show in Findings, Open in timeline) opens its window
  // (§3.1), and the workspace's view state goes back to the page, so the next request is a change again. Each request is its own:
  // a sidebar tab never brings the timeline forward, nor the timeline a tab. The timeline stays chosen while its window is open,
  // because leaving it can ask about waiting timeline changes; closing its window leaves it (`close` below).
  const { rail, center, setRail, setCenter } = regions.view;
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
    [],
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
    setAnnouncement(t`${name} closed`);
  };
  /** The keyboard path for a drag out (§6.1): the tab opens in a window of its own, offset from its source. */
  const detach = (node: NodeId): void => {
    const before = layoutRef.current;
    const lone = before?.windows.find((w) => w.doc?.tabs.includes(node))?.doc?.tabs.length === 1;
    dispatch({ type: 'detachTab', node }, { focus: true });
    const name = tabTitle(node);
    if (layoutRef.current !== before) setAnnouncement(lone ? t`${name} moved` : t`${name} moved to a new window`);
  };
  const dropTab = (drop: TabDrop): void => {
    const size = sizeRef.current;
    const host = desktopRef.current;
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
      setAnnouncement(t`${name} moved to another window`);
      return;
    }
    const box = host.getBoundingClientRect();
    const physical = toPhysical(holder.rect, size, direction());
    const rect = toLogical({ x: Math.round(drop.at.x - box.left - 24), y: Math.round(drop.at.y - box.top - 12), w: physical.w, h: physical.h }, size, direction());
    dispatch({ type: 'detachTab', node: drop.node, rect }, { focus: true });
    if ((holder.doc?.tabs.length ?? 0) > 1) setAnnouncement(t`${name} moved to a new window`);
  };
  const arrange = (preset: PresetId): void => {
    if (preset === 'write-agent' && layoutRef.current?.windows.some((w) => w.kind === 'agent') === false && sizeRef.current !== null) {
      dispatch(openAction('agent', agentRect(sizeRef.current)));
      setAgentOpen(true);
    }
    const before = layoutRef.current;
    dispatch({ type: 'preset', preset }, { focus: true });
    const after = layoutRef.current;
    if (after === before || after === null) {
      setAnnouncement(t`Open another window to arrange them.`);
      return;
    }
    const list = after.windows
      .filter((w) => w.state === 'snapped')
      .sort((a, b) => b.z - a.z)
      .map((w) => title(w))
      .join(', ');
    switch (after.preset ?? preset) {
      case 'side-by-side':
        setAnnouncement(t`Side by side: ${list}`);
        break;
      case 'three-columns':
        setAnnouncement(t`Three columns: ${list}`);
        break;
      case 'grid':
        setAnnouncement(t`Grid: ${list}`);
        break;
      default:
        setAnnouncement(t`Writing beside the agent: ${list}`);
    }
  };
  /** The document window tab keys act on: the focused window when it is one, else the most recently raised. */
  const documentWindow = (): WindowRecord | undefined => {
    const current = layoutRef.current;
    if (current === null) return undefined;
    const focused = current.windows.find((w) => w.id === current.focused);
    if (focused?.doc !== undefined) return focused;
    return [...current.windows].filter((w) => w.doc !== undefined && w.state !== 'minimised').sort((a, b) => b.z - a.z)[0];
  };

  const { preview, keyboardMode, setKeyboardMode, keyboardModeRef, beginGesture, moveGesture, endGesture, keyboardKey } = useFrameInteractions({
    desktopRef,
    sizeRef,
    layoutRef,
    dispatch,
    snap,
    title,
    announce: setAnnouncement,
  });

  // The chords (§6.1), while the desktop is on: they act on the focused window.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (keyboardModeRef.current !== null) {
        keyboardKey(event);
        return;
      }
      const target = event.target;
      if (target instanceof Element && target.closest(MODAL_DIALOG_SELECTOR) !== null) return;
      // Ctrl+J toggles the agent here as Modern's companion does (modern-interface.md §8.11), before the text-field rule.
      const facts = { ...keyFacts(event), composing: isImeEnter(event) };
      if (resolveKey(facts, { inTextField: false, inBinder: false, shell: 'modern' }) === 'agent-toggle') {
        event.preventDefault();
        setAgentOpen(!agentOpenRef.current);
        return;
      }
      // Ctrl+Enter on a binder row opens that document in a new document window (rule 1); the binder's own open still runs after.
      if (isOpenInEditorChord(facts, { inTextField: isTextFieldTarget(target), inBinder: false, shell: 'modern' }) && target instanceof Element && target.closest('[data-kind="binder"]') !== null) {
        const id = target.closest<HTMLElement>('[data-node-id]')?.dataset['nodeId'];
        if (id !== undefined && nodeById(regions.search.state, id)?.type === 'document') {
          dispatch((l, desktop) => openInto(l, id, { newWindow: true, placeholder: PAGE_TAB }, { desktop }), { focus: true });
        }
        return;
      }
      const action = resolveWindowKey(facts);
      const current = layoutRef.current;
      if (action === null || current === null) return;
      if (action === 'tab-next' || action === 'tab-previous' || action === 'tab-detach') {
        const w = documentWindow();
        if (w?.doc === undefined) return;
        event.preventDefault();
        if (action === 'tab-detach') {
          detach(w.doc.active);
          return;
        }
        const { tabs, active } = w.doc;
        const next = tabs[(tabs.indexOf(active) + (action === 'tab-next' ? 1 : -1) + tabs.length) % tabs.length]!;
        if (next !== active) activate(next);
        return;
      }
      if (action in PRESET_KEYS) {
        event.preventDefault();
        arrange(PRESET_KEYS[action as keyof typeof PRESET_KEYS]);
        return;
      }
      const focused = current.windows.find((w) => w.id === current.focused);
      if (action === 'window-next' || action === 'window-previous') {
        event.preventDefault();
        dispatch({ type: 'cycle', direction: action === 'window-next' ? 1 : -1 }, { focus: true });
        return;
      }
      if (focused === undefined) return;
      event.preventDefault();
      const ltr = direction() === 'ltr';
      switch (action) {
        case 'window-snap-left':
          snap(focused.id, ltr ? 'start-half' : 'end-half');
          break;
        case 'window-snap-right':
          snap(focused.id, ltr ? 'end-half' : 'start-half');
          break;
        case 'window-maximise':
          dispatch({ type: 'maximise', id: focused.id }, { say: (n) => t`${n} maximised` });
          break;
        case 'window-restore':
          dispatch({ type: 'restore', id: focused.id }, { say: (n) => t`${n} restored` });
          break;
        case 'window-minimise':
          minimise(focused.id);
          break;
        case 'window-close':
          close(focused.id);
          break;
        case 'window-menu':
          document.getElementById(frameId(focused.id))?.querySelector<HTMLButtonElement>('.wm-menu-trigger')?.click();
          break;
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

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
      if (command.kind === 'arrange') arrange(command.preset);
      if (command.kind === 'focus-window' && current.windows.some((w) => w.id === command.id)) dispatch({ type: 'focus', id: command.id }, { focus: true });
      if (command.kind === 'window-menu' && current.focused !== undefined) {
        document.getElementById(frameId(current.focused))?.querySelector<HTMLButtonElement>('.wm-menu-trigger')?.click();
      }
    }),
  );

  const menuAction = (w: WindowRecord, value: string): void => {
    switch (value) {
      case 'restore':
        dispatch({ type: 'restore', id: w.id }, { say: (n) => t`${n} restored` });
        break;
      case 'move':
      case 'size':
        setKeyboardMode({ id: w.id, mode: value, origin: w.rect, rect: w.rect });
        {
          const name = title(w);
          setAnnouncement(t`${name}: use the arrow keys, then press Enter`);
        }
        requestAnimationFrame(() => document.getElementById(frameId(w.id))?.focus());
        break;
      case 'minimise':
        minimise(w.id);
        break;
      case 'maximise':
        dispatch({ type: 'maximise', id: w.id }, { say: (n) => t`${n} maximised` });
        break;
      case 'snap-start':
        snap(w.id, 'start-half');
        break;
      case 'snap-end':
        snap(w.id, 'end-half');
        break;
      case 'close':
        close(w.id);
        break;
      case 'detach-tab':
        if (w.doc !== undefined) detach(w.doc.active);
        break;
      case 'pin':
        pin(w);
        break;
      case 'side-by-side':
      case 'three-columns':
      case 'grid':
      case 'write-agent':
        arrange(value);
        break;
    }
  };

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
    setAnnouncement(existed ? t`${n} focused` : t`${n} opened in a window of its own`);
  };

  const body = (w: WindowRecord): ReactNode => {
    const pinned = pinnedOf(w);
    if (pinned?.kind === 'codex') return <LazyBoundary label={t`the codex`}>{regions.codexFor?.(pinned.key, codexSerial)}</LazyBoundary>;
    if (pinned?.kind === 'board') return <LazyBoundary label={t`the corkboard`}>{regions.corkboardFor?.(pinned.key)}</LazyBoundary>;
    switch (w.kind) {
      case 'binder':
        return (
          <div className="wm-binder">
            {regions.binder}
            {regions.binderFooter}
          </div>
        );
      case 'inspector':
        return <LazyBoundary label={t`Scene info`}>{regions.inspector}</LazyBoundary>;
      case 'agent':
        return <LazyBoundary label={t`the agent`}>{regions.agentWindow}</LazyBoundary>;
      case 'board':
        return <LazyBoundary label={t`the corkboard`}>{regions.corkboard}</LazyBoundary>;
      case 'timeline':
        return <LazyBoundary label={t`the timeline`}>{regions.timeline}</LazyBoundary>;
      case 'pictures':
        return <LazyBoundary label={t`the pictures`}>{regions.pictures}</LazyBoundary>;
      case 'sources':
        return <LazyBoundary label={t`the sources`}>{regions.sources}</LazyBoundary>;
      case 'codex':
        return <LazyBoundary label={t`the codex`}>{regions.codex}</LazyBoundary>;
      case 'findings':
        return <LazyBoundary label={t`Findings`}>{regions.findings}</LazyBoundary>;
      case 'activity':
        return <LazyBoundary label={t`Activity`}>{regions.activity}</LazyBoundary>;
      case 'trace':
        return <LazyBoundary label={t`Trace`}>{regions.trace}</LazyBoundary>;
      default:
        return null;
    }
  };

  const documentOpen = layout?.windows.some((w) => w.kind === 'document') ?? false;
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
    const editorVisible = !ownMedia;
    const pageRegions: ShellRegions = {
      ...regions,
      editor: regions.editorFor === undefined ? regions.editor : regions.editorFor(node === undefined ? null : active, editorVisible),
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
      if (value === 'open' && entry !== undefined) launch(entry.kind, id);
      return;
    }
    if (value === 'restore') {
      if (w.state === 'minimised') dispatch({ type: 'focus', id }, { focus: true, say: (n) => t`${n} restored` });
      else dispatch({ type: 'restore', id }, { say: (n) => t`${n} restored` });
    } else if (value === 'close-others') {
      for (const other of layoutRef.current?.windows ?? []) if (other.id !== id) close(other.id);
      dispatch({ type: 'focus', id }, { focus: true });
    } else {
      menuAction(w, value);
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
  const runWindowCommand = (command: string): void => {
    const kind = DESKTOP_KINDS.find((k) => command === `open-${k}`);
    if (kind !== undefined) {
      openKind(kind);
      return;
    }
    const preset = ARRANGEMENTS.find((p) => command === `arrange-${p}`);
    if (preset !== undefined) {
      arrange(preset);
      return;
    }
    if (command === 'next' || command === 'previous') {
      dispatch({ type: 'cycle', direction: command === 'next' ? 1 : -1 }, { focus: true });
      return;
    }
    const current = layoutRef.current;
    const focused = current?.windows.find((w) => w.id === current.focused);
    if (focused === undefined) return;
    if (command === 'minimise') minimise(focused.id);
    else if (command === 'maximise') dispatch({ type: 'maximise', id: focused.id }, { say: (n) => t`${n} maximised` });
    else if (command === 'close') close(focused.id);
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

  return (
    <div className="wm-root" data-testid="windowed-desktop" data-layout-save={layout === null ? undefined : savedLayout === layout ? 'saved' : 'pending'}>
      {notices}
      <div className="wm-desktop" ref={desktopRef} data-testid="wm-desktop">
        {layout !== null && size !== null
          ? layout.windows.map((w) => (
              <WindowFrame
                key={w.id}
                record={w}
                title={title(w)}
                focused={layout.focused === w.id}
                desktop={size}
                keyboardMode={keyboardMode?.id === w.id ? keyboardMode.mode : null}
                editor={w.doc === undefined ? undefined : editors.has(w.id) ? 'mounted' : 'unloaded'}
                pinnable={regions.codexFor !== undefined && followed(w) !== null}
                onMenuAction={(value) => menuAction(w, value)}
                onFocusWithin={(target) => {
                  lastFocus.current.set(w.id, target);
                  if (layoutRef.current?.focused !== w.id) dispatch({ type: 'focus', id: w.id });
                }}
                onPointerDownFrame={() => {
                  if (layoutRef.current?.focused !== w.id) dispatch({ type: 'focus', id: w.id });
                }}
                onBeginGesture={(event, edge) => beginGesture(event, w, edge)}
                onMoveGesture={moveGesture}
                onEndGesture={endGesture}
                onMinimise={() => minimise(w.id)}
                onToggleMaximise={() => toggleMaximise(w)}
                onClose={() => close(w.id)}
              >
                {w.doc === undefined ? (
                  body(w)
                ) : (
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
                )}
              </WindowFrame>
            ))
          : null}
        {documentOpen || layout === null ? null : (
          <div className="wm-empty">
            <p>{t`The page is closed. Your work is saved.`}</p>
            <button type="button" className="button" onClick={() => launch('document')}>
              {t`Open the page`}
            </button>
          </div>
        )}
        {preview === null ? null : <SnapPreview rect={preview} />}
        {dropped === 0 ? null : (
          <div className="wm-notice mat-thick" role="status" data-testid="wm-dropped">
            <p>{t`Windows for things that no longer exist were not reopened.`}</p>
            <button type="button" className="button" onClick={() => setDropped(0)}>
              {t`Dismiss`}
            </button>
          </div>
        )}
      </div>
      <div className="wm-taskbar-host mat-thick">
        <Menu>
          <MenuTrigger className="wm-start" disabled={layout === null} data-testid="wm-start">
            {t`Start`}
          </MenuTrigger>
          <MenuContent className="modern-popover mat-thick wm-menu wm-start-menu" aria-label={t`Start`}>
            <MenuGroup>
              <MenuGroupLabel>{t`Open`}</MenuGroupLabel>
              {DESKTOP_KINDS.map((kind) => (
                <MenuItem key={kind} value={`open-${kind}`} data-kind={kind} onSelect={() => openKind(kind)}>
                  {kindName(kind)}
                </MenuItem>
              ))}
            </MenuGroup>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>{t`Arrange`}</MenuGroupLabel>
              {ARRANGEMENTS.map((preset) => (
                <MenuItem key={preset} value={preset} onSelect={() => arrange(preset)}>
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
          </MenuContent>
        </Menu>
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
            <Toolbar className="wm-taskbar" aria-label={t`Windows`} data-wm-taskbar="" data-testid="wm-taskbar" disabled={layout === null}>
              {taskbarOrder(layout?.windows ?? []).map(({ id, kind }) => {
                const w = layout?.windows.find((x) => x.id === id);
                const active = w !== undefined && w.state !== 'minimised' && layout?.focused === w.id;
                return (
                  <ToolbarButton
                    key={id}
                    className="wm-task"
                    aria-pressed={active}
                    data-state={w === undefined ? 'closed' : w.state === 'minimised' ? 'minimised' : 'open'}
                    data-kind={kind}
                    data-wm-task={id}
                    onClick={() => launch(kind, id)}
                    onAuxClick={(event) => {
                      if (event.button === 1 && w !== undefined) close(w.id);
                    }}
                  >
                    {w === undefined ? titleOf(kind) : title(w)}
                  </ToolbarButton>
                );
              })}
            </Toolbar>
          </MenuContextTrigger>
          <MenuContent className="modern-popover mat-thick wm-menu" aria-label={t`Window`}>
            {taskMenuItems()}
          </MenuContent>
        </Menu>
        <div className="wm-tray">{regions.saveState}</div>
      </div>
      <div className="visually-hidden" aria-live="polite" data-testid="wm-live">
        {announcement}
      </div>
      {Palette === null ? null : <Palette regions={paletteRegions} pageId="modern-page" />}
    </div>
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

function arrangementLabel(preset: Arrangement): string {
  switch (preset) {
    case 'side-by-side':
      return t`Arrange side by side`;
    case 'three-columns':
      return t`Arrange in three columns`;
    case 'grid':
      return t`Arrange in a grid`;
    case 'write-agent':
      return t`Arrange beside the agent`;
  }
}
