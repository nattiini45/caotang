/**
 * The IndexedDB binding's own contract.
 *
 * `memory-idb.ts` is 900+ lines of the one thing in this package that is *not*
 * the product: a test double standing in for a browser API. Its value is exactly
 * inverse to its line count — a binding that quietly agrees with whatever the
 * store happens to do makes the atomicity and concurrency tests prove nothing
 * about a browser. docs/decisions.md put it
 * plainly: "A test binding is only worth its lines if its bugs are findable this
 * way."
 *
 * So the properties below are tested the only way a double can be: by using the
 * real API in a way the real API refuses. Each one is mutation-checked — the
 * mutation that removes the behaviour, the test that catches it.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { MemoryIndexedDb } from '../src/runtime/memory-idb.js';
import { DOCUMENT_STORE, PROJECT_STORE, SESSION_STORE, SESSION_PROJECT_INDEX } from '../src/runtime/store.js';
import { closeOpenedStores, openTestStore } from '../src/testing.js';

const DB = 'caotang-binding-test';

afterEach(closeOpenedStores);

/** Opens `DB` at `version`, creating each of `stores` in the upgrade, and resolves with the connection. */
async function connect(factory: MemoryIndexedDb, version: number, ...stores: string[]): Promise<IDBDatabase> {
  const request = factory.open(DB, version);
  request.onupgradeneeded = () => {
    for (const name of stores) request.result.createObjectStore(name, { keyPath: 'id' });
  };
  await new Promise<void>((resolve) => { request.onsuccess = () => resolve(); });
  return request.result;
}

/** Resolves when `request` succeeds, closing the connection it opened; rejects with its error. */
function closesOnSuccess(request: IDBOpenDBRequest): Promise<void> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(request.error);
  });
}

