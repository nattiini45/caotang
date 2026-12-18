import { accountKeyRecordRoute } from './account-key-record.js';
import { accountVaultRoute } from './account-vault.js';
import type { DurableAccount } from './accounts.js';
import {
  accountMode, configured, cookiesConfigured, desktopConnection, finishLogin, primary, registry, resolveAccount, signOut, startLogin,
  type HubAccount,
} from './auth.js';
import { accountsUnavailable, NO_STORE, noContent, notFound, reply, signInAgain } from './http.js';
import { AccountHub, presenceProfile } from './hub.js';
import { projectLeaseRoute } from './project-lease.js';
import { projectRecordsRoute } from './project-records.js';
import { StorageCoordinator, storageRoute, sweepQuota } from './storage.js';
import { clearedSession, sessionOf, type Ticket } from './tickets.js';

export { AccountHub, StorageCoordinator };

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

const DESKTOP_PATH = '/v1/auth/desktop/';

type AccountRoute = (request: Request, url: URL, account: DurableAccount, env: SyncServerBindings, match: RegExpExecArray) => Promise<Response>;

/** The routes only an account may call, in the order they are tried; without an account they do not exist. */
const ACCOUNT_ROUTES: readonly (readonly [RegExp, AccountRoute])[] = [
  [/^\/v1\/projects\/([^/]+)\/lease$/, (request, _url, account, env, match) => projectLeaseRoute(request, match[1]!, account, primary(env))],
  [/^\/v1\/projects(?:\/[^/]+)?$/, (request, url, account, env) => projectRecordsRoute(request, url, account, primary(env))],
  [/^\/v1\/projects\//, async (request, url, account, env) => env.PROJECT_STORE && env.STORAGE_COORDINATOR
    ? storageRoute(request, url, account, env) : reply(503, 'Storage is not configured. Contact the server operator.')],
  [/^\/v1\/account\/key-record$/, (request, _url, account, env) => accountKeyRecordRoute(request, account, primary(env))],
  [/^\/v1\/account\/vault$/, (request, _url, account, env) => accountVaultRoute(request, account, primary(env))],
];

type SessionContext = { request: Request; url: URL; env: SyncServerBindings; ticket: Ticket; account: DurableAccount | null; crossOrigin: boolean };
type SessionRoute = {
  readonly method: string;
  readonly refusal: string;
  readonly accountOnly?: true;
  readonly handle: (context: SessionContext) => Response | Promise<Response>;
};

/** The hub a session's live sockets meet in, and the account it admits them as. */
function hubOf({ env, ticket, account }: SessionContext): { hub: DurableObjectStub<AccountHub>; hubAccount: HubAccount | undefined } {
  if (!account) return { hub: env.ACCOUNT_HUBS.getByName(ticket.identity!.id), hubAccount: undefined };
  const sid = ticket.client === 'desktop' && typeof ticket.sid === 'string' ? { sid: ticket.sid } : {};
  return { hub: env.ACCOUNT_HUBS.getByName(account.id), hubAccount: { id: account.id, githubId: account.githubId, revision: account.revision, ...sid } };
}

const badPresence = (): Response => reply(400, 'Use one random browser-profile UUID for presence.');

