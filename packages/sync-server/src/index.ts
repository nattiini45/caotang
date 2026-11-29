import { DurableObject } from 'cloudflare:workers';
import { accountKeyRecordRoute } from './account-key-record.js';
import { accountVaultRoute } from './account-vault.js';
import { AccountRegistry, type DurableAccount } from './accounts.js';
import { forgetDesktopGrant, settleDesktopGrant, type DesktopGrantAction } from './desktop-grant.js';
import { projectLeaseRoute } from './project-lease.js';
import { projectRecordsRoute } from './project-records.js';
import { StorageCoordinator, storageRoute, sweepQuota } from './storage.js';

export { StorageCoordinator };

export interface SyncServerBindings {
  ASSETS: Fetcher;
  ACCOUNT_HUBS: DurableObjectNamespace<AccountHub>;
  PUBLIC_ORIGIN: string;
  ALLOWED_GITHUB_LOGINS?: string;
  AUTHENTICATION_MODE?: string;
  ACCOUNT_DB?: D1Database;
  PROJECT_STORE?: R2Bucket;
  STORAGE_COORDINATOR?: DurableObjectNamespace<StorageCoordinator>;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  SESSION_SECRET: string;
  DESKTOP_CONNECTOR?: string;
}

type Identity = { id: string; login: string };
type DesktopRequest = { id: string; challenge: string; codeTag: string };
type Ticket = { purpose: 'oauth' | 'session' | 'desktop'; origin: string; expires: number; state?: string; verifier?: string; identity?: Identity; mode?: 'accounts'; account?: { id: string; revision: number }; desktop?: DesktopRequest; client?: 'desktop'; sid?: string };
/**
 * A desktop ticket names a session id with a row in `desktop_sessions` (`0011_desktop_sessions.sql`), every protected call
 * checks that row as well as the account's session revision, and the desktop's own logout deletes the row, so signing out on
 * that device ends exactly the ticket it presented. "Sign out everywhere" advances the revision and clears every row. A desktop
 * ticket issued before session ids existed carries none and keeps working until it expires.
 */
type HubAccount = { id: string; githubId: string; revision: number; sid?: string };
type Admission = 'ok' | 'revoked' | 'unavailable';
const SESSION_COOKIE = '__Host-caotang-session';
const OAUTH_COOKIE = '__Host-caotang-oauth';
const encoder = new TextEncoder();
const PROFILE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Attachment = { expires: number; profile?: string; connectedAt?: number; seen?: number; account?: HubAccount };

function presenceProfile(url: URL): string | null | false {
  const values = url.searchParams.getAll('presence');
  if (values.length === 0) return null;
  return values.length === 1 && PROFILE.test(values[0]!) ? values[0]!.toLowerCase() : false;
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function decode(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));
}

