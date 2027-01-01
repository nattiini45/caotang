/**
 * The scoped account transport, as a pure rule (docs/architecture/mobile.md §4, hosted.md §2.8). The Android plugin
 * reads the same `assets/account-http.json` and refuses what this file refuses; the Java side is proved on an emulator,
 * this side by the tests beside it. Nothing here touches a network, a clock or a platform API.
 */
import policy from './assets/account-http.json';

/** One route the page may reach: an exact path or a pattern, the methods it answers, and the methods that may carry a body. */
export interface AccountRoute {
  readonly path?: string;
  readonly pattern?: string;
  readonly methods: readonly string[];
  readonly bodyMethods: readonly string[];
}

/** The whole transport policy, read from the one file the native plugin reads too. */
export interface AccountHttpPolicy {
  readonly cookieName: string;
  readonly maxBodyBytes: number;
  readonly maxResponseBytes: number;
  readonly maxCalls: number;
  readonly maxHeaders: number;
  readonly maxHeaderValue: number;
  readonly maxUrlLength: number;
  readonly timeoutMs: number;
  readonly followRedirects: boolean;
  readonly allowedHeaders: readonly string[];
  readonly exposedResponseHeaders: readonly string[];
  readonly routes: readonly AccountRoute[];
}

export const ACCOUNT_HTTP_POLICY: AccountHttpPolicy = policy;

/** The largest body one native call carries; a larger one is staged in chunks and sent by id. */
export const INLINE_BODY_LIMIT = 1_048_576;
/** The size of one staged chunk. */
export const STAGE_CHUNK_BYTES = 1_048_576;
/** The longest account origin the plugin accepts, as AccountHttpPlugin.java's ACCOUNT_ORIGIN_LIMIT. */
export const ACCOUNT_ORIGIN_LIMIT = 2048;
/** The longest session token the server could have issued, as AccountHttpPlugin.java's SESSION_TOKEN_LIMIT. */
export const SESSION_TOKEN_LIMIT = 4096;

const SESSION = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const CALL_ID = /^[a-f0-9-]{36}$/;

/** Why a request was refused before anything left the device. */
export type AccountRefusal = 'invalid-request' | 'invalid-route' | 'invalid-header' | 'too-large';

/**
 * A request as the page describes it: the bytes of a body are counted, never carried, so this stays a pure check.
 * `staged` says the bytes are a file the plugin staged, whose size is `bodyBytes` (zero when the stage is missing or
 * empty); an inline body is not staged.
 */
export interface AccountRequestShape {
  readonly id: string;
  readonly url: string;
  readonly method: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly bodyBytes?: number;
  readonly staged?: boolean;
}

export type AccountCheck =
  | { readonly ok: true; readonly path: string; readonly body: boolean }
  | { readonly ok: false; readonly code: AccountRefusal };

/**
 * The origin an account server may be pinned to: HTTPS, no credentials, and nothing after the origin — the desktop
 * connector's rule (apps/desktop-shell/src/account-port.mts), unchanged.
 */
export function accountOrigin(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > ACCOUNT_ORIGIN_LIMIT) return null;
  try {
    const url = new URL(input.trim());
    return url.protocol === 'https:' && !url.username && !url.password && url.href === `${url.origin}/` ? url.origin : null;
  } catch {
    return null;
  }
}

/** Whether a value is a session token the server could have issued. */
export function isSessionToken(value: unknown): value is string {
  return typeof value === 'string' && value.length <= SESSION_TOKEN_LIMIT && SESSION.test(value);
}

/** The session token among a response's `Set-Cookie` headers, or null when the response issued none. */
export function sessionTokenFromSetCookie(headers: readonly string[]): string | null {
  for (const header of headers) {
    const pair = header.split(';', 1)[0] ?? '';
    const at = pair.indexOf('=');
    if (at <= 0 || pair.slice(0, at) !== ACCOUNT_HTTP_POLICY.cookieName) continue;
    const token = pair.slice(at + 1);
    if (isSessionToken(token)) return token;
  }
  return null;
}

/** A method as the plugin hands it on: upper case, once the route has answered it (`AccountHttpPlugin.java`). */
export function canonicalMethod(method: string): string {
  return method.toUpperCase();
}

/** Whether a route answers a method, compared the way the plugin compares it: whatever case it arrives in. */
function answers(methods: readonly string[], method: string): boolean {
  const wanted = canonicalMethod(method);
  return methods.some((candidate) => canonicalMethod(candidate) === wanted);
}