describe('open requests release their queue and respect closing transactions', () => {
  it.each([false, true])('continues a queued open after a versionchange handler throws (closes first: %s)', async (closesFirst) => {
    const factory = new MemoryIndexedDb();
    const db = await connect(factory, 1);
    const boom = new Error('The versionchange handler failed');
    db.onversionchange = () => {
      if (closesFirst) db.close();
      throw boom;
    };
    const upgrade = factory.open(DB, 2);
    const outcome = new Promise<'blocked' | 'opened'>((resolve) => {
      upgrade.onblocked = () => resolve('blocked');
      upgrade.addEventListener('success', () => resolve('opened'));
    });
    const upgraded = closesOnSuccess(upgrade);
    const retried = closesOnSuccess(factory.open(DB, 2));
    expect(await outcome).toBe(closesFirst ? 'opened' : 'blocked');
    db.close();
    await Promise.all([upgraded, retried]);
    expect(factory.handlerErrors()).toEqual([boom]);
  });

  it.each([
    ['on versionchange', false, 'opened'],
    ['before the upgrade', true, 'blocked'],
  ] as const)('waits for a running transaction of a connection closed %s', async (_when, early, expected) => {
    const factory = new MemoryIndexedDb();
    const db = await connect(factory, 1, 'kept');
    db.onversionchange = () => db.close();
    const transaction = db.transaction(['kept'], 'readonly');
    const order: string[] = [];
    transaction.oncomplete = () => { order.push('transaction'); };
    transaction.objectStore('kept').get('a');
    if (early) db.close();
    const upgrade = factory.open(DB, 2);
    upgrade.onblocked = () => { order.push('blocked'); };
    upgrade.addEventListener('success', () => { order.push('opened'); });
    await closesOnSuccess(upgrade);
    expect(order).toEqual(expected === 'blocked' ? ['blocked', 'transaction', 'opened'] : ['transaction', 'opened']);
  });

  it.each(['throw', 'abort'] as const)('rolls back a failed %s upgrade and lets the next queued open finish', async (failure) => {
    const factory = new MemoryIndexedDb();
    (await connect(factory, 1, 'kept')).close();
    const boom = new Error('The upgrade handler failed');
    const order: string[] = [];
    const bad = factory.open(DB, 2);
    bad.onupgradeneeded = () => {
      bad.transaction!.onabort = () => { order.push('abort'); };
      bad.result.deleteObjectStore('kept');
      bad.result.createObjectStore('partial', { keyPath: 'id' });
      if (failure === 'throw') throw boom;
      bad.transaction!.abort();
    };
    const failed = new Promise<void>((resolve, reject) => {
      bad.onerror = () => { order.push('error'); resolve(); };
      bad.onsuccess = () => reject(new Error('An aborted upgrade must not succeed'));
    });
    const next = factory.open(DB, 1);
    const resumed = new Promise<IDBDatabase>((resolve, reject) => {
      next.onsuccess = () => { order.push('next'); resolve(next.result); };
      next.onerror = () => reject(next.error);
    });
    await failed;
    const db = await resumed;
    expect(bad.error?.name).toBe('AbortError');
    expect(order).toEqual(['abort', 'error', 'next']);
    expect(db.version).toBe(1);
    expect(db.objectStoreNames.contains('kept')).toBe(true);
    expect(db.objectStoreNames.contains('partial')).toBe(false);
    expect(factory.handlerErrors()).toEqual(failure === 'throw' ? [boom] : []);
    db.close();
  });

  it('removes a newly created database when its upgrade aborts', async () => {
    const factory = new MemoryIndexedDb();
    const bad = factory.open(DB, 1);
    bad.onupgradeneeded = () => {
      bad.result.createObjectStore('partial', { keyPath: 'id' });
      bad.transaction!.abort();
    };
    await new Promise<void>((resolve, reject) => {
      bad.onerror = () => resolve();
      bad.onsuccess = () => reject(new Error('The upgrade must abort'));
    });
    expect(await factory.databases()).toEqual([]);
    const retry = factory.open(DB, 1);
    let oldVersion = -1;
    retry.onupgradeneeded = (event) => { oldVersion = event.oldVersion; };
    await new Promise<void>((resolve, reject) => {
      retry.onsuccess = () => resolve();
      retry.onerror = () => reject(retry.error);
    });
    expect(oldVersion).toBe(0);
    expect(retry.result.objectStoreNames.length).toBe(0);
    retry.result.close();
  });

  it.each(['commit', 'abort'] as const)('delivers a transaction ended by %s in versionchange before the immediate upgrade', async (ending) => {
    const factory = new MemoryIndexedDb();
    const db = await connect(factory, 1, 'items');
    const tx = db.transaction('items', 'readwrite');
    const order: string[] = [];
    const ended = new Promise<void>((resolve) => {
      tx.oncomplete = () => { order.push('complete'); resolve(); };
      tx.onabort = () => { order.push('abort'); resolve(); };
    });
    db.onversionchange = () => { tx[ending](); db.close(); };
    const upgrade = factory.open(DB, 2);
    upgrade.onupgradeneeded = () => { order.push('upgrade'); };
    await Promise.all([ended, closesOnSuccess(upgrade)]);
    expect(order).toEqual([ending === 'commit' ? 'complete' : 'abort', 'upgrade']);
  });

  it.each((['readonly', 'readwrite'] as const).flatMap((mode) => (['complete', 'abort'] as const).map((ending) => ({ mode, ending }))))(
    "waits for a closing connection's $mode transaction to $ending before upgrading",
    async ({ mode, ending }) => {
      const factory = new MemoryIndexedDb();
      const db = await connect(factory, 1, 'items');
      const tx = db.transaction('items', mode);
      const order: string[] = [];
      const request = mode === 'readwrite' ? tx.objectStore('items').put({ id: 'one' }) : tx.objectStore('items').get('one');
      request.onsuccess = () => {
        order.push('request');
        if (ending === 'abort') tx.abort();
      };
      const ended = new Promise<void>((resolve) => {
        tx.oncomplete = () => { order.push('complete'); resolve(); };
        tx.onabort = () => { order.push('abort'); resolve(); };
      });
      db.onversionchange = () => db.close();
      const upgrade = factory.open(DB, 2);
      let observed: string[] = [];
      upgrade.onupgradeneeded = () => { observed = [...order]; };
      await Promise.all([ended, closesOnSuccess(upgrade)]);
      expect(observed).toEqual(['request', ending]);
      expect(() => db.transaction('items')).toThrow(expect.objectContaining({ name: 'InvalidStateError' }));
    },
  );
});

async function opened() {
  const factory = new MemoryIndexedDb();
  return { factory, store: await openTestStore(factory, DB) };
}

describe('a transaction is scoped to the stores it was opened with', () => {
  it('refuses an object store outside its own scope, and allows the ones inside', async () => {
    // Real IndexedDB raises NotFoundError for a store the transaction does not
    // cover, and the consequence is the whole reason it matters: a mutation that
    // reached a store outside its own transaction would be a second mutation
    // wearing one name — the torn-write class §4 says cannot occur here.
    // Mutation-checked: resolving the store regardless of scope
    // leaves the whole store suite green (190 tests), because every store list in
    // the package happens to be complete. This test is what makes the check
    // load-bearing rather than incidentally true.
    const { store } = await opened();

    const tx = store.db.transaction([PROJECT_STORE], 'readwrite');
    expect(() => tx.objectStore(PROJECT_STORE)).not.toThrow();
    expect(() => tx.objectStore(DOCUMENT_STORE)).toThrow(/no object store/i);
    expect(() => tx.objectStore(SESSION_STORE)).toThrow(/no object store/i);
  });

  it('names the stores it was opened with, so the refusal says which transaction', async () => {
    // A refusal that does not say what it *was* allowed to touch costs a debugging round-trip.
    // The error is a diagnostic the store author reads in a failing test, and a
    // round-trip to earn.
    const { store } = await opened();
    const tx = store.db.transaction([PROJECT_STORE, DOCUMENT_STORE], 'readwrite');
    expect(() => tx.objectStore(SESSION_STORE)).toThrow(/opened with \[projects, documents\]/);
  });
});

