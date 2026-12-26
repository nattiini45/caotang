/**
 * `MemoryIndexedDb`'s keys, errors and backing storage — [project-format.md §4](docs/architecture/project-format.md)'s runtime store,
 * bound in memory for headless tests ([§8](docs/architecture/project-format.md)).
 *
 * What every other `memory-idb-*.ts` part shares: key comparison and the key-path reads the indexes use, DOMException names,
 * and the backing records and store that transactions copy into their overlay. No request or transaction logic lives here.
 */


type DomExceptionName =
  | 'AbortError'
  | 'ConstraintError'
  | 'DataError'
  | 'InvalidAccessError'
  | 'InvalidStateError'
  | 'NotFoundError'
  | 'NotSupportedError'
  | 'QuotaExceededError'
  | 'TransactionInactiveError'
  | 'UnknownError'
  | 'VersionError';

export function domError(name: DomExceptionName, message: string): Error {
  const Ctor = DOMException as unknown as new (m: string, n: string) => Error;
  return new Ctor(message, name);
}

/**
 * A member of the API this binding deliberately does not model (cursors, single-key index reads). It fails loudly rather
 * than returning something plausible, so a store that grew a dependency on it does not get a fake that half-works.
 */
export function unsupported(what: string): () => never {
  return () => {
    throw domError('NotSupportedError', `${what} is not modelled by MemoryIndexedDb`);
  };
}

/** Stable string form of an IndexedDB key, so compound keys can key a Map. */
export function keyId(key: IDBValidKey): string {
  return JSON.stringify(key);
}

/** Recover the key from its serialized form, for the commit path. */
export function keyFromId(key: string): IDBValidKey {
  return JSON.parse(key) as IDBValidKey;
}

/**
 * Compare keys well enough for `IDBFactory.cmp` and record ordering.
 *
 * A compound key is compared **component-wise**, as IndexedDB specifies. That is
 * not a detail: every compound store in this package keys on `[projectId, …]` —
 * `[projectId, index]` for sessions, `[projectId, id]` for documents, and
 * `[projectId, docId, revision]` for the snapshots — and a whole-key string
 * comparison puts `["p",10]` *before* `["p",2]` ("p,10" < "p,2"). A session log
 * with eleven lines would then read back out of order, and a reader would sum a
 * day's words from the wrong sequence. Found by the ordering test rather than
 * by foresight, which is the argument for writing a test that counts past nine.
 *
 * The loop is over `Math.min` of the two lengths and a length difference
 * settles the rest, so a two-part key and a three-part key at the same project
 * compare correctly and arithmetically — which is what the snapshot key needs
 * to sort by revision within a document, with a *string* in the middle.
 */
export function compareKeys(a: unknown, b: unknown): number {
  if (Array.isArray(a) || Array.isArray(b)) {
    // IndexedDB has no ordering between a key and an array key, and the store never mixes them: sorted by kind to stay total.
    if (!Array.isArray(a) || !Array.isArray(b)) return Array.isArray(a) ? 1 : -1;
    for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
      const part = compareKeys(a[i], b[i]);
      if (part !== 0) return part;
    }
    return a.length - b.length;
  }
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

export function readPath(value: unknown, path: string[]): unknown {
  let cursor: unknown = value;
  for (const segment of path) {
    if (typeof cursor !== 'object' || cursor === null) return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

/**
 * Whether `query` is a key range rather than one key. A browser's `IDBKeyRange` is a global absent in Node, so the four
 * members every range carries are what the check reads; a valid key (a number, string, date, buffer or array of them)
 * carries none of them.
 */
export function isKeyRange(query: unknown): query is IDBKeyRange {
  if (typeof query !== 'object' || query === null) return false;
  // An IndexedDB key that happens to carry the four range members as properties (a decorated array, date, buffer or
  // buffer view) is still a key: only its indexed elements count.
  if (Array.isArray(query) || query instanceof Date || query instanceof ArrayBuffer || ArrayBuffer.isView(query)) return false;
  return 'lower' in query && 'upper' in query && 'lowerOpen' in query && 'upperOpen' in query;
}

export function makeStringList(values: string[]): DOMStringList {
  const list: Record<string, unknown> = {
    length: values.length,
    item: (i: number): string | null => values[i] ?? null,
    // `contains` is the member every real caller reaches for first; a
    // DOMStringList without it fails the caller, not the binding.
    contains: (value: string): boolean => values.includes(value),
  };
  values.forEach((value, i) => {
    list[i] = value;
  });
  return list as unknown as DOMStringList;
}

export function versionChangeEvent(type: string, oldVersion: number, newVersion: number): IDBVersionChangeEvent {
  const event = new Event(type) as IDBVersionChangeEvent;
  Object.defineProperties(event, {
    oldVersion: { value: oldVersion },
    newVersion: { value: newVersion },
  });
  return event;
}

export interface StoredRecord {
  key: IDBValidKey;
  value: unknown;
}

/** One object store's committed records — owned by the factory, shared by every connection to a name. */
export class BackingStore {
  readonly records = new Map<string, StoredRecord>();
  /** index name → key-path segments. */
  readonly indexes = new Map<string, string[]>();

  constructor(
    readonly name: string,
    readonly keyPath: string | string[],
    readonly autoIncrement: boolean,
  ) {}

  /** The same key path as segments, for reading a value's key out of it. */
  get keySegments(): string[] {
    return Array.isArray(this.keyPath) ? this.keyPath : [this.keyPath];
  }

  createIndex(name: string, keyPath: string | string[]): void {
    this.indexes.set(name, Array.isArray(keyPath) ? keyPath : [keyPath]);
  }

  put(key: IDBValidKey, value: unknown): void {
    this.records.set(keyId(key), { key, value: structuredClone(value) });
  }

  delete(key: IDBValidKey): void {
    this.records.delete(keyId(key));
  }

  get(key: IDBValidKey): StoredRecord | undefined {
    return this.records.get(keyId(key));
  }

  sorted(): StoredRecord[] {
    return [...this.records.values()].sort((a, b) => compareKeys(a.key, b.key));
  }
}

export interface FactoryData {
  version: number;
  stores: Map<string, BackingStore>;
}