function cookie(name: string, value: string, seconds: number): string {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${seconds}`;
}

function readCookie(request: Request, name: string): string {
  const values = (request.headers.get('Cookie') ?? '').split(';').map((value) => value.trim()).filter((value) => value.startsWith(`${name}=`));
  return values.length === 1 ? values[0]!.slice(name.length + 1) : '';
}

async function signingKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function authenticationJson(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) throw new Error('Authentication unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 65_536) throw new Error('Authentication response too large');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function sign(ticket: Ticket, env: SyncServerBindings): Promise<string> {
  const payload = base64url(encoder.encode(JSON.stringify(ticket)));
  const mac = await crypto.subtle.sign('HMAC', await signingKey(env.SESSION_SECRET), encoder.encode(payload));
  return `${payload}.${base64url(new Uint8Array(mac))}`;
}

async function verify(value: string, purpose: Ticket['purpose'], env: SyncServerBindings): Promise<Ticket | null> {
  if (value.length > 4096) return null;
  const [payload, mac, extra] = value.split('.');
  if (!payload || !mac || extra !== undefined) return null;
  try {
    if (!await crypto.subtle.verify('HMAC', await signingKey(env.SESSION_SECRET), decode(mac), encoder.encode(payload))) return null;
    const ticket: Ticket = JSON.parse(new TextDecoder().decode(decode(payload)));
    if (ticket.purpose !== purpose || ticket.origin !== env.PUBLIC_ORIGIN || !Number.isSafeInteger(ticket.expires) || ticket.expires <= Date.now()) return null;
    return ticket;
  } catch {
    return null;
  }
}

function allowed(identity: unknown, env: SyncServerBindings): identity is Identity {
  return identity !== null && typeof identity === 'object' && 'id' in identity && typeof identity.id === 'string' && /^github:[1-9]\d*$/.test(identity.id)
    && 'login' in identity && typeof identity.login === 'string' && (env.ALLOWED_GITHUB_LOGINS ?? '').split(',').map((login) => login.trim().toLowerCase()).includes(identity.login.toLowerCase());
}

function reply(status: number, message: string): Response {
  return Response.json({ message }, { status, headers: { 'Cache-Control': 'no-store' } });
}

function accountMode(env: SyncServerBindings): boolean {
  return env.AUTHENTICATION_MODE === 'accounts';
}

function cookiesConfigured(env: SyncServerBindings): boolean {
  try {
    const origin = new URL(env.PUBLIC_ORIGIN);
    return origin.protocol === 'https:' && origin.origin === env.PUBLIC_ORIGIN && encoder.encode(env.SESSION_SECRET).length >= 32;
  } catch {
    return false;
  }
}

function configured(env: SyncServerBindings): boolean {
  const mode = env.AUTHENTICATION_MODE;
  if (mode !== undefined && mode !== '' && mode !== 'allowlist' && mode !== 'accounts') return false;
  return cookiesConfigured(env) && Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET)
    && (accountMode(env) ? typeof env.ACCOUNT_DB?.withSession === 'function' : Boolean(env.ALLOWED_GITHUB_LOGINS?.trim()));
}

function registry(env: SyncServerBindings): AccountRegistry {
  return new AccountRegistry(env.ACCOUNT_DB!.withSession('first-primary'));
}

function unavailable(): Response {
  return reply(503, 'Accounts are unavailable. Try again shortly.');
}

async function admit(env: SyncServerBindings, account: HubAccount): Promise<Admission> {
  try {
    if (await registry(env).session(account.id, account.githubId, account.revision) === null) return 'revoked';
    if (account.sid === undefined) return 'ok';
    // A desktop socket outlives no logout: its session row is checked on every admission, as an HTTP call checks it.
    const live = await env.ACCOUNT_DB!.withSession('first-primary').prepare('SELECT 1 AS live FROM desktop_sessions WHERE session_id = ? AND account_id = ?')
      .bind(account.sid, account.id).first();
    return live === null ? 'revoked' : 'ok';
  } catch {
    return 'unavailable';
  }
}

const DESKTOP_PATH = '/v1/auth/desktop/';
const DESKTOP_TTL = 5 * 60_000;
const S256 = /^[A-Za-z0-9_-]{43}$/;
const DESKTOP_CODE = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

async function desktopFields(request: Request): Promise<Record<string, unknown> | null> {
  if (request.headers.get('Content-Type') !== 'application/json') return null;
  try {
    const data = await authenticationJson(new Response(request.body));
    return data !== null && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

async function desktopConnection(request: Request, action: string, env: SyncServerBindings): Promise<Response> {
  if (env.DESKTOP_CONNECTOR !== 'enabled' || !accountMode(env)) return reply(404, 'This API route does not exist.');
  if (request.method !== 'POST') return reply(405, 'Use POST for desktop sign-in.');
  if (!['start', 'approve', 'redeem', 'cancel'].includes(action)) return reply(404, 'This API route does not exist.');
  const fields = await desktopFields(request);
  if (fields === null) return reply(400, 'Use a JSON connection request.');
  if (action === 'start') {
    const challenge = fields['challenge'];
    if (typeof challenge !== 'string' || !S256.test(challenge)) return reply(400, 'Use a SHA-256 challenge.');
    const id = crypto.randomUUID();
    const code = [...crypto.getRandomValues(new Uint8Array(8))].map((value) => DESKTOP_CODE[value & 31]).join('');
    const codeTag = base64url(new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(env.SESSION_SECRET), encoder.encode(`desktop:${id}:${code}`))));
    const expires = Date.now() + DESKTOP_TTL;
    const connection = await sign({ purpose: 'desktop', origin: env.PUBLIC_ORIGIN, expires,
      desktop: { id, challenge, codeTag },
    }, env);
    return Response.json({ connection, code, expires }, { headers: { 'Cache-Control': 'no-store' } });
  }
  const connection = fields['connection'];
  const pending = typeof connection === 'string' ? await verify(connection, 'desktop', env) : null;
  const descriptor = pending?.desktop;
  if (!pending || !descriptor) return reply(410, 'Start a new desktop connection.');
  let change: DesktopGrantAction;
  if (action === 'approve') {
    const session = await verify(readCookie(request, SESSION_COOKIE), 'session', env);
    if (!session?.account || !session.identity || session.client === 'desktop') return reply(401, 'Sign in in the browser to approve the connection.');
    if (session.identity.id !== fields['account']) return reply(412, 'The browser account changed. Read it again before approving.');
    const code = fields['code'];
    if (typeof code !== 'string' || !/^[2-9A-HJ-NP-Z]{8}$/.test(code) ||
      !await crypto.subtle.verify('HMAC', await signingKey(env.SESSION_SECRET), decode(descriptor.codeTag), encoder.encode(`desktop:${descriptor.id}:${code}`))) {
      return reply(400, 'Enter the code shown in the desktop app.');
    }
    const account = { id: session.account.id, githubId: session.identity.id, revision: session.account.revision };
    const admission = await admit(env, account);
    if (admission !== 'ok') return admission === 'revoked' ? reply(401, 'Sign in to continue.') : unavailable();
    change = { kind: 'approve', account };
  } else {
    const verifier = fields['verifier'];
    if (typeof verifier !== 'string' || !S256.test(verifier)) return reply(400, 'Use the verifier from the initiating app.');
    const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
    if (challenge !== descriptor.challenge) return reply(403, 'This connection belongs to a different request.');
    change = { kind: action === 'redeem' ? 'redeem' : 'cancel' };
  }
  try {
    const outcome = await env.ACCOUNT_HUBS.getByName(`desktop-grant:${descriptor.id}`).desktopGrant(change, pending.expires);
    if (outcome.kind === 'pending') return reply(202, 'Waiting for browser approval.');
    if (outcome.kind === 'approved' || change.kind === 'cancel') return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
    if (outcome.kind !== 'redeemed') return reply(410, 'Start a new desktop connection.');
    const { id, githubId, revision } = outcome.account;
    const account = await registry(env).session(id, githubId, revision);
    if (account === null) return reply(401, 'Sign in to continue.');
    const sid = base64url(crypto.getRandomValues(new Uint8Array(32)));
    await env.ACCOUNT_DB!.withSession('first-primary').prepare('INSERT INTO desktop_sessions (session_id, account_id, created_at) VALUES (?, ?, ?)')
      .bind(sid, account.id, Date.now()).run();
    const session = await sign({
      purpose: 'session', origin: env.PUBLIC_ORIGIN, expires: Date.now() + 28_800_000, mode: 'accounts', client: 'desktop', sid,
      identity: { id: account.githubId, login: account.login }, account: { id: account.id, revision: account.revision },
    }, env);
    return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie(SESSION_COOKIE, session, 28_800), 'Cache-Control': 'no-store' } });
  } catch {
    return unavailable();
  }
}

async function startLogin(env: SyncServerBindings): Promise<Response> {
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
  const url = new URL('https://github.com/login/oauth/authorize');
  url.search = new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, redirect_uri: `${env.PUBLIC_ORIGIN}/v1/auth/github/callback`,
    state, code_challenge: challenge, code_challenge_method: 'S256', scope: '', allow_signup: 'false' }).toString();
  const ticket = await sign({ purpose: 'oauth', origin: env.PUBLIC_ORIGIN, expires: Date.now() + 600_000, state, verifier }, env);
  return new Response(null, { status: 302, headers: { Location: url.href, 'Set-Cookie': cookie(OAUTH_COOKIE, ticket, 600), 'Cache-Control': 'no-store' } });
}

async function finishLogin(request: Request, env: SyncServerBindings): Promise<Response> {
  let response: Response;
  try {
    const url = new URL(request.url);
    const ticket = await verify(readCookie(request, OAUTH_COOKIE), 'oauth', env);
    const code = url.searchParams.get('code');
    if (!ticket?.state || !ticket.verifier || url.searchParams.get('state') !== ticket.state || !code || code.length > 1024 || url.searchParams.has('error')) {
      response = reply(400, 'Sign-in could not be verified. Start sign-in again.');
    } else {
      const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000),
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code,
          redirect_uri: `${env.PUBLIC_ORIGIN}/v1/auth/github/callback`, code_verifier: ticket.verifier }),
      });
      const token = await authenticationJson(tokenResponse);
      if (!token || typeof token !== 'object' || !('access_token' in token) || 'error' in token || typeof token.access_token !== 'string' || !token.access_token || token.access_token.length > 4096) throw new Error('OAuth refused');
      const userResponse = await fetch('https://api.github.com/user', {
        redirect: 'manual', signal: AbortSignal.timeout(10_000),
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token.access_token}`, 'User-Agent': 'Caotang-sync-server', 'X-GitHub-Api-Version': '2022-11-28' },
      });
      const user = await authenticationJson(userResponse);
      const identity = user && typeof user === 'object' && 'id' in user && 'login' in user && Number.isSafeInteger(user.id) && Number(user.id) > 0 && typeof user.login === 'string'
        ? { id: `github:${user.id}`, login: user.login } : undefined;
      let account: DurableAccount | null = null;
      let refused: Response | undefined;
      if (identity && accountMode(env)) {
        try {
          account = await registry(env).claim(identity);
        } catch {
          refused = unavailable();
        }
      }
      if (refused) {
        response = refused;
      } else if (accountMode(env) ? account === null : !allowed(identity, env)) {
        response = reply(403, 'This GitHub login is not invited. Contact the server operator.');
      } else {
        const ticket: Ticket = account
          ? { purpose: 'session', origin: env.PUBLIC_ORIGIN, expires: Date.now() + 28_800_000, mode: 'accounts', identity: { id: account.githubId, login: account.login }, account: { id: account.id, revision: account.revision } }
          : { purpose: 'session', origin: env.PUBLIC_ORIGIN, expires: Date.now() + 28_800_000, identity };
        const session = await sign(ticket, env);
        response = new Response(null, { status: 302, headers: { Location: `${env.PUBLIC_ORIGIN}/`, 'Set-Cookie': cookie(SESSION_COOKIE, session, 28_800), 'Cache-Control': 'no-store' } });
      }
    }
  } catch {
    response = reply(502, 'Sign-in is unavailable. Try signing in again.');
  }
  response.headers.append('Set-Cookie', cookie(OAUTH_COOKIE, '', 0));
  return response;
}

