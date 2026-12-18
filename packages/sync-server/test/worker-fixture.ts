import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { Miniflare, Response } from 'miniflare';
import type { Log, MiniflareOptions, Request as RuntimeRequest } from 'miniflare';
import WebSocketClient from 'ws';
import { accountOperatorSql } from '../account-policy.mjs';
import { applyMigrations } from './d1-fixture.js';
import { workerModules } from './worker-modules.js';

/** The Worker as the Miniflare suites run it: one local origin, a test-only secret, and GitHub answered in process. */

export const ORIGIN = 'https://studio.example.invalid';
export const SECRET = 'test-only-account-secret-not-a-real-credential';
export const IDS: Record<string, number> = { 'reader-one': 101, 'reader-two': 202, 'uninvited-reader': 303 };
export const SESSION_COOKIE = '__Host-caotang-session';

/** A cookie carrying `payload` signed as the Worker signs its tickets. */
export function signed(payload: object, name = SESSION_COOKIE): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${name}=${body}.${createHmac('sha256', SECRET).update(body).digest('base64url')}`;
}

/** GitHub's token exchange and user lookup: the OAuth code is the login, and the login's id comes from `IDS`. */
export async function github(request: RuntimeRequest): Promise<Response> {
  const url = new URL(request.url);
  if (url.href === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: `mock-access-${new URLSearchParams(await request.text()).get('code')}` });
  if (url.href === 'https://api.github.com/user') {
    const login = request.headers.get('Authorization')!.replace('Bearer mock-access-', '');
    return Response.json({ id: IDS[login], login });
  }
  throw new Error('Unexpected outbound request in the local test.');
}

export type WorkerOptions = {
  readonly bindings?: Record<string, string>;
  /** The logins an allowlist deployment admits; without it the Worker runs in account mode. */
  readonly allowlist?: string;
  /** Account mode's D1 database, there by default; `false` runs account mode without one. */
  readonly database?: boolean;
  /** The storage coordinator and, unless `bucket` is false, its R2 bucket. */
  readonly storage?: boolean;
  readonly bucket?: boolean;
  /** Code appended to the entry module; it must declare `TestAccountHub`, which then serves the hubs. */
  readonly hub?: string;
  readonly upstream?: string | null;
  readonly outbound?: (request: RuntimeRequest) => Promise<Response> | Response;
  readonly triggers?: boolean;
  readonly log?: Log;
};

export function workerOptions(options: WorkerOptions = {}): MiniflareOptions {
  const hubs = { ACCOUNT_HUBS: { className: options.hub ? 'TestAccountHub' : 'AccountHub', useSQLite: true } };
  const database = options.allowlist === undefined && options.database !== false;
  return {
    ...(options.log ? { log: options.log } : {}),
    ...(options.upstream === null ? {} : { upstream: options.upstream ?? ORIGIN }),
    modules: workerModules(options.hub),
    compatibilityDate: '2026-07-30',
    ...(options.triggers ? { unsafeTriggerHandlers: true } : {}),
    bindings: {
      PUBLIC_ORIGIN: ORIGIN, GITHUB_CLIENT_ID: 'mock-client', GITHUB_CLIENT_SECRET: 'mock-secret', SESSION_SECRET: SECRET,
      ...(options.allowlist === undefined ? { AUTHENTICATION_MODE: 'accounts' } : { ALLOWED_GITHUB_LOGINS: options.allowlist }), ...options.bindings,
    },
    ...(database ? { d1Databases: { ACCOUNT_DB: `accounts-${crypto.randomUUID()}` } } : {}),
    ...(options.storage && options.bucket !== false ? { r2Buckets: { PROJECT_STORE: `projects-${crypto.randomUUID()}` } } : {}),
    durableObjects: options.storage ? { ...hubs, STORAGE_COORDINATOR: { className: 'StorageCoordinator', useSQLite: true } } : hubs,
    serviceBindings: { ASSETS: () => new Response('static shell') },
    outboundService: options.outbound ?? github,
  };
}

type Init = { method?: string; headers?: Record<string, string>; body?: Uint8Array | ReadableStream | string; duplex?: 'half' };
export type Usage = { limitBytes: number; usedBytes: number; reservedBytes: number };

const open: Miniflare[] = [];

/** Disposes every Worker `startWorker` started; the suites call it after each case. */
export async function disposeWorkers(): Promise<void> {
  await Promise.all(open.splice(0).map((instance) => instance.dispose()));
}

/** Starts the Worker, applies `migrations` to its database, and returns what a case drives it with. */
export async function startWorker(options: WorkerOptions = {}, migrations: readonly string[] = []) {
  const instance = new Miniflare(workerOptions(options));
  open.push(instance);
  const address = String(await instance.ready);
  const db = options.allowlist === undefined && options.database !== false ? await instance.getD1Database('ACCOUNT_DB') : undefined;
  if (db && migrations.length) await applyMigrations(db, [...migrations]);
  const invite = (login: string, limitBytes = 1_000) => db!.prepare(accountOperatorSql({ type: 'invite', identity: { id: `github:${IDS[login]}`, login }, limitBytes })).run();
  const revoke = (login: string) => db!.prepare(accountOperatorSql({ type: 'revoke', githubId: `github:${IDS[login]}` })).run();
  const dispatch = (path: string, init: Init = {}) => instance.dispatchFetch(`${ORIGIN}${path}`, { redirect: 'manual', ...init });
  /** A call from the app: the session cookie and the app's own origin. */
  const call = (session: string, path: string, init: Init = {}) => dispatch(path, { ...init, headers: { Cookie: session, Origin: ORIGIN, ...init.headers } });
  const signIn = async (login: string) => {
    const start = await dispatch('/v1/auth/github');
    const location = new URL(start.headers.get('Location')!);
    const pending = start.headers.getSetCookie()[0]!.split(';')[0]!;
    const finish = await dispatch(`/v1/auth/github/callback?${new URLSearchParams({ code: login, state: location.searchParams.get('state')! })}`, { headers: { Cookie: pending } });
    const session = finish.headers.getSetCookie().find((value) => value.startsWith(`${SESSION_COOKIE}=`))?.split(';')[0];
    return { finish, session };
  };
  const account = async (session: string) => await (await dispatch('/v1/account', { headers: { Cookie: session } })).json() as { id: string; usage: Usage };
  /** Signs in an invited login and reads its account id. */
  const signInAccount = async (login: string) => {
    const session = (await signIn(login)).session!;
    return { session, accountId: (await account(session)).id };
  };
  const connect = async (session: string, profile?: string) => {
    const url = new URL('/v1/live', address);
    url.protocol = 'ws:';
    if (profile) url.searchParams.set('presence', profile);
    // ws reads closeTimeout though its types do not list it, so the options are not a checked literal.
    const options = { headers: { Cookie: session, Origin: ORIGIN }, closeTimeout: 100 };
    const socket = new WebSocketClient(url.href, options);
    const messages: string[] = [];
    let closeCode: number | undefined;
    socket.on('message', (data) => messages.push(String(data)));
    socket.on('close', (code) => { closeCode = code; });
    await once(socket, 'open');
    return { socket, messages, get closeCode() { return closeCode; } };
  };
  return { instance, address, db, invite, revoke, dispatch, call, signIn, account, signInAccount, connect };
}
