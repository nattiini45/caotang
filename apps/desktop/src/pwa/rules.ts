/**
 * The installable web app's rules the page keeps (docs/architecture/mobile.md §7): the cache-name prefix the kill switch
 * deletes, the worker's file name, the query that asks for the unregister path, and when an update notice belongs on
 * screen. Pure, so the unit tests pin them without a browser.
 */

/** Prefix of every cache the service worker owns. tools/vite-plugin-pwa.mjs writes the same prefix beside the build's version. */
export const PWA_CACHE_PREFIX = 'caotang-shell-';

/** The service worker's file, beside index.html in the web build. */
export const PWA_WORKER_FILE = 'sw.js';

/** The query that unregisters the service worker and deletes its caches: pwa=off. */
export const PWA_KILL_PARAM = 'pwa';
export const PWA_KILL_VALUE = 'off';

/** The message the page posts to a waiting worker to ask it to take over the page (its Reload action). */
export const PWA_SKIP_WAITING_MESSAGE = 'caotang-pwa-skip-waiting';

/** True when the page's query asks this browser to remove the service worker and its caches. */
export function pwaIsKilledByUrl(search: string): boolean {
  return new URLSearchParams(search).get(PWA_KILL_PARAM) === PWA_KILL_VALUE;
}

/**
 * Whether a controllerchange raises the update notice. The first claim only marks the page as controlled; a later change
 * means a newer worker has replaced the one that loaded this page.
 */
export function controllerChangeShowsNotice(hadController: boolean): boolean {
  return hadController;
}

/** Whether an installed worker raises the notice: only one that replaces a controller this page already had. */
export function installedShowsNotice(hasController: boolean, state: string): boolean {
  return state === 'installed' && hasController;
}