export default {
  async fetch(request: Request, env: SyncServerBindings): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return request.method === 'GET' ? Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } }) : reply(405, 'Use GET for the health check.');
    if (!url.pathname.startsWith('/v1/')) return env.ASSETS.fetch(request);
    if (!configured(env)) {
      const clearing = accountMode(env) && request.method === 'POST' && url.pathname === '/v1/auth/logout' && cookiesConfigured(env)
        && url.origin === env.PUBLIC_ORIGIN && request.headers.get('Origin') === env.PUBLIC_ORIGIN && await verify(readCookie(request, SESSION_COOKIE), 'session', env) !== null;
      return clearing ? new Response(null, { status: 204, headers: { 'Set-Cookie': cookie(SESSION_COOKIE, '', 0), 'Cache-Control': 'no-store' } }) : reply(503, 'Sign-in is not configured. Contact the server operator.');
    }
    if (url.origin !== env.PUBLIC_ORIGIN) return reply(403, 'Use the configured server address.');
    const crossOrigin = request.headers.get('Origin') !== env.PUBLIC_ORIGIN;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && crossOrigin) return reply(403, 'This request must come from the app.');
    if (url.pathname === '/v1/auth/github') return request.method === 'GET' ? startLogin(env) : reply(405, 'Use GET to begin sign-in.');
    if (url.pathname === '/v1/auth/github/callback') return request.method === 'GET' ? finishLogin(request, env) : reply(405, 'Use GET to finish sign-in.');
    if (url.pathname.startsWith(DESKTOP_PATH)) return desktopConnection(request, url.pathname.slice(DESKTOP_PATH.length), env);
    const ticket = await verify(readCookie(request, SESSION_COOKIE), 'session', env);
    if (!ticket) return reply(401, 'Sign in to continue.');
    if (url.pathname === '/v1/auth/logout' && (accountMode(env) || ticket.mode === 'accounts')) {
      if (request.method !== 'POST') return reply(405, 'Use POST to sign out.');
      // A desktop ticket's logout ends it on the server; a browser ticket is only cleared, as before.
      if (ticket.client === 'desktop' && typeof ticket.sid === 'string' && accountMode(env)) {
        try {
          await env.ACCOUNT_DB!.withSession('first-primary').prepare('DELETE FROM desktop_sessions WHERE session_id = ?').bind(ticket.sid).run();
        } catch {
          return unavailable();
        }
      }
      return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie(SESSION_COOKIE, '', 0), 'Cache-Control': 'no-store' } });
    }
    let account: DurableAccount | null = null;
    if (accountMode(env)) {
      if (ticket.mode !== 'accounts' || typeof ticket.identity?.id !== 'string' || typeof ticket.account?.id !== 'string' || !Number.isSafeInteger(ticket.account.revision)) return reply(401, 'Sign in to continue.');
      try {
        account = await registry(env).session(ticket.account.id, ticket.identity.id, ticket.account.revision);
        if (account !== null && ticket.client === 'desktop' && ticket.sid !== undefined) {
          const live = typeof ticket.sid === 'string' && await env.ACCOUNT_DB!.withSession('first-primary')
            .prepare('SELECT 1 AS live FROM desktop_sessions WHERE session_id = ? AND account_id = ?').bind(ticket.sid, account.id).first() !== null;
          if (!live) account = null;
        }
      } catch {
        return unavailable();
      }
      if (account === null) return reply(401, 'Sign in to continue.');
    } else if (ticket.mode !== undefined || !allowed(ticket.identity, env)) {
      return reply(401, 'Sign in to continue.');
    }
    const lease = /^\/v1\/projects\/([^/]+)\/lease$/.exec(url.pathname);
    if (lease) {
      return account ? projectLeaseRoute(request, lease[1]!, account, env.ACCOUNT_DB!.withSession('first-primary')) : reply(404, 'This API route does not exist.');
    }
    if (url.pathname === '/v1/projects' || /^\/v1\/projects\/[^/]+$/.test(url.pathname)) {
      return account ? projectRecordsRoute(request, url, account, env.ACCOUNT_DB!.withSession('first-primary')) : reply(404, 'This API route does not exist.');
    }
    if (url.pathname.startsWith('/v1/projects/')) {
      if (!account) return reply(404, 'This API route does not exist.');
      if (!env.PROJECT_STORE || !env.STORAGE_COORDINATOR) return reply(503, 'Storage is not configured. Contact the server operator.');
      return storageRoute(request, url, account, env);
    }
    if (url.pathname === '/v1/account/key-record') {
      return account ? accountKeyRecordRoute(request, account, env.ACCOUNT_DB!.withSession('first-primary')) : reply(404, 'This API route does not exist.');
    }
    if (url.pathname === '/v1/account/vault') {
      return account ? accountVaultRoute(request, account, env.ACCOUNT_DB!.withSession('first-primary')) : reply(404, 'This API route does not exist.');
    }
    const hub = account ? env.ACCOUNT_HUBS.getByName(account.id) : env.ACCOUNT_HUBS.getByName(ticket.identity!.id);
    const hubAccount: HubAccount | undefined = account ? {
      id: account.id, githubId: account.githubId, revision: account.revision,
      ...(ticket.client === 'desktop' && typeof ticket.sid === 'string' ? { sid: ticket.sid } : {}),
    } : undefined;
    if (url.pathname === '/v1/session') return request.method === 'GET' ? Response.json(account ? { id: account.githubId, login: account.login } : ticket.identity, { headers: { 'Cache-Control': 'no-store' } }) : reply(405, 'Use GET to read the session.');
    if (account && url.pathname === '/v1/account') return request.method === 'GET' ? Response.json({ id: account.id, usage: account.usage }, { headers: { 'Cache-Control': 'no-store' } }) : reply(405, 'Use GET to read the account.');
    if (account && url.pathname === '/v1/auth/logout-all') {
      if (request.method !== 'POST') return reply(405, 'Use POST to sign out everywhere.');
      try {
        await registry(env).revokeSessions(account.id, account.revision);
      } catch {
        return unavailable();
      }
      return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie(SESSION_COOKIE, '', 0), 'Cache-Control': 'no-store' } });
    }
    if (url.pathname === '/v1/auth/logout') return request.method === 'POST' ? new Response(null, { status: 204, headers: { 'Set-Cookie': cookie(SESSION_COOKIE, '', 0), 'Cache-Control': 'no-store' } }) : reply(405, 'Use POST to sign out.');
    if (url.pathname === '/v1/live') {
      if (request.method !== 'GET') return reply(405, 'Use GET to connect.');
      if (crossOrigin) return reply(403, 'This connection must come from the app.');
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return reply(426, 'Connect with a WebSocket.');
      const profile = presenceProfile(url);
      if (profile === false) return reply(400, 'Use one random browser-profile UUID for presence.');
      const headers = new Headers({ Upgrade: 'websocket', 'X-Session-Expires': String(ticket.expires) });
      if (profile) headers.set('X-Presence-Profile', profile);
      if (hubAccount) headers.set('X-Account', JSON.stringify(hubAccount));
      return hub.fetch(new Request(`${env.PUBLIC_ORIGIN}/connect`, { headers }));
    }
    if (url.pathname === '/v1/live/ping') {
      if (request.method !== 'POST') return reply(405, 'Use POST to send a ping.');
      const profile = presenceProfile(url);
      if (profile === false) return reply(400, 'Use one random browser-profile UUID for presence.');
      const admission = await hub.ping(profile ?? undefined, hubAccount);
      if (admission === 'unavailable') return unavailable();
      if (admission === 'revoked') return reply(401, 'Sign in to continue.');
      return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
    }
    return reply(404, 'This API route does not exist.');
  },

  async scheduled(_event: ScheduledEvent, env: SyncServerBindings): Promise<void> {
    if (accountMode(env) && env.ACCOUNT_DB && env.PROJECT_STORE && env.STORAGE_COORDINATOR) await sweepQuota(env);
  },
};

