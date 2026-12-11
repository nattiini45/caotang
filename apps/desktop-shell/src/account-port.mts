import { createHash, randomBytes } from 'node:crypto';
import type { OsKeyVault } from '@caotang/gateway/keys/os-vault';
import type { AccountProjects, AccountRequest, AccountResponse, AccountState } from './account-contract.cjs';
import { serialQueue } from './util.mjs';

const COOKIE_NAME = '__Host-caotang-session';
const LIMIT = 64 * 1024 * 1024;
const MAX_CALLS = 8;
const CONNECT = '/v1/auth/desktop/';
const SESSION = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const ALLOWED_HEADERS = new Set(['content-type', 'if-match', 'if-none-match', 'idempotency-key', 'x-caotang-account', 'x-caotang-device', 'x-caotang-takeover', 'x-caotang-active']);
const PROJECT_API = /^\/v1\/projects\/[A-Za-z0-9_-]{1,64}\/(lease|blobs(?:\/[a-z0-9-]{1,64})?)$/;

export function accountOrigin(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 2048) return null;
  try {
    const url = new URL(input.trim());
    return url.protocol === 'https:' && !url.username && !url.password && url.href === `${url.origin}/` ? url.origin : null;
  } catch {
    return null;
  }
}

function vaultId(origin: string): string {
  return createHash('sha256').update(origin).digest('hex');
}

const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const STATES = new Set(['signed-out', 'locked', 'ready']);

const isAccountId = (value: unknown): value is string => typeof value === 'string' && ACCOUNT_ID.test(value);
const isSession = (value: string | undefined): value is string => value !== undefined && value.length <= 4096 && SESSION.test(value);

export function accountProjects(input: unknown): AccountProjects | null {
  if (input === null || typeof input !== 'object') return null;
  const { state, projects } = input as Record<string, unknown>;
  if (typeof state !== 'string' || !STATES.has(state) || !Array.isArray(projects) || projects.length > 1000) return null;
  const rows: { id: string; name: string }[] = [];
  for (const project of projects) {
    if (project === null || typeof project !== 'object') return null;
    const { id, name } = project as Record<string, unknown>;
    if (!isAccountId(id) || typeof name !== 'string' || name.length > 200) return null;
    rows.push({ id, name });
  }
  return { state: state as AccountProjects['state'], projects: state === 'ready' ? rows : [] };
}

const REMEMBERED = /^[0-9A-Z-]{16,256}$/;

function keyId(origin: string, account: string): string {
  return `mk:${createHash('sha256').update(JSON.stringify([origin, account])).digest('hex')}`;
}

function allowedPath(path: string, method: string): boolean {
  if (['/v1/account', '/v1/session', '/v1/account/key-record', '/v1/projects'].includes(path)) return method === 'GET';
  const endpoint = PROJECT_API.exec(path)?.[1];
  if (endpoint === 'lease') return method === 'POST' || method === 'DELETE';
  if (endpoint === 'blobs') return method === 'GET';
  return endpoint !== undefined && ['GET', 'PUT', 'DELETE'].includes(method);
}

async function boundedBody(response: Response, max: number): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > max) throw new RangeError('Account response too large.');
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
}

type Waiting = { readonly connection: string; readonly verifier: string; readonly code: string; readonly expires: number };
/** Where this computer's connection to the account server is: none, a sign-in waiting for its approval, or a session. */
type Session =
  | { readonly kind: 'none' }
  | { readonly kind: 'waiting'; readonly origin: string; readonly pending: Waiting }
  | { readonly kind: 'signed-in'; readonly origin: string; readonly token: string };
type Refusal = Extract<AccountState, { kind: 'refused' }>['reason'];
const refused = (reason: Refusal): AccountState => ({ kind: 'refused', reason });
const signedOut: AccountState = { kind: 'signed-out' };
const signedIn: AccountState = { kind: 'signed-in' };
const NO_SESSION: Session = { kind: 'none' };

