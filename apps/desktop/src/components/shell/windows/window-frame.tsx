/**
 * What every windowed desktop draws (window-manager.md §4, §5): the desktop with its windows, the window frame with its title bar,
 * window menu, controls and resize handles, the snap preview, Start and the taskbar. The project desktop (window-manager.tsx) and the
 * no-project desktop (home-desktop.tsx) both draw with it, over the layout use-window-desktop.ts keeps, so a window looks and behaves
 * the same with or without a project.
 */
/* lingui-set comment="Windowed desktop: windows and the taskbar." */

import { t } from '@lingui/core/macro';
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator, MenuTrigger } from '@ui-sdk/react/menu';
import { Toolbar, ToolbarButton } from '@ui-sdk/react/toolbar';
import { toPhysical, type Direction, type PresetId, type Rect, type Size, type WindowRecord } from '@caotang/windows';
import { useId, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

import type { WindowDesktop } from './use-window-desktop.js';

export type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const EDGES: readonly Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

/** The arrangements Start, the window menu, the palette and Ctrl+Alt+1..4 offer (§5.5), with their names and announcements. */
export const ARRANGEMENTS = ['side-by-side', 'three-columns', 'grid', 'write-agent'] as const satisfies readonly PresetId[];
export type Arrangement = (typeof ARRANGEMENTS)[number];
const ARRANGEMENT_LABELS: Readonly<Record<Arrangement, () => string>> = {
  'side-by-side': () => t`Arrange side by side`,
  'three-columns': () => t`Arrange in three columns`,
  grid: () => t`Arrange in a grid`,
  'write-agent': () => t`Arrange beside the agent`,
};
const ARRANGED: Readonly<Record<Arrangement, (list: string) => string>> = {
  'side-by-side': (list) => t`Side by side: ${list}`,
  'three-columns': (list) => t`Three columns: ${list}`,
  grid: (list) => t`Grid: ${list}`,
  'write-agent': (list) => t`Writing beside the agent: ${list}`,
};

export function arrangementLabel(preset: Arrangement): string {
  return ARRANGEMENT_LABELS[preset]();
}

/** What an arrangement announces, with the windows it placed. */
export function arrangedLabel(preset: PresetId, list: string): string {
  return (ARRANGED[preset as Arrangement] ?? ARRANGED['write-agent'])(list);
}

export function direction(): Direction {
  return document.documentElement.dir === 'rtl' ? 'rtl' : 'ltr';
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

function SnapPreview({ rect }: { rect: Rect }): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => placeFrame(ref.current, rect), [rect]);
  return <div ref={ref} className="wm-snap-preview" aria-hidden="true" data-testid="wm-snap-preview" />;
}

/** What a frame takes from the desktop (use-window-desktop.ts `frameProps`). */
export interface FrameHandlers {
  readonly record: WindowRecord;
  readonly title: string;
  readonly focused: boolean;
  readonly desktop: Size;
  readonly keyboardMode: 'move' | 'size' | null;
  readonly onMenuAction: (value: string) => void;
  readonly onFocusWithin: (target: HTMLElement) => void;
  readonly onPointerDownFrame: () => void;
  readonly onBeginGesture: (event: ReactPointerEvent<HTMLElement>, edge: Edge | 'move') => void;
  readonly onMoveGesture: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onEndGesture: () => void;
  readonly onMinimise: () => void;
  readonly onToggleMaximise: () => void;
  readonly onClose: () => void;
}

export interface FrameExtras {
  /** A document window's editor: mounted, or unloaded by the mounted-editor cap (W9). */
  readonly editor?: 'mounted' | 'unloaded' | undefined;
  /** The window shows an entry or a folder that can open in a window of its own (§5.10): its menu offers it. */
  readonly pinnable?: boolean;
}

/** The window menu (§5.4) by value and name, `null` for a rule; an entry with `false` is left out. */
function frameMenu(record: WindowRecord, pinnable: boolean): readonly (readonly [string, string, boolean?] | null)[] {
  return [
    ['restore', t`Restore`, record.state !== 'normal'],
    ['move', t`Move`],
    ['size', t`Size`],
    null,
    ['snap-start', t`Snap to the start half`],
    ['snap-end', t`Snap to the end half`],
    null,
    ['minimise', t`Minimise`],
    ['maximise', t`Maximise`, record.state !== 'maximised'],
    ['close', t`Close`],
    ['pin', t`Open in a window of its own`, pinnable],
    ['detach-tab', t`Move tab to new window`, (record.doc?.tabs.length ?? 0) > 1],
    null,
    ...ARRANGEMENTS.map((preset) => [preset, arrangementLabel(preset)] as const),
  ];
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
}: FrameHandlers & FrameExtras & { children: ReactNode }): ReactNode {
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
  const gestureHandlers = { onPointerMove: onMoveGesture, onPointerUp: onEndGesture, onPointerCancel: onEndGesture };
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
        {...gestureHandlers}
        onDoubleClick={(event) => {
          if (onTitleBar(event)) onToggleMaximise();
        }}
      >
        <Menu>
          <MenuTrigger className="wm-control wm-menu-trigger" aria-label={t`Window menu for ${title}`}>
            <span aria-hidden="true" className="wm-glyph wm-glyph-menu" />
          </MenuTrigger>
          <MenuContent className="modern-popover mat-thick wm-menu">
            {frameMenu(record, pinnable).map((entry, index) =>
              entry === null ? (
                <MenuSeparator key={index} />
              ) : entry[2] === false ? null : (
                <MenuItem key={entry[0]} value={entry[0]} onSelect={() => onMenuAction(entry[0])}>
                  {entry[1]}
                </MenuItem>
              ),
            )}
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
            <div key={edge} className="wm-handle" data-edge={edge} aria-hidden="true" onPointerDown={(event) => onBeginGesture(event, edge)} {...gestureHandlers} />
          ))}
    </section>
  );
}