export class AccountHub extends DurableObject<SyncServerBindings> {
  constructor(ctx: DurableObjectState, env: SyncServerBindings) {
    super(ctx, env);
    if (!accountMode(env)) this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async desktopGrant(action: DesktopGrantAction, expires: number) {
    return settleDesktopGrant(this.ctx.storage, action, expires);
  }

  override async fetch(request: Request): Promise<Response> {
    const expires = Number(request.headers.get('X-Session-Expires'));
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' || !Number.isSafeInteger(expires) || expires <= Date.now()) return reply(400, 'A verified WebSocket connection is required.');
    const profile = request.headers.get('X-Presence-Profile') ?? undefined;
    if (profile !== undefined && !PROFILE.test(profile)) return reply(400, 'Use a random browser-profile UUID for presence.');
    let account: HubAccount | undefined;
    if (accountMode(this.env)) {
      account = this.account(request.headers.get('X-Account'));
      if (!account) return reply(401, 'Sign in to continue.');
      const admission = await admit(this.env, account);
      if (admission === 'unavailable') return unavailable();
      if (admission === 'revoked') return reply(401, 'Sign in to continue.');
    }
    const removed = new Set<string>();
    const before = await this.live(removed) ?? [];
    const joined = profile && !before.some((socket) => this.attachment(socket)?.profile === profile);
    const pair = new WebSocketPair();
    pair[1].serializeAttachment({ expires, connectedAt: Date.now(), ...(profile ? { profile } : {}), ...(account ? { account } : {}) });
    this.ctx.acceptWebSocket(pair[1]);
    const sockets = this.publish([...before, pair[1]], joined ? 'joined' : 'snapshot', new Set(profile ? [profile] : []), removed);
    await this.schedule(sockets);
    return new Response(null, { status: 101, webSocket: pair[0], headers: { 'Cache-Control': 'no-store' } });
  }

  private attachment(socket: WebSocket): Attachment | null {
    return socket.deserializeAttachment();
  }

  private account(value: string | null): HubAccount | undefined {
    try {
      const parsed = JSON.parse(value ?? 'null') as Partial<HubAccount> | null;
      return parsed && typeof parsed.id === 'string' && typeof parsed.githubId === 'string' && Number.isSafeInteger(parsed.revision) ? { id: parsed.id, githubId: parsed.githubId, revision: parsed.revision!, ...(typeof parsed.sid === 'string' ? { sid: parsed.sid } : {}) } : undefined;
    } catch {
      return undefined;
    }
  }

  private async failClosed(): Promise<void> {
    const removed = new Set<string>();
    for (const socket of this.ctx.getWebSockets()) this.retire(socket, 1011, 'Reconnect to continue.', removed);
    await this.schedule([]);
  }

  private async live(removed: Set<string>, exclude?: WebSocket): Promise<WebSocket[] | null> {
    const sockets = this.active(removed, exclude);
    const verdicts = new Map<string, Admission>();
    const keyOf = (account: HubAccount): string => JSON.stringify([account.id, account.githubId, account.revision, account.sid ?? null]);
    for (const socket of sockets) {
      const account = this.attachment(socket)?.account;
      if (account && !verdicts.has(keyOf(account))) verdicts.set(keyOf(account), await admit(this.env, account));
    }
    if ([...verdicts.values()].includes('unavailable')) {
      await this.failClosed();
      return null;
    }
    return sockets.filter((socket) => {
      const account = this.attachment(socket)?.account;
      if (!account || verdicts.get(keyOf(account)) === 'ok') return true;
      this.retire(socket, 1008, 'Sign in again.', removed);
      return false;
    });
  }

  private retire(socket: WebSocket, code: number, reason: string, removed: Set<string>): void {
    const profile = this.attachment(socket)?.profile;
    if (profile) removed.add(profile);
    socket.serializeAttachment(null);
    try { socket.close(code === 1005 || code === 1006 || code === 1015 ? 1000 : code, reason); }
    catch { return; }
  }

  private active(removed: Set<string>, exclude?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets().filter((socket) => {
      if (socket === exclude || socket.readyState !== WebSocket.OPEN) return false;
      const attachment = this.attachment(socket);
      if (!attachment || attachment.expires <= Date.now()) {
        this.retire(socket, 1008, 'Sign in again.', removed);
        return false;
      }
      if (attachment.profile) {
        const seen = (attachment.account ? attachment.seen : this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime()) ?? attachment.connectedAt ?? 0;
        if (seen + 60_000 <= Date.now()) {
          this.retire(socket, 1008, 'Reconnect to continue.', removed);
          return false;
        }
      }
      return true;
    });
  }

  private publish(sockets: WebSocket[], change: 'snapshot' | 'joined' | 'activity', changed: Set<string>, removed: Set<string>): WebSocket[] {
    while (sockets.length) {
      const profiles = new Set(sockets.map((socket) => this.attachment(socket)?.profile).filter((profile) => profile !== undefined));
      const failed = new Set<WebSocket>();
      const nextRemoved = new Set<string>();
      for (const socket of sockets) {
        const profile = this.attachment(socket)?.profile;
        if (!profile) continue;
        const events: ('snapshot' | 'joined' | 'left' | 'activity')[] = [];
        if ([...removed].some((value) => value !== profile && !profiles.has(value))) events.push('left');
        if (change !== 'snapshot' && [...changed].some((value) => value !== profile)) events.push(change);
        if (events.length === 0) events.push('snapshot');
        try {
          for (const event of events) socket.send(JSON.stringify({ type: 'presence', peers: profiles.size - 1, change: event }));
        } catch {
          this.retire(socket, 1011, 'Reconnect to continue.', nextRemoved);
          failed.add(socket);
        }
      }
      if (failed.size === 0) return sockets;
      sockets = sockets.filter((socket) => !failed.has(socket));
      removed = nextRemoved;
      change = 'snapshot';
    }
    return sockets;
  }

  private async schedule(sockets: WebSocket[]): Promise<void> {
    const present = sockets.map((socket) => this.attachment(socket)).filter((value) => value?.profile || value?.account);
    if (present.length === 0) { await this.ctx.storage.deleteAlarm(); return; }
    const next = Math.min(Date.now() + 30_000, ...present.map((value) => value!.expires));
    const existing = await this.ctx.storage.getAlarm();
    await this.ctx.storage.setAlarm(existing !== null && existing > Date.now() ? Math.min(existing, next) : next);
  }

  override async alarm(): Promise<void> {
    if (await forgetDesktopGrant(this.ctx.storage)) return;
    const removed = new Set<string>();
    const sockets = await this.live(removed) ?? [];
    await this.schedule(this.publish(sockets, 'snapshot', new Set(), removed));
  }

  async ping(profile?: string, account?: HubAccount): Promise<Admission> {
    if (accountMode(this.env)) {
      const admission = account ? await admit(this.env, account) : 'revoked';
      if (admission === 'unavailable') await this.failClosed();
      if (admission !== 'ok') return admission;
    }
    const removed = new Set<string>();
    const sockets = await this.live(removed);
    if (sockets === null) return 'unavailable';
    for (const socket of sockets) {
      try { socket.send(JSON.stringify({ type: 'ping' })); }
      catch { this.retire(socket, 1011, 'Reconnect to continue.', removed); }
    }
    const active = this.active(removed);
    const hasProfile = profile && active.some((socket) => this.attachment(socket)?.profile === profile);
    const published = this.publish(active, hasProfile ? 'activity' : 'snapshot', new Set(hasProfile ? [profile] : []), removed);
    await this.schedule(published);
    return 'ok';
  }

  override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = this.attachment(socket);
    if (attachment?.account) {
      const admission = await admit(this.env, attachment.account);
      if (admission !== 'ok') {
        await this.depart(socket, admission === 'revoked' ? 1008 : 1011, admission === 'revoked' ? 'Sign in again.' : 'Reconnect to continue.');
        return;
      }
      if (message === 'ping') {
        socket.serializeAttachment({ ...attachment, seen: Date.now() });
        socket.send('pong');
        return;
      }
    }
    await this.depart(socket, 1008, 'Only heartbeat messages are accepted.');
  }

  private async depart(socket: WebSocket, code: number, reason: string): Promise<void> {
    const attachment = this.attachment(socket);
    const removed = new Set<string>();
    this.retire(socket, code, reason, removed);
    if (!attachment) return;
    const sockets = this.publish(await this.live(removed, socket) ?? [], 'snapshot', new Set(), removed);
    await this.schedule(sockets);
  }

  override async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void> {
    await this.depart(socket, code, reason);
  }

  override async webSocketError(socket: WebSocket): Promise<void> {
    await this.depart(socket, 1011, 'Reconnect to continue.');
  }
}
