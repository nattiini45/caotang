/**
 * Registers the installable web app's service worker, shows the update notice, and keeps the unregister path
 * (docs/architecture/mobile.md §7). The web build only: tools/vite-plugin-pwa.mjs defines __CAOTANG_PWA__ true there and
 * false in the Capacitor (mobile) and native-account builds, which ship their assets inside the app and register nothing.
 * It also registers nothing on a non-web origin — the desktop shell loads the same web build over app://caotang/ — or
 * inside a frame, so an embedded page cannot start a worker for the app.
 *
 * The update path is writer-driven: a newer worker waits while this page's worker controls it, the notice's Reload asks
 * the waiting worker to skip waiting and reloads once the controller changes, and a writer who ignores the notice keeps
 * the page they have.
 *
 * The unregister path: visiting the app with pwa=off in the query (or calling killServiceWorker()) asks the browser to
 * unregister the worker and deletes every cache the worker owns. The worker also removes itself on a caotang-pwa-kill
 * message, which that path sends to the active, waiting and installing workers, so a worker still installing cannot
 * recreate the cache after the page's own sweep.
 */
import { showUpdateNotice } from './notice.js';
import {
  controllerChangeShowsNotice,
  installedShowsNotice,
  PWA_CACHE_PREFIX,
  PWA_SKIP_WAITING_MESSAGE,
  PWA_WORKER_FILE,
  pwaIsKilledByUrl,
} from './rules.js';
import './update-notice.css';

declare const __CAOTANG_PWA__: boolean;

/** True in the web build only (tools/vite-plugin-pwa.mjs). A dev server, the mobile build and the native-account build read false. */
function pwaBuild(): boolean {
  return typeof __CAOTANG_PWA__ !== 'undefined' && __CAOTANG_PWA__;
}

/**
 * Registers the service worker on the web build. Does nothing in every other build, in a browser without service
 * workers, on a non-web origin (the desktop shell's app://) or from inside a frame.
 */
export function registerServiceWorker(): void {
  if (!pwaBuild() || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  if (typeof window === 'undefined' || window.top !== window) return;
  const { protocol } = window.location;
  if (protocol !== 'http:' && protocol !== 'https:') return;
  if (pwaIsKilledByUrl(window.location.search)) {
    void killServiceWorker();
    return;
  }
  const worker = new URL(PWA_WORKER_FILE, document.baseURI);
  void navigator.serviceWorker
    .register(worker.href, { scope: new URL('./', worker).href, updateViaCache: 'none' })
    .then((registration) => watchForUpdate(registration))
    .catch((error: unknown) => {
      console.warn('Caotang could not start the offline worker for this site.', error);
    });
}

/**
 * Watches a registration for a newer worker and shows the update notice when the page can switch to it. The worker does
 * not skip waiting itself, so Reload is what decides the switch: it asks the waiting worker to take over and reloads the
 * page once the controller changes. A first claim is not an update; a later change means a newer worker took over.
 */
function watchForUpdate(registration: ServiceWorkerRegistration): void {
  let controlled = navigator.serviceWorker.controller !== null;
  let switching = false;

  function switchToNewWorker(): void {
    const waiting = registration.waiting;
    if (waiting === null) {
      reload();
      return;
    }
    switching = true;
    waiting.postMessage({ type: PWA_SKIP_WAITING_MESSAGE });
  }

  /** Watches an installing worker for the moment it finishes installing beside a controller this page already had. */
  function watchInstalling(installing: ServiceWorker | null): void {
    installing?.addEventListener('statechange', () => {
      if (installedShowsNotice(navigator.serviceWorker.controller !== null, installing.state)) showUpdateNotice({ reload: switchToNewWorker });
    });
  }

  if (registration.waiting !== null && navigator.serviceWorker.controller !== null) showUpdateNotice({ reload: switchToNewWorker });
  // The navigation-time update check may have started a new worker before register() resolved; there is no updatefound
  // left to wait for then, so the worker the registration already holds is watched from here.
  if (registration.waiting === null) watchInstalling(registration.installing);
  registration.addEventListener('updatefound', () => watchInstalling(registration.installing));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (switching) {
      reload();
      return;
    }
    if (controllerChangeShowsNotice(controlled)) {
      showUpdateNotice({ reload: switchToNewWorker });
      return;
    }
    controlled = true;
  });
}

function reload(): void {
  window.location.reload();
}

/** Unregisters the app's service workers and deletes every cache they own: the kill switch's unregister path. */
export async function killServiceWorker(): Promise<void> {
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    const registrations = await navigator.serviceWorker.getRegistrations();
    for (const registration of registrations) {
      const kill = { type: 'caotang-pwa-kill' };
      registration.active?.postMessage(kill);
      registration.waiting?.postMessage(kill);
      registration.installing?.postMessage(kill);
      await registration.unregister();
    }
  }
  if (typeof caches !== 'undefined') {
    for (const name of await caches.keys()) {
      if (name.startsWith(PWA_CACHE_PREFIX)) await caches.delete(name);
    }
  }
}
