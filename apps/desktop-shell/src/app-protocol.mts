/**
 * What the desktop shell's `app://` handler serves as the web build's installable-app files (mobile.md §7): the manifest
 * and the three icons index.html's manifest link names, so the link does not 404 on app://caotang/. The service worker
 * (`sw.js`) is never among them: the shell's origin registers none. The handler asks this only for the studio build,
 * never the account build.
 */

/** The web build's installable-app files, as emitted beside index.html. */
const WEB_APP_FILE = /^(?:manifest\.webmanifest|icons\/icon-(?:192|512|maskable-512)\.png)$/;

/** True only for the web build's manifest and its three icons: never `sw.js`, `index.html`, a `..` path, an absolute path or a directory. */
export function isWebAppFile(path: string): boolean {
  return WEB_APP_FILE.test(path);
}
