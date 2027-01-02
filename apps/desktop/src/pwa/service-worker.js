/* global self, caches, fetch, Request, URL, URLSearchParams, crypto, btoa, console, PWA_CACHE_PREFIX, PWA_VERSION, PWA_PRECACHE, PWA_INTEGRITY, PWA_SHELL_HTML, PWA_START_URL, PWA_KILL_PARAM, PWA_KILL_VALUE */
/**
 * The service worker of the installable web app (docs/architecture/mobile.md §7; decisions.md, 2026-10-22).
 *
 * tools/vite-plugin-pwa.mjs prepends the build's constants (PWA_CACHE_PREFIX, PWA_VERSION, PWA_PRECACHE, PWA_INTEGRITY,
 * PWA_SHELL_HTML, PWA_START_URL, PWA_KILL_PARAM, PWA_KILL_VALUE) and emits this file as sw.js in the web build only. The
 * standing rules it keeps:
 *
 * - same-origin only;
 * - the cache holds the hashed app shell and nothing else: install writes exactly PWA_PRECACHE, activate deletes every entry
 *   that is not in it, and no handler ever adds an entry. A project file, a provider or MCP response, key material, a CJK
 *   or emoji font file that some other code put in the cache is removed and never served;
 * - only the precached shell is answered from the cache; every other request, and every cross-origin request, goes to the
 *   network untouched;
 * - install requests each shell file with cache: 'reload', mode: 'same-origin' and redirect: 'error', and carries this
 *   build's digest of that file, so a host's HTTP cache (GitHub Pages caches index.html for ten minutes) cannot hand the
 *   new worker an old page beside the new hashed assets, a redirect to a login page cannot be stored under a shell key,
 *   and a file that is not the one this build made — a rollout that serves a newer index.html than the assets this worker
 *   expects — fails the install instead of replacing a working shell with a broken one;
 * - a cache this install created is removed again when a write fails, so a partly written shell takes none of the quota
 *   the next update needs; a cache the active worker is already using is not deleted;
 * - install never skips waiting: a newer worker waits while an older one still controls open pages, and the page's
 *   Reload asks it to take over with a caotang-pwa-skip-waiting message;
 * - every cache this worker owns is named with its own scope, so two deployments on one origin (…/app/ and …/preview/)
 *   never delete each other's shell: activate, the kill message and the page's sweep only touch names under that prefix,
 *   plus a cache named the way builds before this one named them when everything in it is under this scope and, unless it
 *   holds nothing, it holds this scope's own index.html — a parent's sweep never takes a nested deployment's shell;
 * - a caotang-pwa-kill message waits for an install already in flight, then unregisters the worker and deletes the caches
 *   of its own scope (the page's unregister path). A navigation that carries the kill query is answered from the network
 *   with the HTTP cache bypassed, beside the same sweep — which waits for an install already in flight — so a writer can recover from a shell that no longer boots;
 * - once it has begun removing itself this worker answers nothing from the shell cache: the recovery page's own scripts
 *   are fetched from the network with the HTTP cache bypassed, because waiting on the sweep neither delays the page nor
 *   detaches this worker from a document it already controls. The client's own URL is what a worker with nothing left in
 *   memory can still go by;
 * - a cache read that fails is treated as a miss, so a CacheStorage error sends the request to the network instead of
 *   failing the page.
 */
const PWA_PRECACHE_URLS = PWA_PRECACHE.map((path) => new URL(path, self.location.origin).href);
const PWA_PRECACHE_SET = new Set(PWA_PRECACHE_URLS);
const PWA_SHELL_URL = new URL(PWA_SHELL_HTML, self.location.origin).href;
const PWA_SHELL_PATH = new URL(PWA_SHELL_HTML, self.location.origin).pathname;
const PWA_START_PATH = new URL(PWA_START_URL, self.location.origin).pathname;
/** The key a legacy cache has to hold to be this deployment's own shell: this scope's index.html. */
const PWA_SHELL_KEY = new URL('index.html', self.registration.scope).href;

/**
 * The prefix of every cache one deployment owns: the build's prefix, the worker's own scope, and a slash the encoded scope
 * can never contain — encodeURIComponent escapes every slash — so no other scope's name can start with it.
 * apps/desktop/src/pwa/rules.ts keeps the same function for the page's kill path.
 */
