/**
 * The installable web app (docs/architecture/mobile.md §7): its manifest, its service worker and the rules the worker keeps.
 *
 * The worker is run as shipped: the same source the build emits, in a node:vm context with a stand-in ServiceWorkerGlobalScope
 * and a Map-backed CacheStorage. The stand-in is not a browser: it says what the worker's own handlers do with the cache and
 * with the network, not what Chromium's CacheStorage does with headers, ranges or quota. It covers the planted-cache rule: a
 * project file, a provider response and a font URL are put in the cache beside the shell, and the test fails if the worker
 * keeps or serves any of them.
 */
import { webcrypto } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { i18n } from '@lingui/core';
import { build, resolveConfig, type Plugin } from 'vite';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  injectManifestLink,
  integrityOf,
  isWebAppMode,
  normaliseBase,
  PWA_CACHE_PREFIX as PLUGIN_CACHE_PREFIX,
  PWA_ICON_FILES,
  PWA_KILL_PARAM as PLUGIN_KILL_PARAM,
  PWA_KILL_VALUE as PLUGIN_KILL_VALUE,
  pwaEnabled,
  pwaPlugin,
  precacheVersion,
  renderServiceWorker,
  SERVICE_WORKER_FILE,
  shellIntegrity,
  shellPrecache,
  WEB_MANIFEST_FILE,
  webManifest,
} from '../tools/vite-plugin-pwa.mjs';
import {
  controllerChangeShowsNotice,
  installedShowsNotice,
  legacyCacheIsOwn,
  PWA_CACHE_PREFIX,
  PWA_KILL_MESSAGE,
  PWA_KILL_PARAM,
  PWA_KILL_VALUE,
  PWA_SHELL_FILE,
  PWA_SKIP_WAITING_MESSAGE,
  PWA_WORKER_FILE,
  pwaCachePrefix,
  pwaIsKilledByUrl,
} from '../apps/desktop/src/pwa/rules.js';
import { killServiceWorker, registerServiceWorker } from '../apps/desktop/src/pwa/register.js';
import { showUpdateNotice } from '../apps/desktop/src/pwa/notice.js';

/**
 * The interface-language subscription the notice follows, replaced so a test can publish a catalogue change without the
 * app's own switcher. Nothing else in this file imports the language module.
 */
const languageMock = vi.hoisted(() => ({ listeners: [] as Array<() => void>, unsubscribed: 0 }));
vi.mock('../apps/desktop/src/i18n/language.js', () => ({
  subscribeLanguage: (listener: () => void) => {
    languageMock.listeners.push(listener);
    return () => {
      languageMock.unsubscribed += 1;
      languageMock.listeners = languageMock.listeners.filter((entry) => entry !== listener);
    };
  },
}));

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const ORIGIN = 'https://caotang.app';
/** The scope a worker built for the origin's root is registered under, and the prefix the page computes for that scope. */
const ROOT_SCOPE = `${ORIGIN}/`;

/* ---------------------------------------------------------------------------------------------------------------- manifest */

describe('the web app manifest', () => {
  it('is standalone, with the existing icon set and a start URL under the base', () => {
    const manifest = webManifest({ base: '/' });
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.icons).toEqual([
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ]);
  });

  it('respects CAOTANG_BASE in the start URL and every icon URL, with or without its trailing slash', () => {
    for (const base of ['/app/', '/app', 'app']) {
      expect(normaliseBase(base)).toBe('/app/');
      const manifest = webManifest({ base });
      expect(manifest.start_url).toBe('/app/');
      expect(manifest.scope).toBe('/app/');
      expect(manifest.id).toBe('/app/');
      expect(manifest.icons.map((icon: { src: string }) => icon.src)).toEqual(PWA_ICON_FILES.map((file: string) => `/app/${file}`));
    }
  });

  it('links the manifest before </head> and changes nothing else in the page', () => {
    const html = '<!doctype html>\n<html>\n  <head>\n    <title>Caotang</title>\n  </head>\n  <body></body>\n</html>\n';
    const linked = injectManifestLink(html, '/app/');
    expect(linked).toContain('    <link rel="manifest" href="/app/manifest.webmanifest" />\n');
    expect(linked).toContain('    <meta name="theme-color" content="#2c5d8f" />\n');
    // The policy is not widened, and the page before and after the inserted tags is byte-for-byte the original.
    expect(linked.replace('    <link rel="manifest" href="/app/manifest.webmanifest" />\n    <meta name="theme-color" content="#2c5d8f" />\n', '')).toBe(html);
    expect(() => injectManifestLink('<html><body></body></html>', '/')).toThrow(/no <\/head>/);
  });
});

/* ---------------------------------------------------------------------------------------------------------- mode checks */

describe('the mode check', () => {
  it('is on for the web build and off for the Capacitor and native-account builds', () => {
    expect(isWebAppMode('production')).toBe(true);
    expect(isWebAppMode('development')).toBe(true);
    expect(pwaEnabled({ command: 'build', mode: 'production' })).toBe(true);
    expect(pwaEnabled({ command: 'serve', mode: 'production' })).toBe(false);
    expect(pwaEnabled({ command: 'build', mode: 'mobile' })).toBe(false);
    expect(pwaEnabled({ command: 'build', mode: 'native-account' })).toBe(false);
  });

  it('defines __CAOTANG_PWA__ from the same check, so the page registers a worker only where one was emitted', () => {
    const config = pwaPlugin().config as (config: object, env: { command: string; mode: string }) => { define: Record<string, string> };
    expect(config({}, { command: 'build', mode: 'production' }).define).toEqual({ __CAOTANG_PWA__: 'true' });
    expect(config({}, { command: 'build', mode: 'mobile' }).define).toEqual({ __CAOTANG_PWA__: 'false' });
    expect(config({}, { command: 'build', mode: 'native-account' }).define).toEqual({ __CAOTANG_PWA__: 'false' });
    expect(config({}, { command: 'serve', mode: 'production' }).define).toEqual({ __CAOTANG_PWA__: 'false' });
  });

  it('agrees with the page on the cache prefix, the worker file, the kill query and the two messages', () => {
    expect(PWA_CACHE_PREFIX).toBe(PLUGIN_CACHE_PREFIX);
    expect(PWA_WORKER_FILE).toBe(SERVICE_WORKER_FILE);
    expect(PWA_KILL_PARAM).toBe(PLUGIN_KILL_PARAM);
    expect(PWA_KILL_VALUE).toBe(PLUGIN_KILL_VALUE);
    // The worker keeps the message names as literals in the file the build emits; the page reads them from rules.ts.
    const worker = readFileSync(join(repoRoot, 'apps/desktop/src/pwa/service-worker.js'), 'utf8');
    expect(worker).toContain(`'${PWA_KILL_MESSAGE}'`);
    expect(worker).toContain(`'${PWA_SKIP_WAITING_MESSAGE}'`);
  });
});

/* ---------------------------------------------------------------------------------------------------------- precache set */

describe('the precache list', () => {
  const html = [
    '<!doctype html><html><head>',
    '<link rel="icon" href="/assets/favicon-BTn86hMI.svg" type="image/svg+xml" />',
    '<script type="module" crossorigin src="/assets/index-D16l3i8e.js"></script>',
    '<link rel="modulepreload" crossorigin href="/assets/vendor-react-ByZAmVVD.js">',
    '<link rel="stylesheet" crossorigin href="/assets/app-shared-Bqeoa12X.css">',
    '</head><body><div id="root"></div></body></html>',
  ].join('\n');
  const files = [
    'index.html',
    'assets/favicon-BTn86hMI.svg',
    'assets/index-D16l3i8e.js',
    'assets/vendor-react-ByZAmVVD.js',
    'assets/app-shared-Bqeoa12X.css',
    // Emitted, and never part of the shell: CJK and emoji fonts, source maps, lazy chunks.
    'assets/NotoSansMonoCJKsc-Regular-CgdS9O8d.woff',
    'assets/NotoSansMonoCJKsc-Bold-common-CLy6X7wn.woff',
    'assets/NotoColorEmoji-DP-t5oKH.bin',
    'assets/index-D16l3i8e.js.map',
    'assets/agent-ABCDEFGH.js',
    'assets/pdf.worker.min-CjEcRF4W.mjs',
  ];

  it('is the built page, the manifest, the icons and the hashed shell assets index.html names, and nothing else', () => {
    const precache = shellPrecache({ html, files, base: '/' });
    // The page first, then the manifest, then every other shell entry sorted: assets, then icons.
    expect(precache).toEqual([
      '/index.html',
      '/manifest.webmanifest',
      '/assets/app-shared-Bqeoa12X.css',
      '/assets/favicon-BTn86hMI.svg',
      '/assets/index-D16l3i8e.js',
      '/assets/vendor-react-ByZAmVVD.js',
      '/icons/icon-192.png',
      '/icons/icon-512.png',
      '/icons/icon-maskable-512.png',
    ]);
    for (const entry of precache) expect(entry).not.toMatch(/Noto|\.woff|\.bin|\.map|agent-|pdf\.worker/u);
  });

  it('prefixes every entry with CAOTANG_BASE when the app is built under /app/', () => {
    const under = shellPrecache({ html: html.replaceAll('"/assets/', '"/app/assets/'), files, base: '/app/' });
    expect(under.every((entry: string) => entry.startsWith('/app/'))).toBe(true);
    expect(under).toContain('/app/index.html');
    expect(under).toContain('/app/assets/index-D16l3i8e.js');
  });

  it('refuses a page that names a font file, an unhashed asset or a file the build did not emit', () => {
    const font = html.replace('assets/index-D16l3i8e.js', 'assets/NotoSansMonoCJKsc-Regular-CgdS9O8d.woff');
    expect(() => shellPrecache({ html: font, files, base: '/' })).toThrow(/never cached/u);
    const unhashed = html.replace('assets/index-D16l3i8e.js', 'assets/index.js');
    expect(() => shellPrecache({ html: unhashed, files: [...files, 'assets/index.js'], base: '/' })).toThrow(/not a hashed build asset/u);
    expect(() => shellPrecache({ html, files: files.filter((file) => file !== 'assets/index-D16l3i8e.js'), base: '/' })).toThrow(/did not emit/u);
  });

  it('gives a new version when the shell, the manifest, the built page or an icon changes', () => {
    const a = {
      precache: ['/index.html', '/assets/index-AAAAAAAA.js'],
      manifest: '{"name":"Caotang"}',
      html: '<!doctype html><title>Caotang</title>',
      icons: { 'icons/icon-192.png': 'sha256-AAAA' },
    };
    expect(precacheVersion(a)).toMatch(/^[0-9a-f]{12}$/u);
    expect(precacheVersion(a)).toBe(precacheVersion({ ...a }));
    expect(precacheVersion({ ...a, precache: ['/index.html', '/assets/index-BBBBBBBB.js'] })).not.toBe(precacheVersion(a));
    expect(precacheVersion({ ...a, manifest: '{"name":"Caotang","display":"standalone"}' })).not.toBe(precacheVersion(a));
    // A page edit that leaves every href and the manifest alone, such as a CSP tightening, still gives a new cache name.
    const tightened = '<!doctype html><title>Caotang</title><meta http-equiv="Content-Security-Policy" content="default-src \'self\'">';
    expect(precacheVersion({ ...a, html: tightened })).not.toBe(precacheVersion(a));
    // Replacing only an icon leaves sw.js otherwise identical, so the icon's bytes are part of the version.
    expect(precacheVersion({ ...a, icons: { 'icons/icon-192.png': 'sha256-BBBB' } })).not.toBe(precacheVersion(a));
  });
});

