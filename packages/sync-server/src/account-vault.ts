import type { DurableAccount } from './accounts.js';
import {
  accountChanged, ACTIVE_SESSION, base64Bytes, exactObject, MAX_VERSION, NO_STORE, noContent, preconditionVersion, readJson, rememberVersion, reply, signInAgain,
  versioned,
} from './http.js';

/**
 * The sealed provider-key vault — hosted.md §2.5, sync-server.md. One opaque object per account, replaced under a
 * version precondition. The server never parses it, never logs it and cannot tell which provider profiles exist: it
 * keeps base64 bytes and a counter.
 */

const MAX_VAULT_BYTES = 64 * 1024;

/** The vault a write carries: canonical base64 of between 1 and `MAX_VAULT_BYTES` bytes, or null. */
async function readVault(request: Request): Promise<string | null> {
  // The read itself bounds the body: an oversized one overflows the buffer and is refused, never truncated.
  const body = await readJson(request, MAX_VAULT_BYTES * 2);
  if (!exactObject(body, ['vault'])) return null;
  return base64Bytes(body['vault'], 1, MAX_VAULT_BYTES) === null ? null : body['vault'] as string;
}

export async function accountVaultRoute(request: Request, account: DurableAccount, db: D1DatabaseSession): Promise<Response> {
  const { id, githubId, revision } = account;
  if (request.method !== 'GET' && request.method !== 'PUT' && request.method !== 'DELETE') {
    return reply(405, 'Use GET to read the vault, PUT to commit it or DELETE to remove it.');
  }
  const changed = accountChanged(request, account);
  if (changed) return changed;
  const current = () => db.prepare(`SELECT (SELECT version FROM account_vaults WHERE account_id = a.account_id) AS version
    ${ACTIVE_SESSION}`).bind(id, githubId, revision).first<{ version: number | null }>();
  /** A refused write: the session ended, or the vault moved under it. */
  const refused = async (message: string) => await current() === null ? signInAgain() : reply(412, message);
  const remember = (version: number) => rememberVersion(db, 'account_vault_versions', account, version);
  try {
    if (request.method === 'GET') {
      const row = await db.prepare(`SELECT (SELECT version FROM account_vaults WHERE account_id = a.account_id) AS version,
        (SELECT vault FROM account_vaults WHERE account_id = a.account_id) AS vault,
        (COALESCE((SELECT version FROM account_vault_versions WHERE account_id = a.account_id), 0) + 1) AS next
        ${ACTIVE_SESSION}`).bind(id, githubId, revision).first<{ version: number | null; vault: string | null; next: number }>();
      if (row === null) return signInAgain();
      if (row.version === null || row.vault === null) return Response.json({ version: row.next }, { status: 404, headers: NO_STORE });
      return Response.json({ version: row.version, vault: row.vault }, { headers: { ETag: `"${row.version}"`, ...NO_STORE } });
    }
    if (request.method === 'DELETE') {
      const expected = preconditionVersion(request.headers.get('If-Match'));
      if (expected === null) return reply(400, 'Send If-Match with the vault version to remove.');
      const [, removed] = await db.batch([
        db.prepare(`INSERT INTO account_vault_versions (account_id, version)
          SELECT a.account_id, ? ${ACTIVE_SESSION}
          AND (SELECT version FROM account_vaults WHERE account_id = a.account_id) = ?
          ON CONFLICT (account_id) DO UPDATE SET version = MAX(version, excluded.version)`)
          .bind(expected, id, githubId, revision, expected),
        db.prepare(`DELETE FROM account_vaults
          WHERE version = ? AND account_id IN (SELECT a.account_id ${ACTIVE_SESSION})`).bind(expected, id, githubId, revision),
      ]);
      if (removed?.meta.changes === 1) return noContent();
      return refused('The vault changed. Read it again before removing it.');
    }
    const create = request.headers.get('If-None-Match')?.trim() === '*';
    const expected = create ? 0 : preconditionVersion(request.headers.get('If-Match'));
    if (expected === null) return reply(400, 'Use If-None-Match: * to create the vault, or If-Match with its version to replace it.');
    const body = await readVault(request);
    if (body === null) return reply(400, `Send {"vault": "<base64>"} of at most ${MAX_VAULT_BYTES} sealed bytes.`);
    if (create) {
      const seal = preconditionVersion(request.headers.get('X-Caotang-Vault-Version'), MAX_VERSION);
      if (seal === null) return reply(400, 'Send X-Caotang-Vault-Version with the version you sealed the vault at.');
      const claim = await db.prepare(`SELECT (COALESCE((SELECT version FROM account_vault_versions WHERE account_id = a.account_id), 0) + 1) AS version
        ${ACTIVE_SESSION}`).bind(id, githubId, revision).first<{ version: number }>();
      if (claim === null) return signInAgain();
      if (claim.version !== seal) return reply(412, 'The vault version moved. Read the vault, seal at the version it names and commit again.');
      const written = await db.batch([
        db.prepare(`INSERT INTO account_vaults (account_id, vault, version, updated_at)
          SELECT a.account_id, ?, ?, ? ${ACTIVE_SESSION}
          ON CONFLICT (account_id) DO NOTHING`).bind(body, seal, new Date().toISOString(), id, githubId, revision),
        remember(seal),
      ]);
      if (written[0]?.meta.changes === 1) return versioned(seal, 201);
      return refused('A vault already exists. Read it and commit onto its version.');
    }
    const loaded = await current();
    if (loaded === null) return signInAgain();
    if (loaded.version !== expected) return reply(412, 'The vault changed. Read it again and commit onto its version.');
    const next = expected + 1;
    if (next > MAX_VERSION) return reply(412, 'The vault has reached its last version.');
    const written = await db.batch([
      db.prepare(`UPDATE account_vaults SET vault = ?, version = version + 1, updated_at = ?
        WHERE version = ? AND account_id IN (SELECT a.account_id ${ACTIVE_SESSION})`)
        .bind(body, new Date().toISOString(), expected, id, githubId, revision),
      remember(next),
    ]);
    if (written[0]?.meta.changes === 1) return versioned(next);
    return refused('The vault changed. Read it again and commit onto its version.');
  } catch {
    return reply(503, 'The account vault is unavailable. Try again shortly.');
  }
}