/** The route a path and method may use, or null when the policy names none. */
export function routeFor(policy: AccountHttpPolicy, path: string, method: string): AccountRoute | null {
  for (const route of policy.routes) {
    const matches = route.path === undefined ? new RegExp(route.pattern ?? '(?!)').test(path) : route.path === path;
    if (matches && answers(route.methods, method)) return route;
  }
  return null;
}

/**
 * Whether a request may leave the device, and what it may carry. The id must be a fresh call id, the address must be the
 * pinned origin with a path and nothing after it, the route must be on the policy, every header must be one the policy
 * names and short enough, and a body may ride only on a method the route allows and never past the limit. The path is
 * the one written in the address, so a dot segment or an encoded separator is refused, not resolved.
 */
export function checkAccountRequest(policy: AccountHttpPolicy, origin: string, request: AccountRequestShape): AccountCheck {
  const { id, url, method, headers, bodyBytes, staged } = request;
  if (typeof id !== 'string' || !CALL_ID.test(id) || typeof url !== 'string' || url.length > policy.maxUrlLength ||
    typeof method !== 'string' || !Array.isArray(headers) || headers.length > policy.maxHeaders) {
    return { ok: false, code: 'invalid-request' };
  }
  // The address is taken as written: surrounding whitespace is refused rather than trimmed, as the plugin's URI parser
  // refuses it.
  if (url !== url.trim()) return { ok: false, code: 'invalid-route' };
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return { ok: false, code: 'invalid-route' };
  }
  if (target.origin !== origin || target.username !== '' || target.password !== '') return { ok: false, code: 'invalid-route' };
  // The path is taken as written, never as the URL parser would rewrite it: a dot segment, an encoded separator, a
  // query or a fragment is refused rather than normalised into a path the policy never saw. The plugin matches the
  // raw path for the same reason.
  const authority = url.indexOf('://') + 3;
  const slash = authority <= 2 ? -1 : url.indexOf('/', authority);
  const rawPath = slash === -1 ? '' : url.slice(slash);
  if (rawPath === '' || rawPath !== target.pathname) return { ok: false, code: 'invalid-route' };
  const route = routeFor(policy, rawPath, method);
  if (route === null) return { ok: false, code: 'invalid-route' };
  for (const header of headers) {
    if (!Array.isArray(header) || header.length !== 2 || typeof header[0] !== 'string' || typeof header[1] !== 'string' ||
      !policy.allowedHeaders.includes(header[0].toLowerCase()) || header[1].length > policy.maxHeaderValue ||
      header[1].includes('\r') || header[1].includes('\n')) {
      return { ok: false, code: 'invalid-header' };
    }
  }
  // A body is the bytes it carries. Zero bytes is no body on any method, and the plugin treats an empty inline body
  // the same way: both send no body and neither asks the route's body rule. A staged body is a file, so it must hold
  // something: a stage that is missing or empty carries no bytes and is refused rather than sent as a zero-length body.
  // The route's body rule is asked before the stage is judged, as the plugin asks it.
  if (staged === true) {
    if (!answers(route.bodyMethods, method)) return { ok: false, code: 'invalid-route' };
    if (bodyBytes === undefined || !Number.isSafeInteger(bodyBytes) || bodyBytes <= 0) return { ok: false, code: 'invalid-request' };
    if (bodyBytes > policy.maxBodyBytes) return { ok: false, code: 'too-large' };
    return { ok: true, path: rawPath, body: true };
  }
  if (bodyBytes === undefined) return { ok: true, path: rawPath, body: false };
  if (!Number.isSafeInteger(bodyBytes) || bodyBytes < 0) return { ok: false, code: 'invalid-request' };
  if (bodyBytes === 0) return { ok: true, path: rawPath, body: false };
  if (!answers(route.bodyMethods, method)) return { ok: false, code: 'invalid-route' };
  if (bodyBytes > policy.maxBodyBytes) return { ok: false, code: 'too-large' };
  return { ok: true, path: rawPath, body: true };
}

/** The response headers the page may see: everything else, a credential header above all, stays in the plugin. */
export function exposedResponseHeaders(policy: AccountHttpPolicy, headers: readonly (readonly [string, string])[]): (readonly [string, string])[] {
  return headers.filter(([name]) => policy.exposedResponseHeaders.includes(name.toLowerCase()));
}