/* ------------------------------------------------------------------------------------------------- service worker harness */

interface FakeResponse {
  readonly url: string;
  readonly from: 'cache' | 'network';
  readonly ok: boolean;
  readonly status: number;
  readonly body: Uint8Array;
  clone(): FakeResponse;
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface FetchOutcome {
  readonly response: FakeResponse;
  /** What the handlers passed to waitUntil, so a test can hold a sweep open and release it later. */
  readonly pending: Promise<unknown>[];
}

/** What the worker asked the network for, so a test can read the cache mode, the mode, the redirect rule and the digest. */
class FakeRequest {
  readonly url: string;
  readonly method: string;
  readonly mode: string;
  readonly cache?: string;
  readonly redirect?: string;
  readonly integrity?: string;

  constructor(input: string | { url: string; method?: string; mode?: string }, init: Record<string, unknown> = {}) {
    const base = typeof input === 'string' ? { url: input } : input;
    this.url = base.url;
    this.method = (init['method'] as string | undefined) ?? base.method ?? 'GET';
    this.mode = (init['mode'] as string | undefined) ?? base.mode ?? 'cors';
    this.cache = init['cache'] as string | undefined;
    this.redirect = init['redirect'] as string | undefined;
    this.integrity = init['integrity'] as string | undefined;
  }
}

function fakeResponse(url: string, body: Uint8Array, from: 'cache' | 'network', status = 200): FakeResponse {
  return {
    url,
    from,
    ok: status >= 200 && status < 300,
    status,
    body,
    clone: () => fakeResponse(url, body, from, status),
    arrayBuffer: async () => {
      const copy = new Uint8Array(body.byteLength);
      copy.set(body);
      return copy.buffer;
    },
  };
}

/** The bytes a shell path has: what the harness's network answers with, and what the build's digest is taken from. */
const bodyOf = (path: string): string => `body of ${path}`;

const cached = (url: string): FakeResponse => fakeResponse(url, new TextEncoder().encode(bodyOf(new URL(url).pathname)), 'cache');

interface HarnessOptions {
  readonly existing?: Record<string, string[]>;
  readonly installGate?: Promise<void>;
  readonly failInstall?: boolean;
  /** The scope the worker is registered under; the origin's root unless a test says otherwise. */
  readonly scope?: string;
  /** CacheStorage shared with another harness, so two deployments on one origin can be run side by side. */
  readonly stores?: Map<string, Map<string, FakeResponse>>;
  /** Bodies the network answers with instead of the default; keyed by absolute URL. */
  readonly bodies?: ReadonlyMap<string, string>;
  /** URLs the network answers with a redirect, which a request with redirect: 'error' refuses. */
  readonly redirected?: readonly string[];
  readonly statuses?: ReadonlyMap<string, number>;
  /** False leaves a request's own integrity check to the worker, so its check on the bytes can be told apart. */
  readonly enforceIntegrity?: boolean;
  readonly failMatch?: boolean;
  readonly failDelete?: readonly string[];
  /** Holds every cache deletion until the test releases it, so a sweep can be caught in flight. */
  readonly deleteGate?: Promise<void>;
  /** URLs whose cache write fails, as a full disk or a revoked quota can. */
  readonly failPut?: readonly string[];
}

/** Runs the emitted worker source in a node:vm context against a Map-backed CacheStorage and a recording fetch. */
function workerHarness(source: string, options: HarnessOptions = {}) {
  const listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  const stores = options.stores ?? new Map<string, Map<string, FakeResponse>>();
  for (const [name, urls] of Object.entries(options.existing ?? {})) {
    stores.set(name, new Map(urls.map((url) => [url, cached(url)])));
  }
  const scope = options.scope ?? ROOT_SCOPE;
  const networkRequests: FakeRequest[] = [];
  const networkFetches: string[] = [];
  const warnings: unknown[][] = [];
  const counters = { skipWaiting: 0, claimed: 0, unregistered: false };
  const urlOf = (request: string | { url: string }): string => (typeof request === 'string' ? request : request.url);
  const storeOf = (name: string): Map<string, FakeResponse> => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name) as Map<string, FakeResponse>;
  };
  const caches = {
    async open(name: string) {
      const store = storeOf(name);
      return {
        async put(request: string | { url: string }, response: FakeResponse) {
          if ((options.failPut ?? []).includes(urlOf(request))) throw new Error(`The shell file ${urlOf(request)} could not be written.`);
          // What a cache holds is a copy of the answer, so a later read says it came from the cache.
          store.set(urlOf(request), fakeResponse(response.url, response.body, 'cache', response.status));
        },
        async keys() {
          return [...store.keys()].map((url) => ({ url }));
        },
        async delete(request: string | { url: string }) {
          return store.delete(urlOf(request));
        },
        async match(request: string | { url: string }) {
          return store.get(urlOf(request));
        },
      };
    },
    async keys() {
      return [...stores.keys()];
    },
    async has(name: string) {
      return stores.has(name);
    },
    async delete(name: string) {
      if ((options.failDelete ?? []).includes(name)) throw new Error(`The cache ${name} could not be deleted.`);
      await options.deleteGate;
      return stores.delete(name);
    },
    async match(request: string | { url: string }, matchOptions?: { cacheName?: string }) {
      if (options.failMatch === true) throw new Error('The cache could not be read.');
      const url = urlOf(request);
      if (matchOptions?.cacheName !== undefined) return stores.get(matchOptions.cacheName)?.get(url);
      for (const store of stores.values()) {
        const hit = store.get(url);
        if (hit !== undefined) return hit;
      }
      return undefined;
    },
  };
  /** The documents the browser holds, which a worker can ask for by id; a restarted worker sees the same ones. */
  const clientUrls = new Map<string, string>();
  const self = {
    location: { origin: ORIGIN, href: `${ORIGIN}${scope}sw.js` },
    registration: { scope, unregister: async () => ((counters.unregistered = true), true) },
    clients: {
      claim: async () => (counters.claimed += 1),
      get: async (id: string) => {
        const url = clientUrls.get(id);
        return url === undefined ? undefined : { id, url };
      },
    },
    skipWaiting: async () => (counters.skipWaiting += 1),
    addEventListener(type: string, listener: (event: Record<string, unknown>) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
  };
  const fetch = async (input: string | FakeRequest | { url: string }): Promise<FakeResponse> => {
    const request = input instanceof FakeRequest ? input : new FakeRequest(input);
    networkRequests.push(request);
    networkFetches.push(request.url);
    if (options.failInstall === true) throw new Error('The install could not fetch the shell.');
    // With redirect: 'error' a browser refuses the response; a shell file that came back redirected is not this build's.
    if ((options.redirected ?? []).includes(request.url)) throw new TypeError(`The shell file ${request.url} was redirected.`);
    // With an installGate the install is held in flight across the kill sweep; when it completes it writes the cache
    // back, as an install that was still running can recreate a cache the sweep just deleted.
    await options.installGate;
    const status = options.statuses?.get(request.url) ?? 200;
    const body = new TextEncoder().encode(options.bodies?.get(request.url) ?? bodyOf(new URL(request.url).pathname));
    // A browser's fetch applies the request's own integrity check. The stand-in does the same unless a test turns it off,
    // so the worker's own check on the bytes it is about to store can be told apart from the request's.
    if (options.enforceIntegrity !== false && request.integrity !== undefined && integrityOf(body) !== request.integrity) {
      throw new TypeError(`The response for ${request.url} did not match the request's integrity.`);
    }
    return fakeResponse(request.url, body, 'network', status);
  };
  runInNewContext(source, {
    self,
    caches,
    fetch,
    Request: FakeRequest,
    URL,
    URLSearchParams,
    crypto: webcrypto,
    btoa: (text: string) => Buffer.from(text, 'binary').toString('base64'),
    console: { warn: (...args: unknown[]) => void warnings.push(args), log: () => undefined, error: () => undefined },
  });

  async function dispatch(type: string, fields: Record<string, unknown> = {}, hold = false): Promise<FetchOutcome | undefined> {
    const pending: Promise<unknown>[] = [];
    let responded: Promise<unknown> | undefined;
    const event = {
      ...fields,
      waitUntil: (promise: Promise<unknown>) => void pending.push(promise),
      respondWith: (promise: Promise<unknown>) => void (responded = promise),
    };
    for (const listener of listeners.get(type) ?? []) listener(event);
    if (!hold) await Promise.all(pending);
    return responded === undefined ? undefined : { response: (await responded) as FakeResponse, pending };
  }

  return {
    stores,
    networkRequests,
    networkFetches,
    warnings,
    counters,
    cacheNames: () => [...stores.keys()].sort(),
    entries: (name: string) => [...(stores.get(name)?.keys() ?? [])].sort(),
    plant: (name: string, url: string, body?: string) =>
      void storeOf(name).set(url, fakeResponse(url, new TextEncoder().encode(body ?? bodyOf(new URL(url).pathname)), 'cache')),
    client: (id: string, url: string) => void clientUrls.set(id, url),
    resetNetwork: () => {
      networkRequests.length = 0;
      networkFetches.length = 0;
    },
    install: () => dispatch('install'),
    activate: () => dispatch('activate'),
    message: (data: unknown, origin = ORIGIN) => dispatch('message', { data, origin }),
    request: (url: string, mode = 'cors', method = 'GET', clientId?: string, hold = false) =>
      dispatch('fetch', { request: new FakeRequest(url, { mode, method }), clientId }, hold),
  };
}

