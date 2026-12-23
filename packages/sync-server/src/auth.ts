import { AccountRegistry, type DurableAccount } from './accounts.js';
import type { DesktopGrantAction } from './desktop-grant.js';
import { accountsUnavailable, NO_STORE, noContent, notFound, readCapped, reply, signInAgain } from './http.js';
import type { SyncServerBindings } from './index.js';
import {
  base64url, clearedSession, cookie, decodeBase64url, encoder, OAUTH_COOKIE, readCookie, s256, SESSION_COOKIE, SESSION_SECONDS, sessionOf, sign,
  signingKey, verify, type DesktopRequest, type Identity, type Ticket,
} from './tickets.js';

/**
 * Who a request is: GitHub sign-in, the desktop connection grant, and the account a session ticket still admits.
 *
 * A desktop ticket names a session id with a row in `desktop_sessions` (`0011_desktop_sessions.sql`), every protected call
 * checks that row as well as the account's session revision, and the desktop's own logout deletes the row, so signing out on
 * that device ends exactly the ticket it presented. "Sign out everywhere" advances the revision and clears every row. A desktop
 * ticket issued before session ids existed carries none and keeps working until it expires.
 */

/** An account as a hub admits it: the session revision it was signed in at, and a desktop ticket's session id. */
export type HubAccount = { id: string; githubId: string; revision: number; sid?: string };
export type Admission = 'ok' | 'revoked' | 'unavailable';

const GITHUB_CALLBACK = '/v1/auth/github/callback';

export function accountMode(env: SyncServerBindings): boolean {
  return env.AUTHENTICATION_MODE === 'accounts';
}

export function cookiesConfigured(env: SyncServerBindings): boolean {
  try {
    const origin = new URL(env.PUBLIC_ORIGIN);
    return origin.protocol === 'https:' && origin.origin === env.PUBLIC_ORIGIN && encoder.encode(env.SESSION_SECRET).length >= 32;
  } catch {
    return false;
  }
}

export function configured(env: SyncServerBindings): boolean {
  const mode = env.AUTHENTICATION_MODE;
  if (mode !== undefined && mode !== '' && mode !== 'allowlist' && mode !== 'accounts') return false;
  return cookiesConfigured(env) && Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET)
    && (accountMode(env) ? typeof env.ACCOUNT_DB?.withSession === 'function' : Boolean(env.ALLOWED_GITHUB_LOGINS?.trim()));
}

export function allowed(identity: unknown, env: SyncServerBindings): identity is Identity {
  return identity !== null && typeof identity === 'object' && 'id' in identity && typeof identity.id === 'string' && /^github:[1-9]\d*$/.test(identity.id)
    && 'login' in identity && typeof identity.login === 'string' && (env.ALLOWED_GITHUB_LOGINS ?? '').split(',').map((login) => login.trim().toLowerCase()).includes(identity.login.toLowerCase());
}

/** The account database on its primary, where every session check reads. */
export function primary(env: SyncServerBindings): D1DatabaseSession {
  return env.ACCOUNT_DB!.withSession('first-primary');
}

export function registry(env: SyncServerBindings): AccountRegistry {
  return new AccountRegistry(primary(env));
}

/** Whether a desktop ticket's session row still stands: its own logout or signing out everywhere deletes it. */
async function desktopSessionLive(env: SyncServerBindings, sid: unknown, accountId: string): Promise<boolean> {
  return typeof sid === 'string' && await primary(env).prepare('SELECT 1 AS live FROM desktop_sessions WHERE session_id = ? AND account_id = ?')
    .bind(sid, accountId).first() !== null;
}

export async function admit(env: SyncServerBindings, account: HubAccount): Promise<Admission> {
  try {
    if (await registry(env).session(account.id, account.githubId, account.revision) === null) return 'revoked';
    // A desktop socket outlives no logout: its session row is checked on every admission, as an HTTP call checks it.
    if (account.sid === undefined) return 'ok';
    return await desktopSessionLive(env, account.sid, account.id) ? 'ok' : 'revoked';
  } catch {
    return 'unavailable';
  }
}

/** The account a session ticket still admits: null in allowlist mode, or the refusal when it admits none. */
export async function resolveAccount(ticket: Ticket, env: SyncServerBindings): Promise<DurableAccount | null | Response> {
  if (!accountMode(env)) return ticket.mode !== undefined || !allowed(ticket.identity, env) ? signInAgain() : null;
  if (ticket.mode !== 'accounts' || typeof ticket.identity?.id !== 'string' || typeof ticket.account?.id !== 'string' || !Number.isSafeInteger(ticket.account.revision)) {
    return signInAgain();
  }
  try {
    const account = await registry(env).session(ticket.account.id, ticket.identity.id, ticket.account.revision);
    if (account === null) return signInAgain();
    if (ticket.client === 'desktop' && ticket.sid !== undefined && !await desktopSessionLive(env, ticket.sid, account.id)) return signInAgain();
    return account;
  } catch {
    return accountsUnavailable();
  }
}

