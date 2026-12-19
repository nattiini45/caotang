/**
 * The runtime store's connection and its one transaction primitive — [project-format.md §4](docs/architecture/project-format.md).
 *
 * An IndexedDB transaction closes to new requests the moment the current task ends, so a transaction body may not `await`
 * anything: the store is written in callbacks, and `transact` settles on the transaction's terminal event, which is what makes
 * `await writeDocumentBody(…)` mean *committed* rather than *issued*.
 */

import { defineMachine, type MachineTable } from '@caotang/machine';
import {
  MAX_RUNTIME_DB_VERSION,
  PROJECT_STORE,
  ProjectNotFoundError,
  RUNTIME_DB_NAME,
  RUNTIME_DB_VERSION,
  createRuntimeObjectStores,
  type ProjectRow,
  type RuntimeStore,
} from './schema.js';

/**
 * This tab's connection to the runtime store was closed because another tab opened the database at a newer version.
 *
 * A newer build of Caotang has upgraded the store, and this build does not know that schema, so it cannot write to it. The browser
 * refuses to reopen at this build's version for the same reason, so the way forward is a reload of this tab, which opens the store
 * at the newer version. Every use of the closed connection is refused with this error, rather than the browser's `InvalidStateError`,
 * so the writer's save state names the cause.
 */
export class RuntimeStoreStaleError extends Error {
  constructor() {
    super(
      'Caotang was updated in another tab, so this tab can no longer save to browser storage. Reload this tab to keep working. Export a backup first to keep the words typed here.',
    );
    this.name = 'RuntimeStoreStaleError';
  }
}

/** Another tab upgraded the store past this build, and the browser refuses this build's open of it (`VersionError`). */
export class RuntimeStoreNewerError extends Error {
  constructor() {
    super(
      'Caotang was updated in another tab, and this tab is still the older version, so it cannot open your projects. Reload this tab to get the updated version. If this message stays, close the other Caotang tabs and reload this one.',
    );
    this.name = 'RuntimeStoreNewerError';
  }
}

export type ConnectionState =
  | { readonly kind: 'opening' }
  | { readonly kind: 'open'; readonly db: IDBDatabase }
  | { readonly kind: 'stale' }
  | { readonly kind: 'closed' }
  | { readonly kind: 'blocked' }
  | { readonly kind: 'newer' }
  | { readonly kind: 'failed'; readonly error: Error };

export type ConnectionEvent =
  | { readonly type: 'opened'; readonly db: IDBDatabase }
  | { readonly type: 'blocked' }
  | { readonly type: 'error'; readonly error: Error }
  | { readonly type: 'versionchange' }
  | { readonly type: 'close' };

export const runtimeConnectionTable: MachineTable<ConnectionState, ConnectionEvent> = {
  id: 'store.connection',
  initial: 'opening',
  final: ['stale', 'closed', 'blocked', 'newer', 'failed'],
  on: {
    opening: { opened: ['open'], blocked: ['blocked'], error: ['newer', 'failed'] },
    open: { versionchange: ['stale'], close: ['closed'] },
    stale: {},
    closed: {},
    blocked: {},
    newer: {},
    failed: {},
  },
};

type ConnectionStep<T extends ConnectionEvent['type']> = (event: Extract<ConnectionEvent, { type: T }>) => ConnectionState;

/** The moves {@link runtimeConnectionTable} allows, by state and event; any other event leaves the state as it is. */
const CONNECTION_STEPS: { readonly [K in ConnectionState['kind']]?: { readonly [T in ConnectionEvent['type']]?: ConnectionStep<T> } } = {
  opening: {
    opened: (event) => ({ kind: 'open', db: event.db }),
    blocked: () => ({ kind: 'blocked' }),
    error: (event) => event.error.name === 'VersionError' ? { kind: 'newer' } : { kind: 'failed', error: event.error },
  },
  open: { versionchange: () => ({ kind: 'stale' }), close: () => ({ kind: 'closed' }) },
};

export const runtimeConnectionMachine = defineMachine<ConnectionState, ConnectionEvent>(runtimeConnectionTable, (state, event) => {
  const step = CONNECTION_STEPS[state.kind]?.[event.type] as ConnectionStep<typeof event.type> | undefined;
  return step?.(event) ?? state;
});

const connectionStates = new WeakMap<IDBDatabase, { state: ConnectionState }>();

function isStale(db: IDBDatabase): boolean {
  return connectionStates.get(db)?.state.kind === 'stale';
}

