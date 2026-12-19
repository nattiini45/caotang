import type { DurableAccount } from './accounts.js';

/** What every route shares: its answers, its bounded body reads and the active-session check its statements repeat. */

export const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export function reply(status: number, message: string): Response {
  return Response.json({ message }, { status, headers: NO_STORE });
}

export function noContent(headers: Record<string, string> = {}): Response {
  return new Response(null, { status: 204, headers: { ...headers, ...NO_STORE } });
}

export const notFound = (): Response => reply(404, 'This API route does not exist.');
export const signInAgain = (): Response => reply(401, 'Sign in to continue.');
export const accountsUnavailable = (): Response => reply(503, 'Accounts are unavailable. Try again shortly.');

export const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const badProjectId = (): Response => reply(400, 'Use a project id of at most 64 letters, digits, - and _.');

/** The tail of every statement that may only touch a live, claimed account at the session's revision. */
export const ACTIVE_SESSION = `FROM accounts a JOIN invitations i ON i.account_id = a.account_id
WHERE a.account_id = ? AND a.github_id = ? AND a.session_revision = ?
AND a.status = 'active' AND i.state = 'claimed'`;

export async function sessionAlive(db: D1DatabaseSession, account: DurableAccount): Promise<boolean> {
  return await db.prepare(`SELECT a.account_id AS id ${ACTIVE_SESSION}`).bind(account.id, account.githubId, account.revision).first() !== null;
}

/** The refusal a mutation meets when it does not name the account it was signed in as (`X-Caotang-Account`), or null. */
export function accountChanged(request: Request, account: DurableAccount): Response | null {
  return request.headers.get('X-Caotang-Account') === account.id ? null : reply(412, 'The signed-in account changed. Load the account again.');
}

/** A versioned slot's own bound, so a precondition far above it is refused rather than stored. */
export const MAX_VERSION = 2147483647;

/** A write that landed at `version`, which is also its ETag. */
export function versioned(version: number, status = 200): Response {
  return Response.json({ version }, { status, headers: { ETag: `"${version}"`, ...NO_STORE } });
}

/**
 * Holds the account's counter in `table` at or above `version`, so a slot replaced or removed never reuses a version. It
 * rides in the same batch as the write it records: a counter left behind by a failed second statement could let a stale
 * precondition match again.
 */
export function rememberVersion(db: D1DatabaseSession, table: 'account_key_record_versions' | 'account_vault_versions', account: DurableAccount, version: number): D1PreparedStatement {
  return db.prepare(`INSERT INTO ${table} (account_id, version)
    SELECT a.account_id, ? ${ACTIVE_SESSION}
    ON CONFLICT (account_id) DO UPDATE SET version = MAX(version, excluded.version)`)
    .bind(version, account.id, account.githubId, account.revision);
}

/** The stream's bytes, or null once they pass `max`: an oversized body is refused, never truncated. */
export async function readCapped(stream: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const bytes = new Uint8Array(max);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, length);
      if (length + value.length > max) return null;
      bytes.set(value, length);
      length += value.length;
    }
  } catch {
    return null;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/** A JSON request body of at most `max` bytes of strict UTF-8, or undefined when its type, size, encoding or syntax is wrong. */
export async function readJson(request: Request, max: number): Promise<unknown> {
  if (request.headers.get('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json' || !request.body) return undefined;
  const bytes = await readCapped(request.body, max);
  if (bytes === null) return undefined;
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return undefined;
  }
}

/** An object with exactly these own keys and no other. */
export function exactObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

/** The decoded bytes, as a binary string, of canonical base64 holding `min` to `max` bytes; null for anything else. */
export function base64Bytes(value: unknown, min: number, max = min): string | null {
  if (typeof value !== 'string') return null;
  try {
    const bytes = atob(value);
    return bytes.length >= min && bytes.length <= max && btoa(bytes) === value ? bytes : null;
  } catch {
    return null;
  }
}

/** `"3"` or `3` reads as version 3, up to `max`; anything else is not a precondition a route accepts. */
export function preconditionVersion(header: string | null, max = Number.MAX_SAFE_INTEGER): number | null {
  const match = header === null ? null : /^"?(\d+)"?$/.exec(header.trim());
  if (match === null) return null;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= max ? parsed : null;
}