/** Ends the session: a desktop ticket's row is deleted on the server, a browser ticket is only cleared. */
export async function signOut(ticket: Ticket, env: SyncServerBindings): Promise<Response> {
  if (ticket.client === 'desktop' && typeof ticket.sid === 'string' && accountMode(env)) {
    try {
      await primary(env).prepare('DELETE FROM desktop_sessions WHERE session_id = ?').bind(ticket.sid).run();
    } catch {
      return accountsUnavailable();
    }
  }
  return clearedSession();
}

function accountTicket(env: SyncServerBindings, account: DurableAccount, desktop: Pick<Ticket, 'client' | 'sid'> = {}): Ticket {
  return {
    purpose: 'session', origin: env.PUBLIC_ORIGIN, expires: Date.now() + SESSION_SECONDS * 1000, mode: 'accounts', ...desktop,
    identity: { id: account.githubId, login: account.login }, account: { id: account.id, revision: account.revision },
  };
}

/** A small JSON answer from GitHub or a desktop request; anything over 64 KiB is refused. */
async function authenticationJson(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) throw new Error('Authentication unavailable');
  const bytes = await readCapped(response.body, 65_536);
  if (bytes === null) throw new Error('Authentication response too large');
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function startLogin(env: SyncServerBindings): Promise<Response> {
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const url = new URL('https://github.com/login/oauth/authorize');
  url.search = new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, redirect_uri: `${env.PUBLIC_ORIGIN}${GITHUB_CALLBACK}`,
    state, code_challenge: await s256(verifier), code_challenge_method: 'S256', scope: '', allow_signup: 'false' }).toString();
  const ticket = await sign({ purpose: 'oauth', origin: env.PUBLIC_ORIGIN, expires: Date.now() + 600_000, state, verifier }, env);
  return new Response(null, { status: 302, headers: { Location: url.href, 'Set-Cookie': cookie(OAUTH_COOKIE, ticket, 600), ...NO_STORE } });
}

