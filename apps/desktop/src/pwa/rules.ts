/**
 * The installable web app's rules the page keeps (docs/architecture/mobile.md §7): the cache names the kill switch deletes,
 * the worker's file name, the query that asks for the unregister path, and when an update notice belongs on screen. Pure,
 * so the unit tests pin them without a browser.
 */

/** Prefix of every cache the service worker owns. tools/vite-plugin-pwa.mjs writes the same prefix beside the build's version. */
export const PWA_CACHE_PREFIX = 'caotang-shell-';

/**
 * The prefix of the caches one deployment owns: the build's prefix, the worker's own scope, and a slash the encoded scope
 * can never contain — encodeURIComponent escapes every slash — so no other scope's cache name can start with it. Two
 * builds on one origin (…/app/ and …/preview/) therefore never delete each other's shell. The worker keeps the same
 * function; test/pwa.test.ts pins that the two agree.
 */
export function pwaCachePrefix(scope: string): string {
  return `${PWA_CACHE_PREFIX}${encodeURIComponent(scope)}/`;
}

/**
 * True for a cache name from a build before cache names carried their scope: the prefix and twelve hex digits. A build
 * already in the wild left one behind, so the kill path still has to recognise it. The worker keeps the same test.
 */
export function isLegacyPwaCacheName(name: string): boolean {
  return new RegExp(`^${PWA_CACHE_PREFIX}[0-9a-f]{12}$`, 'u').test(name);
}

/** The shell page's file name: the key a legacy cache has to hold to be one deployment's own. */
export const PWA_SHELL_FILE = 'index.html';

/**
 * True when a legacy-named cache is one deployment's own: everything in it is under that scope and, unless it holds
 * nothing, it holds that scope's own shell page. A legacy name says nothing about its scope; what it holds does. The
 * shell page's key is what keeps a parent's sweep off a nested deployment's shell — everything under /app/ is under /
 * as well, but only /app/'s own cache holds /app/index.html. A cache that holds nothing counts as well: opening one
 * creates it, so a sweep that races another one can leave an empty cache behind, and removing it loses nothing. The
 * worker keeps the same rule.
 */
export function legacyCacheIsOwn(urls: readonly string[], scope: string): boolean {
  if (!urls.every((url) => url.startsWith(scope))) return false;
  return urls.length === 0 || urls.includes(new URL(PWA_SHELL_FILE, scope).href);
}

/** The service worker's file, beside index.html in the web build. */
export const PWA_WORKER_FILE = 'sw.js';

/** The query that unregisters the service worker and deletes its caches: pwa=off. */
export const PWA_KILL_PARAM = 'pwa';
export const PWA_KILL_VALUE = 'off';

/** The message the page posts to the workers of its own registration to remove them and their caches. */
export const PWA_KILL_MESSAGE = 'caotang-pwa-kill';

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