/* --------------------------------------------------------------------------------------------------- the worker's rules */

const BASE_PRECACHE = ['/index.html', '/manifest.webmanifest', '/icons/icon-192.png', '/assets/index-D16l3i8e.js'];
const absolute = (path: string): string => `${ORIGIN}${path}`;
const SHELL_CACHE_V1 = `${pwaCachePrefix(ROOT_SCOPE)}v1`;
/** The emitted worker for a shell, carrying the digests of the bytes the harness's network answers with. */
function workerFor(precache: readonly string[], base: string, version: string): string {
  const sources = new Map(precache.map((path) => [path, Buffer.from(bodyOf(path), 'utf8')]));
  return renderServiceWorker({ precache, base, version, integrity: shellIntegrity({ precache, sources }), root: repoRoot });
}
const WORKER_V1 = workerFor(BASE_PRECACHE, '/', 'v1');
/** The shell entries the harness's Map-backed cache holds, in its own sorted order. */
const shellEntries = (precache: readonly string[] = BASE_PRECACHE): string[] => precache.map(absolute).sort();

describe('the service worker cache', () => {
  it('installs exactly the shell the build listed and nothing else', async () => {
    const harness = workerHarness(WORKER_V1);
    await harness.install();
    expect(harness.cacheNames()).toEqual([SHELL_CACHE_V1]);
    expect(harness.entries(SHELL_CACHE_V1)).toEqual(shellEntries());
    expect(harness.counters.skipWaiting).toBe(0);
  });

  it('asks for every shell file with cache reload, same-origin, no redirect and this build\'s digest', async () => {
    const harness = workerHarness(WORKER_V1);
    await harness.install();
    expect(harness.networkRequests.map((request) => request.url)).toEqual(BASE_PRECACHE.map(absolute));
    for (const request of harness.networkRequests) {
      expect(request.cache, 'a host HTTP cache must not answer an install').toBe('reload');
      expect(request.mode, 'nothing but a same-origin answer may be stored under a shell key').toBe('same-origin');
      expect(request.redirect, 'a redirect to a login page must not be stored under a shell key').toBe('error');
      expect(request.integrity).toBe(integrityOf(Buffer.from(bodyOf(new URL(request.url).pathname), 'utf8')));
    }
    // The cache still holds exactly the shell, by URL, as the requests asked.
    expect(harness.entries(SHELL_CACHE_V1)).toEqual(shellEntries());
  });

  it('refuses to install a shell file that is not the one this build made, and writes nothing', async () => {
    const harness = workerHarness(WORKER_V1, { bodies: new Map([[absolute('/index.html'), 'a page from a newer rollout']]) });
    await expect(harness.install()).rejects.toThrow(/integrity/u);
    expect(harness.cacheNames(), 'a refused install must leave no cache behind').toEqual([]);
  });

  it('writes nothing when the last shell file is the one that is refused', async () => {
    const last = absolute(BASE_PRECACHE[BASE_PRECACHE.length - 1]);
    const harness = workerHarness(WORKER_V1, { bodies: new Map([[last, 'an asset from a newer rollout']]) });
    await expect(harness.install()).rejects.toThrow(/integrity/u);
    expect(harness.cacheNames(), 'the files checked before it must not be left in a cache nothing serves').toEqual([]);
  });

  it('checks the bytes it is about to store itself, not only through the request', async () => {
    const harness = workerHarness(WORKER_V1, {
      enforceIntegrity: false,
      bodies: new Map([[absolute('/index.html'), 'a page from a newer rollout']]),
    });
    await expect(harness.install()).rejects.toThrow(/not the one this build made/u);
    expect(harness.cacheNames()).toEqual([]);
  });

  it('refuses a shell file that came back redirected or missing', async () => {
    const redirected = workerHarness(WORKER_V1, { redirected: [absolute('/index.html')] });
    await expect(redirected.install()).rejects.toThrow(/redirected/u);
    expect(redirected.cacheNames()).toEqual([]);

    const missing = workerHarness(WORKER_V1, { statuses: new Map([[absolute('/index.html'), 404]]) });
    await expect(missing.install()).rejects.toThrow(/came back as 404/u);
    expect(missing.cacheNames()).toEqual([]);
  });

  it('removes a cache it created when a write fails, so a partly written shell takes no quota', async () => {
    const last = absolute(BASE_PRECACHE[BASE_PRECACHE.length - 1]);
    const harness = workerHarness(WORKER_V1, { failPut: [last] });
    await expect(harness.install()).rejects.toThrow(/could not be written/u);
    expect(harness.cacheNames(), 'the files written before the failure must not be left behind').toEqual([]);
  });

  it('reports a shell cache it could not remove after a failed write, because nothing else cleans it up', async () => {
    const last = absolute(BASE_PRECACHE[BASE_PRECACHE.length - 1]);
    const harness = workerHarness(WORKER_V1, { failPut: [last], failDelete: [SHELL_CACHE_V1] });
    await expect(harness.install()).rejects.toThrow(/could not be written/u);
    expect(harness.cacheNames()).toEqual([SHELL_CACHE_V1]);
    expect(harness.warnings).toHaveLength(1);
  });

  it('leaves a cache the active worker is already using when a write fails', async () => {
    // This pins the half of the rule that keeps a cache the install did not create; the test above pins the rollback.
    const last = absolute(BASE_PRECACHE[BASE_PRECACHE.length - 1]);
    const harness = workerHarness(WORKER_V1, { existing: { [SHELL_CACHE_V1]: [absolute('/index.html')] }, failPut: [last] });
    await expect(harness.install()).rejects.toThrow(/could not be written/u);
    expect(harness.cacheNames(), 'the shell the open pages are served from must survive a failed install').toEqual([SHELL_CACHE_V1]);
    expect(harness.entries(SHELL_CACHE_V1)).toContain(absolute('/index.html'));
  });

  it('leaves a newer worker waiting while an old one controls pages, and switches only on the page\'s message', async () => {
    const harness = workerHarness(WORKER_V1);
    await harness.install();
    expect(harness.counters.skipWaiting).toBe(0);
    expect(harness.counters.claimed).toBe(0);
    await harness.message({ type: 'caotang-pwa-skip-waiting' });
    expect(harness.counters.skipWaiting).toBe(1);
    await harness.activate();
    expect(harness.counters.claimed).toBe(1);
  });

  /**
   * The planted-cache rule (docs/architecture/mobile.md §7): a project file, a provider response and a CJK and an emoji font
   * URL are put in the cache beside the shell. Activate must delete every one of them, and a fetch for any of them must not be
   * answered from the cache and must not put anything back.
   */
  it('removes a planted project file, provider response and font URL from the cache, and never serves or keeps them', async () => {
    const harness = workerHarness(WORKER_V1);
    await harness.install();
    harness.resetNetwork();
    const planted = [
      absolute('/projects/novel/caotang.json'),
      absolute('/projects/novel/docs/scene-one.md'),
      'https://api.provider.example/v1/chat/completions',
      absolute('/assets/NotoSansMonoCJKsc-Regular-CgdS9O8d.woff'),
      absolute('/assets/NotoSansMonoCJKsc-Bold-common-CLy6X7wn.woff'),
      absolute('/assets/NotoColorEmoji-DP-t5oKH.bin'),
      absolute('/keys/master-key'),
    ];
    for (const url of planted) harness.plant(SHELL_CACHE_V1, url);

    await harness.activate();
    expect(harness.entries(SHELL_CACHE_V1)).toEqual(shellEntries());
    for (const url of planted) expect(harness.entries(SHELL_CACHE_V1)).not.toContain(url);

    // Serving: a planted entry that some other code wrote after activate is not answered from the cache either, and nothing
    // is written back: each planted URL is left to the network (the handler does not even raise respondWith for it).
    for (const url of planted) harness.plant(SHELL_CACHE_V1, url);
    for (const url of planted) {
      const outcome = await harness.request(url);
      expect(outcome, `the worker answered ${url} from the cache`).toBeUndefined();
    }
    expect(harness.networkFetches).toEqual([]);
    // Nothing outside the shell is ever held, in this cache or any other, and the shell itself is still served.
    expect(harness.cacheNames()).toEqual([SHELL_CACHE_V1]);
    const shell = await harness.request(absolute('/assets/index-D16l3i8e.js'));
    expect(shell?.response.from).toBe('cache');
    expect(shell?.response.url).toBe(absolute('/assets/index-D16l3i8e.js'));
  });

  it('serves the shell from the cache and leaves every other same-origin request to the network', async () => {
    const harness = workerHarness(WORKER_V1);
    await harness.install();
    await harness.activate();

    const shellAsset = await harness.request(absolute('/assets/index-D16l3i8e.js'));
    expect(shellAsset?.response.from).toBe('cache');
    expect(shellAsset?.response.url).toBe(absolute('/assets/index-D16l3i8e.js'));
    const navigation = await harness.request(absolute('/'), 'navigate');
    expect(navigation?.response.from).toBe('cache');
    expect(navigation?.response.url).toBe(absolute('/index.html'));

    // A lazy chunk the build did not precache, and an unknown navigation: neither is answered nor cached.
    expect(await harness.request(absolute('/assets/agent-ABCDEFGH.js'))).toBeUndefined();
    expect(await harness.request(absolute('/elsewhere'), 'navigate')).toBeUndefined();
    // A POST is never touched, and a cross-origin GET is never touched.
    expect(await harness.request(absolute('/assets/index-D16l3i8e.js'), 'cors', 'POST')).toBeUndefined();
    expect(await harness.request('https://api.provider.example/v1/chat/completions')).toBeUndefined();
    expect(harness.entries(SHELL_CACHE_V1)).toEqual(shellEntries());
  });

  it('keeps a missing shell entry to the network rather than failing the response', async () => {
    const harness = workerHarness(WORKER_V1);
    await harness.activate();
    harness.resetNetwork();
    const outcome = await harness.request(absolute('/assets/index-D16l3i8e.js'));
    expect(outcome?.response.from).toBe('network');
    expect(outcome?.response.url).toBe(absolute('/assets/index-D16l3i8e.js'));
    expect(harness.networkFetches).toEqual([absolute('/assets/index-D16l3i8e.js')]);
  });

  it('sends the request to the network when the cache itself cannot be read', async () => {
    const harness = workerHarness(WORKER_V1, { failMatch: true });
    await harness.install();
    await harness.activate();
    harness.resetNetwork();
    const asset = await harness.request(absolute('/assets/index-D16l3i8e.js'));
    expect(asset?.response.from, 'a CacheStorage error must not fail the page').toBe('network');
    const navigation = await harness.request(absolute('/'), 'navigate');
    expect(navigation?.response.from, 'a CacheStorage error must not fail the page').toBe('network');
    expect(harness.networkFetches).toEqual([absolute('/assets/index-D16l3i8e.js'), absolute('/')]);
  });

  it('carries the build version in the cache name and deletes the previous version of its own scope on activate', async () => {
    const v2 = ['/index.html', '/manifest.webmanifest', '/icons/icon-192.png', '/assets/index-EEEEEEEE.js'];
    const harness = workerHarness(workerFor(v2, '/', 'v2'), {
      existing: { [SHELL_CACHE_V1]: [absolute('/index.html'), absolute('/assets/index-D16l3i8e.js')], 'unrelated-cache': ['https://elsewhere.example/x'] },
    });
    await harness.activate();
    expect(harness.cacheNames()).toEqual([`${pwaCachePrefix(ROOT_SCOPE)}v2`, 'unrelated-cache']);
    expect(harness.entries(SHELL_CACHE_V1)).toEqual([]);
    expect(harness.entries('unrelated-cache')).toEqual(['https://elsewhere.example/x']);
  });

  it('names its caches with its own scope, so another deployment on the same origin is never swept', async () => {
    const stores = new Map<string, Map<string, FakeResponse>>();
    const appScope = `${ORIGIN}/app/`;
    const previewScope = `${ORIGIN}/preview/`;
    const app = workerHarness(workerFor(['/app/index.html', '/app/assets/index-AAAAAAAA.js'], '/app/', 'v1'), { scope: appScope, stores });
    await app.install();
    await app.activate();
    const preview = workerHarness(workerFor(['/preview/index.html', '/preview/assets/index-BBBBBBBB.js'], '/preview/', 'v2'), { scope: previewScope, stores });
    await preview.install();
    await preview.activate();

    const appCache = `${pwaCachePrefix(appScope)}v1`;
    const previewCache = `${pwaCachePrefix(previewScope)}v2`;
    expect(app.cacheNames()).toEqual([appCache, previewCache].sort());
    expect(preview.counters.unregistered, 'the preview worker is not the app worker').toBe(false);

    // Activating and then killing the preview deployment leaves the app's shell where it is.
    await preview.message({ type: PWA_KILL_MESSAGE });
    expect(preview.counters.unregistered).toBe(true);
    expect(preview.cacheNames()).toEqual([appCache]);
    expect(app.entries(appCache)).toEqual([absolute('/app/assets/index-AAAAAAAA.js'), absolute('/app/index.html')].sort());
  });

  it('sweeps a cache an older build left behind when everything in it is under its own scope and it holds that scope\'s shell page', async () => {
    // A deployment under /app/, so the origin root's own URLs cannot pass for this worker's.
    const scope = `${ORIGIN}/app/`;
    const legacyOwn = 'caotang-shell-795323768a12';
    const legacyOther = 'caotang-shell-111122223333';
    const harness = workerHarness(workerFor(['/app/index.html', '/app/assets/index-D16l3i8e.js'], '/app/', 'v1'), {
      scope,
      existing: { [legacyOwn]: [absolute('/app/index.html')], [legacyOther]: [`${ORIGIN}/notes/index.html`] },
    });
    await harness.install();
    await harness.activate();
    expect(harness.cacheNames()).toEqual([`${pwaCachePrefix(scope)}v1`, legacyOther].sort());
    await harness.message({ type: PWA_KILL_MESSAGE });
    expect(harness.cacheNames()).toEqual([legacyOther]);
  });

  it('leaves a legacy cache that holds another deployment\'s shell page, though every URL in it is under its own scope', async () => {
    // Everything under /app/ is under / as well; only /app/'s own cache holds /app/index.html.
    const nested = 'caotang-shell-795323768a12';
    const harness = workerHarness(WORKER_V1, {
      existing: { [nested]: [absolute('/app/index.html'), absolute('/app/assets/index-AAAAAAAA.js')] },
    });
    await harness.install();
    await harness.activate();
    await harness.message({ type: PWA_KILL_MESSAGE });
    expect(harness.cacheNames()).toEqual([nested]);
    expect(harness.entries(nested)).toEqual([absolute('/app/assets/index-AAAAAAAA.js'), absolute('/app/index.html')].sort());
  });

  it('sweeps an empty legacy cache, which can only be what an interrupted install or a racing sweep left behind', async () => {
    const scope = `${ORIGIN}/app/`;
    const legacyEmpty = 'caotang-shell-000000000000';
    const harness = workerHarness(workerFor(['/app/index.html', '/app/assets/index-D16l3i8e.js'], '/app/', 'v1'), {
      scope,
      existing: { [legacyEmpty]: [] },
    });
    await harness.install();
    await harness.activate();
    expect(harness.cacheNames()).toEqual([`${pwaCachePrefix(scope)}v1`]);
  });

  it('gives a scope whose path merely starts with another scope\'s path a prefix of its own', () => {
    const outer = pwaCachePrefix(`${ORIGIN}/a/`);
    const inner = pwaCachePrefix(`${ORIGIN}/a/-b/`);
    expect(inner.startsWith(outer), 'a sweep of /a/ must not reach /a/-b/').toBe(false);
    expect(outer.startsWith(inner)).toBe(false);
  });

  it('unregisters itself and deletes its caches on the page\'s kill message', async () => {
    const harness = workerHarness(WORKER_V1, { existing: { 'unrelated-cache': ['https://elsewhere.example/x'] } });
    await harness.install();
    await harness.message({ type: PWA_KILL_MESSAGE });
    expect(harness.counters.unregistered).toBe(true);
    expect(harness.cacheNames()).toEqual(['unrelated-cache']);
    // Any other message is ignored.
    const other = workerHarness(WORKER_V1);
    await other.message({ type: 'something-else' });
    expect(other.counters.unregistered).toBe(false);
  });

  it('ignores a message from another origin', async () => {
    const harness = workerHarness(WORKER_V1);
    await harness.install();
    await harness.message({ type: PWA_KILL_MESSAGE }, 'https://elsewhere.example');
    expect(harness.counters.unregistered).toBe(false);
    expect(harness.cacheNames()).toEqual([SHELL_CACHE_V1]);
  });

  it('still unregisters and deletes the rest when one cache deletion fails', async () => {
    const older = `${pwaCachePrefix(ROOT_SCOPE)}older`;
    const harness = workerHarness(WORKER_V1, { existing: { [older]: [absolute('/index.html')] }, failDelete: [older] });
    await harness.install();
    await harness.message({ type: PWA_KILL_MESSAGE });
    expect(harness.counters.unregistered).toBe(true);
    expect(harness.cacheNames()).toEqual([older]);
    expect(harness.warnings).toHaveLength(1);
  });

  it('sweeps the shell after an install that was already in flight finishes, not while its writes can still put the cache back', async () => {
    let releaseInstalling!: () => void;
    const installGate = new Promise<void>((resolve) => (releaseInstalling = resolve));
    const harness = workerHarness(WORKER_V1, { installGate });
    const installing = harness.install();
    const killing = harness.message({ type: PWA_KILL_MESSAGE });
    // Let the kill handler do everything it can while the install's writes are still held.
    await settle();
    releaseInstalling();
    await Promise.all([installing, killing]);
    expect(harness.counters.unregistered).toBe(true);
    expect(harness.cacheNames()).toEqual([]);
  });

  it('sweeps the shell after an install already in flight finishes when the recovery URL asks for it', async () => {
    let releaseInstalling!: () => void;
    const installGate = new Promise<void>((resolve) => (releaseInstalling = resolve));
    const harness = workerHarness(WORKER_V1, { installGate });
    const installing = harness.install();
    const recovering = harness.request(`${ORIGIN}/?pwa=off`, 'navigate');
    // Let the recovery navigation do everything it can while the install's writes are still held.
    await settle();
    releaseInstalling();
    await Promise.all([installing, recovering]);
    expect(harness.counters.unregistered).toBe(true);
    expect(harness.cacheNames(), 'the install that was still running must not leave a cache behind').toEqual([]);
  });

  it('still unregisters and sweeps when the install it was waiting on failed', async () => {
    const harness = workerHarness(WORKER_V1, { failInstall: true });
    await harness.install().catch(() => undefined);
    await harness.message({ type: PWA_KILL_MESSAGE });
    expect(harness.counters.unregistered).toBe(true);
    expect(harness.cacheNames()).toEqual([]);
  });

  it('answers the recovery URL from the network and sweeps its own caches, never the cached page', async () => {
    const harness = workerHarness(WORKER_V1);
    await harness.install();
    await harness.activate();
    harness.resetNetwork();
    const outcome = await harness.request(`${ORIGIN}/?pwa=off`, 'navigate');
    expect(outcome?.response.from, 'the cached page may be the very thing that no longer boots').toBe('network');
    const recovery = harness.networkRequests.at(-1);
    expect(recovery?.cache, 'the HTTP cache must not answer a recovery').toBe('reload');
    expect(recovery?.mode).toBe('same-origin');
    expect(harness.counters.unregistered).toBe(true);
    expect(harness.cacheNames()).toEqual([]);
  });

  it('answers the recovery page\'s own scripts from the network while the sweep is still held, never the cached copy', async () => {
    let releaseDeletes!: () => void;
    const deleteGate = new Promise<void>((resolve) => (releaseDeletes = resolve));
    const harness = workerHarness(WORKER_V1, { deleteGate });
    await harness.install();
    await harness.activate();
    const entry = absolute('/assets/index-D16l3i8e.js');
    harness.plant(SHELL_CACHE_V1, entry, 'a script that no longer boots');
    harness.resetNetwork();
    harness.client('recovery', `${ORIGIN}/?pwa=off`);
    const navigation = await harness.request(`${ORIGIN}/?pwa=off`, 'navigate', 'GET', undefined, true);
    expect(navigation?.response.from).toBe('network');
    // This worker instance already knows it is being removed, so the flag answers here; the restarted worker below has
    // nothing but the client's URL to go by.
    const script = await harness.request(entry, 'cors', 'GET', 'recovery');
    expect(script?.response.from, 'waiting on the sweep does not delay the page, and the cached copy is what no longer boots').toBe('network');
    expect(harness.networkRequests.at(-1)?.cache, 'the HTTP cache must not answer it either').toBe('reload');
    expect(harness.entries(SHELL_CACHE_V1), 'the sweep is still held').toContain(entry);
    releaseDeletes();
    await Promise.all(navigation?.pending ?? []);
    expect(harness.cacheNames()).toEqual([]);
  });

  it('answers the recovery page\'s own scripts from the network when the sweep could not delete the cache', async () => {
    const harness = workerHarness(WORKER_V1, { failDelete: [SHELL_CACHE_V1] });
    await harness.install();
    await harness.activate();
    const entry = absolute('/assets/index-D16l3i8e.js');
    harness.plant(SHELL_CACHE_V1, entry, 'a script that no longer boots');
    harness.resetNetwork();
    harness.client('recovery', `${ORIGIN}/?pwa=off`);
    await harness.request(`${ORIGIN}/?pwa=off`, 'navigate');
    expect(harness.entries(SHELL_CACHE_V1), 'the cache could not be deleted').toContain(entry);
    // The flag this navigation set answers here; the client URL is what a restarted worker has to go by.
    const script = await harness.request(entry, 'cors', 'GET', 'recovery');
    expect(script?.response.from, 'a writer recovers even when the cleanup failed').toBe('network');
    expect(harness.warnings).toHaveLength(1);
  });

  it('keeps the shell cache away from every request once a recovery navigation has begun the removal', async () => {
    const harness = workerHarness(WORKER_V1, { failDelete: [SHELL_CACHE_V1] });
    await harness.install();
    await harness.activate();
    const entry = absolute('/assets/index-D16l3i8e.js');
    harness.plant(SHELL_CACHE_V1, entry, 'a script that no longer boots');
    await harness.request(`${ORIGIN}/?pwa=off`, 'navigate');
    const anonymous = await harness.request(entry);
    expect(anonymous?.response.from, 'a request whose client this worker cannot see is not handed the cache either').toBe('network');
  });

  it('still keeps the shell cache away from the recovery page after the worker has been restarted', async () => {
    const stores = new Map<string, Map<string, FakeResponse>>();
    const first = workerHarness(WORKER_V1, { stores });
    await first.install();
    await first.activate();
    const entry = absolute('/assets/index-D16l3i8e.js');
    first.plant(SHELL_CACHE_V1, entry, 'a script that no longer boots');
    // A worker restarted to serve a document it still controls starts with nothing in memory; the browser's client does not.
    const restarted = workerHarness(WORKER_V1, { stores });
    restarted.client('recovery', `${ORIGIN}/?pwa=off`);
    restarted.client('ordinary', `${ORIGIN}/`);
    const recovering = await restarted.request(entry, 'cors', 'GET', 'recovery');
    expect(recovering?.response.from, 'the recovery page must not be handed the cached script').toBe('network');
    const ordinary = await restarted.request(entry, 'cors', 'GET', 'ordinary');
    expect(ordinary?.response.from, 'a page that did not ask for removal keeps its cached shell').toBe('cache');
    const unknown = await restarted.request(entry, 'cors', 'GET', 'gone');
    expect(unknown?.response.from, 'a client this worker cannot see is served as before').toBe('cache');
  });

  it('answers nothing from the shell cache once it has been asked to remove itself', async () => {
    const harness = workerHarness(WORKER_V1, { failDelete: [SHELL_CACHE_V1] });
    await harness.install();
    await harness.activate();
    harness.resetNetwork();
    await harness.message({ type: PWA_KILL_MESSAGE });
    const script = await harness.request(absolute('/assets/index-D16l3i8e.js'));
    expect(script?.response.from, 'a worker that is removing itself serves nothing from a cache that should be gone').toBe('network');
    const navigation = await harness.request(absolute('/'), 'navigate');
    expect(navigation?.response.from).toBe('network');
  });

  it('recovers with a second worker still installing: the kill that worker is sent clears what its install wrote', async () => {
    const stores = new Map<string, Map<string, FakeResponse>>();
    const active = workerHarness(WORKER_V1, { stores });
    await active.install();
    await active.activate();
    // A newer worker installs beside the active one. The active worker cannot see that install, so it sweeps at once. The
    // page sends the kill to every worker of its registration — pinned for the page by the two tests that assert the
    // active, waiting and installing workers each receive it — and this worker waits for its own install before it sweeps.
    let releaseInstalling!: () => void;
    let releaseDeletes!: () => void;
    const installGate = new Promise<void>((resolve) => (releaseInstalling = resolve));
    const deleteGate = new Promise<void>((resolve) => (releaseDeletes = resolve));
    const installing = workerHarness(workerFor(BASE_PRECACHE, '/', 'v2'), { stores, installGate, deleteGate });
    const started = installing.install();
    const killing = installing.message({ type: PWA_KILL_MESSAGE });
    active.client('recovery', `${ORIGIN}/?pwa=off`);
    const navigation = await active.request(`${ORIGIN}/?pwa=off`, 'navigate');
    expect(navigation?.response.from).toBe('network');
    expect(active.cacheNames(), 'the active worker swept its own shell without waiting for an install it cannot see').toEqual([]);
    releaseInstalling();
    await started;
    expect(active.cacheNames(), 'the install that was still running wrote its cache after that sweep, and the kill waits for it').toEqual([
      `${pwaCachePrefix(ROOT_SCOPE)}v2`,
    ]);
    releaseDeletes();
    await killing;
    expect(active.cacheNames()).toEqual([]);
  });

  it('names the shell html and the start URL under the base it was built with', async () => {
    const scope = `${ORIGIN}/app/`;
    const harness = workerHarness(workerFor(['/app/index.html', '/app/assets/index-D16l3i8e.js'], '/app/', 'v1'), { scope });
    await harness.install();
    await harness.activate();
    expect(harness.entries(`${pwaCachePrefix(scope)}v1`)).toEqual([absolute('/app/index.html'), absolute('/app/assets/index-D16l3i8e.js')].sort());
    const navigation = await harness.request(absolute('/app/'), 'navigate');
    expect(navigation?.response.url).toBe(absolute('/app/index.html'));
  });
});

