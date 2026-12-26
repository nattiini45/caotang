import { createHash, createHmac, randomBytes } from 'node:crypto';
import { Log, LogLevel } from 'miniflare';
import { describe, expect, it } from 'vitest';
import { applyMigrations } from './d1-fixture.js';
import { ORIGIN, SECRET, signed, startWorker } from './worker-fixture.js';

const hubs = `
export class TestAccountHub extends AccountHub {
  async runAlarm() { await this.alarm(); }
  async nextAlarm() { return this.ctx.storage.getAlarm(); }
  async ageProfile(profile) {
    for (const socket of this.ctx.getWebSockets()) {
      const value = socket.deserializeAttachment();
      if (value?.profile === profile) socket.serializeAttachment({ ...value, connectedAt: Date.now() - 60_001 });
    }
    await this.alarm();
  }
}
`;
const ONE = '00000000-0000-4000-8000-000000000001';
const TWO = '00000000-0000-4000-8000-000000000002';
const KEY_RECORD_PATH = '/v1/account/key-record';
const VAULT_PATH = '/v1/account/vault';
const KEY_RECORD_MIGRATIONS = ['0004_account_key_records.sql', '0007_account_key_record_versions.sql'];
const VAULT_MIGRATIONS = ['0004_account_key_records.sql', '0005_account_vaults.sql', '0006_account_vault_versions.sql'];
/** A sealed master key: its format byte and 60 bytes of `fill`. */
const sealedMaster = (fill: number) => Buffer.concat([Buffer.of(1), Buffer.alloc(60, fill)]).toString('base64');
const wrappedRecord = (fill: number) => ({
  format: 1,
  kdf: { id: 'argon2id', params: { memoryKiB: 65_536, iterations: 3, parallelism: 1 } },
  salt: Buffer.alloc(16, fill).toString('base64'),
  wrappedMaster: sealedMaster(fill),
});

/** A format-2 record: bound to the account that writes it, with a 32-byte verifier for its master key. */
const boundRecord = (accountId: string, fill: number) => {
  const { format: _legacy, ...wrap } = wrappedRecord(fill);
  return { format: 2, accountId, ...wrap, verifier: Buffer.alloc(32, fill).toString('base64') };
};

/** A format-3 record: what a rotation stores between its two steps, bound like a format-2 one plus its retired key. */
const rotatingRecord = (accountId: string, fill: number) => ({ ...boundRecord(accountId, fill), format: 3, retired: sealedMaster(fill) });

/** An account ticket for an account no database holds. */
const unknownAccount = () => signed({
  purpose: 'session', origin: ORIGIN, expires: Date.now() + 60_000, mode: 'accounts',
  identity: { id: 'github:101', login: 'reader-one' }, account: { id: 'any', revision: 1 },
});

const MIGRATIONS = ['0001_accounts.sql', '0011_desktop_sessions.sql'];
const runtime = (bindings: Record<string, string> = {}, options: { migrate?: boolean; database?: boolean; log?: Log } = {}) =>
  startWorker({ bindings, hub: hubs, database: options.database, log: options.log }, options.migrate === false ? [] : MIGRATIONS);
type Harness = Awaited<ReturnType<typeof runtime>>;

/** The status `GET /v1/session` answers `worker` for a request carrying `cookie`. */
const sessionStatus = async (worker: Harness, cookie: string): Promise<number> => (await worker.dispatch('/v1/session', { headers: { Cookie: cookie } })).status;

type TestHub = {
  nextAlarm(): Promise<number | null>;
  runAlarm(): Promise<void>;
  ageProfile(profile: string): Promise<void>;
  ping(profile?: string, account?: { id: string; githubId: string; revision: number }): Promise<string>;
};

async function hubOf(h: Harness, name: string): Promise<TestHub> {
  const namespace = await h.instance.getDurableObjectNamespace('ACCOUNT_HUBS');
  return namespace.get(namespace.idFromName(name)) as unknown as TestHub;
}

/** Reader one, invited and signed in, after `migrations`, with the hub its account's sockets meet in. */
async function readerOne(migrations: readonly string[] = [], log?: Log) {
  const h = await runtime({}, { log });
  if (migrations.length) await applyMigrations(h.db!, [...migrations]);
  await h.invite('reader-one');
  const { session, accountId } = await h.signInAccount('reader-one');
  return { h, session, accountId, hub: await hubOf(h, accountId) };
}

