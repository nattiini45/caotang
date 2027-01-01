/**
 * The installable web app (docs/architecture/mobile.md §7): its manifest, its service worker and the rules the worker keeps.
 *
 * The worker is run as shipped: the same source the build emits, in a node:vm context with a stand-in ServiceWorkerGlobalScope
 * and a Map-backed CacheStorage. The stand-in is not a browser: it says what the worker's own handlers do with the cache and
 * with the network, not what Chromium's CacheStorage does with headers, ranges or quota. It covers the planted-cache rule: a
 * project file, a provider response and a font URL are put in the cache beside the shell, and the test fails if the worker
 * keeps or serves any of them.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { i18n } from '@lingui/core';
import { build, resolveConfig } from 'vite';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  injectManifestLink,
  isWebAppMode,
  normaliseBase,
  PWA_CACHE_PREFIX as PLUGIN_CACHE_PREFIX,
  PWA_ICON_FILES,
  pwaEnabled,
  pwaPlugin,
  precacheVersion,
  renderServiceWorker,
  SERVICE_WORKER_FILE,
  shellPrecache,
  WEB_MANIFEST_FILE,
  webManifest,
} from '../tools/vite-plugin-pwa.mjs';
import {
  controllerChangeShowsNotice,
  installedShowsNotice,
  PWA_CACHE_PREFIX,
  PWA_WORKER_FILE,
  pwaIsKilledByUrl,
} from '../apps/desktop/src/pwa/rules.js';
import { killServiceWorker, registerServiceWorker } from '../apps/desktop/src/pwa/register.js';
import { showUpdateNotice } from '../apps/desktop/src/pwa/notice.js';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const ORIGIN = 'https://caotang.app';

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

  it('agrees with the page on the cache prefix and the worker file', () => {
    expect(PWA_CACHE_PREFIX).toBe(PLUGIN_CACHE_PREFIX);
    expect(PWA_WORKER_FILE).toBe(SERVICE_WORKER_FILE);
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

  it('gives a new version when the shell, the manifest or the built page changes', () => {
    const a = {
      precache: ['/index.html', '/assets/index-AAAAAAAA.js'],
      manifest: '{"name":"Caotang"}',
      html: '<!doctype html><title>Caotang</title>',
    };
    expect(precacheVersion(a)).toMatch(/^[0-9a-f]{12}$/u);
    expect(precacheVersion(a)).toBe(precacheVersion({ ...a }));
    expect(precacheVersion({ ...a, precache: ['/index.html', '/assets/index-BBBBBBBB.js'] })).not.toBe(precacheVersion(a));
    expect(precacheVersion({ ...a, manifest: '{"name":"Caotang","display":"standalone"}' })).not.toBe(precacheVersion(a));
    // A page edit that leaves every href and the manifest alone, such as a CSP tightening, still gives a new cache name.
    const tightened = '<!doctype html><title>Caotang</title><meta http-equiv="Content-Security-Policy" content="default-src \'self\'">';
    expect(precacheVersion({ ...a, html: tightened })).not.toBe(precacheVersion(a));
  });
});

/* ------------------------------------------------------------------------------------------------- service worker harness */

interface FakeResponse {
  readonly url: string;
  readonly from: 'cache' | 'network';
}

interface FetchOutcome {
  readonly response: FakeResponse;
}