function scopedPrefix(scope) {
  return `${PWA_CACHE_PREFIX}${encodeURIComponent(scope)}/`;
}

const PWA_SCOPE_PREFIX = scopedPrefix(self.registration.scope);
const PWA_CACHE_NAME = `${PWA_SCOPE_PREFIX}${PWA_VERSION}`;

/** True only for a URL the build listed: the shell the cache may hold. */
function isPrecached(url) {
  return PWA_PRECACHE_SET.has(url);
}

/** The digest of a response's bytes in the form a Request's integrity attribute takes. */
async function digestOf(response) {
  const bytes = await response.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
}

/** Deletes every entry that is not part of the shell this build listed. Never adds an entry. */
async function prune(cache) {
  const keys = await cache.keys();
  await Promise.all(keys.filter((request) => !isPrecached(request.url)).map((request) => cache.delete(request)));
}

/** Runs one cleanup step, collecting its failure instead of stopping the sweep. */
async function attempt(step, failures) {
  try {
    await step();
  } catch (error) {
    failures.push(error);
  }
}

/** True for a cache name from a build before cache names carried their scope: the prefix and twelve hex digits. */
function isLegacyName(name) {
  return new RegExp(`^${PWA_CACHE_PREFIX}[0-9a-f]{12}$`).test(name);
}

/**
 * True when a cache holds nothing but this worker's own scope and, unless it holds nothing, holds this scope's own
 * index.html, so it is this deployment's own. A legacy name says nothing about its scope, and a build already in the wild
 * left one behind; its contents say whose it is. The shell page's key is what keeps a parent's sweep off a nested
 * deployment's shell: everything under /app/ is under / as well, but only /app/'s own cache holds /app/index.html. A
 * cache that holds nothing counts as well: opening one creates it, so a sweep that races another one can leave an empty
 * cache behind, and removing it loses nothing.
 */
async function ownsLegacyCache(name) {
  try {
    const keys = await (await caches.open(name)).keys();
    const urls = keys.map((request) => request.url);
    return urls.every((url) => url.startsWith(self.registration.scope)) && (urls.length === 0 || urls.includes(PWA_SHELL_KEY));
  } catch {
    return false;
  }
}

/**
 * Deletes the caches of this worker's own scope, except one to keep: the scoped names, and a legacy name that holds
 * nothing but this scope. Every deletion is attempted, whatever the others do.
 */
async function sweepOwnCaches(failures, keep) {
  let names = [];
  await attempt(async () => {
    names = await caches.keys();
  }, failures);
  for (const name of names) {
    if (name === keep) continue;
    const own = name.startsWith(PWA_SCOPE_PREFIX) || (isLegacyName(name) && (await ownsLegacyCache(name)));
    if (!own) continue;
    await attempt(() => caches.delete(name), failures);
  }
}

/** The answer from the cache, or nothing when the entry is missing or the cache itself cannot be read. */
async function fromCache(request) {
  try {
    return await caches.match(request, { cacheName: PWA_CACHE_NAME });
  } catch {
    return undefined;
  }
}

/** Unregisters this worker and deletes the caches of its own scope. Used by the kill message and the recovery URL. */
async function killSelf() {
  const failures = [];
  await attempt(() => self.registration.unregister(), failures);
  await sweepOwnCaches(failures);
  if (failures.length > 0) console.warn('Caotang could not fully remove this site\'s offline worker.', failures);
}

/** True when a query asks this browser to remove the worker and its caches: the page's pwa=off. */
function isKillQuery(search) {
  return new URLSearchParams(search).get(PWA_KILL_PARAM) === PWA_KILL_VALUE;
}

/** Settles when the install step now running (or the last one) has finished, so a kill sweep cannot overtake it. */
let installSettled = Promise.resolve();

/** Set when this worker has been asked to remove itself: from then on it answers nothing from the shell cache. */
let removalBegun = false;

/**
 * True when a request must not be answered from the shell cache: this worker has begun removing itself, or the request
 * comes from a document that asked for its removal. Waiting on the sweep neither delays the recovery page nor detaches
 * this worker from a document it already controls, so that document's own scripts would otherwise still be handed the
 * very cache that no longer boots. The client's URL says so after a restart, when the flag above is gone.
 */