describe('desktop connection grants', () => {
  it('requires browser approval on the same origin and issues one account session to the initiating app', async () => {
    const { h, browser, verifier, challenge, post } = await grants(['reader-one', 'reader-two']);
    const readerOne = browser.get('reader-one')!;
    const otherBrowser = browser.get('reader-two')!;
    const { code, connection } = await (await post('start', { challenge })).json() as { code: string; connection: string };
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{8}$/);
    const description = JSON.parse(Buffer.from(connection.split('.')[0]!, 'base64url').toString()) as { desktop: object };
    expect(description.desktop).not.toHaveProperty('code');
    expect(description.desktop).not.toHaveProperty('verifier');
    const approve = { connection, code, account: 'github:101' };
    expect((await post('redeem', { connection, verifier })).status).toBe(202);
    expect((await post('approve', approve)).status).toBe(401);
    expect((await post('approve', approve, readerOne, 'https://other.example')).status).toBe(403);
    expect((await post('approve', approve, otherBrowser)).status).toBe(412);
    expect((await post('approve', { ...approve, code: code === 'AAAAAAAA' ? 'BBBBBBBB' : 'AAAAAAAA' }, readerOne)).status).toBe(400);
    expect((await post('approve', approve, readerOne)).status).toBe(204);
    expect((await post('approve', { ...approve, account: 'github:202' }, otherBrowser)).status).toBe(410);
    expect((await post('redeem', { connection, verifier: randomBytes(32).toString('base64url') })).status).toBe(403);
    const results = await Promise.all([post('redeem', { connection, verifier }), post('redeem', { connection, verifier })]);
    expect(results.map((result) => result.status).sort()).toEqual([204, 410]);
    const desktop = results.find((result) => result.status === 204)!.headers.getSetCookie()[0]!.split(';')[0]!;
    expect(desktop).not.toBe(readerOne);
    const session = await h.dispatch('/v1/session', { headers: { Cookie: desktop } });
    expect(await session.json()).toEqual({ id: 'github:101', login: 'reader-one' });
    // The desktop ticket names its own server-side session, which its logout ends.
    const desktopTicket = JSON.parse(Buffer.from(desktop.split('=')[1]!.split('.')[0]!, 'base64url').toString()) as { client: string; sid: string };
    expect(desktopTicket).toMatchObject({ client: 'desktop', sid: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) });
    expect((await post('approve', approve, desktop)).status).toBe(401);
    expect((await post('approve', approve, readerOne)).status).toBe(410);
  });

  it('cancels or expires an unapproved connection without issuing a session', async () => {
    const { browser, verifier, challenge, post } = await grants(['reader-one']);
    const readerOne = browser.get('reader-one')!;
    const canceled = await (await post('start', { challenge })).json() as { code: string; connection: string };
    expect((await post('cancel', { connection: canceled.connection, verifier })).status).toBe(204);
    expect((await post('approve', { ...canceled, account: 'github:101' }, readerOne)).status).toBe(410);
    const payload = Buffer.from(JSON.stringify({
      purpose: 'desktop', origin: ORIGIN, expires: Date.now() - 1,
      desktop: { id: crypto.randomUUID(), challenge },
    })).toString('base64url');
    const expired = `${payload}.${createHmac('sha256', SECRET).update(payload).digest('base64url')}`;
    expect((await post('redeem', { connection: expired, verifier })).status).toBe(410);
  });

  it('ends exactly the desktop session that signs out, keeping the other desktop and the browser signed in', async () => {
    const { h, browser, desktopSession } = await grants(['reader-one']);
    const readerOne = browser.get('reader-one')!;
    const desktop = await desktopSession();
    const otherDesktop = await desktopSession();
    expect(await sessionStatus(h, otherDesktop)).toBe(200);
    const desktopSocket = await h.connect(desktop);
    const otherSocket = await h.connect(otherDesktop);
    expect((await h.dispatch('/v1/auth/logout', { method: 'POST', headers: { Cookie: desktop, Origin: ORIGIN } })).status).toBe(204);
    // Its open live socket is refused at the next admission; the other desktop's socket is not.
    desktopSocket.socket.send('ping');
    await expect.poll(() => desktopSocket.closeCode).toBe(1008);
    otherSocket.socket.send('ping');
    await expect.poll(() => otherSocket.messages).toEqual(['pong']);
    otherSocket.socket.terminate();
    expect(await sessionStatus(h, desktop)).toBe(401);
    expect((await h.dispatch('/v1/account', { headers: { Cookie: desktop } })).status).toBe(401);
    expect(await sessionStatus(h, otherDesktop)).toBe(200);
    expect(await sessionStatus(h, readerOne)).toBe(200);
  });

  it('signs browser-only cookies out without ending desktop sessions, and signs out everywhere at once', async () => {
    const { h, browser, desktopSession } = await grants(['reader-one']);
    const readerOne = browser.get('reader-one')!;
    const desktop = await desktopSession();
    const otherDesktop = await desktopSession();
    // A browser's own logout still only clears its cookie, as before: the ticket it held is not tracked on the server.
    expect((await h.dispatch('/v1/auth/logout', { method: 'POST', headers: { Cookie: readerOne, Origin: ORIGIN } })).status).toBe(204);
    expect(await sessionStatus(h, otherDesktop)).toBe(200);
    // Signing out everywhere in the browser ends every desktop session at once, on the still-valid browser ticket.
    expect((await h.dispatch('/v1/auth/logout-all', { method: 'POST', headers: { Cookie: readerOne, Origin: ORIGIN } })).status).toBe(204);
    expect(await sessionStatus(h, desktop)).toBe(401);
    expect(await sessionStatus(h, otherDesktop)).toBe(401);
  });

  it('does not accept desktop requests unless an account deployment opts in', async () => {
    const h = await runtime();
    expect((await h.dispatch('/v1/auth/desktop/start', {
      method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: '{}',
    })).status).toBe(404);
  });
});