describe('the page\'s rules', () => {
  it('recognises the unregister path in the query', () => {
    expect(pwaIsKilledByUrl('?pwa=off')).toBe(true);
    expect(pwaIsKilledByUrl('?view=1&pwa=off')).toBe(true);
    expect(pwaIsKilledByUrl('?pwa=on')).toBe(false);
    expect(pwaIsKilledByUrl('')).toBe(false);
  });

  it('claims a legacy cache only for the scope whose own shell page it holds', () => {
    const root = `${ORIGIN}/`;
    const app = `${ORIGIN}/app/`;
    expect(PWA_SHELL_FILE).toBe('index.html');
    expect(legacyCacheIsOwn([`${app}index.html`, `${app}assets/index-AAAAAAAA.js`], app)).toBe(true);
    expect(legacyCacheIsOwn([`${app}index.html`], root), 'a parent must not claim a nested deployment\'s shell').toBe(false);
    expect(legacyCacheIsOwn([`${root}index.html`, `${app}index.html`], root)).toBe(true);
    expect(legacyCacheIsOwn([`${ORIGIN}/notes/index.html`], root)).toBe(false);
    expect(legacyCacheIsOwn([], app), 'an empty legacy cache is residue, not another deployment\'s shell').toBe(true);
  });

  it('shows the update notice only for a worker that replaces one this page already had', () => {
    expect(controllerChangeShowsNotice(false)).toBe(false);
    expect(controllerChangeShowsNotice(true)).toBe(true);
    expect(installedShowsNotice(true, 'installed')).toBe(true);
    expect(installedShowsNotice(false, 'installed')).toBe(false);
    expect(installedShowsNotice(true, 'activating')).toBe(false);
  });
});

