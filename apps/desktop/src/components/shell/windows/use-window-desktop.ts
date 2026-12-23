/**
 * What every windowed desktop does with its layout (window-manager.md §5, §6, §8): the project desktop (window-manager.tsx) and the
 * no-project desktop (home-desktop.tsx) both run on this hook, so a window behaves the same with or without a project. It keeps the
 * layout as state and as a ref the handlers read, measures the desktop, restores and saves the layout, sends focus after a close or a
 * switch, turns the window actions into layout writes with their announcements, and answers the frames' gestures, the window menu and
 * the window chords. A desktop adds its own windows, its own chords and its own menu entries through the options.
 */
/* lingui-set comment="Windowed desktop: windows and the taskbar." */

import { t } from '@lingui/core/macro';
import {
  clampRect,
  reduceLayout,
  snapToEdges,
  toLogical,
  toPhysical,
  zoneAt,
  zoneRect,
  type Layout,
  type PresetId,
  type Rect,
  type Size,
  type SnapZone,
  type WindowAction,
  type WindowRecord,
} from '@caotang/windows';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

import { MODAL_DIALOG_SELECTOR, isImeEnter, keyFacts, type KeyFacts } from '../../../app/keymap.js';
import { resolveWindowKey, type WindowKeyAction } from '../../../app/window-keys.js';
import { layoutSaver, loadLayout, type LayoutOwner, type StoredLayout } from './layout-store.js';
import { ARRANGEMENTS, arrangedLabel, direction, frameId, minimiseMotion, placeFrame, type Edge, type FrameHandlers } from './window-frame.js';

/** The keyboard move and size's step, in px; Shift moves by one (§6.2). */
const MOVE_STEP = 16;
/** Each arrow key's direction on screen, inline (before the reading direction) and block. */
const ARROWS: Readonly<Record<string, readonly [number, number]>> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };

/** Builds an announcement from a window's title. */
type Say = (name: string) => string;

/** A layout write: a window action, or a step over the whole layout (an open into the right document window). */
export type DesktopDispatch = (action: WindowAction | ((layout: Layout, desktop: Size) => Layout), options?: { focus?: boolean; say?: Say }) => void;

/** A pointer gesture on a title bar (`move`) or an edge, in physical px from where it started. */
interface Gesture {
  readonly id: string;
  readonly edge: Edge | 'move';
  readonly startX: number;
  readonly startY: number;
  readonly start: Rect;
  readonly node: HTMLElement;
  zone: SnapZone | 'maximise' | null;
  current: Rect;
}

/** The window menu's keyboard move or size (§6.2): the rect it started from and the one it has reached. */
export interface KeyboardMode {
  readonly id: string;
  readonly mode: 'move' | 'size';
  readonly origin: Rect;
  readonly rect: Rect;
}

export interface WindowDesktopOptions {
  /** Whose layout this is: a project, by its id, or the no-project desktop. */
  readonly owner: LayoutOwner;
  readonly title: (w: WindowRecord) => string;
  /** The layout to open with: from the saved record (`null`: nothing saved or unreadable), on the desktop as first measured. */
  readonly restore: (stored: StoredLayout | null, desktop: Size) => { layout: Layout; dropped: number };
  /** Runs once the restored layout is in place. */
  readonly restored?: (layout: Layout, desktop: Size) => void;
  /** The arrangements this desktop has windows for; any other says there is nothing to arrange. */
  readonly presets: readonly PresetId[];
  /** Runs before an arrangement (writing beside the agent opens the agent first). */
  readonly beforeArrange?: (preset: PresetId) => void;
  /** Runs before a window closes, for what the close means beyond the layout. */
  readonly onClose?: (id: string) => void;
  /** With no element of its own remembered, focus goes to a window's first field rather than its frame. */
  readonly focusField?: boolean;
  /** The window menu's entries beyond the shared ones, by value. */
  readonly menu?: Readonly<Record<string, (w: WindowRecord) => void>>;
  /** The desktop's own chords, before the window chords; true when it took the key. */
  readonly key?: (event: KeyboardEvent, facts: KeyFacts, action: WindowKeyAction | null) => boolean;
}