async function completeLogin(request: Request, env: SyncServerBindings): Promise<Response> {
  const url = new URL(request.url);
  const ticket = await verify(readCookie(request, OAUTH_COOKIE), 'oauth', env);
  const code = url.searchParams.get('code');
  if (!ticket?.state || !ticket.verifier || url.searchParams.get('state') !== ticket.state || !code || code.length > 1024 || url.searchParams.has('error')) {
    return reply(400, 'Sign-in could not be verified. Start sign-in again.');
  }
  const token = await authenticationJson(await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code,
      redirect_uri: `${env.PUBLIC_ORIGIN}${GITHUB_CALLBACK}`, code_verifier: ticket.verifier }),
  }));
  if (!token || typeof token !== 'object' || !('access_token' in token) || 'error' in token || typeof token.access_token !== 'string' || !token.access_token || token.access_token.length > 4096) throw new Error('OAuth refused');
  const user = await authenticationJson(await fetch('https://api.github.com/user', {
    redirect: 'manual', signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token.access_token}`, 'User-Agent': 'Caotang-sync-server', 'X-GitHub-Api-Version': '2022-11-28' },
  }));
  const identity = user && typeof user === 'object' && 'id' in user && 'login' in user && Number.isSafeInteger(user.id) && Number(user.id) > 0 && typeof user.login === 'string'
    ? { id: `github:${user.id}`, login: user.login } : undefined;
  let account: DurableAccount | null = null;
  if (identity && accountMode(env)) {
    try {
      account = await registry(env).claim(identity);
    } catch {
      return accountsUnavailable();
    }
  }
  if (accountMode(env) ? account === null : !allowed(identity, env)) return reply(403, 'This GitHub login is not invited. Contact the server operator.');
  const session = await sign(account ? accountTicket(env, account) : { purpose: 'session', origin: env.PUBLIC_ORIGIN, expires: Date.now() + SESSION_SECONDS * 1000, identity }, env);
  return new Response(null, { status: 302, headers: { Location: `${env.PUBLIC_ORIGIN}/`, 'Set-Cookie': cookie(SESSION_COOKIE, session, SESSION_SECONDS), ...NO_STORE } });
}

/** The OAuth callback. Whatever it answers, the one-time OAuth cookie is cleared. */
export async function finishLogin(request: Request, env: SyncServerBindings): Promise<Response> {
  const response = await completeLogin(request, env).catch(() => reply(502, 'Sign-in is unavailable. Try signing in again.'));
  response.headers.append('Set-Cookie', cookie(OAUTH_COOKIE, '', 0));
  return response;
}

const DESKTOP_TTL = 5 * 60_000;
const S256 = /^[A-Za-z0-9_-]{43}$/;
const DESKTOP_CODE = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const DESKTOP_ACTIONS = new Set(['start', 'approve', 'redeem', 'cancel']);

async function desktopFields(request: Request): Promise<Record<string, unknown> | null> {
  if (request.headers.get('Content-Type') !== 'application/json') return null;
  try {
    const data = await authenticationJson(new Response(request.body));
    return data !== null && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

async function codeTag(env: SyncServerBindings, id: string, code: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(env.SESSION_SECRET), encoder.encode(`desktop:${id}:${code}`))));
}

/** A desktop app asks to connect: it holds the verifier, and the browser that approves sees only the code. */
async function startDesktop(fields: Record<string, unknown>, env: SyncServerBindings): Promise<Response> {
  const challenge = fields['challenge'];
  if (typeof challenge !== 'string' || !S256.test(challenge)) return reply(400, 'Use a SHA-256 challenge.');
  const id = crypto.randomUUID();
  const code = [...crypto.getRandomValues(new Uint8Array(8))].map((value) => DESKTOP_CODE[value & 31]).join('');
  const expires = Date.now() + DESKTOP_TTL;
  const connection = await sign({ purpose: 'desktop', origin: env.PUBLIC_ORIGIN, expires, desktop: { id, challenge, codeTag: await codeTag(env, id, code) } }, env);
  return Response.json({ connection, code, expires }, { headers: NO_STORE });
}

/** The grant change an approve, redeem or cancel asks for, or the refusal it meets first. */
async function desktopChange(action: string, request: Request, fields: Record<string, unknown>, pending: DesktopRequest, env: SyncServerBindings): Promise<DesktopGrantAction | Response> {
  if (action === 'approve') {
    const session = await sessionOf(request, env);
    if (!session?.account || !session.identity || session.client === 'desktop') return reply(401, 'Sign in in the browser to approve the connection.');
    if (session.identity.id !== fields['account']) return reply(412, 'The browser account changed. Read it again before approving.');
    const code = fields['code'];
    if (typeof code !== 'string' || !/^[2-9A-HJ-NP-Z]{8}$/.test(code) ||
      !await crypto.subtle.verify('HMAC', await signingKey(env.SESSION_SECRET), decodeBase64url(pending.codeTag), encoder.encode(`desktop:${pending.id}:${code}`))) {
      return reply(400, 'Enter the code shown in the desktop app.');
    }
    const account = { id: session.account.id, githubId: session.identity.id, revision: session.account.revision };
    const admission = await admit(env, account);
    if (admission !== 'ok') return admission === 'revoked' ? signInAgain() : accountsUnavailable();
    return { type: 'approve', account };
  }
  const verifier = fields['verifier'];
  if (typeof verifier !== 'string' || !S256.test(verifier)) return reply(400, 'Use the verifier from the initiating app.');
  if (await s256(verifier) !== pending.challenge) return reply(403, 'This connection belongs to a different request.');
  return { type: action === 'redeem' ? 'redeem' : 'cancel' };
}

/** A redeemed grant becomes a desktop session: its own row in `desktop_sessions`, named by the ticket it is issued. */
async function issueDesktopSession(env: SyncServerBindings, granted: { id: string; githubId: string; revision: number }): Promise<Response> {
  const account = await registry(env).session(granted.id, granted.githubId, granted.revision);
  if (account === null) return signInAgain();
  const sid = base64url(crypto.getRandomValues(new Uint8Array(32)));
  await primary(env).prepare('INSERT INTO desktop_sessions (session_id, account_id, created_at) VALUES (?, ?, ?)').bind(sid, account.id, Date.now()).run();
  const session = await sign(accountTicket(env, account, { client: 'desktop', sid }), env);
  return noContent({ 'Set-Cookie': cookie(SESSION_COOKIE, session, SESSION_SECONDS) });
}

export async function desktopConnection(request: Request, action: string, env: SyncServerBindings): Promise<Response> {
  if (env.DESKTOP_CONNECTOR !== 'enabled' || !accountMode(env)) return notFound();
  if (request.method !== 'POST') return reply(405, 'Use POST for desktop sign-in.');
  if (!DESKTOP_ACTIONS.has(action)) return notFound();
  const fields = await desktopFields(request);
  if (fields === null) return reply(400, 'Use a JSON connection request.');
  if (action === 'start') return startDesktop(fields, env);
  const connection = fields['connection'];
  const pending = typeof connection === 'string' ? await verify(connection, 'desktop', env) : null;
  const descriptor = pending?.desktop;
  if (!pending || !descriptor) return reply(410, 'Start a new desktop connection.');
  const change = await desktopChange(action, request, fields, descriptor, env);
  if (change instanceof Response) return change;
  try {
    const outcome = await env.ACCOUNT_HUBS.getByName(`desktop-grant:${descriptor.id}`).desktopGrant(change, pending.expires);
    if (outcome.kind === 'pending') return reply(202, 'Waiting for browser approval.');
    if (outcome.kind === 'approved' || change.type === 'cancel') return noContent();
    if (outcome.kind !== 'redeemed') return reply(410, 'Start a new desktop connection.');
    return await issueDesktopSession(env, outcome.account);
  } catch {
    return accountsUnavailable();
  }
}