/* ------------------------------------------------------------------------------------------- the page's notice and worker paths */

/**
 * A stand-in DOM for the notice and the registration path: the elements the notice creates, with text, classes, attributes,
 * listeners and a `body`. It is not a browser: it says what the modules do with the document they are handed, not how a
 * real DOM lays out, focuses or paints the banner, and jsdom is not installed for the root suite. The registration stand-in
 * likewise records register/postMessage/listener calls against a fake container; it says nothing about a real browser's
 * service-worker update timing.
 */
class FakeElement {
  readonly tag: string;
  readonly doc: FakeDocument;
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  readonly listeners = new Map<string, Array<() => void>>();
  readonly classList: { add: (...names: string[]) => void };
  className = '';
  type = '';
  parent: FakeElement | null = null;
  private ownText = '';

  constructor(tag: string, doc: FakeDocument) {
    this.tag = tag;
    this.doc = doc;
    this.classList = {
      add: (...names: string[]) => {
        this.className = [this.className, ...names].filter((name) => name !== '').join(' ');
      },
    };
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'class') this.className = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  get textContent(): string {
    return this.ownText + this.children.map((child) => child.textContent).join('');
  }

  set textContent(value: string) {
    this.ownText = value;
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  remove(): void {
    const parent = this.parent;
    if (parent === null) return;
    const at = parent.children.indexOf(this);
    if (at >= 0) parent.children.splice(at, 1);
    this.parent = null;
  }

  get isConnected(): boolean {
    if (this === this.doc.body) return true;
    let node: FakeElement | null = this.parent;
    while (node !== null) {
      if (node === this.doc.body) return true;
      node = node.parent;
    }
    return false;
  }

  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  click(): void {
    for (const listener of [...(this.listeners.get('click') ?? [])]) listener();
  }
}

class FakeDocument {
  readonly body = new FakeElement('body', this);
  baseURI: string;

