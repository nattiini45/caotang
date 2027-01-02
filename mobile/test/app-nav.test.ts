import { describe, expect, it } from 'vitest';

import { BACK_EVENT, NAV_PATHS, checkNavPath } from '../src/app-nav.js';

describe('checkNavPath', () => {
  it('moves between the two documents the app ships', () => {
    for (const path of NAV_PATHS) expect(checkNavPath(path), path).toEqual({ ok: true, path });
  });

  it('refuses anything else, a remote address above all', () => {
    for (const path of ['/account/studio.html', 'https://caotang.app/', '//caotang.app/', '/index.html?x=1', 'index.html', '', null, 1]) {
      expect(checkNavPath(path), String(path)).toEqual({ ok: false, code: 'invalid-path' });
    }
  });

  it('names the back event once', () => {
    expect(BACK_EVENT).toBe('back');
  });
});