async function mustBypassShell(event) {
  if (removalBegun) return true;
  const id = event.clientId;
  if (typeof id !== 'string' || id === '') return false;
  try {
    const client = await self.clients.get(id);
    return client !== undefined && isKillQuery(new URL(client.url).search);
  } catch {
    return false;
  }
}

self.addEventListener('install', (event) => {
  installSettled = (async () => {
    // Every shell file is fetched and checked before anything is written, so an install that is refused leaves the cache
    // exactly as it was: a partly written shell is a cache nothing serves.
    const verified = [];
    for (const path of PWA_PRECACHE) {
      const expected = PWA_INTEGRITY[path];
      if (typeof expected !== 'string') throw new Error(`This build carries no digest for the shell file ${path}.`);
      const url = new URL(path, self.location.origin).href;
      const response = await fetch(new Request(url, { cache: 'reload', mode: 'same-origin', redirect: 'error', integrity: expected }));
      if (!response.ok) throw new Error(`The shell file ${path} came back as ${response.status}.`);
      // The request's own integrity check already rejects a file that is not this build's; this repeats it on the bytes
      // about to be stored, so nothing but this build's shell can enter the cache.
      if ((await digestOf(response.clone())) !== expected) throw new Error(`The shell file ${path} is not the one this build made.`);
      verified.push([url, response]);
    }
    const existed = await caches.has(PWA_CACHE_NAME);
    const cache = await caches.open(PWA_CACHE_NAME);
    try {
      for (const [url, response] of verified) await cache.put(url, response);
      await prune(cache);
    } catch (error) {
      // A partly written shell is a cache nothing serves, and it would hold the quota the next update needs. Only a cache
      // this install created is removed; a cache the active worker is already using is not deleted, though the writes that
      // went before the failure stay in it. A removal that fails is reported rather than swallowed: nothing else cleans it up.
      if (!existed) {
        try {
          await caches.delete(PWA_CACHE_NAME);
        } catch (cleanupError) {
          console.warn('Caotang could not remove the shell cache its failed install created.', cleanupError);
        }
      }
      throw error;
    }
  })();
  event.waitUntil(installSettled);
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const failures = [];
    await sweepOwnCaches(failures, PWA_CACHE_NAME);
    if (failures.length > 0) console.warn('Caotang could not delete every older shell cache of this site.', failures);
    const cache = await caches.open(PWA_CACHE_NAME);
    await prune(cache);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.origin !== self.location.origin) return;
  const data = event.data;
  if (data === null || typeof data !== 'object') return;
  if (data.type === 'caotang-pwa-skip-waiting') {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (data.type !== 'caotang-pwa-kill') return;
  removalBegun = true;
  event.waitUntil((async () => {
    // A kill can arrive while this worker's own install is still running; let it settle first, or its cache writes
    // could put the cache back after this sweep. A failed install must not stop the kill.
    await installSettled.catch(() => undefined);
    await killSelf();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    if (url.pathname !== PWA_SHELL_PATH && url.pathname !== PWA_START_PATH) return;
    if (isKillQuery(url.search)) {
      // The recovery path: the cached page may be the very thing that no longer boots, so it is never consulted. The
      // sweep runs beside the answer, and the page comes from the network with the HTTP cache bypassed. Like the kill
      // message, it waits for an install already in flight, whose writes would otherwise put a cache back after it.
      removalBegun = true;
      event.waitUntil(installSettled.catch(() => undefined).then(killSelf));
      event.respondWith(fetch(new Request(url.href, { cache: 'reload', mode: 'same-origin' })));
      return;
    }
    event.respondWith(mustBypassShell(event).then((bypass) => (bypass ? fetch(request) : fromCache(PWA_SHELL_URL).then((cached) => cached ?? fetch(request)))));
    return;
  }
  if (!isPrecached(url.href)) return;
  // A precached file the recovery document asks for is fetched from the network with the HTTP cache bypassed, so a writer
  // recovers even while the sweep is still running or has failed; every other client keeps the cached shell.
  event.respondWith(
    mustBypassShell(event).then((bypass) =>
      bypass ? fetch(new Request(request, { cache: 'reload' })) : fromCache(request).then((cached) => cached ?? fetch(request)),
    ),
  );
});
