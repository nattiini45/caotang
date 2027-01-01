import { describe, expect, it } from 'vitest';

import {
  ACCOUNT_HTTP_POLICY, INLINE_BODY_LIMIT, STAGE_CHUNK_BYTES, accountOrigin, canonicalMethod, checkAccountRequest,
  exposedResponseHeaders, isSessionToken, routeFor, sessionTokenFromSetCookie,
} from '../src/account-http.js';

const ORIGIN = 'https://caotang.example';
const ID = '0189f0a2-3b4c-7d8e-9f01-23456789abcd';
const good = { id: ID, url: `${ORIGIN}/v1/session`, method: 'GET', headers: [] as const };

describe('the account transport policy', () => {
  it('names the session cookie the server sets and the limits the desktop connector uses', () => {
    expect(ACCOUNT_HTTP_POLICY.cookieName).toBe('__Host-caotang-session');
    expect(ACCOUNT_HTTP_POLICY.maxBodyBytes).toBe(64 * 1024 * 1024);
    expect(ACCOUNT_HTTP_POLICY.maxCalls).toBe(8);
    expect(ACCOUNT_HTTP_POLICY.followRedirects).toBe(false);
    expect(ACCOUNT_HTTP_POLICY.allowedHeaders).not.toContain('cookie');
    expect(ACCOUNT_HTTP_POLICY.allowedHeaders).not.toContain('authorization');
  });

  it('lets a body ride only on a method the same route lists', () => {
    for (const route of ACCOUNT_HTTP_POLICY.routes) {
      for (const method of route.bodyMethods) expect(route.methods, `${route.path ?? route.pattern}`).toContain(method);
    }
    expect(ACCOUNT_HTTP_POLICY.routes.filter((route) => route.bodyMethods.length > 0)).toHaveLength(1);
  });

  it('carries a body in chunks no larger than the inline limit', () => {
    expect(STAGE_CHUNK_BYTES).toBeLessThanOrEqual(INLINE_BODY_LIMIT);
    expect(INLINE_BODY_LIMIT).toBeLessThan(ACCOUNT_HTTP_POLICY.maxBodyBytes);
  });
});

describe('accountOrigin', () => {
  it('accepts an HTTPS origin and nothing after it', () => {
    expect(accountOrigin('https://caotang.example')).toBe(ORIGIN);
    expect(accountOrigin(' https://caotang.example/ ')).toBe(ORIGIN);
  });

  it('refuses plain HTTP, credentials, a path, a query and anything that is not an address', () => {
    for (const input of ['http://caotang.example', 'https://user:pw@caotang.example', 'https://caotang.example/v1', 'https://caotang.example/?x=1', 'caotang.example', '', null, 42]) {
      expect(accountOrigin(input), String(input)).toBeNull();
    }
    expect(accountOrigin(`https://caotang.example/${'a'.repeat(2048)}`)).toBeNull();
  });
});

describe('routeFor', () => {
  it('answers the routes the account document uses', () => {
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/session', 'GET')).not.toBeNull();
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/account/key-record', 'GET')).not.toBeNull();
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/projects', 'GET')).not.toBeNull();
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/projects/Ab_1/lease', 'POST')).not.toBeNull();
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/projects/Ab_1/lease', 'DELETE')).not.toBeNull();
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/projects/Ab_1/blobs', 'GET')).not.toBeNull();
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/projects/Ab_1/blobs/9f-1a', 'PUT')).not.toBeNull();
  });

  it('refuses a method the route does not answer, and a path it does not name', () => {
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/session', 'POST')).toBeNull();
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/projects/Ab_1/lease', 'GET')).toBeNull();
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/projects/Ab_1/blobs', 'PUT')).toBeNull();
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/projects/Ab_1/blobs/9f-1a', 'POST')).toBeNull();
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/auth/desktop/start', 'POST')).toBeNull();
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/auth/logout', 'POST')).toBeNull();
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/projects/Ab_1/blobs/9f-1a/../9f-1b', 'PUT')).toBeNull();
    expect(routeFor(ACCOUNT_HTTP_POLICY, '/v1/projects//blobs', 'GET')).toBeNull();
  });
});

