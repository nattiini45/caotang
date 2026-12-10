/**
 * The account's project records — hosted.md §5, sync-server.md. One row per project: the project key wrapped under the
 * account's master key and the project's sealed record (its name). Both are opaque to the server, which stores the
 * bytes it was handed and cannot read a project's name or its key. This is what lets a second device list the projects
 * an account has and open one it has never seen.
 *
 * Two routes, and neither can address another account: the account comes from the session only, a mutation must name
 * the account it was signed in as (`X-Caotang-Account`, the same precondition the vault uses, so a cookie change in
 * another tab cannot record a project under the wrong account), and every statement rechecks the active session and
 * its revision on the database primary.
 *
 * The record is a label and a wrapped key, not project content: a later write replaces it, which is what a rename is.
 * A manuscript's edits never travel this way — they go through the blob service, where the index precondition makes
 * an overwrite impossible (hosted.md §5, §7).
 */
import type { DurableAccount } from './accounts.js';
import { ACTIVE_SESSION, badProjectId, base64Bytes, exactObject, NO_STORE, PROJECT_ID, readJson, reply, sessionAlive, signInAgain } from './http.js';

/** The body of a write: `{wrappedKey, record}`, both canonical base64, and nothing else. */
const MAX_BODY_BYTES = 2048;

/** A wrapped project key: one format byte, a 12-byte nonce, 32 key bytes and a 16-byte tag. */
const WRAPPED_KEY_BYTES = 61;

/** The sealed project record: its own format byte plus a name of at most 200 characters. */
const MIN_RECORD_BYTES = 1;
const MAX_RECORD_BYTES = 1024;

async function readBody(request: Request): Promise<{ wrappedKey: string; record: string } | null> {
  const body = await readJson(request, MAX_BODY_BYTES);
  if (!exactObject(body, ['record', 'wrappedKey'])) return null;
  const { wrappedKey, record } = body;
  if (base64Bytes(wrappedKey, WRAPPED_KEY_BYTES) === null || base64Bytes(record, MIN_RECORD_BYTES, MAX_RECORD_BYTES) === null) return null;
  return { wrappedKey: wrappedKey as string, record: record as string };
}

interface RecordRow {
  id: string;
  wrappedKey: string;
  record: string;
  createdAt: number;
  updatedAt: number;
}

export async function projectRecordsRoute(request: Request, url: URL, account: DurableAccount, db: D1DatabaseSession): Promise<Response> {
  const { id, githubId, revision } = account;
  if (request.headers.get('X-Caotang-Account') !== id) return reply(412, 'The signed-in account changed. Load the account again.');
  try {
    if (url.pathname === '/v1/projects') {
      if (request.method !== 'GET') return reply(405, 'Use GET to list projects.');
      const rows = await db.prepare(`SELECT p.project_id AS id, p.wrapped_key AS wrappedKey, p.record AS record,
        p.created_at AS createdAt, p.updated_at AS updatedAt
        FROM project_records p WHERE p.account_id IN (SELECT a.account_id ${ACTIVE_SESSION})
        ORDER BY p.created_at, p.project_id`).bind(id, githubId, revision).all<RecordRow>();
      if (rows.results.length === 0 && !await sessionAlive(db, account)) return signInAgain();
      return Response.json({ projects: rows.results }, { headers: NO_STORE });
    }
    const projectId = url.pathname.slice('/v1/projects/'.length);
    if (!PROJECT_ID.test(projectId)) return badProjectId();
    if (request.method !== 'PUT') return reply(405, 'Use PUT to record a project.');
    const create = request.headers.get('If-None-Match')?.trim() === '*';
    if (request.headers.get('If-Match') !== null) return reply(400, 'Use If-None-Match: * to record a new project, or no precondition to replace its record.');
    const body = await readBody(request);
    if (body === null) return reply(400, 'Send {"wrappedKey": "<base64>", "record": "<base64>"} of at most 1024 sealed bytes.');
    const now = Date.now();
    // A create refuses a recorded project; without the precondition the row is replaced, which is what a rename is.
    const onConflict = create ? 'DO NOTHING'
      : 'DO UPDATE SET wrapped_key = excluded.wrapped_key, record = excluded.record, updated_at = excluded.updated_at';
    const written = await db.prepare(`INSERT INTO project_records (account_id, project_id, wrapped_key, record, created_at, updated_at)
      SELECT a.account_id, ?, ?, ?, ?, ? ${ACTIVE_SESSION}
      ON CONFLICT (account_id, project_id) ${onConflict}`).bind(projectId, body.wrappedKey, body.record, now, now, id, githubId, revision).run();
    if (written.meta.changes === 1) return Response.json({ recorded: true }, { status: create ? 201 : 200, headers: NO_STORE });
    if (!await sessionAlive(db, account)) return signInAgain();
    return reply(409, 'This project is already recorded. Replace its record instead.');
  } catch {
    return reply(503, 'Project records are unavailable. Try again shortly.');
  }
}
