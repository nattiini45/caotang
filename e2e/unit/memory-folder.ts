import type { DirectoryHandleLike, FileHandleLike, HandleLike } from '../../apps/desktop/src/app/fs-access.js';

/**
 * A project folder as an in-memory tree, following the File System Access contract the app writes through: a
 * missing entry is a `NotFoundError`, and a writable's bytes land on `close()`. Not a spec file: it is imported.
 */
export type Entry = { kind: 'file'; bytes: Uint8Array } | { kind: 'directory'; children: Map<string, Entry> };

export type Directory = Extract<Entry, { kind: 'directory' }>;

/** A folder handle the browser can compare with another, as `FileSystemHandle.isSameEntry` does. */
export type MemoryFolder = DirectoryHandleLike & { isSameEntry(other: DirectoryHandleLike): Promise<boolean> };

/** The tree behind each comparable handle. Two handles to one folder share a tree, which is what `isSameEntry` compares. */
const treeOfHandle = new WeakMap<DirectoryHandleLike, Directory>();

/** A new, empty folder, and the handle the app is given for it. Its handles have no `isSameEntry`, so the app never takes two for one folder. */
export function memoryFolder(): { handle: DirectoryHandleLike; tree: Directory } {
  const tree: Directory = { kind: 'directory', children: new Map() };
  return { handle: directoryHandle('Book', tree), tree };
}

/**
 * A folder named `name` over `tree` (a new, empty one by default) whose handles, and the handles of the folders in it, answer
 * `isSameEntry`: true for any handle to the same tree, as a second pick of the same folder gives.
 */
export function memoryFolderNamed(name: string, tree: Directory = { kind: 'directory', children: new Map() }): MemoryFolder {
  return directoryHandle(name, tree, true) as MemoryFolder;
}

/** The tree behind a handle from `memoryFolderNamed`, `sameFolderAgain` or `sameFolderAs`. */
export function folderTree(handle: DirectoryHandleLike): Directory {
  const tree = treeOfHandle.get(handle);
  if (tree === undefined) throw new Error(`${handle.name} is not a comparable in-memory folder`);
  return tree;
}

/** Records `handle` (a wrapper around `root`, say) as a handle to the folder `root` names, and returns it. */
export function sameFolderAs<T extends DirectoryHandleLike>(handle: T, root: DirectoryHandleLike): T {
  treeOfHandle.set(handle, folderTree(root));
  return handle;
}

/** A second handle to the folder `root` names: a fresh object for the same folder, as a second folder pick gives. */
export function sameFolderAgain(root: DirectoryHandleLike): MemoryFolder {
  return memoryFolderNamed(root.name, folderTree(root));
}

/**
 * A handle to the folder `root` names that calls `change` once the file at `path` has been written through it: another program acting
 * between two of a save's writes. It is the same folder, so the copy a session holds for `root` counts for it.
 */
export function changeAfterWrite(root: DirectoryHandleLike, path: string, change: () => void): DirectoryHandleLike {
  const wrap = (dir: DirectoryHandleLike, at: string): DirectoryHandleLike => ({
    ...dir,
    async getDirectoryHandle(child: string, options?: { create?: boolean }) {
      return wrap(await dir.getDirectoryHandle(child, options), `${at}${child}/`);
    },
    async getFileHandle(child: string, options?: { create?: boolean }) {
      const handle = await dir.getFileHandle(child, options);
      if (`${at}${child}` !== path) return handle;
      return {
        ...handle,
        async createWritable() {
          const writable = await handle.createWritable();
          return {
            ...writable,
            async close() {
              await writable.close();
              change();
            },
          };
        },
      };
    },
  });
  return sameFolderAs(wrap(root, ''), root);
}

/** Every file under the folder, by its slash path. */
export function filesIn(node: Directory, prefix = ''): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const [name, child] of node.children) {
    const path = prefix === '' ? name : `${prefix}/${name}`;
    if (child.kind === 'file') out.set(path, child.bytes);
    else for (const [inner, bytes] of filesIn(child, path)) out.set(inner, bytes);
  }
  return out;
}

/** The text of a file's bytes. */
export function textOf(bytes: Uint8Array | undefined): string {
  return new TextDecoder().decode(bytes);
}

/** The error the File System Access API throws for a missing entry. */
export function notFoundError(name: string): Error {
  const error = new Error(`no entry named ${name}`);
  error.name = 'NotFoundError';
  return error;
}

/** A handle over `node`; a `comparable` one, and every folder handle it gives, answers `isSameEntry`. */
function directoryHandle(name: string, node: Directory, comparable = false): DirectoryHandleLike {
  const handle: DirectoryHandleLike = {
    kind: 'directory',
    name,
    async getDirectoryHandle(child, options) {
      let next = node.children.get(child);
      if (next === undefined) {
        if (!options?.create) throw notFoundError(child);
        next = { kind: 'directory', children: new Map() };
        node.children.set(child, next);
      }
      if (next.kind !== 'directory') throw Object.assign(new Error(`${child} is a file`), { name: 'TypeMismatchError' });
      return directoryHandle(child, next, comparable);
    },
    async getFileHandle(child, options) {
      let next = node.children.get(child);
      if (next === undefined) {
        if (!options?.create) throw notFoundError(child);
        next = { kind: 'file', bytes: new Uint8Array() };
        node.children.set(child, next);
      }
      if (next.kind !== 'file') throw Object.assign(new Error(`${child} is a folder`), { name: 'TypeMismatchError' });
      return fileHandle(child, next);
    },
    async removeEntry(child) {
      if (!node.children.has(child)) throw notFoundError(child);
      node.children.delete(child);
    },
    async *entries(): AsyncIterable<[string, HandleLike]> {
      for (const [childName, child] of node.children) {
        yield [childName, child.kind === 'file' ? fileHandle(childName, child) : directoryHandle(childName, child, comparable)];
      }
    },
  };
  if (!comparable) return handle;
  const folder: MemoryFolder = { ...handle, isSameEntry: async (other) => treeOfHandle.get(other) === node };
  treeOfHandle.set(folder, node);
  return folder;
}

function fileHandle(name: string, node: Extract<Entry, { kind: 'file' }>): FileHandleLike {
  return {
    kind: 'file',
    name,
    async getFile() {
      return {
        text: async () => new TextDecoder().decode(node.bytes),
        // A File's buffer is exactly its bytes: copy, so a view over a larger pooled
        // buffer (a Node Buffer's 8 KB pool, say) never leaks past the file's end.
        arrayBuffer: async () => {
          const copy = new Uint8Array(node.bytes.byteLength);
          copy.set(node.bytes);
          return copy.buffer;
        },
      };
    },
    async createWritable() {
      let staged: Uint8Array | null = null;
      return {
        async write(data) {
          staged = typeof data === 'string' ? new TextEncoder().encode(data) : data.slice();
        },
        async close() {
          if (staged !== null) node.bytes = staged;
        },
      };
    },
  };
}