describe('checkAccountRequest', () => {
  it('lets a well-formed read through, with no body', () => {
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, good)).toEqual({ ok: true, path: '/v1/session', body: false });
  });

  it('refuses another origin, a query, a fragment and a path the policy does not name', () => {
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, url: 'https://elsewhere.example/v1/session' })).toEqual({ ok: false, code: 'invalid-route' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, url: `${ORIGIN}/v1/session?x=1` })).toEqual({ ok: false, code: 'invalid-route' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, url: `${ORIGIN}/v1/session#x` })).toEqual({ ok: false, code: 'invalid-route' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, url: `${ORIGIN}/v1/auth/logout`, method: 'POST' })).toEqual({ ok: false, code: 'invalid-route' });
  });

  it('refuses a path the address does not spell out, rather than resolving it into one the policy allows', () => {
    const put = { ...good, method: 'PUT' };
    // A dot segment would resolve to a blob the policy names; the plugin matches the path as written and refuses it.
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...put, url: `${ORIGIN}/v1/projects/Ab_1/blobs/9f-1a/../9f-1b` })).toEqual({ ok: false, code: 'invalid-route' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...put, url: `${ORIGIN}/v1/projects/Ab_1/blobs/%2e%2e/9f-1b` })).toEqual({ ok: false, code: 'invalid-route' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...put, url: `${ORIGIN}/v1/projects/Ab_1/blobs/9f-1a%2f..%2f9f-1b` })).toEqual({ ok: false, code: 'invalid-route' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, url: `${ORIGIN}/v1/session?` })).toEqual({ ok: false, code: 'invalid-route' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, url: ORIGIN })).toEqual({ ok: false, code: 'invalid-route' });
  });

  it('compares a method without its case, as the plugin does', () => {
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, method: 'get' })).toEqual({ ok: true, path: '/v1/session', body: false });
  });

  it('refuses a call id that is not one, an over-long address and too many headers', () => {
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, id: 'not-a-uuid' })).toEqual({ ok: false, code: 'invalid-request' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, url: `${ORIGIN}/v1/session${'a'.repeat(2048)}` })).toEqual({ ok: false, code: 'invalid-request' });
    const many = Array.from({ length: 13 }, () => ['if-match', '"1"'] as const);
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, headers: many })).toEqual({ ok: false, code: 'invalid-request' });
  });

  it('refuses a header the policy does not name and one that is too long', () => {
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, headers: [['cookie', 'a=b']] })).toEqual({ ok: false, code: 'invalid-header' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, headers: [['X-Caotang-Account', 'a'.repeat(1025)]] })).toEqual({ ok: false, code: 'invalid-header' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, headers: [['X-Caotang-Account', 'acc-1']] })).toEqual({ ok: true, path: '/v1/session', body: false });
  });

  it('refuses a header value that carries a carriage return or a line feed', () => {
    for (const value of ['acc-1\r\nX-Evil: 1', 'acc-1\n', 'acc-1\r']) {
      expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, headers: [['X-Caotang-Account', value]] }), JSON.stringify(value)).toEqual({ ok: false, code: 'invalid-header' });
    }
  });

  it('treats a zero-byte body as no body on any method, and bytes only on a method the route lists', () => {
    // An empty body carries nothing (the plugin treats an empty inline body the same way); a lower-case method the
    // route names is accepted as the route names it.
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, bodyBytes: 0 })).toEqual({ ok: true, path: '/v1/session', body: false });
    const put = { ...good, url: `${ORIGIN}/v1/projects/Ab_1/blobs/9f-1a`, method: 'put' };
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...put, bodyBytes: 1024 })).toEqual({ ok: true, path: '/v1/projects/Ab_1/blobs/9f-1a', body: true });
  });

  it('refuses a staged body that holds nothing, and decides the route\'s body rule before it looks at the stage', () => {
    const put = { ...good, url: `${ORIGIN}/v1/projects/Ab_1/blobs/9f-1a`, method: 'PUT' };
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...put, staged: true, bodyBytes: 0 })).toEqual({ ok: false, code: 'invalid-request' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...put, staged: true })).toEqual({ ok: false, code: 'invalid-request' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...put, staged: true, bodyBytes: 1024 })).toEqual({ ok: true, path: '/v1/projects/Ab_1/blobs/9f-1a', body: true });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...put, staged: true, bodyBytes: 64 * 1024 * 1024 + 1 })).toEqual({ ok: false, code: 'too-large' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, staged: true, bodyBytes: 0 })).toEqual({ ok: false, code: 'invalid-route' });
  });

  it('refuses an address with leading or trailing whitespace rather than trimming it, as the plugin does', () => {
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, url: ` ${ORIGIN}/v1/session` })).toEqual({ ok: false, code: 'invalid-route' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, url: `${ORIGIN}/v1/session ` })).toEqual({ ok: false, code: 'invalid-route' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, url: `${ORIGIN}/v1/session\n` })).toEqual({ ok: false, code: 'invalid-route' });
  });

  it('takes a body only on a blob write, and never past the limit', () => {
    const put = { ...good, url: `${ORIGIN}/v1/projects/Ab_1/blobs/9f-1a`, method: 'PUT' };
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...put, bodyBytes: 1024 })).toEqual({ ok: true, path: '/v1/projects/Ab_1/blobs/9f-1a', body: true });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...put, bodyBytes: 0 })).toEqual({ ok: true, path: '/v1/projects/Ab_1/blobs/9f-1a', body: false });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...put, bodyBytes: 64 * 1024 * 1024 })).toEqual({ ok: true, path: '/v1/projects/Ab_1/blobs/9f-1a', body: true });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...put, bodyBytes: 64 * 1024 * 1024 + 1 })).toEqual({ ok: false, code: 'too-large' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...good, bodyBytes: 10 })).toEqual({ ok: false, code: 'invalid-route' });
    expect(checkAccountRequest(ACCOUNT_HTTP_POLICY, ORIGIN, { ...put, bodyBytes: -1 })).toEqual({ ok: false, code: 'invalid-request' });
  });
});

