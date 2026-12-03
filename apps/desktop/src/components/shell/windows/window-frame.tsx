/**
 * What every windowed desktop shares (window-manager.md §5): the window frame with its title bar, controls and resize handles, the snap
 * preview, and the pointer and keyboard ways to move and size a window. The project desktop (window-manager.tsx) and the no-project
 * desktop (home-desktop.tsx) both draw their windows with it, so a window behaves the same with or without a project.
 */
/* lingui-set comment="Windowed desktop: windows and the taskbar." */

import { t } from '@lingui/core/macro';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@ui-sdk/react/menu';
import {
  clampRect,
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
  type WindowAction,
  type WindowRecord,
} from '@caotang/windows';
import { isImeEnter } from '../../../app/keymap.js';
import { useId, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';

const MOVE_STEP = 16;

type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const EDGES: readonly Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

export function direction(): Direction {
  return document.documentElement.dir === 'rtl' ? 'rtl' : 'ltr';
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

export interface KeyboardMode {
  id: string;
  mode: 'move' | 'size';
  origin: Rect;
  rect: Rect;
}

type Dispatch = (action: WindowAction, options?: { focus?: boolean; say?: (w: string) => string }) => void;

/**
 * Moving and sizing windows (§5.2, §6.2): a pointer gesture on a title bar or an edge, with the snap preview, and the window menu's
 * keyboard mode (arrows by 16 px, Shift by 1 px, Enter keeps, Escape puts it back). One layout write per gesture.
 */
export function useFrameInteractions({
  desktopRef,
  sizeRef,
  layoutRef,
  dispatch,
  snap,
  title,
  announce,
}: {
  desktopRef: RefObject<HTMLDivElement | null>;
  sizeRef: RefObject<Size | null>;
  layoutRef: RefObject<Layout | null>;
  dispatch: Dispatch;
  snap: (id: string, zone: SnapZone) => void;
  title: (w: WindowRecord) => string;
  announce: (text: string) => void;
}) {
  const [preview, setPreview] = useState<Rect | null>(null);
  const [keyboardMode, setKeyboardModeState] = useState<KeyboardMode | null>(null);
  const keyboardModeRef = useRef<KeyboardMode | null>(null);
  const setKeyboardMode = (next: KeyboardMode | null): void => {
    keyboardModeRef.current = next;
    setKeyboardModeState(next);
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
    if (event.key === 'Enter' && !isImeEnter(event)) {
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
      announce(t`${name} put back`);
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
    announce(t`${name}, ${width} by ${height}, at ${x}, ${y}`);
  };
  return { preview, keyboardMode, setKeyboardMode, keyboardModeRef, beginGesture, moveGesture, endGesture, keyboardKey };
}

export function frameId(id: string): string {
  return `wm-${id.replace(/[^\w-]/g, '-')}`;
}

/**
 * Minimise's motion (§5.3, W-6): the window shrinks into its taskbar button and fades. The minimise itself happens at once, so focus and
 * the next chord act on the layout as it now is; `data-minimising` keeps the hidden frame painted until the motion ends. It takes
 * Modern's `--dur-2`, which reduced motion (the system's or the Appearance switch) sets to 0, so the window then hides at once. A window
 * restored before the motion ends cancels it, so it shows at once where it was.
 */
export function minimiseMotion(id: string): void {
  const frame = document.getElementById(frameId(id));
  const button = [...document.querySelectorAll<HTMLElement>('[data-wm-task]')].find((b) => b.dataset['wmTask'] === id);
  if (frame === null || button === undefined || typeof frame.animate !== 'function') return;
  const duration = parseFloat(getComputedStyle(frame).getPropertyValue('--dur-2')) || 0;
  if (duration <= 0) return;
  const from = frame.getBoundingClientRect();
  const to = button.getBoundingClientRect();
  const dx = Math.round(to.left + to.width / 2 - (from.left + from.width / 2));
  const dy = Math.round(to.top + to.height / 2 - (from.top + from.height / 2));
  frame.dataset['minimising'] = '';
  frame.style.setProperty('--wm-mx', `${dx}px`);
  frame.style.setProperty('--wm-my', `${dy}px`);
  const motion = frame.animate([{ translate: '0 0', scale: '1', opacity: 1 }, { translate: 'var(--wm-mx) var(--wm-my)', scale: '0.08', opacity: 0 }], {
    duration,
    easing: getComputedStyle(frame).getPropertyValue('--ease-standard').trim() || 'ease-out',
  });
  const restored = new MutationObserver(() => {
    if (!frame.hidden) motion.cancel();
  });
  restored.observe(frame, { attributes: true, attributeFilter: ['hidden'] });
  void motion.finished.catch(() => undefined).then(() => {
    restored.disconnect();
    delete frame.dataset['minimising'];
    frame.style.removeProperty('--wm-mx');
    frame.style.removeProperty('--wm-my');
  });
}

/** A press on the title bar itself, not on one of its buttons or on the window menu, which React bubbles through the bar from its portal. */
function onTitleBar(event: { target: EventTarget; currentTarget: Element }): boolean {
  const target = event.target;
  return target instanceof Element && event.currentTarget.contains(target) && target.closest('button') === null && target.closest('[role="menu"]') === null;
}

export function placeFrame(node: HTMLElement | null, rect: Rect): void {
  if (node === null) return;
  node.style.setProperty('--wm-x', `${rect.x}px`);
  node.style.setProperty('--wm-y', `${rect.y}px`);
  node.style.setProperty('--wm-w', `${rect.w}px`);
  node.style.setProperty('--wm-h', `${rect.h}px`);
}

export function SnapPreview({ rect }: { rect: Rect }): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => placeFrame(ref.current, rect), [rect]);
  return <div ref={ref} className="wm-snap-preview" aria-hidden="true" data-testid="wm-snap-preview" />;
}

export function WindowFrame({
  record,
  title,
  focused,
  desktop,
  keyboardMode,
  editor,
  pinnable = false,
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
  /** A document window's editor: mounted, or unloaded by the mounted-editor cap (W9). */
  editor?: 'mounted' | 'unloaded' | undefined;
  /** The window shows an entry or a folder that can open in a window of its own (§5.10): its menu offers it. */
  pinnable?: boolean;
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
      data-editor={editor}
      data-testid={`wm-window-${record.kind}`}
      data-window={record.id}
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
            {pinnable ? <MenuItem value="pin" onSelect={() => onMenuAction('pin')}>{t`Open in a window of its own`}</MenuItem> : null}
            {(record.doc?.tabs.length ?? 0) > 1 ? (
              <MenuItem value="detach-tab" onSelect={() => onMenuAction('detach-tab')}>{t`Move tab to new window`}</MenuItem>
            ) : null}
            <MenuSeparator />
            <MenuItem value="side-by-side" onSelect={() => onMenuAction('side-by-side')}>{t`Arrange side by side`}</MenuItem>
            <MenuItem value="three-columns" onSelect={() => onMenuAction('three-columns')}>{t`Arrange in three columns`}</MenuItem>
            <MenuItem value="grid" onSelect={() => onMenuAction('grid')}>{t`Arrange in a grid`}</MenuItem>
            <MenuItem value="write-agent" onSelect={() => onMenuAction('write-agent')}>{t`Arrange beside the agent`}</MenuItem>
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
