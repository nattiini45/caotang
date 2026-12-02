/**
 * The windowed desktop (window-manager.md §4–§6): Modern's regions as windows on the stage, with a taskbar along the bottom. The
 * `window-manager` chunk, loaded only while Modern's Windows switch is on in a wide window, so neither Classic nor Modern without it
 * carries any of this (§11). The layout itself is `@caotang/windows`; this file draws it and turns pointer and keys into its actions.
 *
 * As everywhere in a shell (modern-interface.md §4.3), a window never re-implements a feature: its body is the region `Workspace`
 * built. The editor stays mounted while its window is closed, so its undo history and caret survive (rule 4 of §3.3).
 */
/* lingui-set comment="Windowed desktop: windows and the taskbar." */

import { t } from '@lingui/core/macro';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@ui-sdk/react/menu';
import { Toolbar, ToolbarButton } from '@ui-sdk/react/toolbar';
import {
  clampRect,
  emptyLayout,
  pruneLayout,
  reduceLayout,
  snapToEdges,
  toLogical,
  toPhysical,
  zoneAt,
  zoneRect,
  type Direction,
  type Layout,
  type Rect,
  type Size,
  type SnapZone,
  type SurfaceKind,
  type WindowAction,
  type WindowRecord,
  windowId,
} from '@caotang/windows';
import { nodeById } from '@caotang/store';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

import './window-manager.css';

import { MODAL_DIALOG_SELECTOR, isImeEnter, keyFacts, resolveKey } from '../../../app/keymap.js';
import { resolveWindowKey } from '../../../app/window-keys.js';
import { LazyBoundary } from '../../lazy-view.js';
import type { ShellRegions } from '../regions.js';
import type { ModernView } from '../modern/layout.js';
import { PageContent } from '../modern/page-content.js';
import { PageShown } from '../../page-shown.js';
import { sceneInfoState } from '../modern/scene-info-store.js';
import { layoutSaver, loadLayout } from './layout-store.js';
export { windowsCatalogueReady } from './window-catalogue.js';

/** The surfaces the desktop has in this phase, in taskbar order; each is one window (§3.1). */
const CORE: readonly SurfaceKind[] = ['binder', 'document', 'inspector', 'agent'];
const DOCUMENT = windowId('document', '1');
const PAGE_TAB = 'page';
const GAP = 16;
const MOVE_STEP = 16;

type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const EDGES: readonly Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

function idOf(kind: SurfaceKind): string {
  return kind === 'document' ? DOCUMENT : `${kind}:main`;
}

function openAction(kind: SurfaceKind, rect?: Rect): WindowAction {
  if (kind === 'document') return { type: 'openDocument', node: PAGE_TAB, ...(rect ? { rect } : {}) };
  return { type: 'open', kind, key: 'main', ...(rect ? { rect } : {}) };
}

function direction(): Direction {
  return document.documentElement.dir === 'rtl' ? 'rtl' : 'ltr';
}

/**
 * The first arrangement, when nothing is saved for the project (§8): the binder at the inline start, the page beside it, the agent at the
 * end if it is open, and Scene info beside the page when Modern had it docked, so a Modern writer's arrangement carries over.
 */
function initialLayout(desktop: Size, agentOpen: boolean, sceneInfoDocked: boolean): Layout {
  const binder = { x: GAP, y: GAP, w: 300, h: desktop.h - 2 * GAP };
  const pageX = binder.x + binder.w + GAP;
  const agentW = agentOpen ? AGENT_W + GAP : 0;
  const infoW = sceneInfoDocked ? INFO_W + GAP : 0;
  const page = { x: pageX, y: GAP, w: Math.max(360, desktop.w - pageX - GAP - agentW - infoW), h: desktop.h - 2 * GAP };
  const actions: WindowAction[] = [openAction('binder', binder)];
  if (agentOpen) actions.push(openAction('agent', agentRect(desktop)));
  actions.push(openAction('document', page));
  if (sceneInfoDocked) actions.push(openAction('inspector', { x: page.x + page.w + GAP, y: GAP, w: INFO_W, h: Math.round(desktop.h / 2) }));
  return actions.reduce((layout, action) => reduceLayout(layout, action, { desktop }), emptyLayout());
}

const AGENT_W = 380;
const INFO_W = 360;

/** The agent opens at the inline end, as Modern's companion window does. */
function agentRect(desktop: Size): Rect {
  return { x: desktop.w - AGENT_W - GAP, y: GAP, w: AGENT_W, h: desktop.h - 2 * GAP };
}