  constructor(baseURI = 'https://caotang.app/app/') {
    this.baseURI = baseURI;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
}

function findAll(root: FakeElement, predicate: (element: FakeElement) => boolean): FakeElement[] {
  const found: FakeElement[] = [];
  if (predicate(root)) found.push(root);
  for (const child of root.children) found.push(...findAll(child, predicate));
  return found;
}

function findNotice(doc: FakeDocument): FakeElement | undefined {
  return doc.body.children.find((child) => child.dataset['testid'] === 'pwa-update-notice');
}

function buttonIn(banner: FakeElement, label: string): FakeElement {
  const match = findAll(banner, (element) => element.tag === 'button' && element.textContent === label)[0];
  if (match === undefined) throw new Error(`Missing button: ${label}`);
  return match;
}

class FakeEventTarget {
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  listenerCount(type: string): number {
    return this.listeners.get(type)?.length ?? 0;
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  dispatch(type: string, event: unknown = {}): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

class FakeWorker extends FakeEventTarget {
  readonly messages: unknown[] = [];
  state = 'installed';
  /** True makes postMessage throw, as it does for a worker that has already gone away. */
  throwOnPost = false;

  postMessage(message: unknown): void {
    if (this.throwOnPost) throw new Error('The worker is gone.');
    this.messages.push(message);
  }
}

class FakeRegistration extends FakeEventTarget {
  active: FakeWorker | null = null;
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  unregistered = false;
  /** True makes unregister reject, as a browser does when the registration is busy. */
  unregisterFails = false;
  /** The scope the browser registered this worker under; the page's own unless a test says otherwise. */
  scope = 'https://caotang.app/app/';

  async unregister(): Promise<boolean> {
    if (this.unregisterFails) throw new Error('The registration could not be removed.');
    this.unregistered = true;
    return true;
  }
}

class FakeWorkerContainer extends FakeEventTarget {
  controller: unknown = null;
  readonly registrations: FakeRegistration[] = [];
  readonly registered: Array<{ url: string; options: unknown }> = [];
  registerResult = new FakeRegistration();

  register(url: string, options: unknown): Promise<FakeRegistration> {
    this.registered.push({ url, options });
    return Promise.resolve(this.registerResult);
  }

  /** True makes getRegistrations reject, as it does when the browser's list cannot be read. */
  getRegistrationsFails = false;

  async getRegistrations(): Promise<readonly FakeRegistration[]> {
    if (this.getRegistrationsFails) throw new Error('The registrations could not be read.');
    return this.registrations;
  }
}

class FakeCacheStorage {
  private readonly present = new Map<string, string[]>();
  readonly deleted: string[] = [];
  /** Caches whose deletion fails, as a browser's does when the storage is busy. */
  readonly failing = new Set<string>();

  constructor(names: readonly string[] = []) {
    for (const name of names) this.present.set(name, []);
  }

  async keys(): Promise<string[]> {
    return [...this.present.keys()];
  }

  /** What happens while a cache is being opened; a worker's own sweep can delete one between this page's keys() and its open(). */
  onOpen: (name: string) => void = () => undefined;

  async open(name: string): Promise<{ keys(): Promise<Array<{ url: string }>> }> {
    this.onOpen(name);
    // A browser's CacheStorage.open creates the cache when it is not there, so a sweep that races another one can leave an empty cache behind.
    if (!this.present.has(name)) this.present.set(name, []);
    return { keys: async () => (this.present.get(name) ?? []).map((url) => ({ url })) };
  }

  /** Removes a cache the way another actor's sweep does, without recording it as this page's own deletion. */
  drop(name: string): void {
    this.present.delete(name);
  }

  async delete(name: string): Promise<boolean> {
    this.deleted.push(name);
    if (this.failing.has(name)) throw new Error(`The cache ${name} could not be deleted.`);
    return this.present.delete(name);
  }

  add(name: string, urls: readonly string[] = []): void {
    this.present.set(name, [...urls]);
  }

  names(): string[] {
    return [...this.present.keys()].sort();
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** The scope the page under test registers its worker under, and the cache names that scope owns. */
const PAGE_SCOPE = 'https://caotang.app/app/';
const ownCache = (version: string): string => `${pwaCachePrefix(PAGE_SCOPE)}${version}`;
const otherCache = (version: string): string => `${pwaCachePrefix('https://caotang.app/notes/')}${version}`;

describe('the update notice and registration', () => {
  const documents: FakeDocument[] = [];

  function newDoc(baseURI = 'https://caotang.app/app/'): FakeDocument {
    const doc = new FakeDocument(baseURI);
    documents.push(doc);
    return doc;
  }

  afterEach(() => {
    for (const doc of documents.splice(0)) {
      for (const child of [...doc.body.children]) {
        if (child.dataset['testid'] === 'pwa-update-notice') child.remove();
      }
    }
    vi.unstubAllGlobals();
  });

  describe('the update notice', () => {
    beforeAll(() => {
      i18n.loadAndActivate({ locale: 'en', messages: {} });
    });

    it('says a newer version is ready and offers Reload and Dismiss', () => {
      const doc = newDoc();
      const banner = showUpdateNotice({ document: doc as unknown as Document, reload: () => undefined }) as unknown as FakeElement;
      expect(findNotice(doc)).toBe(banner);
      expect(banner.tag).toBe('aside');
      expect(banner.className).toContain('storage-banner');
      expect(banner.className).toContain('pwa-update-notice');
      expect(banner.getAttribute('role')).toBe('status');
      expect(banner.dataset['testid']).toBe('pwa-update-notice');
      expect(banner.textContent).toContain('A newer version of Caotang is ready.');
      expect(banner.textContent).toContain('Reload the page to fetch it again.');
      expect(buttonIn(banner, 'Reload').type).toBe('button');
      expect(buttonIn(banner, 'Dismiss').type).toBe('button');
    });

    it('shows one notice at a time while it is open', () => {
      const doc = newDoc();
      const first = showUpdateNotice({ document: doc as unknown as Document, reload: () => undefined });
      const second = showUpdateNotice({ document: doc as unknown as Document, reload: () => undefined });
      expect(second).toBe(first);
      expect(doc.body.children.filter((child) => child.dataset['testid'] === 'pwa-update-notice')).toHaveLength(1);
    });

    it('closes the notice and runs the reload action once when Reload is pressed', () => {
      const doc = newDoc();
      let reloads = 0;
      const banner = showUpdateNotice({
        document: doc as unknown as Document,
        reload: () => {
          reloads += 1;
        },
      }) as unknown as FakeElement;
      buttonIn(banner, 'Reload').click();
      expect(findNotice(doc), 'the notice closes when Reload is pressed').toBeUndefined();
      expect(reloads).toBe(1);
    });

    it('follows the interface language while it is open and stops listening when it closes', () => {
      const doc = newDoc();
      const spy = vi.spyOn(i18n, '_');
      const banner = showUpdateNotice({ document: doc as unknown as Document, reload: () => undefined }) as unknown as FakeElement;
      const ids = spy.mock.calls.map((call) => {
        const argument = call[0];
        return typeof argument === 'string' ? argument : (argument as { id: string }).id;
      });
      spy.mockRestore();
      expect(languageMock.listeners, 'the open notice follows the catalogue').toHaveLength(1);
      // The catalogue the rest of the interface switches to, with this notice's own entry in it.
      i18n.loadAndActivate({ locale: 'de', messages: { [ids[1] as string]: 'Neu laden' } });
      languageMock.listeners[0]?.();
      expect(buttonIn(banner, 'Neu laden')).toBeDefined();
      buttonIn(banner, 'Neu laden').click();
      expect(languageMock.listeners, 'a closed notice stops listening').toHaveLength(0);
      i18n.loadAndActivate({ locale: 'en', messages: {} });
    });

    it('closes the notice without reloading when Dismiss is pressed, and a later notice can show again', () => {
      const doc = newDoc();
      let reloads = 0;
      const banner = showUpdateNotice({
        document: doc as unknown as Document,
        reload: () => {
          reloads += 1;
        },
      }) as unknown as FakeElement;
      buttonIn(banner, 'Dismiss').click();
      expect(findNotice(doc)).toBeUndefined();
      expect(reloads).toBe(0);
      const again = showUpdateNotice({ document: doc as unknown as Document, reload: () => undefined });
      expect(findNotice(doc)).toBe(again);
    });
  });

  describe('registration and its recovery paths', () => {
    interface Page {
      readonly doc: FakeDocument;
      readonly container: FakeWorkerContainer;
      readonly registration: FakeRegistration;
      readonly cacheStorage: FakeCacheStorage;
      readonly reloads: () => number;
    }

    function primePage(
      options: {
        readonly protocol?: string;
        readonly search?: string;
        readonly framed?: boolean;
        readonly pwa?: boolean;
        readonly controller?: FakeWorker | null;
        readonly registration?: FakeRegistration;
      } = {},
    ): Page {
      const doc = newDoc();
      const container = new FakeWorkerContainer();
      container.controller = options.controller ?? null;
      const registration = options.registration ?? new FakeRegistration();
      container.registerResult = registration;
      const cacheStorage = new FakeCacheStorage();
      let reloads = 0;
      const location = {
        protocol: options.protocol ?? 'https:',
        search: options.search ?? '',
        reload: () => {
          reloads += 1;
        },
      };
      const pageWindow: { top: unknown; location: typeof location } = { top: null, location };
      pageWindow.top = options.framed === true ? {} : pageWindow;
      vi.stubGlobal('window', pageWindow);
      vi.stubGlobal('document', doc);
      vi.stubGlobal('navigator', { serviceWorker: container });
      vi.stubGlobal('caches', cacheStorage);
      vi.stubGlobal('__CAOTANG_PWA__', options.pwa === false ? undefined : true);
      return { doc, container, registration, cacheStorage, reloads: () => reloads };
    }

    it('registers sw.js under the app base on an http(s) top-level web page, and nothing when framed or off the web', async () => {
      const web = primePage();
      registerServiceWorker();
      await settle();
      expect(web.container.registered).toEqual([
        { url: 'https://caotang.app/app/sw.js', options: { scope: 'https://caotang.app/app/', updateViaCache: 'none' } },
      ]);

      const flaggedOff = primePage({ pwa: false });
      registerServiceWorker();
      await settle();
      expect(flaggedOff.container.registered, 'no __CAOTANG_PWA__').toEqual([]);

      const framed = primePage({ framed: true });
      registerServiceWorker();
      await settle();
      expect(framed.container.registered, 'inside a frame').toEqual([]);

      const shell = primePage({ protocol: 'app:' });
      registerServiceWorker();
      await settle();
      expect(shell.container.registered, 'the desktop shell\'s app:// origin').toEqual([]);
    });

    it('shows the notice when a worker is already waiting beside the page\'s controller', async () => {
      const registration = new FakeRegistration();
      registration.waiting = new FakeWorker();
      const page = primePage({ controller: new FakeWorker(), registration });
      registerServiceWorker();
      await settle();
      const notice = findNotice(page.doc);
      expect(notice).toBeDefined();
      expect(notice?.textContent).toContain('A newer version of Caotang is ready.');
      expect(buttonIn(notice ?? new FakeElement('aside', page.doc), 'Reload')).toBeDefined();
    });

    it('shows the notice when an installing worker finishes installing while the page has a controller', async () => {
      const registration = new FakeRegistration();
      const installing = new FakeWorker();
      installing.state = 'installing';
      registration.installing = installing;
      const page = primePage({ controller: new FakeWorker(), registration });
      registerServiceWorker();
      await settle();
      expect(findNotice(page.doc)).toBeUndefined();
      registration.dispatch('updatefound');
      installing.dispatch('statechange');
      expect(findNotice(page.doc), 'a worker still installing is not ready yet').toBeUndefined();
      installing.state = 'installed';
      installing.dispatch('statechange');
      expect(findNotice(page.doc)).toBeDefined();
    });

    it('shows the notice when a worker that was already installing at registration finishes installing', async () => {
      const registration = new FakeRegistration();
      const installing = new FakeWorker();
      installing.state = 'installing';
      registration.installing = installing;
      const page = primePage({ controller: new FakeWorker(), registration });
      registerServiceWorker();
      await settle();
      expect(findNotice(page.doc), 'the navigation-time update check made this worker before register() resolved').toBeUndefined();
      installing.state = 'installed';
      installing.dispatch('statechange');
      expect(findNotice(page.doc), 'the worker this registration already held was watched from the start').toBeDefined();
    });

    it('shows no notice for the first claim and one when a later worker replaces the controller', async () => {
      const page = primePage();
      registerServiceWorker();
      await settle();
      expect(findNotice(page.doc)).toBeUndefined();
      page.container.dispatch('controllerchange');
      expect(findNotice(page.doc), 'the first claim is not an update').toBeUndefined();
      page.container.dispatch('controllerchange');
      expect(findNotice(page.doc), 'a later replacement is an update').toBeDefined();
    });

    it('asks a waiting worker to take over on Reload and reloads only once the controller changes', async () => {
      const registration = new FakeRegistration();
      const waiting = new FakeWorker();
      registration.waiting = waiting;
      const page = primePage({ controller: new FakeWorker(), registration });
      registerServiceWorker();
      await settle();
      const notice = findNotice(page.doc);
      expect(notice).toBeDefined();
      buttonIn(notice ?? new FakeElement('aside', page.doc), 'Reload').click();
      expect(waiting.messages).toEqual([{ type: PWA_SKIP_WAITING_MESSAGE }]);
      expect(page.reloads(), 'Reload must wait for the new worker to activate').toBe(0);
      expect(findNotice(page.doc), 'the notice closes when Reload is pressed').toBeUndefined();
      page.container.controller = waiting;
      page.container.dispatch('controllerchange');
      expect(page.reloads()).toBe(1);
      expect(findNotice(page.doc), 'the switch itself must not raise a second notice').toBeUndefined();
    });

    it('reloads only for the worker Reload asked for, and offers a notice when another one takes over', async () => {
      const registration = new FakeRegistration();
      const waiting = new FakeWorker();
      registration.waiting = waiting;
      const page = primePage({ controller: new FakeWorker(), registration });
      registerServiceWorker();
      await settle();
      buttonIn(findNotice(page.doc) ?? new FakeElement('aside', page.doc), 'Reload').click();
      expect(waiting.messages).toEqual([{ type: PWA_SKIP_WAITING_MESSAGE }]);
      // Another tab switched a later build in: this page never asked for it, so it must not lose the writer's work.
      page.container.controller = new FakeWorker();
      page.container.dispatch('controllerchange');
      expect(page.reloads()).toBe(0);
      expect(findNotice(page.doc), 'a takeover this page did not ask for is an update to offer').toBeDefined();
      // The consent was consumed, so the next takeover does not reload the page either.
      page.container.controller = new FakeWorker();
      page.container.dispatch('controllerchange');
      expect(page.reloads()).toBe(0);
    });

    it('does not reload for the worker it asked for after another one already took over', async () => {
      const registration = new FakeRegistration();
      const waiting = new FakeWorker();
      registration.waiting = waiting;
      const page = primePage({ controller: new FakeWorker(), registration });
      registerServiceWorker();
      await settle();
      buttonIn(findNotice(page.doc) ?? new FakeElement('aside', page.doc), 'Reload').click();
      page.container.controller = new FakeWorker();
      page.container.dispatch('controllerchange');
      expect(page.reloads()).toBe(0);
      // The consent was consumed by that takeover, so the worker it was meant for cannot use it afterwards.
      page.container.controller = waiting;
      page.container.dispatch('controllerchange');
      expect(page.reloads()).toBe(0);
    });

    it('restores a retryable notice when the worker it asked for is discarded', async () => {
      const registration = new FakeRegistration();
      const waiting = new FakeWorker();
      registration.waiting = waiting;
      const page = primePage({ controller: new FakeWorker(), registration });
      registerServiceWorker();
      await settle();
      buttonIn(findNotice(page.doc) ?? new FakeElement('aside', page.doc), 'Reload').click();
      expect(findNotice(page.doc)).toBeUndefined();
      waiting.state = 'redundant';
      waiting.dispatch('statechange');
      expect(page.reloads()).toBe(0);
      expect(findNotice(page.doc), 'the writer can try again').toBeDefined();
    });

    it('restores a retryable notice when the newer worker cannot be asked', async () => {
      const registration = new FakeRegistration();
      const waiting = new FakeWorker();
      waiting.throwOnPost = true;
      registration.waiting = waiting;
      const page = primePage({ controller: new FakeWorker(), registration });
      registerServiceWorker();
      await settle();
      buttonIn(findNotice(page.doc) ?? new FakeElement('aside', page.doc), 'Reload').click();
      expect(page.reloads()).toBe(0);
      expect(findNotice(page.doc), 'the writer can try again').toBeDefined();
      // Nothing is left armed: a later takeover does not reload the page.
      page.container.controller = new FakeWorker();
      page.container.dispatch('controllerchange');
      expect(page.reloads()).toBe(0);
    });

    it('announces a worker that finishes installing behind one that is already waiting', async () => {
      const registration = new FakeRegistration();
      const waiting = new FakeWorker();
      const installing = new FakeWorker();
      installing.state = 'installing';
      registration.waiting = waiting;
      registration.installing = installing;
      const page = primePage({ controller: new FakeWorker(), registration });
      registerServiceWorker();
      await settle();
      const first = findNotice(page.doc);
      expect(first, 'the waiting worker is announced').toBeDefined();
      buttonIn(first ?? new FakeElement('aside', page.doc), 'Dismiss').click();
      expect(findNotice(page.doc)).toBeUndefined();
      installing.state = 'installed';
      installing.dispatch('statechange');
      expect(findNotice(page.doc), 'the worker installing behind it is announced too').toBeDefined();
    });

    it('reloads at once when the notice is for a worker that has already taken over', async () => {
      const page = primePage();
      registerServiceWorker();
      await settle();
      page.container.dispatch('controllerchange');
      page.container.dispatch('controllerchange');
      const notice = findNotice(page.doc);
      expect(notice).toBeDefined();
      buttonIn(notice ?? new FakeElement('aside', page.doc), 'Reload').click();
      expect(page.reloads()).toBe(1);
    });

    it('removes a cache an older build left behind, and leaves another deployment\'s alone', async () => {
      const page = primePage();
      page.cacheStorage.add('caotang-shell-795323768a12', [`${PAGE_SCOPE}index.html`, `${PAGE_SCOPE}assets/index-AAAAAAAA.js`]);
      page.cacheStorage.add('caotang-shell-111122223333', ['https://caotang.app/notes/index.html']);
      page.cacheStorage.add(ownCache('v1'));
      await killServiceWorker();
      expect(page.cacheStorage.names()).toEqual(['caotang-shell-111122223333']);
    });

    it('leaves no cache behind when a legacy cache is deleted while the page is still looking at it', async () => {
      const page = primePage();
      page.cacheStorage.add('caotang-shell-795323768a12', [`${PAGE_SCOPE}index.html`]);
      page.cacheStorage.add(ownCache('v1'));
      // The worker's own sweep deletes the legacy cache between this page's keys() and its open(), and open() creates it again, empty.
      page.cacheStorage.onOpen = (name) => {
        if (name === 'caotang-shell-795323768a12') page.cacheStorage.drop(name);
      };
      await killServiceWorker();
      expect(page.cacheStorage.names(), 'an empty legacy cache is residue, not another deployment\'s shell').toEqual([]);
    });

    it('still unregisters and removes its caches when a worker cannot be told to stop', async () => {
      const registration = new FakeRegistration();
      const active = new FakeWorker();
      active.throwOnPost = true;
      registration.active = active;
      const page = primePage();
      page.container.registrations.push(registration);
      page.cacheStorage.add(ownCache('v1'));
      await killServiceWorker();
      expect(registration.unregistered).toBe(true);
      expect(page.cacheStorage.names()).toEqual([]);
    });

    it('still removes its caches when the browser cannot list its registrations', async () => {
      const page = primePage();
      page.container.getRegistrationsFails = true;
      page.cacheStorage.add(ownCache('v1'));
      await killServiceWorker();
      expect(page.cacheStorage.names()).toEqual([]);
    });

    it('still removes its caches when the registration cannot be unregistered', async () => {
      const registration = new FakeRegistration();
      registration.active = new FakeWorker();
      registration.unregisterFails = true;
      const page = primePage();
      page.container.registrations.push(registration);
      page.cacheStorage.add(ownCache('v1'));
      await killServiceWorker();
      expect(registration.unregistered).toBe(false);
      expect(page.cacheStorage.names()).toEqual([]);
    });

    it('watches an installing worker once, however often it is announced', async () => {
      const registration = new FakeRegistration();
      const installing = new FakeWorker();
      installing.state = 'installing';
      registration.installing = installing;
      primePage({ controller: new FakeWorker(), registration });
      registerServiceWorker();
      await settle();
      registration.dispatch('updatefound');
      registration.dispatch('updatefound');
      expect(installing.listenerCount('statechange')).toBe(1);
    });

    it('kills only its own worker and its own scope\'s caches when the page is opened with pwa=off', async () => {
      const registration = new FakeRegistration();
      const active = new FakeWorker();
      const waiting = new FakeWorker();
      const installing = new FakeWorker();
      registration.active = active;
      registration.waiting = waiting;
      registration.installing = installing;
      const sibling = new FakeRegistration();
      sibling.scope = 'https://caotang.app/notes/';
      const siblingActive = new FakeWorker();
      sibling.active = siblingActive;
      const page = primePage({ search: '?pwa=off' });
      page.container.registrations.push(sibling, registration);
      page.cacheStorage.add(ownCache('v1'));
      page.cacheStorage.add(otherCache('v9'));
      page.cacheStorage.add('unrelated-cache');
      registerServiceWorker();
      await settle();
      expect(page.container.registered, 'pwa=off must not register a new worker').toEqual([]);
      expect(registration.unregistered).toBe(true);
      expect(active.messages).toEqual([{ type: PWA_KILL_MESSAGE }]);
      expect(waiting.messages).toEqual([{ type: PWA_KILL_MESSAGE }]);
      expect(installing.messages, 'an install in flight can still recreate the cache after the page sweep').toEqual([
        { type: PWA_KILL_MESSAGE },
      ]);
      expect(sibling.unregistered, 'another app on the same origin is not this page\'s to remove').toBe(false);
      expect(siblingActive.messages).toEqual([]);
      expect(page.cacheStorage.deleted).toEqual([ownCache('v1')]);
      expect(page.cacheStorage.names()).toEqual([otherCache('v9'), 'unrelated-cache'].sort());
    });

    it('killServiceWorker also tells a worker that is still installing to stop and remove its caches', async () => {
      const registration = new FakeRegistration();
      const active = new FakeWorker();
      const waiting = new FakeWorker();
      const installing = new FakeWorker();
      registration.active = active;
      registration.waiting = waiting;
      registration.installing = installing;
      const page = primePage();
      page.container.registrations.push(registration);
      page.cacheStorage.add(ownCache('v2'));
      await killServiceWorker();
      expect(active.messages).toEqual([{ type: PWA_KILL_MESSAGE }]);
      expect(waiting.messages).toEqual([{ type: PWA_KILL_MESSAGE }]);
      expect(installing.messages).toEqual([{ type: PWA_KILL_MESSAGE }]);
      expect(registration.unregistered).toBe(true);
      expect(page.cacheStorage.deleted).toEqual([ownCache('v2')]);
    });

    it('still removes the rest of its own caches when one deletion fails', async () => {
      const page = primePage();
      page.cacheStorage.add(ownCache('v1'));
      page.cacheStorage.add(ownCache('v2'));
      page.cacheStorage.add(otherCache('v9'));
      page.cacheStorage.failing.add(ownCache('v1'));
      await killServiceWorker();
      expect(page.cacheStorage.names()).toEqual([otherCache('v9'), ownCache('v1')].sort());
    });
  });
});

/* ------------------------------------------------------------------------------------------------------- the wiring */

describe('the app wiring', () => {
  it('registers the plugin in the app build, so the web build emits the manifest, the icons and the worker', async () => {
    const app = await resolveConfig({ configFile: join(repoRoot, 'apps/desktop/vite.config.ts'), logLevel: 'silent' }, 'build');
    const pwa = app.plugins.find((plugin) => plugin.name === 'caotang-pwa');
    expect(pwa, 'apps/desktop/vite.config.ts includes pwaPlugin()').toBeDefined();
    expect(app.define?.['__CAOTANG_PWA__'], 'the plugin defines __CAOTANG_PWA__ from the same check').toBe('true');
  });

  it('calls registerServiceWorker() from the app entry', () => {
    const main = readFileSync(join(repoRoot, 'apps/desktop/src/main.tsx'), 'utf8');
    expect(main, 'main.tsx imports registerServiceWorker').toContain("from './pwa/register.js'");
    expect(main, 'main.tsx calls registerServiceWorker()').toContain('registerServiceWorker();');
  });
});

/* -------------------------------------------------------------------------------------------------- the built output */

const fixtures: string[] = [];

async function buildFixture(mode: string, options: { readonly root?: string; readonly plugins?: readonly Plugin[] } = {}): Promise<string> {
  const fixture = mkdtempSync(join(tmpdir(), 'caotang-pwa-build-'));
  fixtures.push(fixture);
  writeFileSync(
    join(fixture, 'index.html'),
    '<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <title>Fixture</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/main.js"></script>\n  </body>\n</html>\n',
  );
  writeFileSync(join(fixture, 'main.js'), "document.getElementById('root').textContent = 'Fixture';\n");
  const outDir = join(fixture, `out-${mode}`);
  await build({
    configFile: false,
    root: fixture,
    base: '/app/',
    mode,
    logLevel: 'silent',
    plugins: [...(options.plugins ?? []), pwaPlugin({ root: options.root ?? repoRoot })],
    build: { outDir, emptyOutDir: true, minify: false },
  });
  return outDir;
}

afterEach(() => {
  for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
});

describe('the built output', () => {
  it('emits the manifest, the icons and the service worker beside index.html in the web build and links them', async () => {
    const outDir = await buildFixture('production');
    const html = readFileSync(join(outDir, 'index.html'), 'utf8');
    expect(html).toContain('<link rel="manifest" href="/app/manifest.webmanifest" />');
    expect(html).toContain('<meta name="theme-color" content="#2c5d8f" />');

    const manifest = JSON.parse(readFileSync(join(outDir, WEB_MANIFEST_FILE), 'utf8'));
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/app/');
    for (const icon of manifest.icons as Array<{ src: string; sizes: string }>) {
      const bytes = readFileSync(join(outDir, icon.src.slice('/app/'.length)));
      expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const size = icon.sizes.split('x').map(Number);
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual(size);
    }

    const worker = readFileSync(join(outDir, SERVICE_WORKER_FILE), 'utf8');
    expect(worker).toMatch(/const PWA_VERSION = "[0-9a-f]{12}";/u);
    const precache = JSON.parse(/const PWA_PRECACHE = (\[[\s\S]*?\]);/u.exec(worker)?.[1] ?? 'null') as string[];
    const integrity = JSON.parse(/const PWA_INTEGRITY = (\{[\s\S]*?\});/u.exec(worker)?.[1] ?? 'null') as Record<string, string>;
    expect(precache.length).toBeGreaterThan(2);
    for (const entry of precache) {
      expect(entry.startsWith('/app/')).toBe(true);
      // Every precached file is in the build, and it is the page, the manifest, an icon or a hashed asset — nothing else.
      expect(existsSync(join(outDir, entry.slice('/app/'.length))), entry).toBe(true);
      // The worker refuses a shell file that is not this build's, so its digest must be the one of the bytes emitted here.
      expect(integrity[entry], `${entry} has no digest in the worker`).toBe(integrityOf(readFileSync(join(outDir, entry.slice('/app/'.length)))));
      if (/^\/app\/(?:index\.html|manifest\.webmanifest|icons\/icon-(?:192|512|maskable-512)\.png)$/u.test(entry)) continue;
      expect(entry).toMatch(/^\/app\/assets\/[\w.-]+-[\w-]{8}\.(?:js|mjs|css|svg|wasm)$/u);
    }
    expect(precache.some((entry) => /index-[\w-]{8}\.js$/u.test(entry))).toBe(true);
    expect(precache.join(' ')).not.toMatch(/Noto|\.woff|\.bin|\.map/u);
  });

  it('takes its digests from the files as they are written, not from the bundle it was generated with', async () => {
    const marker = '\n/* rewritten after the bundle was generated */\n';
    const rewriteAfterBundle: Plugin = {
      name: 'test-rewrite-after-bundle',
      apply: 'build',
      writeBundle(outputOptions, bundle) {
        const key = Object.keys(bundle).find((name) => name.startsWith('assets/') && name.endsWith('.js'));
        if (key === undefined || outputOptions.dir === undefined) return;
        appendFileSync(join(outputOptions.dir, key), marker);
      },
    };
    const outDir = await buildFixture('production', { plugins: [rewriteAfterBundle] });
    const worker = readFileSync(join(outDir, SERVICE_WORKER_FILE), 'utf8');
    const precache = JSON.parse(/const PWA_PRECACHE = (\[[\s\S]*?\]);/u.exec(worker)?.[1] ?? 'null') as string[];
    const integrity = JSON.parse(/const PWA_INTEGRITY = (\{[\s\S]*?\});/u.exec(worker)?.[1] ?? 'null') as Record<string, string>;
    const rewritten = precache.find((entry) => readFileSync(join(outDir, entry.slice('/app/'.length)), 'utf8').endsWith(marker));
    expect(rewritten, 'the extra plugin rewrote a shell asset after the bundle was generated').toBeDefined();
    const bytes = readFileSync(join(outDir, (rewritten as string).slice('/app/'.length)));
    expect(integrity[rewritten as string]).toBe(integrityOf(bytes));
    const before = Buffer.from(bytes.toString('utf8').slice(0, bytes.length - marker.length), 'utf8');
    expect(integrity[rewritten as string], 'a digest taken from the bundle would be the one of the file before the rewrite').not.toBe(integrityOf(before));
  });

  it('gives a new worker when only an icon changes', async () => {
    const iconRoot = mkdtempSync(join(tmpdir(), 'caotang-pwa-icons-'));
    fixtures.push(iconRoot);
    mkdirSync(join(iconRoot, 'apps/desktop/src/pwa'), { recursive: true });
    const document = JSON.parse(readFileSync(join(repoRoot, 'apps/desktop/src/pwa/icons.json'), 'utf8')) as { icons: Record<string, string> };
    const bytes = Buffer.from(document.icons['icon-192.png'], 'base64');
    bytes[Math.floor(bytes.length / 2)] ^= 0xff;
    document.icons['icon-192.png'] = bytes.toString('base64');
    writeFileSync(join(iconRoot, 'apps/desktop/src/pwa/icons.json'), JSON.stringify(document));
    copyFileSync(join(repoRoot, 'apps/desktop/src/pwa/service-worker.js'), join(iconRoot, 'apps/desktop/src/pwa/service-worker.js'));

    const version = (outDir: string): string =>
      /const PWA_VERSION = "([0-9a-f]{12})";/u.exec(readFileSync(join(outDir, SERVICE_WORKER_FILE), 'utf8'))?.[1] ?? '';
    const asBuilt = await buildFixture('production');
    const withNewIcon = await buildFixture('production', { root: iconRoot });
    expect(version(withNewIcon)).not.toBe(version(asBuilt));
  });

  it.each(['mobile', 'native-account'])('emits no manifest, no worker and no manifest link in the %s build', async (mode) => {
    const outDir = await buildFixture(mode);
    expect(readdirSync(outDir)).not.toContain(WEB_MANIFEST_FILE);
    expect(readdirSync(outDir)).not.toContain(SERVICE_WORKER_FILE);
    expect(existsSync(join(outDir, 'icons'))).toBe(false);
    const html = readFileSync(join(outDir, 'index.html'), 'utf8');
    expect(html).not.toContain('rel="manifest"');
    expect(html).not.toContain('theme-color');
  });
});