/** A desktop-grant deployment with `logins` invited and signed in through the browser, the post helper, and the PKCE verifier. */
async function grants(logins: readonly string[]) {
  const h = await runtime({ DESKTOP_CONNECTOR: 'enabled' });
  for (const login of logins) await h.invite(login);
  const browser = new Map<string, string>();
  for (const login of logins) browser.set(login, (await h.signIn(login)).session!);
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const post = (route: string, body: object, cookie?: string, origin = ORIGIN) =>
    h.dispatch(`/v1/auth/desktop/${route}`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
  /** Opens and approves a grant for reader one's browser and redeems it for the desktop's session cookie. */
  const desktopSession = async () => {
    const started = await (await post('start', { challenge })).json() as { code: string; connection: string };
    expect((await post('approve', { connection: started.connection, code: started.code, account: 'github:101' }, browser.get('reader-one'))).status).toBe(204);
    return (await post('redeem', { connection: started.connection, verifier })).headers.getSetCookie()[0]!.split(';')[0]!;
  };
  return { h, browser, verifier, challenge, post, desktopSession };
}

describe('wrapped account key records', () => {
  /** Reader one's key-record calls: read, create with POST, and replace with PUT under an optional If-Match. */
  async function keyRecords(log?: Log) {
    const reader = await readerOne(KEY_RECORD_MIGRATIONS, log);
    const headers = { Cookie: reader.session, 'X-Caotang-Account': reader.accountId };
    const write = (method: string, body: string, extra: Record<string, string> = {}) => reader.h.dispatch(KEY_RECORD_PATH, {
      method, headers: { ...headers, Origin: ORIGIN, 'Content-Type': 'application/json', ...extra }, body,
    });
    return {
      ...reader, headers,
      read: () => reader.h.dispatch(KEY_RECORD_PATH, { headers }),
      create: (body: string) => write('POST', body),
      replace: (body: string, precondition?: string) => write('PUT', body, precondition === undefined ? {} : { 'If-Match': precondition }),
      stored: () => reader.h.db!.prepare('SELECT record_json FROM account_key_records').first('record_json'),
      count: () => reader.h.db!.prepare('SELECT count(*) AS count FROM account_key_records').first('count'),
    };
  }

  it('applies the additive migration to existing accounts, elects one creator, and reads the winning record only for that account', async () => {
    const h = await runtime();
    await h.invite('reader-one');
    await h.invite('reader-two');
    const { session: first, accountId: firstId } = await h.signInAccount('reader-one');
    const { session: second, accountId: secondId } = await h.signInAccount('reader-two');
    const read = (session?: string, id = firstId) => h.dispatch(KEY_RECORD_PATH, {
      headers: session ? { Cookie: session, 'X-Caotang-Account': id } : {},
    });
    expect((await read(first)).status).toBe(503);
    await applyMigrations(h.db!, KEY_RECORD_MIGRATIONS);
    expect((await read()).status).toBe(401);
    expect((await read(first)).status).toBe(404);
    const create = (record: object, origin = ORIGIN, method = 'POST', session = first) => h.dispatch(KEY_RECORD_PATH, {
      method, headers: { Cookie: session, Origin: origin, 'Content-Type': 'application/json', 'X-Caotang-Account': firstId }, body: JSON.stringify(record),
    });
    const records = [wrappedRecord(1), wrappedRecord(2)];
    expect((await create(records[0]!, 'https://unrelated.example.invalid')).status).toBe(403);
    expect((await create(records[0]!, ORIGIN, 'POST', second)).status).toBe(412);
    const attempts = await Promise.all(records.map((record) => create(record)));
    expect(attempts.map((response) => response.status).sort((a, b) => a - b)).toEqual([201, 409]);
    // A replacement needs a record and a precondition, and this account has only just created one.
    expect((await create(wrappedRecord(3), ORIGIN, 'DELETE')).status).toBe(405);
    expect((await create(wrappedRecord(3))).status).toBe(409);
    const winner = records[attempts.findIndex((response) => response.status === 201)]!;
    const loaded = await read(first);
    expect(loaded.status).toBe(200);
    expect(loaded.headers.get('Cache-Control')).toBe('no-store');
    expect(await loaded.json()).toEqual(winner);
    expect((await read(second)).status).toBe(412);
    expect((await read(second, secondId)).status).toBe(404);
    expect(await h.db!.prepare('SELECT * FROM account_key_records').all()).toMatchObject({
      results: [{ account_id: firstId, record_json: JSON.stringify(winner) }],
    });
  });

  it('stops serving the stored record, on every device, once the account is revoked', async () => {
    const h = await runtime();
    await h.invite('reader-one');
    const { session: first, accountId: firstId } = await h.signInAccount('reader-one');
    await applyMigrations(h.db!, KEY_RECORD_MIGRATIONS);
    const headers = { Origin: ORIGIN, 'Content-Type': 'application/json', 'X-Caotang-Account': firstId };
    expect((await h.dispatch(KEY_RECORD_PATH, { method: 'POST', headers: { ...headers, Cookie: first }, body: JSON.stringify(wrappedRecord(1)) })).status).toBe(201);
    const anotherDevice = (await h.signIn('reader-one')).session!;
    const read = (session: string) => h.dispatch(KEY_RECORD_PATH, { headers: { Cookie: session, 'X-Caotang-Account': firstId } });
    expect((await read(anotherDevice)).status).toBe(200);
    await h.revoke('reader-one');
    expect((await read(anotherDevice)).status).toBe(401);
    expect((await h.dispatch(KEY_RECORD_PATH, { method: 'POST', headers: { ...headers, Cookie: first }, body: JSON.stringify(wrappedRecord(3)) })).status).toBe(401);
  });

  it('refuses secret fields and invalid records without storing, logging or echoing their values', async () => {
    const messages: string[] = [];
    const { create, count } = await keyRecords(new class extends Log {
      protected override log(message: string): void { messages.push(message); }
    }(LogLevel.VERBOSE));
    const record = wrappedRecord(1);
    const passphrase = 'fictional-passphrase-that-must-not-be-echoed';
    const recoveryKey = 'fictional-recovery-key-that-must-not-be-echoed';
    for (const body of [
      JSON.stringify({ ...record, passphrase, recoveryKey }),
      JSON.stringify({ ...record, salt: recoveryKey }),
      JSON.stringify({ ...record, kdf: { ...record.kdf, params: { ...record.kdf.params, recoveryKey } } }),
      JSON.stringify({ ...record, kdf: { ...record.kdf, params: { ...record.kdf.params, memoryKiB: 262_145 } } }),
      JSON.stringify({ ...record, wrappedMaster: Buffer.alloc(61).toString('base64') }),
      JSON.stringify(record) + ' '.repeat(1024),
      '{"passphrase":"' + passphrase,
    ]) {
      const response = await create(body);
      expect(response.status).toBe(400);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(await response.json()).toEqual({ message: 'Send a valid wrapped account key record.' });
    }
    expect(await count()).toBe(0);
    expect(messages.join('\n')).not.toContain(passphrase);
    expect(messages.join('\n')).not.toContain(recoveryKey);
  });

  it('stores a record bound to the account that wrote it, and refuses one naming another account', async () => {
    const { accountId, create, read, count } = await keyRecords();

    // A record naming another account is refused: the wrap is bound to an account, so storing it here would be a record this
    // account could never open.
    expect((await create(JSON.stringify(boundRecord(TWO, 5)))).status).toBe(400);
    // So is one whose verifier is missing or the wrong length.
    const { verifier: _omitted, ...withoutVerifier } = boundRecord(accountId, 6);
    expect((await create(JSON.stringify(withoutVerifier))).status).toBe(400);
    expect((await create(JSON.stringify({ ...boundRecord(accountId, 6), verifier: Buffer.alloc(16, 1).toString('base64') }))).status).toBe(400);
    expect(await count()).toBe(0);

    const record = boundRecord(accountId, 7);
    expect((await create(JSON.stringify(record))).status).toBe(201);
    // It reads back exactly as it was written, bound record and all.
    expect(await (await read()).json()).toEqual(record);
  });

  it('replaces the record only at the version it was read at, so two browsers changing a passphrase cannot overwrite each other', async () => {
    const { h, accountId, create, replace, read, stored } = await keyRecords();

    // Nothing to replace yet, and a record that is not bound to this account is never a replacement.
    const first = boundRecord(accountId, 11);
    expect((await replace(JSON.stringify(first), '"1"')).status).toBe(404);
    expect((await create(JSON.stringify(first))).status).toBe(201);
    expect((await replace(JSON.stringify(wrappedRecord(12)), '"1"')).status).toBe(400);
    expect((await replace(JSON.stringify(boundRecord(TWO, 12)), '"1"')).status).toBe(400);
    expect((await replace(JSON.stringify(first))).status).toBe(400);

    expect((await read()).headers.get('ETag')).toBe('"1"');
    const second = boundRecord(accountId, 21);
    // A precondition this account has moved past is refused and writes nothing.
    expect((await replace(JSON.stringify(second), '"9"')).status).toBe(412);
    expect(await stored()).toBe(JSON.stringify(first));

    const replaced = await replace(JSON.stringify(second), '"1"');
    expect(replaced.status).toBe(200);
    expect(replaced.headers.get('ETag')).toBe('"2"');
    expect(await replaced.json()).toEqual({ version: 2 });
    expect(await stored()).toBe(JSON.stringify(second));
    expect((await read()).headers.get('ETag')).toBe('"2"');
    // The version the record just left is spent: replaying it cannot overwrite what replaced it.
    expect((await replace(JSON.stringify(boundRecord(accountId, 31)), '"1"')).status).toBe(412);
    expect(await stored()).toBe(JSON.stringify(second));
    expect((await replace(JSON.stringify(boundRecord(accountId, 41)), '"2"')).status).toBe(200);

    // A revoked session cannot replace anything.
    await h.revoke('reader-one');
    expect((await replace(JSON.stringify(boundRecord(accountId, 51)), '"3"')).status).toBe(401);
  });

  it('accepts a rotation’s record at the version it read, and only as a replacement', async () => {
    const { accountId, create, replace, read, stored } = await keyRecords();

    // A rotation cannot be the first record an account has: there is no vault sealed under the key it would retire.
    expect((await create(JSON.stringify(rotatingRecord(accountId, 61)))).status).toBe(400);
    expect((await create(JSON.stringify(boundRecord(accountId, 62)))).status).toBe(201);

    // The rotating record is a replacement, stored under the version it was read at and read back exactly as stored.
    const rotating = rotatingRecord(accountId, 63);
    const replaced = await replace(JSON.stringify(rotating), '"1"');
    expect(replaced.status).toBe(200);
    expect(replaced.headers.get('ETag')).toBe('"2"');
    expect(await (await read()).json()).toEqual(rotating);
    expect(await stored()).toBe(JSON.stringify(rotating));

    // The finished record replaces it in turn, and the retired field is what tells the two apart.
    const finished = boundRecord(accountId, 64);
    expect((await replace(JSON.stringify({ ...rotating, retired: 'AAAA' }), '"2"')).status).toBe(400);
    expect((await replace(JSON.stringify({ ...rotating, retired: undefined }), '"2"')).status).toBe(400);
    expect((await replace(JSON.stringify({ ...rotating, accountId: TWO }), '"2"')).status).toBe(400);
    expect((await replace(JSON.stringify(finished), '"2"')).status).toBe(200);
    expect(await read().then((r) => r.json())).toEqual(finished);
  });

  it('refuses a wrapped record no browser could unlock, leaving the account’s single slot free', async () => {
    const { create, count, stored } = await keyRecords();
    const record = wrappedRecord(2);
    for (const body of [
      JSON.stringify({ ...record, salt: '' }),
      JSON.stringify({ ...record, salt: Buffer.alloc(8, 3).toString('base64') }),
      JSON.stringify({ ...record, salt: Buffer.alloc(65, 3).toString('base64') }),
      JSON.stringify({ ...record, wrappedMaster: '' }),
      JSON.stringify({ ...record, wrappedMaster: Buffer.concat([Buffer.of(1), Buffer.alloc(59, 3)]).toString('base64') }),
      JSON.stringify({ ...record, wrappedMaster: Buffer.concat([Buffer.of(2), Buffer.alloc(60, 3)]).toString('base64') }),
    ]) {
      const response = await create(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ message: 'Send a valid wrapped account key record.' });
    }
    expect(await count()).toBe(0);
    expect((await create(JSON.stringify(record))).status).toBe(201);
    expect((await create(JSON.stringify(wrappedRecord(4)))).status).toBe(409);
    expect(await stored()).toBe(JSON.stringify(record));
  });
});

