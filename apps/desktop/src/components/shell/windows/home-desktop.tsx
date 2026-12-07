/**
 * The no-project desktop (window-manager.md §7, W-5): with Modern's Windows switch on in a wide window and no project open, the projects
 * screen is the **Projects** window, beside the home **Agent** window, with Start and the taskbar along the bottom. Settings stays a modal
 * dialog that Start opens (§3.1). Its layout is kept on this device under its own key (layout-store.ts, HOME), apart from every project.
 *
 * The home agent is the existing agent panel over a restricted no-project session. A window never re-implements a feature: Projects
 * is `Home` itself.
 */
/* lingui-set comment="Windowed desktop: windows and the taskbar." */

import { t } from '@lingui/core/macro';
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuSeparator, MenuTrigger } from '@ui-sdk/react/menu';
import { Toolbar, ToolbarButton } from '@ui-sdk/react/toolbar';
import { reduceLayout, type Layout, type Size, type SnapZone, type WindowAction, type WindowRecord } from '@caotang/windows';
import type { RuntimeStore } from '@caotang/store';
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import './window-manager.css';

import { MODAL_DIALOG_SELECTOR, isImeEnter, keyFacts } from '../../../app/keymap.js';
import type { HomeAgentActions } from '../../../app/home-agent.js';
import type { Opened } from '../../../app/lifecycle.js';
import type { AppServices } from '../../../app/services.js';
import { resolveWindowKey } from '../../../app/window-keys.js';
import { Settings } from '../../LazySettings.js';
import { LazyBoundary, lazyView } from '../../lazy-view.js';
import { Stage } from '../modern/stage.js';
import { HOME_KINDS, homeWindowOf, openHome, restoreHomeLayout, type HomeKind } from './home-surfaces.js';
import { HOME, layoutSaver, loadLayout } from './layout-store.js';
import { direction, frameId, minimiseMotion, SnapPreview, useFrameInteractions, WindowFrame } from './window-frame.js';

export { windowsCatalogueReady } from './window-catalogue.js';

const HomeAgent = lazyView(async () => {
  const module = await import('../../HomeAgentPanel.js');
  // The panel's own catalogue (i18n.md §3.3) is in place before it draws, so it never shows English and then the writer's language.
  await module.agentCatalogueReady;
  return { default: module.HomeAgentPanel };
});

function homeTitle(kind: HomeKind): string {
  return kind === 'agent' ? t`Agent` : t`Projects`;
}