/** The routes any signed-in session may call, by exact path. */
const SESSION_ROUTES: Record<string, SessionRoute> = {
  '/v1/session': {
    method: 'GET', refusal: 'Use GET to read the session.',
    handle: ({ ticket, account }) => Response.json(account ? { id: account.githubId, login: account.login } : ticket.identity, { headers: NO_STORE }),
  },
  '/v1/account': {
    method: 'GET', refusal: 'Use GET to read the account.', accountOnly: true,
    handle: ({ account }) => Response.json({ id: account!.id, usage: account!.usage }, { headers: NO_STORE }),
  },
  '/v1/auth/logout-all': {
    method: 'POST', refusal: 'Use POST to sign out everywhere.', accountOnly: true,
    async handle({ env, account }) {
      try {
        await registry(env).revokeSessions(account!.id, account!.revision);
      } catch {
        return accountsUnavailable();
      }
      return clearedSession();
    },
  },
  '/v1/auth/logout': { method: 'POST', refusal: 'Use POST to sign out.', handle: clearedSession },
  '/v1/live': {
    method: 'GET', refusal: 'Use GET to connect.',
    handle(context) {
      const { request, url, env, ticket } = context;
      if (context.crossOrigin) return reply(403, 'This connection must come from the app.');
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return reply(426, 'Connect with a WebSocket.');
      const profile = presenceProfile(url);
      if (profile === false) return badPresence();
      const { hub, hubAccount } = hubOf(context);
      const headers = new Headers({ Upgrade: 'websocket', 'X-Session-Expires': String(ticket.expires) });
      if (profile) headers.set('X-Presence-Profile', profile);
      if (hubAccount) headers.set('X-Account', JSON.stringify(hubAccount));
      return hub.fetch(new Request(`${env.PUBLIC_ORIGIN}/connect`, { headers }));
    },
  },
  '/v1/live/ping': {
    method: 'POST', refusal: 'Use POST to send a ping.',
    async handle(context) {
      const profile = presenceProfile(context.url);
      if (profile === false) return badPresence();
      const { hub, hubAccount } = hubOf(context);
      const admission = await hub.ping(profile ?? undefined, hubAccount);
      if (admission === 'unavailable') return accountsUnavailable();
      return admission === 'revoked' ? signInAgain() : noContent();
    },
  },
};

async function route(request: Request, env: SyncServerBindings): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === '/healthz') return request.method === 'GET' ? Response.json({ ok: true }, { headers: NO_STORE }) : reply(405, 'Use GET for the health check.');
  if (!url.pathname.startsWith('/v1/')) return env.ASSETS.fetch(request);
  if (!configured(env)) {
    const clearing = accountMode(env) && request.method === 'POST' && url.pathname === '/v1/auth/logout' && cookiesConfigured(env)
      && url.origin === env.PUBLIC_ORIGIN && request.headers.get('Origin') === env.PUBLIC_ORIGIN && await sessionOf(request, env) !== null;
    return clearing ? clearedSession() : reply(503, 'Sign-in is not configured. Contact the server operator.');
  }
  if (url.origin !== env.PUBLIC_ORIGIN) return reply(403, 'Use the configured server address.');
  const crossOrigin = request.headers.get('Origin') !== env.PUBLIC_ORIGIN;
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && crossOrigin) return reply(403, 'This request must come from the app.');
  if (url.pathname === '/v1/auth/github') return request.method === 'GET' ? startLogin(env) : reply(405, 'Use GET to begin sign-in.');
  if (url.pathname === '/v1/auth/github/callback') return request.method === 'GET' ? finishLogin(request, env) : reply(405, 'Use GET to finish sign-in.');
  if (url.pathname.startsWith(DESKTOP_PATH)) return desktopConnection(request, url.pathname.slice(DESKTOP_PATH.length), env);
  const ticket = await sessionOf(request, env);
  if (!ticket) return signInAgain();
  if (url.pathname === '/v1/auth/logout' && (accountMode(env) || ticket.mode === 'accounts')) {
    return request.method === 'POST' ? signOut(ticket, env) : reply(405, 'Use POST to sign out.');
  }
  const account = await resolveAccount(ticket, env);
  if (account instanceof Response) return account;
  for (const [pattern, handle] of ACCOUNT_ROUTES) {
    const match = pattern.exec(url.pathname);
    if (match) return account ? handle(request, url, account, env, match) : notFound();
  }
  const session = Object.hasOwn(SESSION_ROUTES, url.pathname) ? SESSION_ROUTES[url.pathname]! : undefined;
  if (!session || (session.accountOnly && !account)) return notFound();
  if (request.method !== session.method) return reply(405, session.refusal);
  return session.handle({ request, url, env, ticket, account, crossOrigin });
}

export default {
  fetch: route,

  async scheduled(_event: ScheduledEvent, env: SyncServerBindings): Promise<void> {
    if (accountMode(env) && env.ACCOUNT_DB && env.PROJECT_STORE && env.STORAGE_COORDINATOR) await sweepQuota(env);
  },
};
