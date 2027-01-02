/** Types for tools/vite-plugin-pwa.mjs, shared by the Vite config and the tests. */
import type { Plugin } from 'vite';

export const WEB_MANIFEST_FILE: string;
export const SERVICE_WORKER_FILE: string;
export const PWA_CACHE_PREFIX: string;
export const PWA_KILL_PARAM: string;
export const PWA_KILL_VALUE: string;
export const PWA_NON_WEB_MODES: readonly string[];
export const PWA_DEFINE: string;
export const PWA_ICON_FILES: readonly string[];

export interface WebManifestIcon {
  readonly src: string;
  readonly sizes: string;
  readonly type: string;
  readonly purpose: 'any' | 'maskable';
}

export interface WebManifest {
  readonly name: string;
  readonly short_name: string;
  readonly description: string;
  readonly id: string;
  readonly start_url: string;
  readonly scope: string;
  readonly display: 'standalone';
  readonly background_color: string;
  readonly theme_color: string;
  readonly icons: readonly WebManifestIcon[];
}

/** True for a build mode that carries the installable web app: every mode but the two app builds. */
export function isWebAppMode(mode: string): boolean;

/** True when this build emits the manifest, the icons and the service worker and defines __CAOTANG_PWA__ true. */
export function pwaEnabled(env: { readonly command: string; readonly mode: string }): boolean;

/** The base path as a leading-and-trailing-slash directory. */
export function normaliseBase(base: string): string;

/** The web app manifest of the web build. */
export function webManifest(options: { readonly base: string }): WebManifest;

/** Adds the manifest link and the theme-color meta tag before </head>; throws when the page has no </head>. */
export function injectManifestLink(html: string, base: string): string;

/** The precache list: the built page, manifest, icons and the hashed shell assets index.html names, and nothing else. */
export function shellPrecache(options: { readonly html: string; readonly files: readonly string[]; readonly base: string }): string[];

/** The build's version: a digest of the precache list, the manifest, the built page's bytes and the icons' bytes. */
export function precacheVersion(options: {
  readonly precache: readonly string[];
  readonly manifest: string;
  readonly html: string;
  readonly icons: Readonly<Record<string, string>>;
}): string;

/** The digest of a file's bytes in the form a Request's integrity attribute takes. */
export function integrityOf(bytes: string | Buffer | Uint8Array): string;

/** The shell's integrity metadata: every precached path with the digest of the bytes this build emits for it. */
export function shellIntegrity(options: {
  readonly precache: readonly string[];
  readonly sources: ReadonlyMap<string, string | Buffer | Uint8Array>;
}): Record<string, string>;

/** The PNG bytes of the icons, by emitted path; throws when one is missing or not a PNG. */
export function readIcons(root?: string): Map<string, Buffer>;

/** The built sw.js: the committed worker source with this build's constants in front of it. */
export function renderServiceWorker(options: {
  readonly precache: readonly string[];
  readonly base: string;
  readonly version: string;
  readonly integrity: Readonly<Record<string, string>>;
  readonly root?: string;
}): string;

/** The Vite plugin: manifest, icons, service worker and the page's flag, in the web build only. */
export function pwaPlugin(options?: { readonly root?: string }): Plugin;
