/**
 * The installable web app (docs/architecture/mobile.md §7): a web app manifest, its icons, and a service worker that
 * precaches the hashed app shell and nothing else.
 *
 * Emitted by the web build only. The Capacitor build (`--mode mobile`) and the desktop account build (`--mode
 * native-account`) ship their assets inside the app, so in those modes this plugin emits no manifest, no icons and no
 * worker, leaves index.html alone, and defines __CAOTANG_PWA__ false so the page's registration is a no-op there too. The
 * mode check lives here, not in a hand edit of the config.
 *
 * The service worker's rules (decisions.md, 2026-10-22): same-origin; the cache holds the hashed shell listed here and
 * nothing else — never provider, MCP or project data, key material, or the CJK and emoji font files; an update path (the
 * versioned cache name and the page's notice) and a kill path (the page's unregister path and the worker's own kill
 * message); no wider CSP (index.html gains only a link and a theme-color meta tag). The worker is emitted with the digest
 * of every shell file, so an install that downloads anything but this build's shell fails instead of replacing a working
 * one, and with its own scope in every cache name, so two deployments on one origin never delete each other's shell.
 *
 * The icons are decoded from apps/desktop/src/pwa/icons.json, base64 text rasterised from site/favicon.svg by
 * apps/desktop/src/pwa/rasterise-icons.mjs: a binary file under apps/ is refused by test/searchable-sources.test.ts.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The manifest's file, beside index.html. */
export const WEB_MANIFEST_FILE = 'manifest.webmanifest';

/** The service worker's file, beside index.html. Relative to the scope so one build serves any CAOTANG_BASE. */
export const SERVICE_WORKER_FILE = 'sw.js';

/** The versioned cache name's prefix; apps/desktop/src/pwa/rules.ts keeps the same prefix for the page's kill path. */
export const PWA_CACHE_PREFIX = 'caotang-shell-';

/** The query that asks for the unregister path; apps/desktop/src/pwa/rules.ts keeps the same pair for the page. */
export const PWA_KILL_PARAM = 'pwa';
export const PWA_KILL_VALUE = 'off';

/** The builds that ship inside an app and register no service worker and no manifest. */
export const PWA_NON_WEB_MODES = ['mobile', 'native-account'];

/** The compile-time flag the app's registration reads; true in the web build only. */
export const PWA_DEFINE = '__CAOTANG_PWA__';

/** The icon files the manifest names, as emitted paths. */
export const PWA_ICON_FILES = ['icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png'];

const BRAND = { background: '#faf9f6', theme: '#2c5d8f' };
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** A hashed build asset: the only kind of file the shell may name besides the built page, manifest and icons. */
const HASHED_ASSET = /^assets\/[\w.-]+-[\w-]{8}\.(?:js|mjs|css|svg|wasm)$/;
/** Never part of the shell, whatever an HTML file names: the CJK and emoji font files, their maps and their tables. */
const NEVER_PRECACHED = /\.(?:woff2?|ttf|otf|bin|map)$|noto/i;

const DEFAULT_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** True for a build mode that carries the installable web app: every mode but the two app builds. */
export function isWebAppMode(mode) {
  return !PWA_NON_WEB_MODES.includes(mode);
}

/** True when this build emits the manifest, the icons and the service worker and defines __CAOTANG_PWA__ true. */
export function pwaEnabled(env) {
  return env.command === 'build' && isWebAppMode(env.mode);
}

/** The base path as a leading-and-trailing-slash directory, so every URL below is absolute under it. */
export function normaliseBase(base) {
  const trimmed = base.trim();
  const leading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return leading.endsWith('/') ? leading : `${leading}/`;
}

