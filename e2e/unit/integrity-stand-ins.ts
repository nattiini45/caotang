import type { RuntimeStore } from '../../packages/store/src/index.js';

import { setActiveAppDb, type AppDb } from '../../apps/desktop/src/app/app-db.js';
import type { DirectoryHandleLike, FileHandleLike, HandleLike } from '../../apps/desktop/src/app/fs-access.js';

import { folderTree, sameFolderAs, type Entry } from './memory-folder.js';

/*
 * The browser parts the data-safety specs (integrity-model.spec.ts) stand in for: Web Locks, a store that refuses some writes, an app
 * database, and folder handles another program or the browser acts on. Not a spec file: it is imported.
 */

// ---------------------------------------------------------------------------
// Web Locks
// ---------------------------------------------------------------------------

type LockManager = {
  request(name: string, options: { signal?: AbortSignal }, callback: (lock: unknown) => Promise<unknown>): Promise<unknown>;
};

/** A lock manager that grants one holder per name, and waits for a name that is held, as Web Locks does for `request`. */
export function lockManager(): LockManager {
  const held = new Set<string>();
  return {
    request(name, options, callback) {
      const grant = (): Promise<unknown> => {
        held.add(name);
        return Promise.resolve(callback({ name })).finally(() => held.delete(name));
      };
      if (!held.has(name)) return grant();
      return new Promise((resolve, reject) => {
        const timer = setInterval(() => {
          if (options.signal?.aborted) {
            clearInterval(timer);
            reject(new DOMException('the request was aborted', 'AbortError'));
            return;
          }
          if (!held.has(name)) {
            clearInterval(timer);
            grant().then(resolve, reject);
          }
        }, 10);
      });
    },
  };
}

/** Runs `body` with a `navigator.locks` in place, and puts back whatever was there. */
export async function withLocks(body: () => Promise<void>, locks: LockManager | undefined): Promise<void> {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true, writable: true });
  try {
    await body();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'navigator', previous);
    else delete (globalThis as Record<string, unknown>)['navigator'];
  }
}

// ---------------------------------------------------------------------------
// Stores that refuse a write
// ---------------------------------------------------------------------------

type Method = (...args: never[]) => unknown;

/** A proxy of `target` whose `method` is `replace(original)`; every other member reads through, its functions bound to `target`. */
function intercept<T extends object>(target: T, method: string, replace: (original: Method) => Method): T {
  return new Proxy(target, {
    get(inner, property) {
      const value: unknown = Reflect.get(inner, property, inner);
      const member = typeof value === 'function' ? (value as Method).bind(inner) : value;
      return property === method ? replace(member as Method) : member;
    },
  });
}

/** `store` with its database swapped for `db`; the close is still the store's own. */
function overDb(store: RuntimeStore, db: IDBDatabase): RuntimeStore {
  return { db, name: store.name, close: () => store.close() };
}

/**
 * A store that refuses, as a full disk refuses them, the transactions `refuses` names: those over the object store it names, or every
 * one while the function returns true. Every other transaction runs as usual.
 */
export function refusingStore(store: RuntimeStore, refuses: string | (() => boolean)): RuntimeStore {
  const transaction = (original: Method) => (storeNames: string | string[], mode?: IDBTransactionMode) => {
    const names = typeof storeNames === 'string' ? [storeNames] : storeNames;
    if (typeof refuses === 'string' ? names.includes(refuses) : refuses()) throw new Error('the disk is full');
    return (original as IDBDatabase['transaction'])(storeNames, mode);
  };
  return overDb(store, intercept(store.db, 'transaction', transaction));
}

/**
 * A store whose project row refuses a write that carries declined files: the write that puts a held file back. Every other write goes
 * to the store it wraps, so the put-back of a copy fails and nothing else does.
 */
export function storeRefusingHeldFiles(store: RuntimeStore): RuntimeStore {
  const put = (original: Method) => (value: { declinedDocFiles?: unknown }, key?: IDBValidKey) => {
    if (Array.isArray(value.declinedDocFiles) && value.declinedDocFiles.length > 0) throw new Error('the store refused the write');
    const putValue = original as (value: unknown, key?: IDBValidKey) => IDBRequest;
    return key === undefined ? putValue(value) : putValue(value, key);
  };
  const objectStore = (original: Method) => (name: string) => intercept((original as (name: string) => IDBObjectStore)(name), 'put', put);
  const transaction = (original: Method) => (...args: Parameters<IDBDatabase['transaction']>) =>
    intercept((original as IDBDatabase['transaction'])(...args), 'objectStore', objectStore);
  return overDb(store, intercept(store.db, 'transaction', transaction));
}

// ---------------------------------------------------------------------------
// The app database
// ---------------------------------------------------------------------------