/** A value as state, with a ref the handlers read between renders: both are set together. */
function useStateRef<T>(initial: T): [T, (next: T) => void, RefObject<T>] {
  const [value, setValue] = useState(initial);
  const ref = useRef(initial);
  const set = useCallback((next: T) => {
    ref.current = next;
    setValue(next);
  }, []);
  return [value, set, ref];
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

/** The rect a pointer gesture has reached: moved by the pointer, or sized from the edges it holds. */
function gestureRect(g: Gesture, dx: number, dy: number): Rect {
  const s = g.start;
  if (g.edge === 'move') return { ...s, x: s.x + dx, y: s.y + dy };
  const rect = { ...s };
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
  return rect;
}

export function useWindowDesktop(options: WindowDesktopOptions) {
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });
  const desktopRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout, layoutRef] = useStateRef<Layout | null>(null);
  const [size, setSize, sizeRef] = useStateRef<Size | null>(null);
  const [keyboardMode, setKeyboardMode, keyboardModeRef] = useStateRef<KeyboardMode | null>(null);
  const [announcement, announce] = useState('');
  const [dropped, setDropped] = useState(0);
  const [preview, setPreview] = useState<Rect | null>(null);
  const moveFocus = useRef(false);
  const lastFocus = useRef(new Map<string, HTMLElement>());
  const gesture = useRef<Gesture | null>(null);

  const dispatch = useCallback<DesktopDispatch>(
    (action, { focus = false, say } = {}) => {
      const desktop = sizeRef.current;
      const prev = layoutRef.current;
      if (desktop === null || prev === null) return;
      const next = typeof action === 'function' ? action(prev, desktop) : reduceLayout(prev, action, { desktop });
      if (next === prev) return;
      setLayout(next);
      if (focus) moveFocus.current = true;
      if (say !== undefined && typeof action !== 'function' && 'id' in action) {
        const w = prev.windows.find((x) => x.id === action.id) ?? next.windows.find((x) => x.id === action.id);
        if (w) announce(say(latest.current.title(w)));
      }
    },
    [layoutRef, setLayout, sizeRef],
  );

  // data-layout-save is 'pending' from a change until its debounced write lands, then 'saved' (§8).
  const { owner } = options;
  const [savedLayout, setSavedLayout] = useState<Layout | null>(null);
  const saver = useMemo(() => layoutSaver(owner, undefined, (stored) => setSavedLayout(stored.layout)), [owner]);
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

  // The saved arrangement scaled to the desktop as first measured, then scaled again on every resize. A restore that lands after the
  // desktop has gone (Windows turned off, a narrow window) changes nothing.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    const node = desktopRef.current;
    if (node === null) return;
    const measure = (): void => {
      const next = { w: Math.round(node.clientWidth), h: Math.round(node.clientHeight) };
      if (next.w === 0 || next.h === 0) return;
      const from = sizeRef.current;
      setSize(next);
      if (from === null) {
        void loadLayout(latest.current.owner).then((stored) => {
          if (!mounted.current || layoutRef.current !== null) return;
          const desktop = sizeRef.current ?? next;
          const restored = latest.current.restore(stored, desktop);
          setLayout(restored.layout);
          if (restored.dropped > 0) setDropped(restored.dropped);
          latest.current.restored?.(restored.layout, desktop);
        });
      } else if (layoutRef.current !== null && !(from.w === next.w && from.h === next.h)) {
        setLayout(reduceLayout(layoutRef.current, { type: 'viewport', from }, { desktop: next }));
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [layoutRef, setLayout, setSize, sizeRef]);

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
    const field = latest.current.focusField ? frame?.querySelector<HTMLElement>('.wm-body :is(textarea, input:not([type="hidden"]), [contenteditable="true"])') : null;
    (field ?? frame)?.focus();
  }, [layout]);

  const close = (id: string): void => {
    latest.current.onClose?.(id);
    dispatch({ type: 'close', id }, { focus: true, say: (n) => t`${n} closed` });
  };
  const minimise = (id: string): void => {
    minimiseMotion(id);
    dispatch({ type: 'minimise', id }, { focus: true, say: (n) => t`${n} minimised` });
  };
  const maximise = (id: string): void => dispatch({ type: 'maximise', id }, { say: (n) => t`${n} maximised` });
  const restoreWindow = (id: string): void => dispatch({ type: 'restore', id }, { say: (n) => t`${n} restored` });
  const toggleMaximise = (w: WindowRecord): void =>
    dispatch({ type: 'toggleMaximise', id: w.id }, { say: (n) => (w.state === 'maximised' ? t`${n} restored` : t`${n} maximised`) });
  const snap = (id: string, zone: SnapZone): void =>
    dispatch({ type: 'snap', id, zone }, { say: (n) => (zone === 'start-half' ? t`${n} snapped to the start half` : t`${n} snapped to the end half`) });
  const cycle = (step: 1 | -1): void => dispatch({ type: 'cycle', direction: step }, { focus: true });
  const openWindowMenu = (id: string): void => document.getElementById(frameId(id))?.querySelector<HTMLButtonElement>('.wm-menu-trigger')?.click();
  const focused = (): WindowRecord | undefined => {
    const current = layoutRef.current;
    return current?.windows.find((w) => w.id === current.focused);
  };

  /** Brings an open window to the front, restored if minimised; one already in front only takes focus. */
  const raise = (w: WindowRecord): void => {
    if (layoutRef.current?.focused === w.id && w.state !== 'minimised') {
      document.getElementById(frameId(w.id))?.focus();
      return;
    }
    dispatch({ type: 'focus', id: w.id }, { focus: true, say: (n) => (w.state === 'minimised' ? t`${n} restored` : t`${n} focused`) });
  };
  /** A taskbar button: the window in front minimises, another open one comes to the front, a closed one opens. */
  const press = (id: string, open: () => void): void => {
    const current = layoutRef.current;
    const w = current?.windows.find((x) => x.id === id);
    if (w === undefined) open();
    else if (current?.focused === id && w.state !== 'minimised') minimise(id);
    else raise(w);
  };

  /** An arrangement (§5.5), announced with the windows it placed, front first. */
  const arrange = (preset: PresetId): void => {
    if (!latest.current.presets.includes(preset)) {
      announce(t`Open another window to arrange them.`);
      return;
    }
    latest.current.beforeArrange?.(preset);
    const before = layoutRef.current;
    dispatch({ type: 'preset', preset }, { focus: true });
    const after = layoutRef.current;
    if (after === before || after === null) {
      announce(t`Open another window to arrange them.`);
      return;
    }
    const list = after.windows
      .filter((w) => w.state === 'snapped')
      .sort((a, b) => b.z - a.z)
      .map((w) => latest.current.title(w))
      .join(', ');
    announce(arrangedLabel(after.preset ?? preset, list));
  };

  const startKeyboardMode = (w: WindowRecord, mode: KeyboardMode['mode']): void => {
    setKeyboardMode({ id: w.id, mode, origin: w.rect, rect: w.rect });
    const name = latest.current.title(w);
    announce(t`${name}: use the arrow keys, then press Enter`);
    requestAnimationFrame(() => document.getElementById(frameId(w.id))?.focus());
  };

  /** The window menu (§5.4) and the taskbar's, by value. */
  const menuAction = (w: WindowRecord, value: string): void => {
    const shared: Readonly<Record<string, () => void>> = {
      restore: () => restoreWindow(w.id),
      move: () => startKeyboardMode(w, 'move'),
      size: () => startKeyboardMode(w, 'size'),
      minimise: () => minimise(w.id),
      maximise: () => maximise(w.id),
      'snap-start': () => snap(w.id, 'start-half'),
      'snap-end': () => snap(w.id, 'end-half'),
      close: () => close(w.id),
    };
    const own = latest.current.menu?.[value];
    if (own !== undefined) own(w);
    else if ((ARRANGEMENTS as readonly string[]).includes(value)) arrange(value as PresetId);
    else shared[value]?.();
  };

  // Moving and sizing by pointer (§5.2): one layout write per gesture, the frame placed directly while it moves.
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
    const desktop = sizeRef.current;
    const host = desktopRef.current;
    if (g === null || desktop === null || host === null) return;
    if (g.edge === 'move') {
      const box = host.getBoundingClientRect();
      g.zone = event.shiftKey ? null : zoneAt(event.clientX - box.left, event.clientY - box.top, desktop, direction());
      setPreview(g.zone === null ? null : g.zone === 'maximise' ? { x: 0, y: 0, ...desktop } : toPhysical(zoneRect(g.zone, desktop), desktop, direction()));
    }
    g.current = gestureRect(g, event.clientX - g.startX, event.clientY - g.startY);
    placeFrame(g.node, g.current);
  };
  const endGesture = (): void => {
    const g = gesture.current;
    const desktop = sizeRef.current;
    gesture.current = null;
    setPreview(null);
    if (g === null || desktop === null) return;
    delete g.node.dataset['dragging'];
    const dir = direction();
    const w = layoutRef.current?.windows.find((x) => x.id === g.id);
    if (w === undefined) return;
    if (sameRect(g.current, g.start)) {
      placeFrame(g.node, g.start);
      return;
    }
    const zone = g.edge === 'move' ? g.zone : null;
    if (zone === 'maximise') {
      maximise(g.id);
    } else if (zone !== null) {
      snap(g.id, zone);
    } else if (g.edge === 'move') {
      const others = (layoutRef.current?.windows ?? []).filter((x) => x.id !== g.id && x.state !== 'minimised').map((x) => x.rect);
      const logical = snapToEdges(toLogical(g.current, desktop, dir), desktop, others);
      if (logical.x === w.rect.x && logical.y === w.rect.y && w.state === 'normal') placeFrame(g.node, toPhysical(w.rect, desktop, dir));
      else dispatch({ type: 'move', id: g.id, x: logical.x, y: logical.y });
    } else {
      dispatch({ type: 'resize', id: g.id, rect: toLogical(g.current, desktop, dir) });
    }
  };

  // The keyboard move and size (§6.2) takes every key while it is on: arrows by 16 px (Shift: 1 px), Enter keeps, Escape puts it back.
  const keyboardKey = (event: KeyboardEvent): void => {
    const k = keyboardModeRef.current;
    const desktop = sizeRef.current;
    if (k === null || desktop === null) return;
    const w = layoutRef.current?.windows.find((x) => x.id === k.id);
    if (w === undefined) return;
    const frame = document.getElementById(frameId(k.id));
    const step = event.shiftKey ? 1 : MOVE_STEP;
    const sign = direction() === 'rtl' ? -1 : 1;
    const [inline, block] = ARROWS[event.key] ?? [0, 0];
    const dx = inline * step * sign;
    const dy = block * step;
    const keep = event.key === 'Enter' && !isImeEnter(event);
    if (!keep && event.key !== 'Escape' && dx === 0 && dy === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const name = latest.current.title(w);
    if (keep) {
      setKeyboardMode(null);
      dispatch(k.mode === 'move' ? { type: 'move', id: k.id, x: k.rect.x, y: k.rect.y } : { type: 'resize', id: k.id, rect: k.rect });
    } else if (event.key === 'Escape') {
      setKeyboardMode(null);
      placeFrame(frame, toPhysical(k.origin, desktop, direction()));
      announce(t`${name} put back`);
    } else {
      const moved = k.mode === 'move' ? { ...k.rect, x: k.rect.x + dx, y: k.rect.y + dy } : { ...k.rect, w: k.rect.w + dx, h: k.rect.h + dy };
      const rect = clampRect(moved, w.kind, desktop);
      setKeyboardMode({ ...k, rect });
      placeFrame(frame, toPhysical(rect, desktop, direction()));
      const { w: width, h: height, x, y } = rect;
      announce(t`${name}, ${width} by ${height}, at ${x}, ${y}`);
    }
  };

  /** The window chords (§6.1) that act on the window in front. */
  const chords: Partial<Record<WindowKeyAction, (w: WindowRecord) => void>> = {
    'window-snap-left': (w) => snap(w.id, direction() === 'ltr' ? 'start-half' : 'end-half'),
    'window-snap-right': (w) => snap(w.id, direction() === 'ltr' ? 'end-half' : 'start-half'),
    'window-maximise': (w) => maximise(w.id),
    'window-restore': (w) => restoreWindow(w.id),
    'window-minimise': (w) => minimise(w.id),
    'window-close': (w) => close(w.id),
    'window-menu': (w) => openWindowMenu(w.id),
  };
  const onKey = (event: KeyboardEvent): void => {
    if (keyboardModeRef.current !== null) {
      keyboardKey(event);
      return;
    }
    if (event.target instanceof Element && event.target.closest(MODAL_DIALOG_SELECTOR) !== null) return;
    const facts = { ...keyFacts(event), composing: isImeEnter(event) };
    const action = resolveWindowKey(facts);
    if (latest.current.key?.(event, facts, action) === true || action === null || layoutRef.current === null) return;
    if (action === 'window-next' || action === 'window-previous') {
      event.preventDefault();
      cycle(action === 'window-next' ? 1 : -1);
      return;
    }
    const w = focused();
    const chord = chords[action];
    if (w === undefined || chord === undefined) return;
    event.preventDefault();
    chord(w);
  };
  const onKeyRef = useRef(onKey);
  useLayoutEffect(() => {
    onKeyRef.current = onKey;
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent): void => onKeyRef.current(event);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, []);

  /** What a window's frame needs from the desktop; the window's own contents and extras are the caller's. */
  const frameProps = (w: WindowRecord, desktop: Size): FrameHandlers => ({
    record: w,
    title: options.title(w),
    focused: layout?.focused === w.id,
    desktop,
    keyboardMode: keyboardMode?.id === w.id ? keyboardMode.mode : null,
    onMenuAction: (value) => menuAction(w, value),
    onFocusWithin: (target) => {
      lastFocus.current.set(w.id, target);
      if (layoutRef.current?.focused !== w.id) dispatch({ type: 'focus', id: w.id });
    },
    onPointerDownFrame: () => {
      if (layoutRef.current?.focused !== w.id) dispatch({ type: 'focus', id: w.id });
    },
    onBeginGesture: (event, edge) => beginGesture(event, w, edge),
    onMoveGesture: moveGesture,
    onEndGesture: endGesture,
    onMinimise: () => minimise(w.id),
    onToggleMaximise: () => toggleMaximise(w),
    onClose: () => close(w.id),
  });

  return {
    desktopRef,
    layout,
    layoutRef,
    size,
    sizeRef,
    dispatch,
    announce,
    announcement,
    /** For data-layout-save: `undefined` before the restore, then whether the newest layout is written. */
    saveState: layout === null ? undefined : savedLayout === layout ? ('saved' as const) : ('pending' as const),
    dropped,
    dismissDropped: () => setDropped(0),
    preview,
    focused,
    close,
    minimise,
    maximise,
    restoreWindow,
    snap,
    cycle,
    openWindowMenu,
    raise,
    press,
    arrange,
    menuAction,
    frameProps,
  };
}

export type WindowDesktop = ReturnType<typeof useWindowDesktop>;
