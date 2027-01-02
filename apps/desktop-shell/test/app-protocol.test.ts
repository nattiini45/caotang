/**
 * The desktop shell's `app://` handler serves the web build's installable-app files so index.html's manifest link does not
 * 404 (mobile.md §7), and refuses the service worker: the shell's origin registers none. The allowlist is pure, so this
 * pins it without an Electron launch.
 */
import { describe, expect, it } from 'vitest';

import { isWebAppFile } from '../src/app-protocol.mjs';

describe('the `app://` handler\'s installable-app file allowlist', () => {
  it('serves the manifest and the three icons of the web build', () => {
    for (const path of ['manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png']) {
      expect(isWebAppFile(path), path).toBe(true);
    }
  });

  it('refuses the service worker, the page, a traversal, an absolute path and a directory', () => {
    for (const path of [
      'sw.js',
      'index.html',
      '../manifest.webmanifest',
      'icons/../manifest.webmanifest',
      '/manifest.webmanifest',
      'icons/',
      'icons',
      'icons/icon-1024.png',
    ]) {
      expect(isWebAppFile(path), path).toBe(false);
    }
  });
});