describe('an index refuses a query form the binding does not model', () => {
  it('refuses a key range to getAll and getAllKeys instead of answering an empty list', async () => {
    // A range answered as an empty list would read as "no rows" to a store that had grown a dependency on ranges, and the
    // store suite would stay green while a browser returned rows. Node has no IDBKeyRange global, so the query here is the
    // shape a browser's IDBKeyRange carries.
    const { store } = await opened();
    const tx = store.db.transaction([SESSION_STORE], 'readonly');
    const index = tx.objectStore(SESSION_STORE).index(SESSION_PROJECT_INDEX);
    const range = { lower: 'p', upper: 'q', lowerOpen: false, upperOpen: false } as unknown as IDBKeyRange;
    expect(() => index.getAll(range)).toThrow(expect.objectContaining({ name: 'NotSupportedError' }));
    expect(() => index.getAllKeys(range)).toThrow(expect.objectContaining({ name: 'NotSupportedError' }));
  });

  it('reads a decorated array key as a key rather than a range', async () => {
    const { store } = await opened();
    const tx = store.db.transaction([SESSION_STORE], 'readonly');
    const index = tx.objectStore(SESSION_STORE).index(SESSION_PROJECT_INDEX);
    const key = Object.assign(['p'], { lower: 'p', upper: 'q', lowerOpen: false, upperOpen: false }) as unknown as IDBValidKey;
    const all = await new Promise<IDBRequest<unknown[]>>((resolve, reject) => {
      const request = index.getAll(key);
      request.onsuccess = () => resolve(request);
      request.onerror = () => reject(request.error ?? new Error('request failed'));
    });
    expect(all.result).toEqual([]);
    const next = store.db.transaction([SESSION_STORE], 'readonly');
    const keys = await new Promise<IDBRequest<IDBValidKey[]>>((resolve, reject) => {
      const request = next.objectStore(SESSION_STORE).index(SESSION_PROJECT_INDEX).getAllKeys(key);
      request.onsuccess = () => resolve(request);
      request.onerror = () => reject(request.error ?? new Error('request failed'));
    });
    expect(keys.result).toEqual([]);
  });
});

// The binding reports what a browser would. An exception that escapes a success callback is kept, a request error the request's
// own handler deals with is not, and a request an abort cuts short fails with AbortError before the transaction's abort event.
describe('a request the binding fails: what it records, and the order of its events', () => {
  it('records a success callback that throws, and aborts its transaction as an uncaught exception does in a browser', async () => {
    const { factory, store } = await opened();
    const boom = new Error('boom');
    const tx = store.db.transaction([PROJECT_STORE], 'readonly');
    tx.objectStore(PROJECT_STORE).get('missing').onsuccess = () => {
      throw boom;
    };
    await new Promise<void>((resolve) => tx.addEventListener('abort', () => resolve()));
    expect(factory.handlerErrors()).toEqual([boom]);
  });

  it('does not record a request error: a constraint violation is the request failing, and it is not an exception out of a callback', async () => {
    const { factory, store } = await opened();
    const first = store.db.transaction([PROJECT_STORE], 'readwrite');
    first.objectStore(PROJECT_STORE).add({ id: 'taken' });
    await new Promise<void>((resolve) => first.addEventListener('complete', () => resolve()));

    const second = store.db.transaction([PROJECT_STORE], 'readwrite');
    const refused = second.objectStore(PROJECT_STORE).add({ id: 'taken' });
    refused.onerror = () => undefined;
    await new Promise<void>((resolve) => second.addEventListener('abort', () => resolve()));
    expect(refused.error?.name).toBe('ConstraintError');
    expect(factory.handlerErrors()).toEqual([]);
  });

  it('fails a request that an abort cuts short with AbortError, and does so before the transaction fires its abort event', async () => {
    const { store } = await opened();
    const order: string[] = [];
    const tx = store.db.transaction([PROJECT_STORE], 'readonly');
    const first = tx.objectStore(PROJECT_STORE).get('missing');
    const second = tx.objectStore(PROJECT_STORE).get('missing');
    first.onsuccess = () => {
      tx.abort();
    };
    second.onerror = () => {
      order.push(`error:${second.error?.name ?? 'none'}`);
    };
    await new Promise<void>((resolve) =>
      tx.addEventListener('abort', () => {
        order.push('abort');
        resolve();
      }),
    );
    expect(order).toEqual(['error:AbortError', 'abort']);
  });
});