describe('the sealed provider-key vault', () => {
  const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

  /** Reader one's vault calls, each with the session, the app's origin and the account header. */
  async function vault(migrations = VAULT_MIGRATIONS) {
    const reader = await readerOne(migrations);
    const headers = (extra: Record<string, string> = {}) => ({ Cookie: reader.session, Origin: ORIGIN, 'X-Caotang-Account': reader.accountId, ...extra });
    return {
      ...reader, headers,
      read: (extra: Record<string, string> = {}) => reader.h.dispatch(VAULT_PATH, { headers: headers(extra) }),
      put: (sealed: string, extra: Record<string, string>) => reader.h.dispatch(VAULT_PATH, {
        method: 'PUT', headers: headers({ 'Content-Type': 'application/json', ...extra }), body: JSON.stringify({ vault: sealed }),
      }),
      remove: (extra: Record<string, string> = {}) => reader.h.dispatch(VAULT_PATH, { method: 'DELETE', headers: headers(extra) }),
    };
  }

  it('commits once, replaces under a version precondition, and never parses what it stores', async () => {
    const { h, headers, read, put } = await vault();

    const empty = await read();
    expect(empty.status).toBe(404);
    expect(await empty.json()).toEqual({ version: 1 });
    const first = base64(new Uint8Array(1 + 12 + 40 + 16).fill(2));
    expect((await put(first, { 'If-None-Match': '*' })).status).toBe(400);
    expect((await put(first, { 'If-None-Match': '*', 'X-Caotang-Vault-Version': '2' })).status).toBe(412);
    expect(await h.db!.prepare('SELECT count(*) AS count FROM account_vaults').first('count')).toBe(0);
    const created = await put(first, { 'If-None-Match': '*', 'X-Caotang-Vault-Version': '1' });
    expect(created.status).toBe(201);
    expect(created.headers.get('ETag')).toBe('"1"');
    expect(await created.json()).toEqual({ version: 1 });

    const loaded = await read();
    expect(loaded.status).toBe(200);
    expect(loaded.headers.get('ETag')).toBe('"1"');
    expect(loaded.headers.get('Cache-Control')).toBe('no-store');
    expect(await loaded.json()).toEqual({ version: 1, vault: first });

    expect((await put(first, { 'If-Match': '"7"' })).status).toBe(412);
    expect((await put(first, { 'If-Match': '"2147483646"' })).status).toBe(412);
    expect(await h.db!.prepare('SELECT version FROM account_vault_versions').first('version')).toBe(1);
    const second = base64(new Uint8Array(1 + 12 + 48 + 16).fill(3));
    const replaced = await put(second, { 'If-Match': '"1"' });
    expect(replaced.status).toBe(200);
    expect(replaced.headers.get('ETag')).toBe('"2"');
    expect(await read().then((r) => r.json())).toEqual({ version: 2, vault: second });

    expect((await put(base64(new Uint8Array(4)), {})).status).toBe(400);
    expect((await put('not base64', { 'If-Match': '"2"' })).status).toBe(400);
    expect((await put(base64(new Uint8Array(4)), { 'If-Match': '"2"' })).status).toBe(200);
    expect((await read({ 'X-Caotang-Account': 'some-other-account' })).status).toBe(412);
    expect((await h.dispatch(VAULT_PATH, { method: 'POST', headers: headers() })).status).toBe(405);
  });

  it('removes the vault under its version, and refuses an oversized body without storing anything', async () => {
    const { h, read, put, remove } = await vault();
    const created = { 'If-None-Match': '*', 'X-Caotang-Vault-Version': '1' };
    expect((await put(base64(new Uint8Array(64 * 1024 + 1)), created)).status).toBe(400);
    expect(await h.db!.prepare('SELECT count(*) AS count FROM account_vaults').first('count')).toBe(0);

    expect((await put(base64(new Uint8Array(80).fill(4)), created)).status).toBe(201);
    expect((await remove()).status).toBe(400);
    expect((await remove({ 'If-Match': '"9"' })).status).toBe(412);
    expect((await remove({ 'If-Match': '"1"' })).status).toBe(204);
    expect((await read()).status).toBe(404);
    expect((await remove({ 'If-Match': '"1"' })).status).toBe(412);
  });

  it('never reuses a version after removal, so a stale precondition cannot overwrite the replacement', async () => {
    const { read, put, remove } = await vault();

    const first = base64(new Uint8Array(80).fill(5));
    const second = base64(new Uint8Array(80).fill(6));
    expect((await put(first, { 'If-None-Match': '*', 'X-Caotang-Vault-Version': '1' })).status).toBe(201);
    const replaced = await put(second, { 'If-Match': '"1"' });
    expect(replaced.status).toBe(200);
    expect(replaced.headers.get('ETag')).toBe('"2"');

    expect((await remove({ 'If-Match': '"2"' })).status).toBe(204);
    const empty = await read();
    expect(empty.status).toBe(404);
    expect(await empty.json()).toEqual({ version: 3 });

    const third = base64(new Uint8Array(80).fill(7));
    expect((await put(third, { 'If-None-Match': '*', 'X-Caotang-Vault-Version': '1' })).status).toBe(412);
    const recreated = await put(third, { 'If-None-Match': '*', 'X-Caotang-Vault-Version': '3' });
    expect(recreated.status).toBe(201);
    expect(recreated.headers.get('ETag')).toBe('"3"');
    expect(await recreated.json()).toEqual({ version: 3 });

    expect((await put(first, { 'If-Match': '"1"' })).status).toBe(412);
    expect((await remove({ 'If-Match': '"2"' })).status).toBe(412);
    expect(await read().then((r) => r.json())).toEqual({ version: 3, vault: third });
  });

  it('keeps the version of a vault committed before the counter existed', async () => {
    const { h, accountId, put, remove } = await vault(['0004_account_key_records.sql', '0005_account_vaults.sql']);

    const first = base64(new Uint8Array(80).fill(8));
    await h.db!.prepare('INSERT INTO account_vaults (account_id, vault, version, updated_at) VALUES (?, ?, 1, ?)')
      .bind(accountId, first, new Date().toISOString()).run();
    await applyMigrations(h.db!, ['0006_account_vault_versions.sql']);

    expect((await remove({ 'If-Match': '"1"' })).status).toBe(204);
    const recreated = await put(base64(new Uint8Array(80).fill(9)), { 'If-None-Match': '*', 'X-Caotang-Vault-Version': '2' });
    expect(recreated.status).toBe(201);
    expect(recreated.headers.get('ETag')).toBe('"2"');
    expect((await put(first, { 'If-Match': '"1"' })).status).toBe(412);
  });
});