/** The web app manifest of the web build: the existing icon set, display standalone, and a start URL under CAOTANG_BASE. */
export function webManifest({ base }) {
  const root = normaliseBase(base);
  const at = (file) => `${root}${file}`;
  return {
    name: 'Caotang',
    short_name: 'Caotang',
    description: 'A local-first writing studio for long-form work.',
    id: root,
    start_url: root,
    scope: root,
    display: 'standalone',
    background_color: BRAND.background,
    theme_color: BRAND.theme,
    icons: [
      { src: at('icons/icon-192.png'), sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: at('icons/icon-512.png'), sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: at('icons/icon-maskable-512.png'), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}

/** Adds the manifest link and the standalone theme colour to index.html; nothing else in the page changes. */
export function injectManifestLink(html, base) {
  const root = normaliseBase(base);
  const at = html.indexOf('</head>');
  if (at === -1) throw new Error('index.html has no </head>, so the web app manifest link has nowhere to go.');
  const lineStart = html.lastIndexOf('\n', at) + 1;
  const indent = `${html.slice(lineStart, at)}  `;
  const tags = [`<link rel="manifest" href="${root}${WEB_MANIFEST_FILE}" />`, `<meta name="theme-color" content="${BRAND.theme}" />`];
  const block = tags.map((tag) => `${indent}${tag}\n`).join('');
  return html.slice(0, lineStart) + block + html.slice(lineStart);
}

/** The hrefs of the app's entry scripts, preloaded modules, stylesheets and icon link in a built index.html, in order. */
function htmlAssetHrefs(html) {
  const hrefs = [];
  for (const match of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) hrefs.push(match[1]);
  for (const match of html.matchAll(/<link\b[^>]*>/g)) {
    const tag = match[0];
    const rel = /\brel="([^"]*)"/.exec(tag)?.[1] ?? '';
    if (!/^(?:modulepreload|stylesheet|icon)$/.test(rel)) continue;
    const href = /\bhref="([^"]+)"/.exec(tag)?.[1];
    if (href !== undefined) hrefs.push(href);
  }
  return hrefs;
}

/**
 * The service worker's precache list: the built page, the manifest, the icons and the hashed shell assets index.html
 * names, and nothing else. Throws when something outside the shell is named — a font file, a source map, an unhashed
 * asset, or a file the build did not emit — so a wider cache fails the build rather than shipping.
 */
export function shellPrecache({ html, files, base }) {
  const root = normaliseBase(base);
  const emitted = new Set(files);
  const shell = new Set([`${root}index.html`, `${root}${WEB_MANIFEST_FILE}`, ...PWA_ICON_FILES.map((file) => `${root}${file}`)]);
  for (const href of htmlAssetHrefs(html)) {
    const key = href.startsWith(root) ? href.slice(root.length) : undefined;
    if (key === undefined || !key.startsWith('assets/')) {
      throw new Error(`The web app shell was about to precache ${href}, which is not a hashed asset under ${root}assets/.`);
    }
    if (NEVER_PRECACHED.test(key)) {
      throw new Error(`The web app shell was about to precache ${href}, which is never cached: no font file, emoji table or source map belongs in the shell.`);
    }
    if (!HASHED_ASSET.test(key)) {
      throw new Error(`The web app shell was about to precache ${href}, which is not a hashed build asset.`);
    }
    if (!emitted.has(key)) throw new Error(`index.html names ${href}, which the build did not emit.`);
    shell.add(`${root}${key}`);
  }
  return [`${root}index.html`, `${root}${WEB_MANIFEST_FILE}`, ...[...shell].filter((entry) => entry !== `${root}index.html` && entry !== `${root}${WEB_MANIFEST_FILE}`).sort()];
}

/**
 * The build's version: a digest of the precache list, the manifest, the built page's bytes and the icons' bytes, so a
 * change to any of them — including an edit to index.html that leaves every href and the manifest alone, or a replaced
 * icon that leaves sw.js otherwise identical — gives a new versioned cache name.
 */
export function precacheVersion({ precache, manifest, html, icons }) {
  return createHash('sha256').update(JSON.stringify({ precache, manifest, html, icons })).digest('hex').slice(0, 12);
}

/** The digest of a file's bytes in the form a Request's integrity attribute takes. */
export function integrityOf(bytes) {
  return `sha256-${createHash('sha256').update(bytes).digest('base64')}`;
}

/**
 * The shell's integrity metadata: every precached path with the digest of the bytes this build emits for it, so the worker
 * can refuse a file that is not the one it was built with. Throws when a shell entry has no bytes behind it.
 */
export function shellIntegrity({ precache, sources }) {
  const integrity = {};
  for (const path of precache) {
    const bytes = sources.get(path);
    if (bytes === undefined) throw new Error(`The web app shell has no bytes for ${path}, so its digest cannot be emitted.`);
    integrity[path] = integrityOf(bytes);
  }
  return integrity;
}

