import { describe, expect, it } from 'vitest';

import { checkExternalUrl } from '../src/external-link.js';

describe('checkExternalUrl', () => {
  it('opens a web address', () => {
    expect(checkExternalUrl('https://caotang.app/privacy')).toEqual({ ok: true, url: 'https://caotang.app/privacy' });
    expect(checkExternalUrl('http://example.test/')).toEqual({ ok: true, url: 'http://example.test/' });
  });

  it('refuses a scheme that is not a web page, credentials and an over-long address', () => {
    for (const input of ['javascript:alert(1)', 'file:///etc/passwd', 'intent://x#Intent;end', 'data:text/html,<b>', 'https://u:p@example.test/', `https://example.test/${'a'.repeat(2048)}`, '', null, 3]) {
      expect(checkExternalUrl(input), String(input)).toEqual({ ok: false, code: 'invalid-url' });
    }
  });

  it('refuses an address with surrounding whitespace rather than trimming it, as the plugin does', () => {
    for (const input of [' https://caotang.app/privacy', 'https://caotang.app/privacy ', '\nhttps://caotang.app/']) {
      expect(checkExternalUrl(input), JSON.stringify(input)).toEqual({ ok: false, code: 'invalid-url' });
    }
  });

  it('refuses a credential delimiter with no user, a single-slash scheme and a port outside the usable range', () => {
    for (const input of [
      'https://@host/x',
      'https://user@example.test/',
      'https://u:p@example.test/',
      'https:/example.com/x',
      'https:///example.com/x',
      'https://example.com:99999/',
    ]) {
      expect(checkExternalUrl(input), input).toEqual({ ok: false, code: 'invalid-url' });
    }
  });

  it('refuses a backslash in the authority, which a URL parser would read as a path', () => {
    // `new URL` turns a backslash into a path separator, so these are the addresses only the app's own rule refuses; the
    // Java plugin's matching rule is pinned in drift.test.ts.
    for (const input of ['https://example.com\\@evil.test/', 'https://example.com\\evil.test/', 'https://example.com\\']) {
      expect(checkExternalUrl(input), JSON.stringify(input)).toEqual({ ok: false, code: 'invalid-url' });
    }
  });

  it('opens an ordinary address with a port inside the usable range', () => {
    expect(checkExternalUrl('https://example.test:8443/path?x=1#y')).toEqual({ ok: true, url: 'https://example.test:8443/path?x=1#y' });
  });
});
