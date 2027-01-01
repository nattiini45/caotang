/* global self, caches, fetch, Request, URL, PWA_CACHE_NAME, PWA_CACHE_PREFIX, PWA_PRECACHE, PWA_SHELL_HTML, PWA_START_URL */
/**
 * The service worker of the installable web app (docs/architecture/mobile.md §7; decisions.md, 2026-10-22).
 *
 * tools/vite-plugin-pwa.mjs prepends the build's constants (PWA_CACHE_NAME, PWA_CACHE_PREFIX, PWA_PRECACHE, PWA_SHELL_HTML,
 * PWA_START_URL) and emits this file as sw.js in the web build only. The standing rules it keeps:
 *
 * - same-origin only;
 * - the cache holds the hashed app shell and nothing else: install writes exactly PWA_PRECACHE, activate deletes every entry
 *   that is not in it, and no handler ever adds an entry. A project file, a provider or MCP response, key material, a CJK
 *   or emoji font file that some other code put in the cache is removed and never served;
 * - only the precached shell is answered from the cache; every other request, and every cross-origin request, goes to the
 *   network untouched;
 * - install requests each shell file with cache: 'reload', so a host's HTTP cache (GitHub Pages caches index.html for
 *   ten minutes) cannot hand the new worker an old page beside the new hashed assets;
 * - install never skips waiting: a newer worker waits while an older one still controls open pages, and the page's
 *   Reload asks it to take over with a caotang-pwa-skip-waiting message;
 * - the cache name carries the build's version, so a new build's activate step deletes the previous cache;
 * - a caotang-pwa-kill message waits for an install already in flight, then unregisters the worker and deletes its caches
 *   (the page's unregister path).
 */
const PWA_PRECACHE_URLS = PWA_PRECACHE.map((path) => new URL(path, self.location.origin).href);
const PWA_PRECACHE_SET = new Set(PWA_PRECACHE_URLS);
const PWA_SHELL_URL = new URL(PWA_SHELL_HTML, self.location.origin).href;
const PWA_SHELL_PATH = new URL(PWA_SHELL_HTML, self.location.origin).pathname;
const PWA_START_PATH = new URL(PWA_START_URL, self.location.origin).pathname;

/** True only for a URL the build listed: the shell the cache may hold. */
function isPrecached(url) {
  return PWA_PRECACHE_SET.has(url);
}

/** Deletes every entry that is not part of the shell this build listed. Never adds an entry. */
async function prune(cache) {
  const keys = await cache.keys();
  await Promise.all(keys.filter((request) => !isPrecached(request.url)).map((request) => cache.delete(request)));
}

/** Settles when the install step now running (or the last one) has finished, so a kill sweep cannot overtake it. */
let installSettled = Promise.resolve();

self.addEventListener('install', (event) => {
  installSettled = (async () => {
    const cache = await caches.open(PWA_CACHE_NAME);
    await cache.addAll(PWA_PRECACHE_URLS.map((url) => new Request(url, { cache: 'reload' })));
    await prune(cache);
  })();
  event.waitUntil(installSettled);
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name !== PWA_CACHE_NAME && name.startsWith(PWA_CACHE_PREFIX)) await caches.delete(name);
    }
    const cache = await caches.open(PWA_CACHE_NAME);
    await prune(cache);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data === null || typeof data !== 'object') return;
  if (data.type === 'caotang-pwa-skip-waiting') {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (data.type !== 'caotang-pwa-kill') return;
  event.waitUntil((async () => {
    // A kill can arrive while this worker's own install is still running; let it settle first, or its cache.addAll
    // could put the cache back after this sweep. A failed install must not stop the kill. Then unregister and delete
    // every cache this build owns.
    await installSettled.catch(() => undefined);
    await self.registration.unregister();
    for (const name of await caches.keys()) {
      if (name.startsWith(PWA_CACHE_PREFIX)) await caches.delete(name);
    }
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    if (url.pathname === PWA_SHELL_PATH || url.pathname === PWA_START_PATH) {
      event.respondWith(caches.match(PWA_SHELL_URL, { cacheName: PWA_CACHE_NAME }).then((cached) => cached ?? fetch(request)));
    }
    return;
  }
  if (!isPrecached(url.href)) return;
  event.respondWith(caches.match(request, { cacheName: PWA_CACHE_NAME }).then((cached) => cached ?? fetch(request)));
});