export function HomeDesktop({ home, store, services, onOpened }: { home: ReactNode; store: RuntimeStore; services: AppServices; onOpened: (opened: Opened) => void }): ReactNode {
  const desktopRef = useRef<HTMLDivElement>(null);
  const sizeRef = useRef<Size | null>(null);
  const layoutRef = useRef<Layout | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [settings, setSettings] = useState(false);
  const [dropped, setDropped] = useState(0);
  const moveFocus = useRef(false);
  const lastFocus = useRef(new Map<string, HTMLElement>());

  const title = useCallback((w: Pick<WindowRecord, 'kind'>): string => homeTitle(w.kind === 'agent' ? 'agent' : 'projects'), []);

  const dispatch = useCallback(
    (action: WindowAction, options: { focus?: boolean; say?: (w: string) => string } = {}): void => {
      const desktop = sizeRef.current;
      const prev = layoutRef.current;
      if (desktop === null || prev === null) return;
      const next = reduceLayout(prev, action, { desktop });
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

  // data-layout-save is 'pending' from a change until its debounced write lands, then 'saved' (§8).
  const [savedLayout, setSavedLayout] = useState<Layout | null>(null);
  const saver = useMemo(() => layoutSaver(HOME, undefined, (stored) => setSavedLayout(stored.layout)), []);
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
      sizeRef.current = next;
      setSize(next);
      if (from === null) {
        void loadLayout(HOME).then((stored) => {
          if (!mounted.current || layoutRef.current !== null) return;
          const restored = restoreHomeLayout(stored, sizeRef.current ?? next);
          layoutRef.current = restored.layout;
          setLayout(restored.layout);
          if (restored.dropped > 0) setDropped(restored.dropped);
        });
      } else if (layoutRef.current !== null && (from.w !== next.w || from.h !== next.h)) {
        const scaled = reduceLayout(layoutRef.current, { type: 'viewport', from }, { desktop: next });
        layoutRef.current = scaled;
        setLayout(scaled);
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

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
    if (remembered?.isConnected === true) remembered.focus();
    else document.getElementById(frameId(id))?.focus();
  }, [layout]);

  const close = (id: string): void => dispatch({ type: 'close', id }, { focus: true, say: (n) => t`${n} closed` });
  const minimise = (id: string): void => {
    minimiseMotion(id);
    dispatch({ type: 'minimise', id }, { focus: true, say: (n) => t`${n} minimised` });
  };
  const snap = (id: string, zone: SnapZone): void =>
    dispatch({ type: 'snap', id, zone }, { say: (n) => (zone === 'start-half' ? t`${n} snapped to the start half` : t`${n} snapped to the end half`) });
  const toggleMaximise = (w: WindowRecord): void =>
    dispatch({ type: 'toggleMaximise', id: w.id }, { say: (n) => (w.state === 'maximised' ? t`${n} restored` : t`${n} maximised`) });

  const { preview, keyboardMode, setKeyboardMode, keyboardModeRef, beginGesture, moveGesture, endGesture, keyboardKey } = useFrameInteractions({
    desktopRef,
    sizeRef,
    layoutRef,
    dispatch,
    snap,
    title,
    announce: setAnnouncement,
  });

  /** Start's and the taskbar's open (§4): a closed window opens at its first place, an open one comes to the front, restored if minimised. */
  const openKind = (kind: HomeKind): void => {
    const current = layoutRef.current;
    if (current === null) return;
    const id = homeWindowOf(kind);
    const w = current.windows.find((x) => x.id === id);
    const name = homeTitle(kind);
    if (w === undefined) {
      dispatch(openHome(kind, sizeRef.current ?? undefined), { focus: true });
      setAnnouncement(t`${name} opened`);
      return;
    }
    if (current.focused === id && w.state !== 'minimised') {
      document.getElementById(frameId(id))?.focus();
      return;
    }
    dispatch({ type: 'focus', id }, { focus: true, say: (n) => (w.state === 'minimised' ? t`${n} restored` : t`${n} focused`) });
  };
  /** A taskbar button: opens or brings its window forward; on the window in front, minimises it. */
  const press = (kind: HomeKind): void => {
    const current = layoutRef.current;
    const id = homeWindowOf(kind);
    const w = current?.windows.find((x) => x.id === id);
    if (w !== undefined && current?.focused === id && w.state !== 'minimised') minimise(id);
    else openKind(kind);
  };
  const arrange = (): void => {
    const before = layoutRef.current;
    dispatch({ type: 'preset', preset: 'side-by-side' }, { focus: true });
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
    setAnnouncement(t`Side by side: ${list}`);
  };

  const menuAction = (w: WindowRecord, value: string): void => {
    switch (value) {
      case 'restore':
        dispatch({ type: 'restore', id: w.id }, { say: (n) => t`${n} restored` });
        break;
      case 'move':
      case 'size': {
        setKeyboardMode({ id: w.id, mode: value, origin: w.rect, rect: w.rect });
        const name = title(w);
        setAnnouncement(t`${name}: use the arrow keys, then press Enter`);
        requestAnimationFrame(() => document.getElementById(frameId(w.id))?.focus());
        break;
      }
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
      case 'side-by-side':
        arrange();
        break;
      default:
        // Three columns, a grid and writing beside the agent arrange documents, which a desktop without a project has none of.
        setAnnouncement(t`Open another window to arrange them.`);
    }
  };

  // The window chords (§6.1) act on the window in front; the keyboard move and size take every key while they are on.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (keyboardModeRef.current !== null) {
        keyboardKey(event);
        return;
      }
      const target = event.target;
      if (target instanceof Element && target.closest(MODAL_DIALOG_SELECTOR) !== null) return;
      const action = resolveWindowKey({ ...keyFacts(event), composing: isImeEnter(event) });
      const current = layoutRef.current;
      if (action === null || current === null) return;
      if (action === 'window-next' || action === 'window-previous') {
        event.preventDefault();
        dispatch({ type: 'cycle', direction: action === 'window-next' ? 1 : -1 }, { focus: true });
        return;
      }
      const focused = current.windows.find((w) => w.id === current.focused);
      if (focused === undefined) return;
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
        default:
          return;
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const homeActions = (): HomeAgentActions => ({
    openProviderSettings: () => {
      setSettings(true);
    },
    openImport: async (kind) => {
      openKind('projects');
      await new Promise<void>((resolve, reject) => {
        window.setTimeout(() => {
          const frame = document.getElementById(frameId(homeWindowOf('projects')));
          const control = kind === 'bundle'
            ? frame?.querySelector<HTMLElement>('[data-testid="bundle-input"]')
            : frame?.querySelector<HTMLElement>('[data-testid="open-folder-button"]');
          if (control === null || control === undefined) {
            reject(new Error('The import control is not on screen.'));
            return;
          }
          control.click();
          resolve();
        }, 0);
      });
    },
    onOpened,
  });

  const body = (kind: WindowRecord['kind']): ReactNode =>
    kind === 'agent' ? (
      <div className="wm-home-agent" data-testid="home-agent">
        <LazyBoundary label={t`The agent`}>
          <HomeAgent store={store} services={services} actions={homeActions} onClose={() => close(homeWindowOf('agent'))} />
        </LazyBoundary>
      </div>
    ) : (
      home
    );

  const anyOpen = (layout?.windows.length ?? 0) > 0;
  return (
    <div className="modern-frame" data-testid="home-frame">
      <Stage sidebar={false}>
        <div className="wm-root" data-testid="windowed-desktop" data-desktop="home" data-layout-save={layout === null ? undefined : savedLayout === layout ? 'saved' : 'pending'}>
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
                    onFocusWithin={(focusTarget) => {
                      lastFocus.current.set(w.id, focusTarget);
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
                    {body(w.kind)}
                  </WindowFrame>
                ))
              : null}
            {anyOpen || layout === null ? null : (
              <div className="wm-empty">
                <p>{t`Every window is closed.`}</p>
                <button type="button" className="button" onClick={() => openKind('projects')}>
                  {t`Open Projects`}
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
                  {HOME_KINDS.map((kind) => (
                    <MenuItem key={kind} value={`open-${kind}`} data-kind={kind} onSelect={() => openKind(kind)}>
                      {homeTitle(kind)}
                    </MenuItem>
                  ))}
                </MenuGroup>
                <MenuSeparator />
                <MenuItem value="settings" onSelect={() => setSettings(true)}>
                  {t`Settings`}
                </MenuItem>
              </MenuContent>
            </Menu>
            <Toolbar className="wm-taskbar" aria-label={t`Windows`} data-wm-taskbar="" data-testid="wm-taskbar" disabled={layout === null}>
              {HOME_KINDS.map((kind) => {
                const id = homeWindowOf(kind);
                const w = layout?.windows.find((x) => x.id === id);
                return (
                  <ToolbarButton
                    key={id}
                    className="wm-task"
                    aria-pressed={w !== undefined && w.state !== 'minimised' && layout?.focused === id}
                    data-state={w === undefined ? 'closed' : w.state === 'minimised' ? 'minimised' : 'open'}
                    data-kind={kind}
                    data-wm-task={id}
                    onClick={() => press(kind)}
                    onAuxClick={(event) => {
                      if (event.button === 1 && w !== undefined) close(id);
                    }}
                  >
                    {homeTitle(kind)}
                  </ToolbarButton>
                );
              })}
            </Toolbar>
          </div>
          <div className="visually-hidden" aria-live="polite" data-testid="wm-live">
            {announcement}
          </div>
        </div>
      </Stage>
      {settings ? (
        <Suspense fallback={null}>
          <Settings services={services} session={null} store={store} onClose={() => setSettings(false)} />
        </Suspense>
      ) : null}
    </div>
  );
}