/**
 * Throws {@link RuntimeStoreStaleError} when another tab upgraded the store and closed this connection. A caller that reads or writes the
 * store outside this file's own transactions calls it first, so its refusal names the cause rather than the browser's `InvalidStateError`.
 */
export function requireLiveConnection(store: RuntimeStore): void {
  if (isStale(store.db)) throw new RuntimeStoreStaleError();
}

export type TransactionBody<T> = (tx: IDBTransaction, done: (value: T) => void, fail: (error: unknown) => void) => void;

// The transaction primitive
/**
 * Run `body` in one transaction and settle on the transaction's own outcome.
 *
 * The promise resolves on `complete` and rejects on `abort`, so a caller that
 * awaits a write is waiting for the commit rather than for the request that
 * proposed it. `body` is called synchronously with the transaction still
 * active, and may issue further requests from inside a request callback — that
 * is the only window IndexedDB gives, and it is why there is no `await` in any
 * transaction body in this file.
 */
export function transact<T>(
  db: IDBDatabase,
  storeNames: string[],
  mode: IDBTransactionMode,
  body: TransactionBody<T>,
): Promise<T> {
  if (isStale(db)) return Promise.reject(new RuntimeStoreStaleError());
  try {
    return runTransaction(db.transaction(storeNames, mode), body);
  } catch (error) {
    return Promise.reject(isStale(db) ? new RuntimeStoreStaleError() : error);
  }
}

function runTransaction<T>(tx: IDBTransaction, body: TransactionBody<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let result: T | undefined;
    // The first real cause of the failure, which is what the promise rejects with. An echo of the abort is not a cause (see
    // `isAbortEcho`): a request still queued when the transaction aborts errors with `AbortError`, and that must not replace the
    let cause: unknown;
    let caused = false;

    const done = (value: T): void => {
      result = value;
    };
    const fail = (error: unknown): void => {
      if (!caused && !isAbortEcho(error)) {
        caused = true;
        cause = error;
      }
      try {
        tx.abort();
      } catch {
        // Already finished — the abort event below still settles the promise.
      }
    };

    tx.oncomplete = () => {
      if (caused) reject(cause);
      else resolve(result as T);
    };
    // With no cause of ours, the promise rejects with the transaction's own error: the browser's reason for the abort.
    tx.onabort = () => {
      if (caused) reject(cause);
      else reject(tx.error ?? new Error('the transaction was aborted'));
    };

    try {
      body(tx, done, fail);
    } catch (error) {
      fail(error);
    }
  });
}

/**
 * The errors that say a transaction has already ended, rather than what went wrong inside it. A request issued on a transaction
 * that has finished throws `TransactionInactiveError` (`InvalidStateError` from `objectStore`), and a request still queued when the
 * transaction aborts errors with `AbortError`. Each is a consequence of the transaction's ending, so the abort reports it.
 */
export function isAbortEcho(error: unknown): boolean {
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
  return name === 'TransactionInactiveError' || name === 'InvalidStateError' || name === 'AbortError';
}

/**
 * Wraps a request callback, so an exception it throws is a failure of its transaction rather than an unhandled error out of the
 * event loop. A callback runs while its transaction is active, but the requests it issues can find the transaction already aborted
 * by an earlier failure in the same transaction. The thrown error is then an echo of that abort, and the abort settles the promise.
 */
export function guarded(fail: (error: unknown) => void, callback: () => void): () => void {
  return () => {
    try {
      callback();
    } catch (error) {
      fail(error);
    }
  };
}

/** Reads `key` from `storeName` inside `tx`: a missing row fails the transaction with `missing()`, a found one goes to `found`. */
export function getOrFail<R>(
  tx: IDBTransaction,
  storeName: string,
  key: IDBValidKey,
  fail: (error: unknown) => void,
  missing: () => Error,
  found: (row: R, store: IDBObjectStore) => void,
): void {
  const store = tx.objectStore(storeName);
  const request = store.get(key);
  request.onsuccess = guarded(fail, () => {
    const row = request.result as R | undefined;
    if (row === undefined) fail(missing());
    else found(row, store);
  });
}

/** Deletes every row of `storeName` whose `indexName` is `value`, inside `tx`; `then` gets the primary keys it deleted. */
export function deleteByIndex(
  tx: IDBTransaction,
  storeName: string,
  indexName: string,
  value: IDBValidKey,
  fail: (error: unknown) => void,
  then?: (keys: IDBValidKey[]) => void,
): void {
  const store = tx.objectStore(storeName);
  const request = store.index(indexName).getAllKeys(value);
  request.onsuccess = guarded(fail, () => {
    for (const key of request.result) store.delete(key);
    then?.(request.result);
  });
}