/** An in-memory app database that keeps values as they are: a test folder handle has methods, which a structured clone refuses. */
function handleDb(): AppDb {
  const rows = new Map<string, unknown>();
  return {
    get: async <T>(key: string): Promise<T | undefined> => rows.get(key) as T | undefined,
    put: async (key: string, value: unknown): Promise<void> => {
      rows.set(key, value);
    },
    list: async <T>(prefix: string) =>
      [...rows.entries()].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => ({ key, value: value as T })),
    delete: async (key: string): Promise<void> => {
      rows.delete(key);
    },
    close: (): void => {},
  };
}

/** Runs `body` with an app database in place, then takes it away. */
export async function withAppDb(body: () => Promise<void>): Promise<void> {
  setActiveAppDb(handleDb());
  try {
    await body();
  } finally {
    setActiveAppDb(null);
  }
}

// ---------------------------------------------------------------------------
// Folder handles another program, or the browser, acts on
// ---------------------------------------------------------------------------

/**
 * A handle to the folder `root` names whose file at `path` is `replace`d: another program, or the browser, acting on that one file. It
 * is the same folder, so the copy a session holds for `root` counts for it.
 */
export function withFile(root: DirectoryHandleLike, path: string, replace: (handle: FileHandleLike) => FileHandleLike): DirectoryHandleLike {
  const wrap = (dir: DirectoryHandleLike, at: string): DirectoryHandleLike => ({
    ...dir,
    async getDirectoryHandle(child, options) {
      return wrap(await dir.getDirectoryHandle(child, options), `${at}${child}/`);
    },
    async getFileHandle(child, options) {
      const handle = await dir.getFileHandle(child, options);
      return `${at}${child}` === path ? replace(handle) : handle;
    },
  });
  return sameFolderAs(wrap(root, ''), root);
}

/** A folder handle whose selected file can be listed but not read, as a browser denying file access can behave. */
export function unreadableFile(root: DirectoryHandleLike, path: string): DirectoryHandleLike {
  return withFile(root, path, (handle) => ({
    ...handle,
    async getFile() {
      throw new Error('the browser denied this file read');
    },
  }));
}

/** A folder handle that cannot be listed, for a reader that must read only the paths it names. */
export function withoutDirectoryListing(root: DirectoryHandleLike): DirectoryHandleLike {
  const wrap = (directory: DirectoryHandleLike): DirectoryHandleLike => ({
    ...directory,
    async getDirectoryHandle(name, options) {
      return wrap(await directory.getDirectoryHandle(name, options));
    },
    async *entries(): AsyncGenerator<[string, HandleLike]> {
      yield* [];
      throw new Error('folder previews must read only the named paths');
    },
  });
  return wrap(root);
}

/**
 * A handle to the folder `root` names that calls `change` once the file at `path` has been read `count` times through it: another program
 * writing between two reads of one file.
 */
export function changeAfterReads(root: DirectoryHandleLike, path: string, count: number, change: () => void): DirectoryHandleLike {
  let reads = 0;
  return withFile(root, path, (handle) => ({
    ...handle,
    async getFile() {
      // A file read is what the file held when it was taken, so the change lands after this read, not in it.
      const file = await handle.getFile();
      const [text, buffer] = [await file.text(), await file.arrayBuffer()];
      reads += 1;
      if (reads === count) change();
      return { text: async () => text, arrayBuffer: async () => buffer };
    },
  }));
}

/** A handle to `root` that refuses to make `.caotang-backup`, as a folder the browser will not let a copy into does. */
export function refusingBackups(root: DirectoryHandleLike): DirectoryHandleLike {
  const wrapped: DirectoryHandleLike = {
    ...root,
    async getDirectoryHandle(child: string, options?: { create?: boolean }) {
      if (child === '.caotang-backup' && options?.create === true) throw new Error('the browser refused the folder');
      return root.getDirectoryHandle(child, options);
    },
  };
  return sameFolderAs(wrapped, root);
}

/** Puts the MCP server's lock file in an in-memory folder, as a server that has just started does. */
export function putLock(root: DirectoryHandleLike): void {
  folderTree(root).children.set('.caotang-mcp.lock', { kind: 'file', bytes: new TextEncoder().encode('{}') });
}

/** Sets the text of the file at `path` in an in-memory folder, as another program writing it would. */
export function setFileText(root: DirectoryHandleLike, path: string, text: string): void {
  let node: Entry | undefined = folderTree(root);
  for (const segment of path.split('/')) node = node?.kind === 'directory' ? node.children.get(segment) : undefined;
  if (node?.kind !== 'file') throw new Error(`${path} is not a file in the folder`);
  node.bytes = new TextEncoder().encode(text);
}