describe('canonicalMethod', () => {
  it('names a method in the upper case the plugin hands to the HTTP stack', () => {
    expect(canonicalMethod('get')).toBe('GET');
    expect(canonicalMethod('put')).toBe('PUT');
    expect(canonicalMethod('Delete')).toBe('DELETE');
  });
});

describe('the session token', () => {
  it('is two base64url words joined by a dot, at most 4096 characters', () => {
    expect(isSessionToken('abc.def')).toBe(true);
    expect(isSessionToken('abc')).toBe(false);
    expect(isSessionToken('abc.def.ghi')).toBe(false);
    expect(isSessionToken('abc def')).toBe(false);
    // The ceiling is 4096 characters, as the desktop connector's is: a token that long is still a token.
    expect(isSessionToken(`${'a'.repeat(4094)}.b`)).toBe(true);
    expect(isSessionToken(`${'a'.repeat(4095)}.b`)).toBe(false);
    expect(isSessionToken(null)).toBe(false);
  });

  it('is found among a response\'s Set-Cookie headers, and only there', () => {
    expect(sessionTokenFromSetCookie(['__Host-other=1; Path=/', '__Host-caotang-session=abc.def; Path=/; HttpOnly'])).toBe('abc.def');
    expect(sessionTokenFromSetCookie(['__Host-caotang-session=abc; Path=/'])).toBeNull();
    expect(sessionTokenFromSetCookie(['__Host-caotang-session='])).toBeNull();
    expect(sessionTokenFromSetCookie([])).toBeNull();
  });

  it('never reaches the page as a response header', () => {
    const exposed = exposedResponseHeaders(ACCOUNT_HTTP_POLICY, [['etag', '"1"'], ['set-cookie', '__Host-caotang-session=abc.def'], ['content-type', 'application/json']]);
    expect(exposed).toEqual([['etag', '"1"'], ['content-type', 'application/json']]);
  });
});
