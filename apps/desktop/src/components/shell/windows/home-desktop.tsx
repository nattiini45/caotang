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
import { MenuItem } from '@ui-sdk/react/menu';
import type { WindowRecord } from '@caotang/windows';
import type { RuntimeStore } from '@caotang/store';
import { Suspense, useState, type ReactNode } from 'react';

import './window-manager.css';

import type { HomeAgentActions } from '../../../app/home-agent.js';
import type { Opened } from '../../../app/lifecycle.js';
import type { AppServices } from '../../../app/services.js';
import { Settings } from '../../LazySettings.js';
import { LazyBoundary, lazyView } from '../../lazy-view.js';
import { Stage } from '../modern/stage.js';
import { HOME_KINDS, homeWindowOf, openHome, restoreHomeLayout, type HomeKind } from './home-surfaces.js';
import { HOME } from './layout-store.js';
import { useWindowDesktop } from './use-window-desktop.js';
import { DesktopView, TaskButton, Taskbar, frameId } from './window-frame.js';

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
  const [settings, setSettings] = useState(false);
  const desktop = useWindowDesktop({
    owner: HOME,
    title: (w) => homeTitle(w.kind === 'agent' ? 'agent' : 'projects'),
    restore: restoreHomeLayout,
    // Three columns, a grid and writing beside the agent arrange documents, which a desktop without a project has none of.
    presets: ['side-by-side'],
  });
  const { layout } = desktop;

  /** Start's and the taskbar's open (§4): a closed window opens at its first place, an open one comes to the front, restored if minimised. */
  const openKind = (kind: HomeKind): void => {
    const current = desktop.layoutRef.current;
    if (current === null) return;
    const w = current.windows.find((x) => x.id === homeWindowOf(kind));
    if (w !== undefined) {
      desktop.raise(w);
      return;
    }
    desktop.dispatch(openHome(kind, desktop.sizeRef.current ?? undefined), { focus: true });
    const name = homeTitle(kind);
    desktop.announce(t`${name} opened`);
  };

  const homeActions = (): HomeAgentActions => ({
    openProviderSettings: () => {
      setSettings(true);
    },
    openImport: async (kind) => {
      openKind('projects');
      await new Promise<void>((resolve, reject) => {
        window.setTimeout(() => {
          const frame = document.getElementById(frameId(homeWindowOf('projects')));
          const control = frame?.querySelector<HTMLElement>(kind === 'bundle' ? '[data-testid="bundle-input"]' : '[data-testid="open-folder-button"]');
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

  const body = (w: WindowRecord): ReactNode =>
    w.kind === 'agent' ? (
      <div className="wm-home-agent" data-testid="home-agent">
        <LazyBoundary label={t`The agent`}>
          <HomeAgent store={store} services={services} actions={homeActions} onClose={() => desktop.close(homeWindowOf('agent'))} />
        </LazyBoundary>
      </div>
    ) : (
      home
    );

  return (
    <div className="modern-frame" data-testid="home-frame">
      <Stage sidebar={false}>
        <DesktopView
          desktop={desktop}
          home
          body={body}
          empty={(layout?.windows.length ?? 0) > 0 ? null : { text: t`Every window is closed.`, action: t`Open Projects`, run: () => openKind('projects') }}
          kinds={HOME_KINDS.map((kind) => ({ kind, label: homeTitle(kind), open: () => openKind(kind) }))}
          start={
            <MenuItem value="settings" onSelect={() => setSettings(true)}>
              {t`Settings`}
            </MenuItem>
          }
          taskbar={
            <Taskbar disabled={layout === null}>
              {HOME_KINDS.map((kind) => {
                const id = homeWindowOf(kind);
                return (
                  <TaskButton
                    key={id}
                    id={id}
                    kind={kind}
                    window={layout?.windows.find((x) => x.id === id)}
                    front={layout?.focused}
                    onPress={() => desktop.press(id, () => openKind(kind))}
                    onClose={() => desktop.close(id)}
                  >
                    {homeTitle(kind)}
                  </TaskButton>
                );
              })}
            </Taskbar>
          }
        />
      </Stage>
      {settings ? (
        <Suspense fallback={null}>
          <Settings services={services} session={null} store={store} onClose={() => setSettings(false)} />
        </Suspense>
      ) : null}
    </div>
  );
}