/** Runs the emitted worker source in a node:vm context against a Map-backed CacheStorage and a recording fetch. */
function workerHarness(source: string, options: { existing?: Record<string, string[]>; installGate?: Promise<void>; failInstall?: boolean } = {}) {
  const listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  const stores = new Map<string, Map<string, FakeResponse>>();
  for (const [name, urls] of Object.entries(options.existing ?? {})) {
    stores.set(name, new Map(urls.map((url) => [url, { url, from: 'cache' }])));
  }
  const networkFetches: string[] = [];
  /** Every request handed to cache.addAll, in order, as the worker passed it (a Request or a URL string). */
  const addCalls: Array<Array<Request | string>> = [];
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
        async addAll(requests: Array<Request | string>) {
          addCalls.push([...requests]);
          // With an installGate the install is held in flight across the kill sweep; when it completes it puts the
          // cache back, as an addAll that was still running can recreate a cache the sweep just deleted.
          if (options.failInstall === true) throw new Error('The install could not fetch the shell.');
          await options.installGate;
          if (!stores.has(name)) stores.set(name, store);
          for (const request of requests) {
            const url = urlOf(request);
            store.set(url, { url, from: 'cache' as const });
          }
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
    async delete(name: string) {
      return stores.delete(name);
    },
    async match(request: string | { url: string }, matchOptions?: { cacheName?: string }) {
      const url = urlOf(request);
      if (matchOptions?.cacheName !== undefined) return stores.get(matchOptions.cacheName)?.get(url);
      for (const store of stores.values()) {
        const hit = store.get(url);
        if (hit !== undefined) return hit;
      }
      return undefined;
    },
  };
  const self = {
    location: { origin: ORIGIN, href: `${ORIGIN}/app/sw.js` },
    registration: { scope: `${ORIGIN}/app/`, unregister: async () => ((counters.unregistered = true), true) },
    clients: { claim: async () => (counters.claimed += 1) },
    skipWaiting: async () => (counters.skipWaiting += 1),
    addEventListener(type: string, listener: (event: Record<string, unknown>) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
  };
  runInNewContext(source, {
    self,
    caches,
    Request,
    URL,
    fetch: async (request: string | { url: string }): Promise<FakeResponse> => {
      const url = urlOf(request);
      networkFetches.push(url);
      return { url, from: 'network' };
    },
  });

  async function dispatch(type: string, fields: Record<string, unknown> = {}): Promise<FetchOutcome | undefined> {
    const pending: Promise<unknown>[] = [];
    let responded: Promise<unknown> | undefined;
    const event = {
      ...fields,
      waitUntil: (promise: Promise<unknown>) => void pending.push(promise),
      respondWith: (promise: Promise<unknown>) => void (responded = promise),
    };
    for (const listener of listeners.get(type) ?? []) listener(event);
    await Promise.all(pending);
    return responded === undefined ? undefined : { response: (await responded) as FakeResponse };
  }

  return {
    stores,
    networkFetches,
    addCalls,
    counters,
    cacheNames: () => [...stores.keys()].sort(),
    entries: (name: string) => [...(stores.get(name)?.keys() ?? [])].sort(),
    plant: (name: string, url: string) => void storeOf(name).set(url, { url, from: 'cache' }),
    install: () => dispatch('install'),
    activate: () => dispatch('activate'),
    message: (data: unknown) => dispatch('message', { data }),
    request: (url: string, mode = 'cors', method = 'GET') => dispatch('fetch', { request: { url, method, mode } }),
  };
}

/* --------------------------------------------------------------------------------------------------- the worker's rules */

const BASE_PRECACHE = ['/index.html', '/manifest.webmanifest', '/icons/icon-192.png', '/assets/index-D16l3i8e.js'];
const WORKER_V1 = renderServiceWorker({ precache: BASE_PRECACHE, base: '/', version: 'v1', root: repoRoot });
const SHELL_CACHE_V1 = `${PWA_CACHE_PREFIX}v1`;
const absolute = (path: string): string => `${ORIGIN}${path}`;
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

  it('requests every precached file with cache reload, so an HTTP-cached old page cannot enter a new build\'s cache', async () => {
    const harness = workerHarness(WORKER_V1);
    await harness.install();
    expect(harness.addCalls).toHaveLength(1);
    const requests = harness.addCalls[0] ?? [];
    expect(requests.map((request) => (typeof request === 'string' ? request : request.url))).toEqual(BASE_PRECACHE.map(absolute));
    for (const request of requests) {
      expect(request, 'addAll was handed a bare URL string, not a reload Request').toBeInstanceOf(Request);
      expect((request as Request).cache).toBe('reload');
    }
    // The cache still holds exactly the shell, by URL, as the Request objects asked.
    expect(harness.entries(SHELL_CACHE_V1)).toEqual(shellEntries());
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
    expect((await harness.request(absolute('/assets/index-D16l3i8e.js')))?.response).toEqual({ url: absolute('/assets/index-D16l3i8e.js'), from: 'cache' });
  });

  it('serves the shell from the cache and leaves every other same-origin request to the network', async () => {
    const harness = workerHarness(WORKER_V1);
    await harness.install();
    await harness.activate();

    const shellAsset = await harness.request(absolute('/assets/index-D16l3i8e.js'));
    expect(shellAsset?.response).toEqual({ url: absolute('/assets/index-D16l3i8e.js'), from: 'cache' });
    const navigation = await harness.request(absolute('/'), 'navigate');
    expect(navigation?.response).toEqual({ url: absolute('/index.html'), from: 'cache' });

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
    const outcome = await harness.request(absolute('/assets/index-D16l3i8e.js'));
    expect(outcome?.response).toEqual({ url: absolute('/assets/index-D16l3i8e.js'), from: 'network' });
    expect(harness.networkFetches).toEqual([absolute('/assets/index-D16l3i8e.js')]);
  });

  it('carries the build version in the cache name and deletes the previous version on activate', async () => {
    const v2 = ['/index.html', '/manifest.webmanifest', '/icons/icon-192.png', '/assets/index-EEEEEEEE.js'];
    const worker = renderServiceWorker({ precache: v2, base: '/', version: 'v2', root: repoRoot });
    const harness = workerHarness(worker, { existing: { [SHELL_CACHE_V1]: [absolute('/index.html'), absolute('/assets/index-D16l3i8e.js')], 'unrelated-cache': ['https://elsewhere.example/x'] } });
    await harness.activate();
    expect(harness.cacheNames()).toEqual([`${PWA_CACHE_PREFIX}v2`, 'unrelated-cache']);
    expect(harness.entries(SHELL_CACHE_V1)).toEqual([]);
    expect(harness.entries('unrelated-cache')).toEqual(['https://elsewhere.example/x']);
  });

  it('unregisters itself and deletes its caches on the page\'s kill message', async () => {
    const harness = workerHarness(WORKER_V1, { existing: { 'unrelated-cache': ['https://elsewhere.example/x'] } });
    await harness.install();
    await harness.message({ type: 'caotang-pwa-kill' });
    expect(harness.counters.unregistered).toBe(true);
    expect(harness.cacheNames()).toEqual(['unrelated-cache']);
    // Any other message is ignored.
    const other = workerHarness(WORKER_V1);
    await other.message({ type: 'something-else' });
    expect(other.counters.unregistered).toBe(false);
  });

  it('sweeps the shell after an install that was already in flight finishes, not while its addAll can still put the cache back', async () => {
    let releaseInstalling!: () => void;
    const installGate = new Promise<void>((resolve) => (releaseInstalling = resolve));
    const harness = workerHarness(WORKER_V1, { installGate });
    const installing = harness.install();
    const killing = harness.message({ type: 'caotang-pwa-kill' });
    // Let the kill handler do everything it can while the install's addAll is still running.
    await settle();
    releaseInstalling();
    await Promise.all([installing, killing]);
    expect(harness.counters.unregistered).toBe(true);
    expect(harness.cacheNames()).toEqual([]);
  });

  it('still unregisters and sweeps when the install it was waiting on failed', async () => {
    const harness = workerHarness(WORKER_V1, { failInstall: true });
    await harness.install().catch(() => undefined);
    await harness.message({ type: 'caotang-pwa-kill' });
    expect(harness.counters.unregistered).toBe(true);
    expect(harness.cacheNames()).toEqual([]);
  });

  it('names the shell html and the start URL under the base it was built with', async () => {
    const under = renderServiceWorker({ precache: ['/app/index.html', '/app/assets/index-D16l3i8e.js'], base: '/app/', version: 'v1', root: repoRoot });
    const harness = workerHarness(under);
    await harness.install();
    await harness.activate();
    expect(harness.entries(`${PWA_CACHE_PREFIX}v1`)).toEqual([absolute('/app/index.html'), absolute('/app/assets/index-D16l3i8e.js')].sort());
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

  postMessage(message: unknown): void {
    this.messages.push(message);
  }
}

class FakeRegistration extends FakeEventTarget {
  active: FakeWorker | null = null;
  waiting: FakeWorker | null = null;
  installing: FakeWorker | null = null;
  unregistered = false;

  async unregister(): Promise<boolean> {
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

  async getRegistrations(): Promise<readonly FakeRegistration[]> {
    return this.registrations;
  }
}

class FakeCacheStorage {
  private readonly present: Set<string>;
  readonly deleted: string[] = [];

  constructor(names: readonly string[] = []) {
    this.present = new Set(names);
  }

  async keys(): Promise<string[]> {
    return [...this.present];
  }

  async delete(name: string): Promise<boolean> {
    this.deleted.push(name);
    return this.present.delete(name);
  }

  add(name: string): void {
    this.present.add(name);
  }

  names(): string[] {
    return [...this.present].sort();
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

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
      expect(waiting.messages).toEqual([{ type: 'caotang-pwa-skip-waiting' }]);
      expect(page.reloads(), 'Reload must wait for the new worker to activate').toBe(0);
      expect(findNotice(page.doc), 'the notice closes when Reload is pressed').toBeUndefined();
      page.container.dispatch('controllerchange');
      expect(page.reloads()).toBe(1);
      expect(findNotice(page.doc), 'the switch itself must not raise a second notice').toBeUndefined();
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

    it('kills every worker and cache when the page is opened with pwa=off', async () => {
      const registration = new FakeRegistration();
      const active = new FakeWorker();
      const waiting = new FakeWorker();
      const installing = new FakeWorker();
      registration.active = active;
      registration.waiting = waiting;
      registration.installing = installing;
      const page = primePage({ search: '?pwa=off' });
      page.container.registrations.push(registration);
      page.cacheStorage.add('caotang-shell-v1');
      page.cacheStorage.add('unrelated-cache');
      registerServiceWorker();
      await settle();
      expect(page.container.registered, 'pwa=off must not register a new worker').toEqual([]);
      expect(registration.unregistered).toBe(true);
      expect(active.messages).toEqual([{ type: 'caotang-pwa-kill' }]);
      expect(waiting.messages).toEqual([{ type: 'caotang-pwa-kill' }]);
      expect(installing.messages, 'an install in flight can still recreate the cache after the page sweep').toEqual([
        { type: 'caotang-pwa-kill' },
      ]);
      expect(page.cacheStorage.deleted).toEqual(['caotang-shell-v1']);
      expect(page.cacheStorage.names()).toEqual(['unrelated-cache']);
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
      page.cacheStorage.add('caotang-shell-v2');
      await killServiceWorker();
      expect(active.messages).toEqual([{ type: 'caotang-pwa-kill' }]);
      expect(waiting.messages).toEqual([{ type: 'caotang-pwa-kill' }]);
      expect(installing.messages).toEqual([{ type: 'caotang-pwa-kill' }]);
      expect(registration.unregistered).toBe(true);
      expect(page.cacheStorage.deleted).toEqual(['caotang-shell-v2']);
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

async function buildFixture(mode: string): Promise<string> {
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
    plugins: [pwaPlugin({ root: repoRoot })],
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
    expect(worker).toMatch(/const PWA_CACHE_NAME = "caotang-shell-[0-9a-f]{12}";/u);
    const precache = JSON.parse(/const PWA_PRECACHE = (\[[\s\S]*?\]);/u.exec(worker)?.[1] ?? 'null') as string[];
    expect(precache.length).toBeGreaterThan(2);
    for (const entry of precache) {
      expect(entry.startsWith('/app/')).toBe(true);
      // Every precached file is in the build, and it is the page, the manifest, an icon or a hashed asset — nothing else.
      expect(existsSync(join(outDir, entry.slice('/app/'.length))), entry).toBe(true);
      if (/^\/app\/(?:index\.html|manifest\.webmanifest|icons\/icon-(?:192|512|maskable-512)\.png)$/u.test(entry)) continue;
      expect(entry).toMatch(/^\/app\/assets\/[\w.-]+-[\w-]{8}\.(?:js|mjs|css|svg|wasm)$/u);
    }
    expect(precache.some((entry) => /index-[\w-]{8}\.js$/u.test(entry))).toBe(true);
    expect(precache.join(' ')).not.toMatch(/Noto|\.woff|\.bin|\.map/u);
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