/** Hands every row `indexName` holds for `value` to `found`, with its store, inside the caller's transaction. */
export function getAllByIndex<R>(
  tx: IDBTransaction,
  storeName: string,
  indexName: string,
  value: IDBValidKey,
  fail: (error: unknown) => void,
  found: (rows: R[], store: IDBObjectStore) => void,
): void {
  const store = tx.objectStore(storeName);
  const request = store.index(indexName).getAll(value);
  request.onsuccess = guarded(fail, () => found(request.result as R[], store));
}

/** Every row `indexName` holds for `value`, sorted by `order` when given, in a readonly transaction of its own. */
export function readByIndex<R>(store: RuntimeStore, storeName: string, indexName: string, value: IDBValidKey, order?: (a: R, b: R) => number): Promise<R[]> {
  return transact<R[]>(store.db, [storeName], 'readonly', (tx, done, fail) => {
    getAllByIndex<R>(tx, storeName, indexName, value, fail, (rows) => done(order === undefined ? rows : rows.sort(order)));
  });
}

/** Adds `row` under `key` in one transaction; a key already taken is refused with `taken()`, not the bare `ConstraintError`. */
export function addNew(store: RuntimeStore, storeName: string, key: IDBValidKey, row: unknown, taken: () => Error): Promise<void> {
  return transact<void>(store.db, [storeName], 'readwrite', (tx, done, fail) => {
    const rows = tx.objectStore(storeName);
    const existing = rows.get(key);
    existing.onsuccess = guarded(fail, () => {
      if (existing.result !== undefined) {
        fail(taken());
        return;
      }
      rows.add(row);
      done();
    });
  });
}

/** One row by key, or `undefined`, in a readonly transaction of its own. */
export function readByKey<R>(store: RuntimeStore, storeName: string, key: IDBValidKey): Promise<R | undefined> {
  return transact<R | undefined>(store.db, [storeName], 'readonly', (tx, done, fail) => {
    const request = tx.objectStore(storeName).get(key);
    request.onsuccess = guarded(fail, () => done(request.result as R | undefined));
  });
}

/** {@link getOrFail} for a project row: a project not in the store is {@link ProjectNotFoundError}. */
export function getProjectOrFail(
  tx: IDBTransaction,
  projectId: string,
  fail: (error: unknown) => void,
  found: (row: ProjectRow, projects: IDBObjectStore) => void,
): void {
  getOrFail<ProjectRow>(tx, PROJECT_STORE, projectId, fail, () => new ProjectNotFoundError(projectId), found);
}

/** One project row, read in its own transaction and handed to `pick`. */
export function readProjectRow<T>(store: RuntimeStore, projectId: string, pick: (row: ProjectRow) => T): Promise<T> {
  return transact<T>(store.db, [PROJECT_STORE], 'readonly', (tx, done, fail) => {
    getProjectOrFail(tx, projectId, fail, (row) => done(pick(row)));
  });
}

/** Replaces one project row with `next(row)`, read and written in one transaction; the manifest and the bodies are untouched. */
export function updateProjectRow(store: RuntimeStore, projectId: string, next: (row: ProjectRow) => ProjectRow): Promise<void> {
  return transact<void>(store.db, [PROJECT_STORE], 'readwrite', (tx, done, fail) => {
    getProjectOrFail(tx, projectId, fail, (row, projects) => {
      projects.put(next(row));
      done(undefined);
    });
  });
}

export interface RuntimeHandle {
  factory: IDBFactory;
  active: RuntimeStore;
  closed: boolean;
  upgrading?: Promise<unknown>;
  deleting?: Map<string, Promise<unknown>>;
}

export const runtimeHandles = new WeakMap<RuntimeStore, RuntimeHandle>();

/** Runs `retry` once `pending` has settled, either way: the serialization behind an upgrade or a project delete. */
export function after<T>(pending: Promise<unknown>, retry: () => Promise<T>): Promise<T> {
  return pending.then(retry, retry);
}

/**
 * Open (and if necessary create) the runtime store. The factory is a parameter so the browser binding and the in-memory
 * binding are interchangeable, and the store's tests run headless.
 */