export function createAccountPort({ vault, openBrowser, call = fetch }: {
  readonly vault: OsKeyVault;
  readonly openBrowser: (url: string) => Promise<void>;
  readonly call?: typeof fetch;
}) {
  let session: Session = NO_SESSION;
  let lifetime = new AbortController();
  const turns = serialQueue();
  const calls = new Map<string, AbortController>();

  function reset(): void {
    lifetime.abort();
    lifetime = new AbortController();
    calls.clear();
    session = NO_SESSION;
  }

  /** One sign-in step at a time; a step that throws, or that a reset cut short, answers as an unavailable server. */
  const serial = (action: () => Promise<AccountState>): Promise<AccountState> => turns(action).catch(() => refused('unavailable'));

  /** The session's token, when there is one, with the origin it belongs to. */
  const signedInSession = (): { readonly origin: string; readonly token: string } | null => session.kind === 'signed-in' ? session : null;
  const keychain = (): Promise<boolean> => vault.available().catch(() => false);

  function send(address: string, path: string, method: string, headers: Headers, body?: Uint8Array | string, signal = lifetime.signal): Promise<Response> {
    headers.set('Origin', address);
    return call(new URL(path, address), {
      method, headers, redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : body.slice() }),
    });
  }

  function connection(address: string, route: string, data: object): Promise<Response> {
    return send(address, CONNECT + route, 'POST', new Headers({ 'Content-Type': 'application/json' }), JSON.stringify(data));
  }

  async function forget(address: string): Promise<void> {
    const id = vaultId(address);
    if (vault.originOf(id) === address) await vault.remove(id);
  }

  function waitState(pending: Waiting): AccountState {
    return { kind: 'waiting', code: pending.code, expires: pending.expires };
  }

  return {
    reset,
    restore(raw: unknown): Promise<AccountState> {
      return serial(async () => {
        const address = accountOrigin(raw);
        if (!address) return refused('invalid-address');
        reset();
        const signal = lifetime.signal;
        const id = vaultId(address);
        if (!await vault.available() || vault.originOf(id) !== address) return signedOut;
        const saved = (await vault.readFor(address, [id]))?.get(id)?.apiKey;
        signal.throwIfAborted();
        if (!isSession(saved)) return signedOut;
        const response = await send(address, '/v1/session', 'GET', new Headers({ Cookie: `${COOKIE_NAME}=${saved}` }));
        await response.body?.cancel();
        signal.throwIfAborted();
        if (response.status === 401) {
          await forget(address);
          return signedOut;
        }
        if (response.status !== 200) return refused('unavailable');
        session = { kind: 'signed-in', origin: address, token: saved };
        return signedIn;
      });
    },
    begin(raw: unknown): Promise<AccountState> {
      return serial(async () => {
        const address = accountOrigin(raw);
        if (!address) return refused('invalid-address');
        reset();
        const signal = lifetime.signal;
        const verifier = randomBytes(32).toString('base64url');
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        const response = await connection(address, 'start', { challenge });
        if (!response.ok) {
          await response.body?.cancel();
          return refused(response.status === 404 ? 'unsupported' : 'unavailable');
        }
        const data: unknown = JSON.parse(new TextDecoder().decode(await boundedBody(response, 8192) ?? undefined));
        if (data === null || typeof data !== 'object') return refused('unavailable');
        const { connection: descriptor, code, expires } = data as Record<string, unknown>;
        if (typeof descriptor !== 'string' || !isSession(descriptor) ||
          typeof code !== 'string' || !/^[2-9A-HJ-NP-Z]{8}$/.test(code) || typeof expires !== 'number' ||
          !Number.isSafeInteger(expires) || expires <= Date.now() || expires > Date.now() + 6 * 60_000) return refused('unavailable');
        const approval = new URL('/', address);
        approval.searchParams.set('desktop_connection', descriptor);
        signal.throwIfAborted();
        await openBrowser(approval.href);
        signal.throwIfAborted();
        const pending = { connection: descriptor, verifier, code, expires };
        session = { kind: 'waiting', origin: address, pending };
        return waitState(pending);
      });
    },
    check(): Promise<AccountState> {
      return serial(async () => {
        if (session.kind !== 'waiting') return session.kind === 'signed-in' ? signedIn : signedOut;
        const { origin: address, pending } = session;
        if (Date.now() >= pending.expires) {
          reset();
          return refused('expired');
        }
        const signal = lifetime.signal;
        const response = await connection(address, 'redeem', { connection: pending.connection, verifier: pending.verifier });
        await response.body?.cancel();
        signal.throwIfAborted();
        if (response.status === 202) return waitState(pending);
        if (response.status === 410 || response.status === 401) {
          reset();
          return refused('expired');
        }
        if (response.status !== 204) return refused('unavailable');
        const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${COOKIE_NAME}=`));
        const saved = cookie?.split(';', 1)[0]?.slice(COOKIE_NAME.length + 1);
        if (!isSession(saved)) {
          reset();
          return refused('unavailable');
        }
        session = { kind: 'signed-in', origin: address, token: saved };
        if (await keychain()) {
          signal.throwIfAborted();
          await vault.put(vaultId(address), { apiKey: saved }, address).catch(() => undefined);
        }
        signal.throwIfAborted();
        return signedIn;
      });
    },
    cancel(): Promise<AccountState> {
      return serial(async () => {
        if (session.kind === 'waiting') {
          const { origin: address, pending } = session;
          reset();
          const result = await connection(address, 'cancel', { connection: pending.connection, verifier: pending.verifier }).catch(() => undefined);
          await result?.body?.cancel();
        }
        return signedOut;
      });
    },
    signOut(): Promise<AccountState> {
      return serial(async () => {
        const current = session;
        let revoked = true;
        if (current.kind !== 'none') {
          for (const id of vault.keysFor(current.origin)) await vault.remove(id);
          if (current.kind === 'signed-in') {
            const ended = await send(current.origin, '/v1/auth/logout', 'POST', new Headers({ Cookie: `${COOKIE_NAME}=${current.token}` })).catch(() => undefined);
            await ended?.body?.cancel();
            revoked = ended !== undefined && (ended.ok || ended.status === 401);
          }
        }
        reset();
        return revoked ? signedOut : { kind: 'signed-out', serverSignOut: 'failed' };
      });
    },
    async rememberKey(account: unknown, key: unknown): Promise<boolean> {
      const current = signedInSession();
      if (current === null || !isAccountId(account) || typeof key !== 'string' || !REMEMBERED.test(key)) return false;
      if (!await keychain()) return false;
      return vault.put(keyId(current.origin, account), { apiKey: key }, current.origin).then(() => true, () => false);
    },
    async rememberedKey(account: unknown): Promise<string | null> {
      const current = signedInSession();
      if (current === null || !isAccountId(account)) return null;
      const id = keyId(current.origin, account);
      if (vault.originOf(id) !== current.origin || !await keychain()) return null;
      const saved = (await vault.readFor(current.origin, [id]).catch(() => undefined))?.get(id)?.apiKey;
      return saved !== undefined && REMEMBERED.test(saved) ? saved : null;
    },
    async forgetKey(account: unknown): Promise<void> {
      if (session.kind === 'none' || !isAccountId(account)) return;
      const id = keyId(session.origin, account);
      if (vault.originOf(id) === session.origin) await vault.remove(id);
    },
    keychain,
    abort(id: unknown): void {
      if (typeof id === 'string') calls.get(id)?.abort();
    },
    async request(raw: unknown): Promise<AccountResponse> {
      const current = signedInSession();
      if (current === null) return { status: 401, headers: [], body: null };
      const address = current.origin;
      if (raw === null || typeof raw !== 'object') throw new TypeError('Invalid account request.');
      const { id, url, method, headers, body } = raw as Partial<AccountRequest>;
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) || calls.has(id) || calls.size >= MAX_CALLS ||
        typeof url !== 'string' || url.length > 2048 || typeof method !== 'string' || !Array.isArray(headers) || headers.length > 12) {
        throw new TypeError('Invalid account request.');
      }
      const target = new URL(url);
      if (target.origin !== address || target.href !== address + target.pathname || !allowedPath(target.pathname, method) ||
        (body !== undefined && (!(body instanceof Uint8Array) || body.byteLength > LIMIT || method !== 'PUT'))) {
        throw new TypeError('Invalid account route.');
      }
      const safe = new Headers({ Cookie: `${COOKIE_NAME}=${current.token}` });
      for (const header of headers) {
        if (!Array.isArray(header) || header.length !== 2 || typeof header[0] !== 'string' || typeof header[1] !== 'string' ||
          !ALLOWED_HEADERS.has(header[0].toLowerCase()) || header[1].length > 1024) throw new TypeError('Invalid account header.');
        safe.set(header[0], header[1]);
      }
      const controller = new AbortController();
      calls.set(id, controller);
      const signal = AbortSignal.any([lifetime.signal, controller.signal]);
      try {
        const response = await send(address, target.pathname, method, safe, body, signal);
        const exposed = [...response.headers].filter(([name]) => name === 'etag' || name === 'content-type');
        const bytes = await boundedBody(response, LIMIT);
        signal.throwIfAborted();
        return { status: response.status, headers: exposed, body: bytes };
      } finally {
        if (calls.get(id) === controller) calls.delete(id);
      }
    },
  };
}