/** The PNG bytes of the icons, decoded from the base64 source beside the worker; a missing or non-PNG icon throws. */
export function readIcons(root = DEFAULT_ROOT) {
  const document = JSON.parse(readFileSync(join(root, 'apps/desktop/src/pwa/icons.json'), 'utf8'));
  const icons = new Map();
  for (const file of PWA_ICON_FILES) {
    const name = file.slice('icons/'.length);
    const encoded = document.icons?.[name];
    if (typeof encoded !== 'string') throw new Error(`${file} has no entry in apps/desktop/src/pwa/icons.json: run node apps/desktop/src/pwa/rasterise-icons.mjs --write.`);
    const bytes = Buffer.from(encoded, 'base64');
    if (!PNG_SIGNATURE.every((byte, at) => bytes[at] === byte)) throw new Error(`${file} in apps/desktop/src/pwa/icons.json is not a PNG.`);
    icons.set(file, bytes);
  }
  return icons;
}

/**
 * The built sw.js: the committed worker source with this build's constants in front of it — the cache prefix, the version
 * and the digests of the shell files, the precache list, the shell page, the start URL and the kill query.
 */
export function renderServiceWorker({ precache, base, version, integrity, root = DEFAULT_ROOT }) {
  const rootBase = normaliseBase(base);
  const source = readFileSync(join(root, 'apps/desktop/src/pwa/service-worker.js'), 'utf8');
  const header = [
    '/* Generated by tools/vite-plugin-pwa.mjs from apps/desktop/src/pwa/service-worker.js. Do not edit the built sw.js. */',
    `const PWA_CACHE_PREFIX = ${JSON.stringify(PWA_CACHE_PREFIX)};`,
    `const PWA_VERSION = ${JSON.stringify(version)};`,
    `const PWA_PRECACHE = ${JSON.stringify(precache, null, 2)};`,
    `const PWA_INTEGRITY = ${JSON.stringify(integrity, null, 2)};`,
    `const PWA_SHELL_HTML = ${JSON.stringify(`${rootBase}index.html`)};`,
    `const PWA_START_URL = ${JSON.stringify(rootBase)};`,
    `const PWA_KILL_PARAM = ${JSON.stringify(PWA_KILL_PARAM)};`,
    `const PWA_KILL_VALUE = ${JSON.stringify(PWA_KILL_VALUE)};`,
  ].join('\n');
  return `${header}\n\n${source}`;
}

/** The Vite plugin: manifest, icons, service worker and the page's flag, in the web build only. */
export function pwaPlugin({ root = DEFAULT_ROOT } = {}) {
  let enabled = false;
  let base = '/';
  /** The shell this build precaches, kept from the bundle until the files are on disk. */
  let shell = null;
  return {
    name: 'caotang-pwa',
    enforce: 'post',
    config(_config, env) {
      enabled = pwaEnabled(env);
      return { define: { [PWA_DEFINE]: JSON.stringify(enabled) } };
    },
    configResolved(config) {
      base = normaliseBase(config.base);
      enabled = config.command === 'build' && isWebAppMode(config.mode);
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return enabled ? injectManifestLink(html, base) : html;
      },
    },
    generateBundle(_options, bundle) {
      if (!enabled) return;
      const page = bundle['index.html'];
      if (page === undefined || page.type !== 'asset') throw new Error('The web app manifest needs the built index.html, and the bundle has none.');
      const html = typeof page.source === 'string' ? page.source : Buffer.from(page.source).toString('utf8');
      const emitted = Object.keys(bundle);
      const manifest = webManifest({ base });
      const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
      const precache = shellPrecache({ html, files: [...emitted, ...PWA_ICON_FILES, WEB_MANIFEST_FILE], base });
      const icons = readIcons(root);
      const iconDigests = Object.fromEntries(PWA_ICON_FILES.map((file) => [file, integrityOf(icons.get(file))]));
      const version = precacheVersion({ precache, manifest: manifestText, html, icons: iconDigests });
      for (const file of PWA_ICON_FILES) this.emitFile({ type: 'asset', fileName: file, source: icons.get(file) });
      this.emitFile({ type: 'asset', fileName: WEB_MANIFEST_FILE, source: manifestText });
      shell = { precache, version };
    },
    writeBundle(options) {
      if (!enabled || shell === null) return;
      // The digests are taken from the files as they are written. A chunk's code can still change after the bundle was
      // generated — this build's own output rewrites four of its largest chunks — so a digest taken from the bundle would
      // refuse the shell the browser actually downloads. The worker is written here, with the bytes it will be served.
      const sources = new Map();
      for (const path of shell.precache) sources.set(path, readFileSync(join(options.dir, path.slice(base.length))));
      const integrity = shellIntegrity({ precache: shell.precache, sources });
      writeFileSync(join(options.dir, SERVICE_WORKER_FILE), renderServiceWorker({ precache: shell.precache, base, version: shell.version, integrity, root }));
    },
  };
}