interface Gesture {
  id: string;
  edge: Edge | 'move';
  startX: number;
  startY: number;
  /** The physical rect at the start of the gesture. */
  start: Rect;
  node: HTMLElement;
  zone: SnapZone | 'maximise' | null;
  current: Rect;
}

interface KeyboardMode {
  id: string;
  mode: 'move' | 'size';
  origin: Rect;
  rect: Rect;
}

type DesktopProps = { regions: ShellRegions; view: ModernView; notices: ReactNode; palette: ReactNode };

/** One desktop per project: opening another project in place mounts a fresh one, so a layout is only ever saved under its own project (§8). */
export function WindowedDesktop(props: DesktopProps): ReactNode {
  return <ProjectDesktop key={props.regions.search.state.manifest.project.id} {...props} />;
}

function ProjectDesktop({ regions, view, notices, palette }: DesktopProps): ReactNode {
  const desktopRef = useRef<HTMLDivElement>(null);
  const sizeRef = useRef<Size | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const layoutRef = useRef<Layout | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [preview, setPreview] = useState<Rect | null>(null);
  const [keyboardMode, setKeyboardModeState] = useState<KeyboardMode | null>(null);
  const keyboardModeRef = useRef<KeyboardMode | null>(null);
  const setKeyboardMode = (next: KeyboardMode | null): void => {
    keyboardModeRef.current = next;
    setKeyboardModeState(next);
  };
  const lastFocus = useRef(new Map<string, HTMLElement>());
  const moveFocus = useRef(false);
  const { agentOpen, setAgentOpen } = regions.view;
  const agentOpenRef = useRef(agentOpen);
  useLayoutEffect(() => {
    agentOpenRef.current = agentOpen;
  });

  const title = useCallback(
    (w: WindowRecord): string => {
      switch (w.kind) {
        case 'binder':
          return t`Binder`;
        case 'inspector':
          return t`Scene info`;
        case 'agent':
          return t`Agent`;
        case 'document': {
          const id = regions.search.activeDocId;
          const node = id === null ? undefined : nodeById(regions.search.state, id);
          return node?.title || regions.projectName;
        }
        default:
          return t`Window`;
      }
    },
    [regions.search.activeDocId, regions.search.state, regions.projectName],
  );
  const titleOf = (kind: SurfaceKind): string => title({ id: idOf(kind), kind, key: 'main', rect: { x: 0, y: 0, w: 0, h: 0 }, state: 'normal', z: 0 });

  const dispatch = useCallback(
    (action: WindowAction, options: { focus?: boolean; say?: (w: string) => string } = {}): void => {
      const size = sizeRef.current;
      const prev = layoutRef.current;
      if (size === null || prev === null) return;
      const next = reduceLayout(prev, action, { desktop: size });
      if (next === prev) return;
      layoutRef.current = next;
      setLayout(next);
      if (options.focus === true) moveFocus.current = true;
      if (options.say !== undefined && 'id' in action) {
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
      } else {
        const pruned = pruneLayout(
          stored.layout,
          (w) => CORE.includes(w.kind) && w.id === idOf(w.kind),
          (node) => node === PAGE_TAB || nodeById(state, node) !== undefined,
        );
        next = reduceLayout(pruned.layout, { type: 'viewport', from: stored.desktop }, { desktop });
        if (pruned.dropped > 0) setDropped(pruned.dropped);
      }
      layoutRef.current = next;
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
    else if (!agentOpen && agentWindowOpen) dispatch({ type: 'close', id: idOf('agent') }, { focus: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentOpen]);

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
    if (id === idOf('agent')) setAgentOpen(false);
    dispatch({ type: 'close', id }, { focus: true, say: (n) => t`${n} closed` });
  };
  const minimise = (id: string): void => dispatch({ type: 'minimise', id }, { focus: true, say: (n) => t`${n} minimised` });
  const toggleMaximise = (w: WindowRecord): void =>
    dispatch({ type: 'toggleMaximise', id: w.id }, { say: (n) => (w.state === 'maximised' ? t`${n} restored` : t`${n} maximised`) });
  const snap = (id: string, zone: SnapZone): void =>
    dispatch({ type: 'snap', id, zone }, { say: (n) => (zone === 'start-half' ? t`${n} snapped to the start half` : t`${n} snapped to the end half`) });

  const launch = (kind: SurfaceKind): void => {
    const current = layoutRef.current;
    const w = current?.windows.find((x) => x.id === idOf(kind));
    if (w === undefined) {
      if (kind === 'agent') setAgentOpen(true);
      else dispatch(openAction(kind), { focus: true });
      const name = titleOf(kind);
      setAnnouncement(t`${name} opened`);
      return;
    }
    if (current?.focused === w.id && w.state !== 'minimised') minimise(w.id);
    else dispatch({ type: 'focus', id: w.id }, { focus: true, say: (n) => (w.state === 'minimised' ? t`${n} restored` : t`${n} focused`) });
  };


  const gesture = useRef<Gesture | null>(null);
  const beginGesture = (event: ReactPointerEvent<HTMLElement>, w: WindowRecord, edge: Gesture['edge']): void => {
    if (event.button !== 0 || sizeRef.current === null) return;
    const node = document.getElementById(frameId(w.id));
    if (node === null) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const start = toPhysical(w.rect, sizeRef.current, direction());
    gesture.current = { id: w.id, edge, startX: event.clientX, startY: event.clientY, start, node, zone: null, current: start };
    node.dataset['dragging'] = '';
  };
  const moveGesture = (event: ReactPointerEvent<HTMLElement>): void => {
    const g = gesture.current;
    const size = sizeRef.current;
    const host = desktopRef.current;
    if (g === null || size === null || host === null) return;
    const dx = event.clientX - g.startX;
    const dy = event.clientY - g.startY;
    const s = g.start;
    let rect: Rect;
    if (g.edge === 'move') {
      rect = { ...s, x: s.x + dx, y: s.y + dy };
      const box = host.getBoundingClientRect();
      g.zone = event.shiftKey ? null : zoneAt(event.clientX - box.left, event.clientY - box.top, size, direction());
      setPreview(g.zone === null ? null : g.zone === 'maximise' ? { x: 0, y: 0, ...size } : toPhysical(zoneRect(g.zone, size), size, direction()));
    } else {
      rect = { ...s };
      if (g.edge.includes('e')) rect.w = s.w + dx;
      if (g.edge.includes('s')) rect.h = s.h + dy;
      if (g.edge.includes('w')) {
        rect.w = s.w - dx;
        rect.x = s.x + dx;
      }
      if (g.edge.includes('n')) {
        rect.h = s.h - dy;
        rect.y = s.y + dy;
      }
    }
    g.current = rect;
    placeFrame(g.node, rect);
  };
  const endGesture = (): void => {
    const g = gesture.current;
    const size = sizeRef.current;
    gesture.current = null;
    setPreview(null);
    if (g === null || size === null) return;
    delete g.node.dataset['dragging'];
    const dir = direction();
    const w = layoutRef.current?.windows.find((x) => x.id === g.id);
    if (w === undefined) return;
    if (g.current.x === g.start.x && g.current.y === g.start.y && g.current.w === g.start.w && g.current.h === g.start.h) {
      placeFrame(g.node, g.start);
      return;
    }
    const zone = g.edge === 'move' ? g.zone : null;
    if (zone === 'maximise') {
      dispatch({ type: 'maximise', id: g.id }, { say: (n) => t`${n} maximised` });
    } else if (zone !== null) {
      snap(g.id, zone);
    } else if (g.edge === 'move') {
      const others = (layoutRef.current?.windows ?? []).filter((x) => x.id !== g.id && x.state !== 'minimised').map((x) => x.rect);
      const logical = snapToEdges(toLogical(g.current, size, dir), size, others);
      if (logical.x === w.rect.x && logical.y === w.rect.y && w.state === 'normal') placeFrame(g.node, toPhysical(w.rect, size, dir));
      else dispatch({ type: 'move', id: g.id, x: logical.x, y: logical.y });
    } else {
      dispatch({ type: 'resize', id: g.id, rect: toLogical(g.current, size, dir) });
    }
  };

  // Keyboard move and size (§6.2): arrows by 16 px (Shift: 1 px), Enter keeps, Escape puts it back.
  const keyboardKey = (event: KeyboardEvent): void => {
    const k = keyboardModeRef.current;
    const size = sizeRef.current;
    if (k === null || size === null) return;
    const w = layoutRef.current?.windows.find((x) => x.id === k.id);
    if (w === undefined) return;
    const step = event.shiftKey ? 1 : MOVE_STEP;
    const sign = direction() === 'rtl' ? -1 : 1;
    let rect = { ...k.rect };
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      setKeyboardMode(null);
      dispatch(k.mode === 'move' ? { type: 'move', id: k.id, x: rect.x, y: rect.y } : { type: 'resize', id: k.id, rect });
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setKeyboardMode(null);
      placeFrame(document.getElementById(frameId(k.id)), toPhysical(k.origin, size, direction()));
      const name = title(w);
      setAnnouncement(t`${name} put back`);
      return;
    }
    const dx = event.key === 'ArrowRight' ? step * sign : event.key === 'ArrowLeft' ? -step * sign : 0;
    const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
    if (dx === 0 && dy === 0) return;
    event.preventDefault();
    event.stopPropagation();
    rect = k.mode === 'move' ? { ...rect, x: rect.x + dx, y: rect.y + dy } : { ...rect, w: rect.w + dx, h: rect.h + dy };
    rect = clampRect(rect, w.kind, size);
    setKeyboardMode({ ...k, rect });
    placeFrame(document.getElementById(frameId(k.id)), toPhysical(rect, size, direction()));
    const name = title(w);
    const { w: width, h: height, x, y } = rect;
    setAnnouncement(t`${name}, ${width} by ${height}, at ${x}, ${y}`);
  };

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
      const action = resolveWindowKey(facts);
      const current = layoutRef.current;
      if (action === null || current === null) return;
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
    }
  };

  const body = (kind: SurfaceKind): ReactNode => {
    switch (kind) {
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
      default:
        return null;
    }
  };

  const documentOpen = layout?.windows.some((w) => w.id === DOCUMENT) ?? false;
  const pageWindow = layout?.windows.find((w) => w.id === DOCUMENT);
  const pageContent = (
    <PageShown.Provider value={pageWindow !== undefined && pageWindow.state !== 'minimised'}>
      <PageContent regions={regions} view={view} agentOnPage={false} />
    </PageShown.Provider>
  );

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
                {w.kind === 'document' ? pageContent : body(w.kind)}
              </WindowFrame>
            ))
          : null}
        {documentOpen ? null : (
          <>
            <div className="wm-editor-keep" hidden>
              {pageContent}
            </div>
            <div className="wm-empty">
              <p>{t`The page is closed. Your work is saved.`}</p>
              <button type="button" className="button" onClick={() => launch('document')}>
                {t`Open the page`}
              </button>
            </div>
          </>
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
      <Toolbar className="wm-taskbar mat-thick" aria-label={t`Windows`} data-wm-taskbar="" data-testid="wm-taskbar" disabled={layout === null}>
        {CORE.map((kind) => {
          const w = layout?.windows.find((x) => x.id === idOf(kind));
          const active = w !== undefined && w.state !== 'minimised' && layout?.focused === w.id;
          return (
            <ToolbarButton
              key={kind}
              className="wm-task"
              aria-pressed={active}
              data-state={w === undefined ? 'closed' : w.state === 'minimised' ? 'minimised' : 'open'}
              data-kind={kind}
              onClick={() => launch(kind)}
              onAuxClick={(event) => {
                if (event.button === 1 && w !== undefined) close(w.id);
              }}
            >
              {titleOf(kind)}
            </ToolbarButton>
          );
        })}
      </Toolbar>
      <div className="wm-tray">{regions.saveState}</div>
      <div className="visually-hidden" aria-live="polite" data-testid="wm-live">
        {announcement}
      </div>
      {palette}
    </div>
  );
}