/** One taskbar button (§4): pressed while its window is in front; a middle click closes an open one. */
export function TaskButton({
  id,
  kind,
  window: w,
  front,
  onPress,
  onClose,
  children,
}: {
  id: string;
  kind: string;
  window: WindowRecord | undefined;
  /** The id of the window in front. */
  front: string | undefined;
  onPress: () => void;
  onClose: () => void;
  children: ReactNode;
}): ReactNode {
  return (
    <ToolbarButton
      className="wm-task"
      aria-pressed={w !== undefined && w.state !== 'minimised' && front === id}
      data-state={w === undefined ? 'closed' : w.state === 'minimised' ? 'minimised' : 'open'}
      data-kind={kind}
      data-wm-task={id}
      onClick={onPress}
      onAuxClick={(event) => {
        if (event.button === 1 && w !== undefined) onClose();
      }}
    >
      {children}
    </ToolbarButton>
  );
}

export function Taskbar({ disabled, children }: { disabled: boolean; children: ReactNode }): ReactNode {
  return (
    <Toolbar className="wm-taskbar" aria-label={t`Windows`} data-wm-taskbar="" data-testid="wm-taskbar" disabled={disabled}>
      {children}
    </Toolbar>
  );
}

/**
 * A desktop and its taskbar (§4): the windows, each with its body, the empty desktop's way back, the snap preview and the notice of
 * windows a restore left out; Start, with the kinds it opens and the desktop's own items after them; the taskbar; and the live region
 * every window action is announced in.
 */
export function DesktopView({
  desktop,
  home = false,
  before,
  body,
  extras,
  empty,
  kinds,
  start,
  taskbar,
  tray,
  after,
}: {
  desktop: WindowDesktop;
  /** The no-project desktop (§7). */
  home?: boolean;
  before?: ReactNode;
  body: (w: WindowRecord) => ReactNode;
  extras?: (w: WindowRecord) => FrameExtras;
  /** What the desktop says, and the button it offers, while it has nothing to show. */
  empty: { readonly text: string; readonly action: string; readonly run: () => void } | null;
  kinds: readonly { readonly kind: string; readonly label: string; readonly open: () => void }[];
  start: ReactNode;
  taskbar: ReactNode;
  tray?: ReactNode;
  after?: ReactNode;
}): ReactNode {
  const { layout, size, preview, dropped, saveState, desktopRef, frameProps, dismissDropped, announcement } = desktop;
  return (
    <div className="wm-root" data-testid="windowed-desktop" data-desktop={home ? 'home' : undefined} data-layout-save={saveState}>
      {before}
      <div className="wm-desktop" ref={desktopRef} data-testid="wm-desktop">
        {layout !== null && size !== null
          ? layout.windows.map((w) => (
              <WindowFrame key={w.id} {...frameProps(w, size)} {...extras?.(w)}>
                {body(w)}
              </WindowFrame>
            ))
          : null}
        {empty === null || layout === null ? null : (
          <div className="wm-empty">
            <p>{empty.text}</p>
            <button type="button" className="button" onClick={empty.run}>
              {empty.action}
            </button>
          </div>
        )}
        {preview === null ? null : <SnapPreview rect={preview} />}
        {dropped === 0 ? null : (
          <div className="wm-notice mat-thick" role="status" data-testid="wm-dropped">
            <p>{t`Windows for things that no longer exist were not reopened.`}</p>
            <button type="button" className="button" onClick={dismissDropped}>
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
              {kinds.map(({ kind, label, open }) => (
                <MenuItem key={kind} value={`open-${kind}`} data-kind={kind} onSelect={open}>
                  {label}
                </MenuItem>
              ))}
            </MenuGroup>
            <MenuSeparator />
            {start}
          </MenuContent>
        </Menu>
        {taskbar}
        {tray}
      </div>
      <div className="visually-hidden" aria-live="polite" data-testid="wm-live">
        {announcement}
      </div>
      {after}
    </div>
  );
}