describe('the Worker in account mode', () => {
  it('claims an invited numeric identity at sign-in and serves its own account and usage', async () => {
    const h = await runtime();
    await h.invite('reader-one', 64);
    const { finish, session } = await h.signIn('reader-one');
    expect(finish.status).toBe(302);
    expect(session).toBeDefined();
    const identity = await (await h.dispatch('/v1/session', { headers: { Cookie: session! } })).json();
    expect(identity).toEqual({ id: 'github:101', login: 'reader-one' });
    const account = await h.account(session!);
    expect(account.id).toMatch(/^[a-f0-9-]{36}$/);
    expect(account.usage).toEqual({ limitBytes: 64, usedBytes: 0, reservedBytes: 0 });
    expect(account.id).not.toBe('101');
    const record = JSON.stringify(account);
    expect(record).not.toContain('github:101');
    expect(record).not.toContain('reader-one');
    expect((await h.dispatch('/v1/account')).status).toBe(401);
    expect((await h.signIn('reader-one')).session).toBeDefined();
  });

  it('never falls back to the allowlist for an uninvited, missing or misconfigured account store', async () => {
    const h = await runtime({ ALLOWED_GITHUB_LOGINS: 'uninvited-reader' });
    const refused = await h.signIn('uninvited-reader');
    expect(refused.finish.status).toBe(403);
    expect(refused.session).toBeUndefined();
    const withoutDatabase = await runtime({ ALLOWED_GITHUB_LOGINS: 'reader-one' }, { database: false });
    expect((await withoutDatabase.dispatch('/v1/auth/github')).status).toBe(503);
    expect(await (await withoutDatabase.dispatch('/')).text()).toBe('static shell');
    expect((await withoutDatabase.dispatch('/healthz')).status).toBe(200);
    const unknown = await runtime({ AUTHENTICATION_MODE: 'accounts-only' });
    expect((await unknown.dispatch('/v1/auth/github')).status).toBe(503);
    const cookie = unknownAccount();
    const cleared = await withoutDatabase.dispatch('/v1/auth/logout', { method: 'POST', headers: { Cookie: cookie, Origin: ORIGIN } });
    expect(cleared.status).toBe(204);
    expect(cleared.headers.getSetCookie()[0]).toContain('Max-Age=0');
    expect((await withoutDatabase.dispatch('/v1/auth/logout', { method: 'POST', headers: { Cookie: cookie } })).status).toBe(503);
    expect((await withoutDatabase.dispatch('/v1/auth/logout', { method: 'POST', headers: { Cookie: `${cookie}x`, Origin: ORIGIN } })).status).toBe(503);
    expect(await sessionStatus(withoutDatabase, cookie)).toBe(503);
  });

  it('returns a sanitized 503 when the account database fails and issues no session', async () => {
    const h = await runtime({}, { migrate: false });
    const { finish, session } = await h.signIn('reader-one');
    expect(finish.status).toBe(503);
    expect(session).toBeUndefined();
    const text = await finish.text();
    expect(text).not.toMatch(/no such table|SQL|D1_ERROR/i);
    const protectedCall = await h.dispatch('/v1/session', { headers: { Cookie: unknownAccount() } });
    expect(protectedCall.status).toBe(503);
    expect(await protectedCall.text()).not.toMatch(/no such table|SQL|D1_ERROR/i);
    const cookie = unknownAccount();
    const signOut = await h.dispatch('/v1/auth/logout', { method: 'POST', headers: { Cookie: cookie, Origin: ORIGIN } });
    expect(signOut.status).toBe(204);
    expect(signOut.headers.getSetCookie()[0]).toContain('Max-Age=0');
    expect((await h.dispatch('/v1/auth/logout', { headers: { Cookie: cookie } })).status).toBe(405);
    expect((await h.dispatch('/v1/auth/logout', { method: 'POST', headers: { Cookie: cookie } })).status).toBe(403);
  });

  it('revalidates on every call, so revocation stops old sessions and regranting never revives them', async () => {
    const h = await runtime();
    await h.invite('reader-one');
    const { session: first, accountId: before } = await h.signInAccount('reader-one');
    await h.revoke('reader-one');
    expect(await sessionStatus(h, first)).toBe(401);
    expect((await h.signIn('reader-one')).finish.status).toBe(403);
    await h.invite('reader-one');
    expect(await sessionStatus(h, first)).toBe(401);
    expect((await h.signInAccount('reader-one')).accountId).toBe(before);
  });

  it('keeps the two cookie families apart', async () => {
    const h = await runtime();
    await h.invite('reader-one');
    const legacy = signed({ purpose: 'session', origin: ORIGIN, expires: Date.now() + 60_000, identity: { id: 'github:101', login: 'reader-one' } });
    expect(await sessionStatus(h, legacy)).toBe(401);
    const account = (await h.signIn('reader-one')).session!;
    const allowlist = await runtime({ AUTHENTICATION_MODE: 'allowlist', ALLOWED_GITHUB_LOGINS: 'reader-one' });
    expect(await sessionStatus(allowlist, account)).toBe(401);
    expect((await allowlist.dispatch('/v1/account', { headers: { Cookie: legacy } })).status).toBe(404);
    for (const [runtimeUnderTest, cookie] of [[allowlist, account], [h, legacy]] as const) {
      const cleared = await runtimeUnderTest.dispatch('/v1/auth/logout', { method: 'POST', headers: { Cookie: cookie, Origin: ORIGIN } });
      expect(cleared.status).toBe(204);
      expect(cleared.headers.getSetCookie()[0]).toContain('Max-Age=0');
    }
  });

  it('signs out everywhere with a same-origin POST that advances the revision', async () => {
    const h = await runtime();
    await h.invite('reader-one');
    const one = (await h.signIn('reader-one')).session!;
    const two = (await h.signIn('reader-one')).session!;
    expect((await h.dispatch('/v1/auth/logout-all', { method: 'POST', headers: { Cookie: one } })).status).toBe(403);
    expect((await h.dispatch('/v1/auth/logout-all', { headers: { Cookie: one } })).status).toBe(405);
    const result = await h.dispatch('/v1/auth/logout-all', { method: 'POST', headers: { Cookie: one, Origin: ORIGIN } });
    expect(result.status).toBe(204);
    expect(result.headers.getSetCookie()[0]).toContain('Max-Age=0');
    for (const session of [one, two]) expect(await sessionStatus(h, session)).toBe(401);
    expect((await h.signIn('reader-one')).session).toBeDefined();
  });

  it('names the hub from the account, checks every heartbeat and closes revoked sockets', async () => {
    const { h, session, hub } = await readerOne();
    await h.invite('reader-two');
    const other = (await h.signIn('reader-two')).session!;
    expect(await hub.nextAlarm()).toBeNull();
    const first = await h.connect(session);
    const second = await h.connect(session);
    const stranger = await h.connect(other);
    expect(await hub.nextAlarm()).not.toBeNull();
    first.socket.send('ping');
    await expect.poll(() => first.messages).toEqual(['pong']);
    expect((await h.call(session, '/v1/live/ping', { method: 'POST' })).status).toBe(204);
    await expect.poll(() => second.messages).toEqual(['{"type":"ping"}']);
    expect(stranger.messages).toEqual([]);
    await h.revoke('reader-one');
    first.socket.send('ping');
    await expect.poll(() => first.closeCode).toBe(1008);
    expect(first.messages).toEqual(['pong', '{"type":"ping"}']);
    await hub.runAlarm();
    await expect.poll(() => second.closeCode).toBe(1008);
    expect(await hub.nextAlarm()).toBeNull();
    expect(stranger.closeCode).toBeUndefined();
    stranger.socket.terminate();
  });

  it('refuses a socket handshake for a revoked account and cancels the alarm after the last socket closes', async () => {
    const { h, session, hub } = await readerOne();
    const live = await h.connect(session);
    expect(await hub.nextAlarm()).not.toBeNull();
    live.socket.close();
    await expect.poll(() => hub.nextAlarm()).toBeNull();
    await h.revoke('reader-one');
    const refused = await h.call(session, '/v1/live', { headers: { Upgrade: 'websocket' } });
    expect(refused.status).toBe(401);
  });

  it('keeps presence and its heartbeat lease working in account mode without auto-responses', async () => {
    const { h, session, hub } = await readerOne();
    const laptop = await h.connect(session, ONE);
    const phone = await h.connect(session, TWO);
    const events = (client: { messages: string[] }) => client.messages.filter((text) => text.startsWith('{"type":"presence"')).map((text) => JSON.parse(text) as { peers: number; change: string });
    await expect.poll(() => events(laptop).at(-1)).toEqual({ type: 'presence', peers: 1, change: 'joined' });
    phone.socket.send('ping');
    await expect.poll(() => phone.messages).toContain('pong');
    await hub.ageProfile(TWO);
    expect(phone.closeCode).toBeUndefined();
    await hub.ageProfile(ONE);
    await expect.poll(() => laptop.closeCode).toBe(1008);
    await expect.poll(() => events(phone).at(-1)).toEqual({ type: 'presence', peers: 0, change: 'left' });
    phone.socket.terminate();
  });

  it('validates every socket revision before a broadcast, a sweep or a presence update', async () => {
    const { h, session: first, hub } = await readerOne();
    const stale = await h.connect(first);
    await h.call(first, '/v1/auth/logout-all', { method: 'POST' });
    const second = (await h.signIn('reader-one')).session!;
    expect((await h.call(second, '/v1/live/ping', { method: 'POST' })).status).toBe(204);
    await expect.poll(() => stale.closeCode).toBe(1008);
    expect(stale.messages).toEqual([]);
    const current = await h.connect(second);
    await hub.runAlarm();
    expect(current.closeCode).toBeUndefined();
    current.socket.send('ping');
    await expect.poll(() => current.messages).toEqual(['pong']);
    current.socket.terminate();
  });

  it('closes a stale-revision socket on the next sweep without disturbing the current one', async () => {
    const { h, session: first, hub } = await readerOne();
    const stale = await h.connect(first);
    await h.call(first, '/v1/auth/logout-all', { method: 'POST' });
    await hub.runAlarm();
    await expect.poll(() => stale.closeCode).toBe(1008);
    const second = (await h.signIn('reader-one')).session!;
    const current = await h.connect(second);
    await hub.runAlarm();
    expect(current.closeCode).toBeUndefined();
    current.socket.terminate();
  });

  it('reports to the Worker when the hub cannot confirm the caller, instead of acknowledging the notification', async () => {
    const { accountId, hub } = await readerOne();
    expect(await hub.ping(undefined, { id: accountId, githubId: 'github:101', revision: 1 })).toBe('ok');
    expect(await hub.ping(undefined, { id: accountId, githubId: 'github:101', revision: 99 })).toBe('revoked');
    expect(await hub.ping(undefined, undefined)).toBe('revoked');
    const broken = await hubOf(await runtime({}, { migrate: false }), 'any');
    expect(await broken.ping(undefined, { id: 'any', githubId: 'github:101', revision: 1 })).toBe('unavailable');
  });
});