function frameId(id: string): string {
  return `wm-${id.replace(/[^\w-]/g, '-')}`;
}

/** A press on the title bar itself, not on one of its buttons or on the window menu, which React bubbles through the bar from its portal. */
function onTitleBar(event: { target: EventTarget; currentTarget: Element }): boolean {
  const target = event.target;
  return target instanceof Element && event.currentTarget.contains(target) && target.closest('button') === null && target.closest('[role="menu"]') === null;
}

function placeFrame(node: HTMLElement | null, rect: Rect): void {
  if (node === null) return;
  node.style.setProperty('--wm-x', `${rect.x}px`);
  node.style.setProperty('--wm-y', `${rect.y}px`);
  node.style.setProperty('--wm-w', `${rect.w}px`);
  node.style.setProperty('--wm-h', `${rect.h}px`);
}

function SnapPreview({ rect }: { rect: Rect }): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => placeFrame(ref.current, rect), [rect]);
  return <div ref={ref} className="wm-snap-preview" aria-hidden="true" data-testid="wm-snap-preview" />;
}

function WindowFrame({
  record,
  title,
  focused,
  desktop,
  keyboardMode,
  onMenuAction,
  onFocusWithin,
  onPointerDownFrame,
  onBeginGesture,
  onMoveGesture,
  onEndGesture,
  onMinimise,
  onToggleMaximise,
  onClose,
  children,
}: {
  record: WindowRecord;
  title: string;
  focused: boolean;
  desktop: Size;
  keyboardMode: 'move' | 'size' | null;
  onMenuAction: (value: string) => void;
  onFocusWithin: (target: HTMLElement) => void;
  onPointerDownFrame: () => void;
  onBeginGesture: (event: ReactPointerEvent<HTMLElement>, edge: Gesture['edge']) => void;
  onMoveGesture: (event: ReactPointerEvent<HTMLElement>) => void;
  onEndGesture: () => void;
  onMinimise: () => void;
  onToggleMaximise: () => void;
  onClose: () => void;
  children: ReactNode;
}): ReactNode {
  const ref = useRef<HTMLElement>(null);
  const titleId = useId();
  const minimised = record.state === 'minimised';
  const maximised = record.state === 'maximised';
  useLayoutEffect(() => {
    const node = ref.current;
    if (node === null) return;
    placeFrame(node, toPhysical(record.rect, desktop, direction()));
    node.style.setProperty('--wm-z', String(record.z));
  }, [record.rect, record.z, desktop]);
  return (
    <section
      ref={ref}
      id={frameId(record.id)}
      className="wm-window"
      role="region"
      aria-roledescription={t`window`}
      aria-labelledby={titleId}
      tabIndex={-1}
      hidden={minimised}
      inert={minimised}
      data-kind={record.kind}
      data-state={record.state}
      data-focused={focused ? '' : undefined}
      data-keyboard-mode={keyboardMode ?? undefined}
      data-testid={`wm-window-${record.kind}`}
      onPointerDownCapture={onPointerDownFrame}
      onFocusCapture={(event) => {
        if (event.target instanceof HTMLElement && event.target !== ref.current) onFocusWithin(event.target);
      }}
    >
      <header
        className="wm-titlebar"
        onPointerDown={(event) => {
          if (onTitleBar(event)) onBeginGesture(event, 'move');
        }}
        onPointerMove={onMoveGesture}
        onPointerUp={onEndGesture}
        onPointerCancel={onEndGesture}
        onDoubleClick={(event) => {
          if (onTitleBar(event)) onToggleMaximise();
        }}
      >
        <Menu>
          <MenuTrigger className="wm-control wm-menu-trigger" aria-label={t`Window menu for ${title}`}>
            <span aria-hidden="true" className="wm-glyph wm-glyph-menu" />
          </MenuTrigger>
          <MenuContent className="modern-popover mat-thick wm-menu">
            {record.state === 'normal' ? null : <MenuItem value="restore" onSelect={() => onMenuAction('restore')}>{t`Restore`}</MenuItem>}
            <MenuItem value="move" onSelect={() => onMenuAction('move')}>{t`Move`}</MenuItem>
            <MenuItem value="size" onSelect={() => onMenuAction('size')}>{t`Size`}</MenuItem>
            <MenuSeparator />
            <MenuItem value="snap-start" onSelect={() => onMenuAction('snap-start')}>{t`Snap to the start half`}</MenuItem>
            <MenuItem value="snap-end" onSelect={() => onMenuAction('snap-end')}>{t`Snap to the end half`}</MenuItem>
            <MenuSeparator />
            <MenuItem value="minimise" onSelect={() => onMenuAction('minimise')}>{t`Minimise`}</MenuItem>
            {maximised ? null : <MenuItem value="maximise" onSelect={() => onMenuAction('maximise')}>{t`Maximise`}</MenuItem>}
            <MenuItem value="close" onSelect={() => onMenuAction('close')}>{t`Close`}</MenuItem>
          </MenuContent>
        </Menu>
        <span id={titleId} className="wm-title">
          {title}
        </span>
        <span className="wm-controls">
          <button type="button" className="wm-control" aria-label={t`Minimise ${title}`} onClick={onMinimise}>
            <span aria-hidden="true" className="wm-glyph wm-glyph-minimise" />
          </button>
          <button type="button" className="wm-control" aria-label={maximised ? t`Restore ${title}` : t`Maximise ${title}`} onClick={onToggleMaximise}>
            <span aria-hidden="true" className={`wm-glyph ${maximised ? 'wm-glyph-restore' : 'wm-glyph-maximise'}`} />
          </button>
          <button type="button" className="wm-control wm-close" aria-label={t`Close ${title}`} onClick={onClose}>
            <span aria-hidden="true" className="wm-glyph wm-glyph-close" />
          </button>
        </span>
      </header>
      <div className="wm-body">{children}</div>
      {maximised
        ? null
        : EDGES.map((edge) => (
            <div
              key={edge}
              className="wm-handle"
              data-edge={edge}
              aria-hidden="true"
              onPointerDown={(event) => onBeginGesture(event, edge)}
              onPointerMove={onMoveGesture}
              onPointerUp={onEndGesture}
              onPointerCancel={onEndGesture}
            />
          ))}
    </section>
  );
}
