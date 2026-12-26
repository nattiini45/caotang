import { request as httpRequest } from 'node:http';
import { beforeEach, describe, expect, it } from 'vitest';
import { QuotaStore } from '../src/quota.js';
import { payloadFingerprint } from '../src/fingerprint.js';
import { BlobPreconditionFailedError } from '../../remote-store/src/blob-store.js';
import { RemoteQuotaExceededError } from '../../remote-store/src/errors.js';
import { createHttpBlobStore } from '../../remote-store/src/http-blob-store.js';
import { ORIGIN, startWorker } from './worker-fixture.js';

const MAX_OBJECT_BYTES = 64 * 1024 * 1024;
const PROJECT = 'p_0123456789';
const MIGRATIONS = ['0001_accounts.sql', '0002_quota.sql', '0003_quota_prune.sql', '0009_project_leases.sql'];

async function runtime(bindings: Record<string, string> = {}, options: { store?: boolean } = {}) {
  const h = await startWorker({ bindings, storage: true, bucket: options.store, triggers: true }, MIGRATIONS);
  const db = h.db!;
  const bucket = options.store === false ? undefined : await h.instance.getR2Bucket('PROJECT_STORE');
  const signIn = async (login: string) => (await h.signIn(login)).session ?? '';
  const put = (session: string, name: string, bytes: Uint8Array, precondition: Record<string, string>, key?: string) =>
    h.call(session, `/v1/projects/${PROJECT}/blobs/${name}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.byteLength), ...precondition, ...(key ? { 'Idempotency-Key': key } : {}) },
      body: bytes,
    });
  /** A call on one object, or on the project's listing when no name is given. */
  const blob = (session: string, name?: string, init?: Parameters<typeof h.call>[2]) =>
    h.call(session, `/v1/projects/${PROJECT}/blobs${name === undefined ? '' : `/${name}`}`, init);
  const bytesOf = async (session: string, name: string) => new Uint8Array(await (await blob(session, name)).arrayBuffer());
  const usage = async (session: string) => (await h.account(session)).usage;
  const sweep = () => h.dispatch('/cdn-cgi/handler/scheduled');
  const accountId = async (session: string) => (await h.account(session)).id;
  /** Reader one, invited with `limitBytes` and signed in, with its account id. */
  const readerOne = async (limitBytes?: number) => {
    await h.invite('reader-one', limitBytes);
    const { session, accountId } = await h.signInAccount('reader-one');
    return { session, account: accountId };
  };
  /** The account's quota seam as the Worker's own writes use it, with a short lease at a pinned clock unless told otherwise. */
  const quota = (account: string, options: { leaseMs: number; now?: () => number } = { leaseMs: 100, now: () => 1_000 }) =>
    new QuotaStore(db, { accountId: account, revision: 1 }, options);
  /** A version object left by a write that never committed. */
  const version = (account: string, operationId: string, bytes: Uint8Array, fingerprint?: string) =>
    bucket!.put(`${account}/o/${operationId}`, bytes, { customMetadata: { project: PROJECT, name: 'manifest', ...(fingerprint === undefined ? {} : { fingerprint }) } });
  /** The live pointer of `manifest`, naming `operationId`. */
  const pointer = (account: string, operationId: string, size: number, uploaded: number) =>
    bucket!.put(`${account}/live/${PROJECT}/manifest`, JSON.stringify({ operationId, size, uploaded }), { customMetadata: { operation: operationId, size: String(size) } });
  /** Reserves `bytes` under the operation's own id as its object key, and begins the write. */
  const writing = async (store: QuotaStore, operationId: string, bytes: number) => {
    await store.reserve(operationId, operationId, bytes);
    await store.beginWrite(operationId);
  };
  const stateOf = async (account: string, operationId: string) =>
    (await db.prepare('SELECT state FROM quota_operations WHERE account_id = ? AND operation_id = ?').bind(account, operationId).first<{ state: string }>())?.state;
  return { ...h, db, bucket, signIn, put, blob, bytesOf, usage, sweep, settleAll: sweep, accountId, readerOne, quota, writing, version, pointer, stateOf };
}

/** The two cases whose Worker configuration differs from the common storage deployment. */
const CONFIGURED_CASES: Record<string, () => ReturnType<typeof runtime>> = {
  'refuses storage with 503 when the deployment has no bucket': () => runtime({}, { store: false }),
  'exposes no storage routes in allowlist mode': () => runtime({ AUTHENTICATION_MODE: 'allowlist', ALLOWED_GITHUB_LOGINS: 'reader-one' }),
};

describe('the Worker’s encrypted object storage', () => {
  let h: Awaited<ReturnType<typeof runtime>>;

  // The runtime boots in the hook, not inside the case: it starts a workerd instance, which on GitHub's Windows
  // runner can take seconds, and the case's own deadline is five.
  beforeEach(async ({ task }) => {
    const configured = CONFIGURED_CASES[task.name];
    h = configured ? await configured() : await runtime();
  }, 30_000);

  it('creates, reads, replaces, lists and soft-deletes with ETag preconditions, retaining every version', async () => {
    const { session, account } = await h.readerOne();
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const created = await h.put(session, 'manifest', bytes, { 'If-None-Match': '*' });
    expect(created.status).toBe(201);
    const etag = created.headers.get('ETag')!;
    expect(etag).toMatch(/^"[^"]+"$/);
    const read = await h.blob(session, 'manifest');
    expect(read.status).toBe(200);
    expect(read.headers.get('ETag')).toBe(etag);
    expect(read.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(bytes);
    expect(await h.blob(session, 'absent')).toMatchObject({ status: 404 });

    const replaced = await h.put(session, 'manifest', new Uint8Array([9]), { 'If-Match': etag });
    expect(replaced.status).toBe(200);
    const nextEtag = replaced.headers.get('ETag')!;
    expect(nextEtag).not.toBe(etag);
    const listing = await (await h.blob(session)).json() as { name: string; etag: string; size: number }[];
    expect(listing).toEqual([{ name: 'manifest', etag: nextEtag, size: 1 }]);

    const deleted = await h.blob(session, 'manifest', { method: 'DELETE' });
    expect(deleted.status).toBe(204);
    expect(await h.blob(session, 'manifest')).toMatchObject({ status: 404 });
    expect(await (await h.blob(session)).json()).toEqual([]);
    expect((await h.blob(session, 'manifest', { method: 'DELETE' })).status).toBe(204);
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 570, reservedBytes: 0 });

    const objects = await h.bucket!.list({ prefix: `${account}/` });
    const keys = objects.objects.map((object) => object.key);
    expect(keys.filter((key) => key.startsWith(`${account}/o/`))).toHaveLength(2);
    expect(keys.filter((key) => key.startsWith(`${account}/history/`))).toHaveLength(2);
    expect(keys).toContain(`${account}/live/${PROJECT}/manifest`);
    const tombstone = await h.bucket!.head(`${account}/live/${PROJECT}/manifest`);
    expect(tombstone?.customMetadata?.deleted).toBe('1');

    const recreated = await h.put(session, 'manifest', new Uint8Array([7, 7]), { 'If-None-Match': '*' });
    expect(recreated.status).toBe(201);
    expect(await h.bytesOf(session, 'manifest')).toEqual(new Uint8Array([7, 7]));
  });

  it('refuses missing, malformed and stale preconditions without writing or keeping a charge', async () => {
    const { session, account } = await h.readerOne(10_000);
    const bytes = new Uint8Array([1]);
    const malformed: Record<string, string>[] = [{}, { 'If-None-Match': '*', 'If-Match': '"x"' }, { 'If-None-Match': '"x"' }, { 'If-Match': 'W/"x"' }];
    for (const precondition of malformed) {
      expect((await h.put(session, 'blob-one', bytes, precondition)).status).toBe(400);
    }
    const created = await h.put(session, 'blob-one', bytes, { 'If-None-Match': '*' });
    const etag = created.headers.get('ETag')!;
    expect((await h.put(session, 'blob-one', new Uint8Array([2]), { 'If-None-Match': '*' })).status).toBe(412);
    expect((await h.put(session, 'blob-one', new Uint8Array([2]), { 'If-Match': '"stale"' })).status).toBe(412);
    expect((await h.put(session, 'blob-two', bytes, { 'If-Match': etag })).status).toBe(412);
    expect(await h.bytesOf(session, 'blob-one')).toEqual(bytes);
    expect(await h.usage(session)).toEqual({ limitBytes: 10_000, usedBytes: 285, reservedBytes: 855 });
    await h.settleAll();
    expect(await h.usage(session)).toEqual({ limitBytes: 10_000, usedBytes: 285, reservedBytes: 0 });
    expect((await h.bucket!.list({ prefix: `${account}/o/` })).objects).toHaveLength(1);
  });

  it('validates the route, the content type and the declared length', async () => {
    const { session } = await h.readerOne();
    const bytes = new Uint8Array([1]);
    expect((await h.put(session, 'UPPER', bytes, { 'If-None-Match': '*' })).status).toBe(400);
    expect((await h.blob(session, 'a'.repeat(65))).status).toBe(400);
    expect((await h.call(session, '/v1/projects/bad%2Fid/blobs/manifest')).status).toBe(400);
    expect((await h.blob(session, 'manifest', { method: 'POST', body: bytes })).status).toBe(405);
    expect((await h.blob(session, undefined, { method: 'PUT', body: bytes })).status).toBe(405);
    expect((await h.blob(session, 'manifest', {
      method: 'PUT', headers: { 'If-None-Match': '*', 'Content-Length': '1' }, body: bytes,
    })).status).toBe(400);
    expect((await h.blob(session, 'manifest', {
      method: 'PUT', headers: { 'If-None-Match': '*', 'Content-Type': 'application/octet-stream' },
      body: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }),
      duplex: 'half',
    })).status).toBe(411);
    const rawPut = (headers: Record<string, string>, body: Buffer) => new Promise<number>((resolve, reject) => {
      const req = httpRequest(`${h.address}/v1/projects/${PROJECT}/blobs/manifest`, {
        method: 'PUT',
        headers: { 'MF-Original-URL': `${ORIGIN}/v1/projects/${PROJECT}/blobs/manifest`, Cookie: session, Origin: ORIGIN, ...headers },
      }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on('error', reject);
      req.end(body);
    });
    expect(await rawPut({ 'Content-Type': 'application/octet-stream', 'If-None-Match': '*', 'Content-Length': String(MAX_OBJECT_BYTES + 1) }, Buffer.from([1]))).toBe(413);
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 0, reservedBytes: 0 });
  }, 15_000);

  it('charges the minimum sealed size once and refuses one byte over the allowance', async () => {
    const { session, account } = await h.readerOne(1_000);
    expect((await h.put(session, 'blob-one', new Uint8Array(285), { 'If-None-Match': '*' })).status).toBe(201);
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 285, reservedBytes: 0 });
    const refused = await h.put(session, 'blob-two', new Uint8Array(716), { 'If-None-Match': '*' });
    expect(refused.status).toBe(507);
    expect(await h.blob(session, 'blob-two')).toMatchObject({ status: 404 });
    expect((await h.put(session, 'blob-two', new Uint8Array(715), { 'If-None-Match': '*' })).status).toBe(201);
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 1_000, reservedBytes: 0 });
    expect((await h.bucket!.list({ prefix: `${account}/o/` })).objects).toHaveLength(2);
    expect((await h.put(session, 'blob-three', new Uint8Array(0), { 'If-None-Match': '*' })).status).toBe(400);
    expect((await h.put(session, 'blob-three', new Uint8Array(1), { 'If-None-Match': '*' })).status).toBe(507);
  });

  it('replays a committed upload at the cap instead of refusing it, and refuses a fresh one', async () => {
    const { session } = await h.readerOne(285);
    const bytes = new Uint8Array(285).fill(7);
    const first = await h.put(session, 'manifest', bytes, { 'If-None-Match': '*' }, 'cap-replay');
    expect(first.status).toBe(201);
    const replay = await h.put(session, 'manifest', bytes, { 'If-None-Match': '*' }, 'cap-replay');
    expect(replay.status).toBe(200);
    expect(replay.headers.get('ETag')).toBe(first.headers.get('ETag'));
    expect((await h.put(session, 'manifest', bytes, { 'If-None-Match': '*' }, 'cap-fresh')).status).toBe(507);
    expect(await h.usage(session)).toEqual({ limitBytes: 285, usedBytes: 285, reservedBytes: 0 });
  });

  it('replays an idempotent upload without a second charge and refuses a repurposed or superseded key', async () => {
    const { session } = await h.readerOne();
    const bytes = new Uint8Array([4, 4, 4]);
    const first = await h.put(session, 'manifest', bytes, { 'If-None-Match': '*' }, 'upload-key-one');
    expect(first.status).toBe(201);
    const replay = await h.put(session, 'manifest', bytes, { 'If-None-Match': '*' }, 'upload-key-one');
    expect(replay.status).toBe(200);
    expect(replay.headers.get('ETag')).toBe(first.headers.get('ETag'));
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 285, reservedBytes: 0 });
    expect((await h.put(session, 'manifest', new Uint8Array([1]), { 'If-None-Match': '*' }, 'upload-key-one')).status).toBe(409);
    expect((await h.put(session, 'manifest', new Uint8Array([5, 5, 5]), { 'If-None-Match': '*' }, 'upload-key-one')).status).toBe(409);
    expect((await h.put(session, 'other-name', bytes, { 'If-None-Match': '*' }, 'upload-key-one')).status).toBe(409);
    const replaced = await h.put(session, 'manifest', new Uint8Array([5]), { 'If-Match': first.headers.get('ETag')! });
    expect(replaced.status).toBe(200);
    expect((await h.put(session, 'manifest', bytes, { 'If-None-Match': '*' }, 'upload-key-one')).status).toBe(409);
    expect((await h.put(session, 'manifest', bytes, { 'If-None-Match': '*' }, 'x'.repeat(121))).status).toBe(400);
  });

  it('keeps two accounts’ objects apart under the same project id and name', async () => {
    await h.invite('reader-two');
    const { session: one, account: oneId } = await h.readerOne();
    const two = await h.signIn('reader-two');
    expect((await h.put(one, 'manifest', new Uint8Array([1]), { 'If-None-Match': '*' })).status).toBe(201);
    expect(await h.blob(two, 'manifest')).toMatchObject({ status: 404 });
    expect(await (await h.blob(two)).json()).toEqual([]);
    expect((await h.put(two, 'manifest', new Uint8Array([2]), { 'If-None-Match': '*' })).status).toBe(201);
    expect(await h.bytesOf(one, 'manifest')).toEqual(new Uint8Array([1]));
    expect(await h.bytesOf(two, 'manifest')).toEqual(new Uint8Array([2]));
    const twoId = await h.accountId(two);
    const keys = (await h.bucket!.list()).objects.map((object) => object.key);
    expect(keys.some((key) => key.startsWith(`${oneId}/`))).toBe(true);
    expect(keys.some((key) => key.startsWith(`${twoId}/`))).toBe(true);
    expect(keys.every((key) => key.startsWith(`${oneId}/`) || key.startsWith(`${twoId}/`))).toBe(true);
  });

  it('exposes storage only to an account-mode session with a configured bucket', async () => {
    const { session } = await h.readerOne();
    expect((await h.dispatch(`/v1/projects/${PROJECT}/blobs/manifest`)).status).toBe(401);
    expect((await h.put(session, 'manifest', new Uint8Array([1]), { 'If-None-Match': '*' })).status).toBe(201);
    const crossOrigin = await h.dispatch(`/v1/projects/${PROJECT}/blobs/manifest`, {
      method: 'PUT', headers: { Cookie: session, Origin: 'https://elsewhere.example.invalid', 'Content-Type': 'application/octet-stream', 'If-None-Match': '*' }, body: new Uint8Array([2]),
    });
    expect(crossOrigin.status).toBe(403);
  });

  it('refuses storage with 503 when the deployment has no bucket', async () => {
    const { session } = await h.readerOne();
    expect((await h.put(session, 'manifest', new Uint8Array([1]), { 'If-None-Match': '*' })).status).toBe(503);
  });

  it('exposes no storage routes in allowlist mode', async () => {
    const legacy = await h.signIn('reader-one');
    expect((await h.put(legacy, 'manifest', new Uint8Array([1]), { 'If-None-Match': '*' })).status).toBe(404);
    expect((await h.blob(legacy)).status).toBe(404);
    expect((await h.sweep()).status).toBe(200);
  });

  it('sweeps an expired uncommitted write, fences the old writer and releases its charge', async () => {
    const { session, account } = await h.readerOne();
    const quota = h.quota(account);
    expect(await quota.reserve('orphan-op', 'orphan-op', 10)).toMatchObject({ ok: true });
    expect(await quota.beginWrite('orphan-op')).toMatchObject({ ok: true });
    await h.version(account, 'orphan-op', new Uint8Array(10));
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 0, reservedBytes: 10 });
    await h.sweep();
    expect(await h.bucket!.head(`${account}/fences/orphan-op`)).not.toBeNull();
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 0, reservedBytes: 0 });
    expect(await h.bucket!.head(`${account}/o/orphan-op`)).toBeNull();
    expect((await h.put(session, 'manifest', new Uint8Array(10), { 'If-None-Match': '*' }, 'orphan-op')).status).toBe(409);
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 0, reservedBytes: 0 });
  });

  it('keeps the charge and the data when an uncommitted write already reached the live pointer', async () => {
    const { session, account } = await h.readerOne();
    const quota = h.quota(account);
    await h.writing(quota, 'stuck-op', 10);
    await h.version(account, 'stuck-op', new Uint8Array(10));
    await h.pointer(account, 'stuck-op', 10, 1_000);
    await h.sweep();
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 0, reservedBytes: 10 });
    const read = await h.blob(session, 'manifest');
    expect(read.status).toBe(200);
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(new Uint8Array(10));
    expect((await h.put(session, 'manifest', new Uint8Array(10), { 'If-None-Match': '*' }, 'stuck-op')).status).toBe(409);
    await h.sweep();
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 0, reservedBytes: 10 });
    expect(await h.bucket!.head(`${account}/o/stuck-op`)).not.toBeNull();
  });

  it('retains the history and charge when a soft-deleted uncommitted version is swept', async () => {
    const { session, account } = await h.readerOne();
    const quota = h.quota(account);
    await h.writing(quota, 'deleted-op', 285);
    await h.version(account, 'deleted-op', new Uint8Array(285), 'deleted');
    await h.pointer(account, 'deleted-op', 285, 1_000);
    expect((await h.blob(session, 'manifest', { method: 'DELETE' })).status).toBe(204);
    expect(await h.bucket!.head(`${account}/history/deleted-op`)).not.toBeNull();
    await h.sweep();
    expect(await h.bucket!.head(`${account}/o/deleted-op`)).not.toBeNull();
    expect(await h.bucket!.head(`${account}/history/deleted-op`)).not.toBeNull();
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 0, reservedBytes: 285 });
  });

  it('defers settlement while the version is retained history and keeps its charge', async () => {
    const { session, account } = await h.readerOne();
    const quota = h.quota(account);
    await h.writing(quota, 'retained-op', 285);
    await h.version(account, 'retained-op', new Uint8Array(285), 'retained');
    await h.bucket!.put(`${account}/history/retained-op`, JSON.stringify({ projectId: PROJECT, name: 'manifest', reason: 'replaced' }));
    await h.pointer(account, 'later-op', 285, 2_000);
    await h.sweep();
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 0, reservedBytes: 285 });
    expect(await h.bucket!.head(`${account}/o/retained-op`)).not.toBeNull();
    expect(await h.bucket!.head(`${account}/history/retained-op`)).not.toBeNull();
    await h.sweep();
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 0, reservedBytes: 285 });
  });

  it('refuses a mismatched in-flight retry without aborting the shared lease', async () => {
    const { session, account } = await h.readerOne();
    const quota = h.quota(account, { leaseMs: 60_000 });
    await h.writing(quota, 'shared-op', 285);
    const original = new Uint8Array(285).fill(1);
    await h.version(account, 'shared-op', original, await payloadFingerprint(PROJECT, 'manifest', original));
    const mismatched = await h.put(session, 'manifest', new Uint8Array(285).fill(2), { 'If-None-Match': '*' }, 'shared-op');
    expect(mismatched.status).toBe(409);
    expect(await h.stateOf(account, 'shared-op')).toBe('writing');
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 0, reservedBytes: 285 });
    expect(await quota.commit('shared-op')).toMatchObject({ ok: true, operation: { state: 'committed' } });
  });

  it('does not abort the shared lease when a same-key retry has a malformed body', async () => {
    const { session, account } = await h.readerOne();
    const quota = h.quota(account, { leaseMs: 60_000 });
    await h.writing(quota, 'shared-body', 285);
    await new Promise<void>((resolve) => {
      const req = httpRequest(`${h.address}/v1/projects/${PROJECT}/blobs/manifest`, {
        method: 'PUT',
        headers: {
          'MF-Original-URL': `${ORIGIN}/v1/projects/${PROJECT}/blobs/manifest`,
          Cookie: session, Origin: ORIGIN,
          'Content-Type': 'application/octet-stream', 'Content-Length': '285', 'If-None-Match': '*', 'Idempotency-Key': 'shared-body',
        },
      }, (res) => { res.resume(); res.on('end', () => resolve()); });
      req.on('error', () => resolve());
      req.on('close', () => resolve());
      req.write(Buffer.from(new Uint8Array(10)));
      setTimeout(() => req.destroy(), 100);
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await h.stateOf(account, 'shared-body')).toBe('writing');
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 0, reservedBytes: 285 });
    expect(await quota.commit('shared-body')).toMatchObject({ ok: true, operation: { state: 'committed' } });
  }, 15_000);

  it('lets concurrent same-key uploads both succeed with one charge', async () => {
    const { session } = await h.readerOne();
    const bytes = new Uint8Array(285).fill(3);
    const [one, two] = await Promise.all([
      h.put(session, 'manifest', bytes, { 'If-None-Match': '*' }, 'twin-key'),
      h.put(session, 'manifest', bytes, { 'If-None-Match': '*' }, 'twin-key'),
    ]);
    expect([one.status, two.status].every((status) => status === 200 || status === 201)).toBe(true);
    expect(one.headers.get('ETag')).toBe(two.headers.get('ETag'));
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 285, reservedBytes: 0 });
    expect(await h.bytesOf(session, 'manifest')).toEqual(bytes);
  });

  it('prunes settled idempotency records past the retention window and allows key reuse', async () => {
    const { session, account } = await h.readerOne();
    const quota = h.quota(account);
    await quota.reserve('old-released', 'old-released', 10);
    await quota.cancel('old-released');
    await quota.reserve('recent-op', 'recent-op', 10);
    await h.sweep();
    const rows = await h.db.prepare('SELECT operation_id AS id FROM quota_operations WHERE account_id = ?').bind(account).all<{ id: string }>();
    const ids = rows.results.map((row) => row.id);
    expect(ids).not.toContain('old-released');
    expect(ids).toContain('recent-op');
    expect(await quota.reserve('old-released', 'old-released', 10)).toMatchObject({ ok: true, operation: { state: 'reserved' } });
    let refused = false;
    try {
      const blocked = await h.db.prepare('DELETE FROM quota_operations WHERE account_id = ? AND operation_id = ?').bind(account, 'recent-op').run();
      refused = !blocked.success;
    } catch {
      refused = true;
    }
    expect(refused).toBe(true);

    await h.writing(quota, 'fenced-op', 10);
    await h.version(account, 'fenced-op', new Uint8Array(10));
    await h.sweep();
    expect(await h.bucket!.head(`${account}/fences/fenced-op`)).not.toBeNull();
    expect(await h.bucket!.head(`${account}/o/fenced-op`)).toBeNull();
    expect((await h.put(session, 'manifest', new Uint8Array(10), { 'If-None-Match': '*' }, 'fenced-op')).status).toBe(409);
    await h.db.prepare('UPDATE quota_operations SET swept_at = ? WHERE account_id = ? AND operation_id = ?')
      .bind(Date.now() - 8 * 24 * 60 * 60 * 1000, account, 'fenced-op').run();
    await h.sweep();
    expect(await h.bucket!.head(`${account}/fences/fenced-op`)).toBeNull();
    expect(await h.bucket!.head(`${account}/fences/recent-op`)).not.toBeNull();
    expect(await h.db.prepare('SELECT operation_id FROM quota_operations WHERE account_id = ? AND operation_id = ?').bind(account, 'fenced-op').first()).toBeNull();
    const reused = await h.put(session, 'manifest', new Uint8Array(10), { 'If-None-Match': '*' }, 'fenced-op');
    expect(reused.status).toBe(201);
    expect(await h.usage(session)).toEqual({ limitBytes: 1_000, usedBytes: 285, reservedBytes: 0 });
  });

  it('round-trips the HTTP blob client through the real Worker and surfaces its typed errors', async () => {
    const { session } = await h.readerOne(2_048);
    const store = createHttpBlobStore({
      origin: ORIGIN,
      projectId: PROJECT,
      fetch: (url, init) => h.instance.dispatchFetch(String(url), {
        method: init?.method,
        redirect: 'manual',
        headers: {
          Cookie: session, Origin: ORIGIN, ...init?.headers,
          ...(init?.body instanceof Uint8Array ? { 'Content-Length': String(init.body.byteLength) } : {}),
        },
        body: init?.body as Uint8Array | string | undefined,
      }) as unknown as Promise<globalThis.Response>,
    });
    const bytes = new Uint8Array([8, 8, 8]);
    const created = await store.put('manifest', bytes, { ifNoneMatch: '*' });
    expect(await store.get('manifest')).toEqual({ bytes, etag: created.etag });
    const replaced = await store.put('manifest', new Uint8Array([9]), { ifMatch: created.etag });
    expect(await store.list()).toEqual([{ name: 'manifest', etag: replaced.etag }]);
    await expect(store.put('manifest', new Uint8Array([10]), { ifMatch: created.etag })).rejects.toBeInstanceOf(BlobPreconditionFailedError);
    await expect(store.put('blob-big', new Uint8Array(1_500), { ifNoneMatch: '*' })).rejects.toBeInstanceOf(RemoteQuotaExceededError);
    await store.delete('manifest');
    expect(await store.get('manifest')).toBeNull();
    expect(await store.list()).toEqual([]);
    await h.settleAll();
    expect(await h.usage(session)).toEqual({ limitBytes: 2_048, usedBytes: 570, reservedBytes: 0 });
  });
});