// ---------------------------------------------------------------------------
// Opening
// ---------------------------------------------------------------------------
export async function openRuntimeStore(
  factory: IDBFactory,
  name: string = RUNTIME_DB_NAME,
): Promise<RuntimeStore> {
  const active = await openRuntimeConnection(factory, name, RUNTIME_DB_VERSION).catch((error: unknown) => {
    if (!(error instanceof RuntimeStoreNewerError)) throw error;
    return openRuntimeConnection(factory, name);
  });
  const connection: RuntimeHandle = { factory, active, closed: false };
  const store: RuntimeStore = {
    get db() { return connection.active.db; },
    name,
    close() {
      connection.closed = true;
      connection.active.close();
    },
  };
  runtimeHandles.set(store, connection);
  return store;
}

function openRuntimeConnection(
  factory: IDBFactory,
  name: string,
  version?: number,
  upgrade?: (tx: IDBTransaction) => void,
): Promise<RuntimeStore> {
  return new Promise<RuntimeStore>((resolve, reject) => {
    const connection: { state: ConnectionState } = { state: { kind: 'opening' } };
    const step = (event: ConnectionEvent): ConnectionState => {
      connection.state = runtimeConnectionMachine.step(connection.state, event);
      return connection.state;
    };
    const request = factory.open(name, version);
    request.onupgradeneeded = () => {
      if (upgrade === undefined) createRuntimeObjectStores(request.result);
      else if (connection.state.kind === 'blocked') request.transaction!.abort();
      else upgrade(request.transaction!);
    };
    request.onsuccess = () => {
      if (request.result.version > MAX_RUNTIME_DB_VERSION) {
        request.result.close();
        reject(new RuntimeStoreNewerError());
        return;
      }
      const state = step({ type: 'opened', db: request.result });
      if (state.kind !== 'open') {
        request.result.close();
        return;
      }
      const db = state.db;
      connectionStates.set(db, connection);
      // Another tab asking for a newer version must not be blocked by this
      // connection holding the old one open forever, so the cooperative half of
      // the version-change handshake lives here. The connection is marked first, so
      // a later write says it was closed by an upgrade (RuntimeStoreStaleError).
      db.onversionchange = () => {
        step({ type: 'versionchange' });
        db.close();
      };
      resolve({
        db,
        name,
        close: () => {
          step({ type: 'close' });
          db.close();
        },
      });
    };
    request.onblocked = () => {
      if (step({ type: 'blocked' }).kind === 'blocked') {
        reject(new Error('Another Caotang tab is blocking browser storage. Close the other Caotang tabs, then reload this tab to open your projects.'));
      }
    };
    request.onerror = () => {
      const state = step({ type: 'error', error: request.error ?? new Error(`could not open the runtime store "${name}"`) });
      if (state.kind === 'newer') reject(new RuntimeStoreNewerError());
      else if (state.kind === 'failed') reject(state.error);
    };
  });
}

/**
 * A readwrite transaction on a database at `minimum` or newer. Below it, the transaction runs as the upgrade's own
 * versionchange transaction (after `prepareUpgrade` creates what it needs), and the store's connection moves to the new version.
 */
export function transactionWithUpgrade<T>(
  store: RuntimeStore,
  minimum: number,
  storeNames: string[],
  body: TransactionBody<T>,
  prepareUpgrade?: (db: IDBDatabase) => void,
): Promise<T> {
  const connection = runtimeHandles.get(store);
  if (connection?.upgrading !== undefined) {
    return after(connection.upgrading, () => transactionWithUpgrade(store, minimum, storeNames, body, prepareUpgrade));
  }
  const previousVersion = store.db.version;
  if (minimum === RUNTIME_DB_VERSION || previousVersion >= minimum) {
    return transact(store.db, storeNames, 'readwrite', body);
  }
  if (connection === undefined || connection.closed || connectionStates.get(store.db)?.state.kind !== 'open') {
    return Promise.reject(new RuntimeStoreStaleError());
  }
  let written: Promise<T> | undefined;
  const upgraded = openRuntimeConnection(connection.factory, store.name, minimum, (tx) => {
    if (connection.closed) {
      tx.abort();
      return;
    }
    prepareUpgrade?.(tx.db);
    written = runTransaction(tx, body);
    void written.catch(() => {});
  }).then(async (next) => {
    if (written === undefined || connection.closed) {
      next.close();
      throw new RuntimeStoreStaleError();
    }
    connection.active = next;
    return written;
  }, async (error: unknown) => {
    if (written !== undefined && !connection.closed) {
      connection.active = await openRuntimeConnection(connection.factory, store.name, previousVersion);
      return written;
    }
    throw error;
  }).finally(() => { delete connection.upgrading; });
  connection.upgrading = upgraded;
  return upgraded;
}
