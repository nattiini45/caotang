/**
 * Registers the installable web app's service worker, shows the update notice, and keeps the unregister path
 * (docs/architecture/mobile.md §7). The web build only: tools/vite-plugin-pwa.mjs defines __CAOTANG_PWA__ true there and
 * false in the Capacitor (mobile) and native-account builds, which ship their assets inside the app and register nothing.
 * It also registers nothing on a non-web origin — the desktop shell loads the same web build over app://caotang/ — or
 * inside a frame, so an embedded page cannot start a worker for the app.
 *
 * The update path is writer-driven: a newer worker waits while this page's worker controls it, the notice's Reload asks
 * the waiting worker to skip waiting and reloads once that worker has taken over, and a writer who ignores the notice
 * keeps the page they have. Reload's consent belongs to the worker it was given for: a takeover by any other worker
 * raises a notice instead of reloading the page, and a request that was never answered leaves a notice to try again.
 *
 * The unregister path: visiting the app with pwa=off in the query (or calling killServiceWorker()) asks the browser to
 * unregister this app's own registration and deletes the caches of this app's scope — never another app's registration or
 * another deployment's caches on the same origin. The worker also removes itself on a caotang-pwa-kill message, which that
 * path sends to the active, waiting and installing workers of that registration, so a worker still installing cannot
 * recreate the cache after the page's own sweep.
 */
import { showUpdateNotice } from './notice.js';
import {
  cacheBelongsToScope,
  controllerChangeShowsNotice,
  installedShowsNotice,
  isLegacyPwaCacheName,
  PWA_KILL_MESSAGE,
  pwaCachePrefix,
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

/** This app's worker URL, beside the page's base; null outside a document. */
function workerUrl(): URL | null {
  if (typeof document === 'undefined') return null;
  return new URL(PWA_WORKER_FILE, document.baseURI);
}

/** The scope this page registers the worker under, which is the scope whose caches it may delete. */
function ownScope(): string | null {
  const worker = workerUrl();
  return worker === null ? null : new URL('./', worker).href;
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
  const worker = workerUrl();
  if (worker === null) return;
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
 * page once that worker is the page's controller. A first claim is not an update; a later change means a newer worker
 * took over.
 */
function watchForUpdate(registration: ServiceWorkerRegistration): void {
  let controlled = navigator.serviceWorker.controller !== null;
  /** The worker Reload asked to take over, until it does. Nothing else may reload the page. */
  let requested: ServiceWorker | null = null;
  const watchedInstalling = new WeakSet<ServiceWorker>();
  const watchedRequested = new WeakSet<ServiceWorker>();

  function switchToNewWorker(): void {
    const waiting = registration.waiting;
    if (waiting === null) {
      reload();
      return;
    }
    requested = waiting;
    watchRequested(waiting);
    try {
      waiting.postMessage({ type: PWA_SKIP_WAITING_MESSAGE });
    } catch (error: unknown) {
      // The worker went away before it could be asked; the writer keeps the notice and can try again.
      requested = null;
      console.warn('Caotang could not ask the newer worker to take over this page.', error);
      showUpdateNotice({ reload: switchToNewWorker });
    }
  }

  /** A worker that was asked to take over but was discarded instead leaves the page as it is, with the notice back. */
  function watchRequested(worker: ServiceWorker): void {
    if (watchedRequested.has(worker)) return;
    watchedRequested.add(worker);
    worker.addEventListener('statechange', () => {
      if (requested !== worker || worker.state !== 'redundant') return;
      requested = null;
      showUpdateNotice({ reload: switchToNewWorker });
    });
  }

  /** Watches an installing worker for the moment it finishes installing beside a controller this page already had. */
  function watchInstalling(installing: ServiceWorker | null): void {
    if (installing === null || watchedInstalling.has(installing)) return;
    watchedInstalling.add(installing);
    installing.addEventListener('statechange', () => {
      if (installedShowsNotice(navigator.serviceWorker.controller !== null, installing.state)) showUpdateNotice({ reload: switchToNewWorker });
    });
  }

  if (registration.waiting !== null && navigator.serviceWorker.controller !== null) showUpdateNotice({ reload: switchToNewWorker });
  // The navigation-time update check may have started a new worker before register() resolved; there is no updatefound
  // left to wait for then, so the worker the registration already holds is watched from here — beside any worker that is
  // already waiting, so a newer one installing behind it is announced too.
  watchInstalling(registration.installing);
  registration.addEventListener('updatefound', () => watchInstalling(registration.installing));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    const controller = navigator.serviceWorker.controller;
    if (requested !== null) {
      const tookOver = controller === requested;
      requested = null;
      if (tookOver) {
        reload();
        return;
      }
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

/**
 * Unregisters this app's service worker and deletes the caches of this app's scope: the kill switch's unregister path.
 * Another app's registration on the same origin, and another deployment's caches, are left alone. Every step is attempted
 * whatever the others do, and a failure is reported rather than thrown, so one broken cache cannot leave the rest behind.
 */
export async function killServiceWorker(): Promise<void> {
  let scope: string | null = null;
  try {
    scope = ownScope();
  } catch (error: unknown) {
    console.warn('Caotang could not work out which offline worker belongs to this page.', error);
    return;
  }
  if (scope === null) return;
  const failures: unknown[] = [];
  const attempt = async (step: () => Promise<unknown> | void): Promise<void> => {
    try {
      await step();
    } catch (error: unknown) {
      failures.push(error);
    }
  };
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    await attempt(async () => {
      for (const registration of await navigator.serviceWorker.getRegistrations()) {
        if (registration.scope !== scope) continue;
        const kill = { type: PWA_KILL_MESSAGE };
        for (const worker of [registration.active, registration.waiting, registration.installing]) {
          if (worker !== null) await attempt(() => worker.postMessage(kill));
        }
        await attempt(() => registration.unregister());
      }
    });
  }
  if (typeof caches !== 'undefined') {
    const prefix = pwaCachePrefix(scope);
    let names: readonly string[] = [];
    await attempt(async () => {
      names = await caches.keys();
    });
    for (const name of names) {
      let own = name.startsWith(prefix);
      if (!own && isLegacyPwaCacheName(name)) {
        // A build before the cache names carried their scope left one behind; what it holds says whose it is.
        try {
          const keys = await (await caches.open(name)).keys();
          own = cacheBelongsToScope(
            keys.map((request) => request.url),
            scope,
          );
        } catch (error: unknown) {
          failures.push(error);
        }
      }
      if (own) await attempt(() => caches.delete(name));
    }
  }
  if (failures.length > 0) console.warn('Caotang could not fully remove the offline worker for this site.', failures);
}
