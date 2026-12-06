/**
 * What the app shows with no project open (window-manager.md §7, W-5). Classic, Modern with its Windows switch off, and a narrow window
 * show the projects screen as before. With Modern's Windows on in a wide window, the projects screen is a window on the no-project desktop,
 * the `home-desktop` chunk, loaded only then, so no other first load carries it (§11).
 */

import { t } from '@lingui/core/macro';
import { Suspense, useSyncExternalStore, type ReactNode } from 'react';
import type { RuntimeStore } from '@caotang/store';

import { currentInterface, subscribeInterface } from '../../app/interface.js';
import type { Opened } from '../../app/lifecycle.js';
import type { AppServices } from '../../app/services.js';
import { currentWindows, subscribeWindows } from '../../app/windows-preference.js';
import { LazyBoundary, lazyView } from '../lazy-view.js';
import { useNarrow } from '../narrow.js';

const HomeDesktop = lazyView(async () => {
  const module = await import('./windows/home-desktop.js');
  // The desktop's own catalogue (i18n.md §3.3) is in place before it draws.
  await module.windowsCatalogueReady;
  return { default: module.HomeDesktop };
});

export function NoProject({ home, store, services, onOpened }: { home: ReactNode; store: RuntimeStore; services: AppServices; onOpened: (opened: Opened) => void }): ReactNode {
  const modern = useSyncExternalStore(subscribeInterface, currentInterface) === 'modern';
  const windows = useSyncExternalStore(subscribeWindows, currentWindows);
  const narrow = useNarrow();
  if (!modern || !windows || narrow) return home;
  return (
    <LazyBoundary label={t`the windows`}>
      <Suspense fallback={null}>
        <HomeDesktop home={home} store={store} services={services} onOpened={onOpened} />
      </Suspense>
    </LazyBoundary>
  );
}
