import type { DurableAccount } from './accounts.js';
import { ACTIVE_SESSION, base64Bytes, exactObject, NO_STORE, preconditionVersion, readJson, reply, signInAgain } from './http.js';

const MAX_RECORD_BYTES = 1024;
/** The record version's own bound, so a precondition far above it is refused rather than stored. */
const MAX_VERSION = 2147483647;

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

/** A sealed master key — format byte, nonce, 32 bytes and a tag — and nothing else. */
const sealedMaster = (value: unknown): boolean => base64Bytes(value, 61)?.charCodeAt(0) === 1;

/**
 * Reads the record a create or a replacement carries. A create always stores a format-2 record: only a record that replaces
 * an existing one can be part-way through a rotation, and offering to store a rotating one first would leave an account whose
 * vault has never been sealed under the key it opens with. A replacement accepts either shape, because a rotation stores its
 * format-3 record at one version and the finished format-2 one at the next.
 */
async function readRecord(request: Request, accountId: string, mode: 'create' | 'replace'): Promise<string | null> {
  const record = await readJson(request, MAX_RECORD_BYTES);
  const legacy = mode === 'create' && exactObject(record, ['format', 'kdf', 'salt', 'wrappedMaster']) && record.format === 1;
  // Format 2 binds the record to the account that stored it; a record naming another account is refused rather than stored.
  const bound = exactObject(record, ['format', 'accountId', 'kdf', 'salt', 'wrappedMaster', 'verifier']) && record.format === 2;
  // Format 3 is the record a rotation stores between its two steps: the bound shape plus the master key it retires.
  const rotating = mode === 'replace' && exactObject(record, ['format', 'accountId', 'kdf', 'salt', 'wrappedMaster', 'verifier', 'retired']) && record.format === 3;
  if (!legacy && !bound && !rotating) return null;
  const { accountId: named, kdf, salt, wrappedMaster, verifier, retired } = record as Record<string, unknown>;
  if ((bound || rotating) && (named !== accountId || base64Bytes(verifier, 32) === null)) return null;
  if (rotating && !sealedMaster(retired)) return null;
  if (!exactObject(kdf, ['id', 'params']) || kdf.id !== 'argon2id') return null;
  if (!exactObject(kdf.params, ['memoryKiB', 'iterations', 'parallelism'])) return null;
  const { memoryKiB, iterations, parallelism } = kdf.params;
  if (!integer(parallelism, 1, 4) || !integer(iterations, 1, 10) || !integer(memoryKiB, 8 * parallelism, 262_144)) return null;
  if (base64Bytes(salt, 16, 64) === null || !sealedMaster(wrappedMaster)) return null;
  const canonical = { kdf: { id: 'argon2id', params: { memoryKiB, iterations, parallelism } }, salt, wrappedMaster };
  if (rotating) return JSON.stringify({ format: 3, accountId, ...canonical, verifier, retired });
  return bound
    ? JSON.stringify({ format: 2, accountId, ...canonical, verifier })
    : JSON.stringify({ format: 1, ...canonical });
}

export async function accountKeyRecordRoute(request: Request, account: DurableAccount, db: D1DatabaseSession): Promise<Response> {
  const { id, githubId, revision } = account;
  if (request.method !== 'GET' && request.method !== 'POST' && request.method !== 'PUT') {
    return reply(405, 'Use GET to read the account key record, POST to create it or PUT to replace it.');
  }
  if (request.headers.get('X-Caotang-Account') !== id) return reply(412, 'The signed-in account changed. Load the account again.');
  const current = () => db.prepare(`SELECT (SELECT record_json FROM account_key_records WHERE account_id = a.account_id) AS record_json,
    (SELECT version FROM account_key_records WHERE account_id = a.account_id) AS version
    ${ACTIVE_SESSION}`).bind(id, githubId, revision).first<{ record_json: string | null; version: number | null }>();
  /**
   * Holds the account's record version at or above `version`, so a record replaced twice keeps counting instead of reusing a
   * version. It rides in the same batch as the write it records, so a counter left behind by a failed second statement can
   * never let a stale precondition match again.
   */
  const remember = (version: number) => db.prepare(`INSERT INTO account_key_record_versions (account_id, version)
    SELECT a.account_id, ? ${ACTIVE_SESSION}
    ON CONFLICT (account_id) DO UPDATE SET version = MAX(version, excluded.version)`)
    .bind(version, id, githubId, revision);
  const noRecord = () => reply(404, 'No account key record has been created.');
  const moved = 'The account key record changed. Read it again and replace it at its version.';
  try {
    if (request.method === 'GET') {
      const row = await current();
      if (row === null) return signInAgain();
      if (row.record_json === null || row.version === null) return noRecord();
      return new Response(row.record_json, { headers: { 'Content-Type': 'application/json', ETag: `"${row.version}"`, ...NO_STORE } });
    }
    if (request.method === 'PUT') {
      // A replacement is always bound to the account and always lands on the version it was prepared against, so two browsers
      // changing the passphrase at once cannot overwrite each other: the loser reads the record again.
      const record = await readRecord(request, id, 'replace');
      if (record === null) return reply(400, 'Send a valid wrapped account key record bound to this account.');
      const expected = preconditionVersion(request.headers.get('If-Match'), MAX_VERSION);
      if (expected === null) return reply(400, 'Send If-Match with the record version to replace it.');
      const loaded = await current();
      if (loaded === null) return signInAgain();
      if (loaded.version === null) return noRecord();
      if (loaded.version !== expected) return reply(412, moved);
      const next = expected + 1;
      if (next > MAX_VERSION) return reply(412, 'The account key record has reached its last version.');
      const written = await db.batch([
        db.prepare(`UPDATE account_key_records SET record_json = ?, version = version + 1
          WHERE version = ? AND account_id IN (SELECT a.account_id ${ACTIVE_SESSION})`)
          .bind(record, expected, id, githubId, revision),
        remember(next),
      ]);
      if (written[0]?.meta.changes === 1) return Response.json({ version: next }, { status: 200, headers: { ETag: `"${next}"`, ...NO_STORE } });
      return await current() === null ? signInAgain() : reply(412, moved);
    }
    const record = await readRecord(request, id, 'create');
    if (record === null) return reply(400, 'Send a valid wrapped account key record.');
    const inserted = await db.batch([
      db.prepare(`INSERT INTO account_key_records (account_id, record_json)
        SELECT a.account_id, ? ${ACTIVE_SESSION}
        ON CONFLICT (account_id) DO NOTHING`).bind(record, id, githubId, revision),
      remember(1),
    ]);
    if (inserted[0]?.meta.changes === 1) return new Response(null, { status: 201, headers: NO_STORE });
    return await current() === null ? signInAgain() : reply(409, 'An account key record already exists.');
  } catch {
    return reply(503, 'The account key record is unavailable. Try again shortly.');
  }
}
