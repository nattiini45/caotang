import { randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { access, lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';

import { ArtifactPathError, NodeArtifactFs, resolveWithin } from '@caotang/artifact-fs-node';
import { ArtifactNotFoundError } from '@caotang/store/artifact-fs';
import { subscribe } from '@parcel/watcher';
import type { AsyncSubscription, Event } from '@parcel/watcher';
import { BrowserWindow, dialog } from 'electron';
import type { IpcMainInvokeEvent, WebContents } from 'electron';

import type { FolderReply, NativeFolder, NativeFolderChange, NativeFolderEntry } from './folder-contract.cjs';
import { fromStudioFrame, handleGuarded, settle } from './ipc-guard.mjs';
import { errorCode, serialQueue } from './util.mjs';

type FolderError = Extract<FolderReply<never>, { ok: false }>['error'];
type Grant = NativeFolder & { readonly root: string; readonly dev: number; readonly ino: number };

class FolderRefusal extends Error {
  constructor(readonly reason: FolderError) {
    super(reason);
  }
}

function refusal(error: unknown): FolderError {
  if (error instanceof FolderRefusal) return error.reason;
  if (error instanceof ArtifactPathError) return 'invalid';
  if (error instanceof ArtifactNotFoundError || errorCode(error) === 'ENOENT') return 'entry-missing';
  if (['EACCES', 'EPERM', 'EROFS'].includes(String(errorCode(error)))) return 'read-only';
  return 'unavailable';
}

/** The lock a Caotang MCP server holds in a folder: never written or removed through these channels. */
const LOCK = '.caotang-mcp.lock';

function entryPath(root: string, path: unknown, file: boolean): string {
  if (typeof path !== 'string' || path.length > 1024 || (file && path === '')) throw new FolderRefusal('invalid');
  resolveWithin(root, path);
  if (path === '') return path;
  const [first, second] = path.split('/');
  if (path.split('/').some((part) => /[<>:"|?*\p{Cc}]|[ .]$/u.test(part) || /^(?:COM[0-9¹²³]|LPT[0-9¹²³]|AUX|CON|NUL|PRN)(?:\.|$)/i.test(part))) {
    throw new FolderRefusal('invalid');
  }
  if (
    ['docs', 'codex', 'assets', 'exports', 'runs', 'memory', '.caotang-backup'].includes(first ?? '') ||
    (first === '.agents' && (second === undefined || second === 'skills')) ||
    /^(?:caotang\.json|coherence\.json|tasks\.json)(?:\.bak(?:\.\d+)?|\.corrupt-[\w.-]+)?$/.test(path) ||
    ['CAOTANG.md', 'AGENTS.md', 'sessions.jsonl', '.gitignore', LOCK].includes(path)
  ) return path;
  throw new FolderRefusal('invalid');
}

async function checkRoot(grant: Grant, writable: boolean): Promise<void> {
  const info = await lstat(grant.root).catch((error: unknown) => {
    if (['ENOENT', 'ENOTDIR'].includes(String(errorCode(error)))) throw new FolderRefusal('missing');
    throw error;
  });
  if (!(info.isDirectory() && info.dev === grant.dev && info.ino === grant.ino)
    || await realpath(grant.root) !== grant.root) throw new FolderRefusal('missing');
  if (writable) {
    if (process.platform !== 'win32' && (info.mode & 0o222) === 0) throw new FolderRefusal('read-only');
    await access(grant.root, constants.W_OK);
  }
}

function publicFolder({ id, name }: Grant): NativeFolder {
  return { id, name };
}

/**
 * The grants a registry file holds. The file is the list of recent folders, not the projects, so one that cannot be read costs the list
 * and never the window: a file that is not a list starts empty, and a record missing a field is dropped rather than stopping the shell.
 */
function grantsIn(bytes: string): Grant[] {
  let saved: unknown;
  try {
    saved = JSON.parse(bytes);
  } catch (error) {
    console.error('Caotang could not read its recent-folder list. Starting with none.', error);
    return [];
  }
  if (!Array.isArray(saved)) return [];
  return saved.filter((record): record is Grant => {
    if (record === null || typeof record !== 'object') return false;
    const candidate = record as Partial<Grant>;
    return typeof candidate.id === 'string' && typeof candidate.name === 'string' && typeof candidate.root === 'string'
      && typeof candidate.dev === 'number' && typeof candidate.ino === 'number';
  });
}

/** The temp name an artifact write uses before its rename (artifact-fs-node): a watcher sees it come and go, and it is not the project. */
const TEMP_FILE = /(?:^|\/)\.[^/]*\.tmp$/u;

/** Folders whose contents are not the project's text: another program's data, backups and exports the app wrote itself. */
const UNWATCHED = ['**/.git/**', '**/node_modules/**', '**/exports/**', '**/.caotang-backup/**', `**/${LOCK}`, '**/*.tmp'];

/** The project-relative paths a burst of watcher events names, without the temp writes and repeats. */
function changedPaths(root: string, events: readonly Event[]): readonly string[] {
  const paths = events
    .map((event) => relative(root, event.path).split(sep).join('/'))
    .filter((path) => path !== '' && !path.startsWith('../') && !TEMP_FILE.test(path));
  return [...new Set(paths)];
}

/**
 * What the rest of the shell may do with the folders this process has granted: the directory an id names, the folder behind an id
 * for a `caotang://` link, and the grant of one the operating system handed over (desktop.md §Deep links and folder handoff).
 */
export interface FolderRegistry {
  /** The directory the id names, for a channel that must be handed an id and never a path. */
  rootOf(id: string): string | undefined;
  /** The folder behind a link's id, or `null` when this profile has never been granted it. */
  find(id: string): NativeFolder | null;
  /** Grants a folder the system named, or says why not: it is not a folder, or it holds no `caotang.json`. */
  grantPath(root: string): Promise<{ readonly ok: true; readonly value: NativeFolder } | { readonly ok: false; readonly error: 'not-a-project' | 'unreadable' }>;
}

export interface FolderIpcOptions {
  /**
   * The pid of the MCP server this app runs, when one is running. A lock that names it is the app's own writer, not another program's:
   * the page pauses that server around its saves, so a write from here never races it (mcp.mts, packages/sdk/src/lock.ts).
   */
  readonly ownWriter?: () => number | undefined;
}

/**
 * Whether another writer holds the folder. The lock a Caotang MCP server leaves records its process; the one this app started is not
 * another writer, because the page pauses it for the length of its own save. Any other lock — a server a terminal started, or one whose
 * body cannot be read — is another writer, and the write is refused as it always was.
 */
async function heldByOtherWriter(fs: NodeArtifactFs, ownWriter: () => number | undefined): Promise<boolean> {
  if (!(await fs.exists(LOCK))) return false;
  const own = ownWriter();
  if (own === undefined) return true;
  const bytes = await fs.readBytes(LOCK).catch(() => undefined);
  if (bytes === undefined) return true;
  try {
    const body: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return !(body !== null && typeof body === 'object' && (body as { pid?: unknown }).pid === own);
  } catch {
    return true;
  }
}

/**
 * The watchers behind the open folders, one per folder and window, and an id per watch call on it. A watch belongs to the caller that
 * asked for it: a reload or a second holder gets its own id, so a holder that goes away after a successor arrives releases only its own
 * id, and the successor's watch goes on until it releases too.
 */
function folderWatches() {
  const watches = new Map<string, { readonly subscription: Promise<AsyncSubscription>; readonly holders: Set<string>; readonly window: number }>();
  const holders = new Map<string, string>();
  /** The windows already being watched for destruction, so one window has one listener however many watchers it opens. */
  const watchedWindows = new Set<number>();

  /** Ends one holder's watch, and stops the watcher when it was the folder and window's last one. */
  const drop = async (subscriptionId: string): Promise<void> => {
    const key = holders.get(subscriptionId);
    if (key === undefined) return;
    holders.delete(subscriptionId);
    const record = watches.get(key);
    if (record === undefined) return;
    record.holders.delete(subscriptionId);
    if (record.holders.size > 0) return;
    watches.delete(key);
    const subscription = await record.subscription.catch(() => null);
    await subscription?.unsubscribe().catch(() => undefined);
  };

  const watch = async (grant: Grant, contents: WebContents): Promise<string> => {
    const key = `${grant.id}\u0000${contents.id}`;
    let record = watches.get(key);
    if (record === undefined) {
      // The record is in the map before the watcher is awaited: two calls that overlap share one subscription instead of the
      // second replacing the first and leaving it running.
      record = { subscription: subscribe(grant.root, (_error, events) => {
        const paths = changedPaths(grant.root, events);
        if (paths.length === 0) return;
        const change: NativeFolderChange = { folderId: grant.id, paths };
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) window.webContents.send('folders:changed', change);
        }
      }, { ignore: UNWATCHED }), holders: new Set<string>(), window: contents.id };
      watches.set(key, record);
      // A window that goes drops every holder of every folder it watches.
      if (!watchedWindows.has(contents.id)) {
        watchedWindows.add(contents.id);
        contents.once('destroyed', () => {
          watchedWindows.delete(contents.id);
          for (const opened of watches.values()) {
            if (opened.window !== contents.id) continue;
            for (const held of [...opened.holders]) void drop(held);
          }
        });
      }
    }
    const subscriptionId = randomUUID();
    record.holders.add(subscriptionId);
    holders.set(subscriptionId, key);
    // A watcher that would not start answers as a refusal and leaves nothing behind, so the next ask tries again instead of this
    // window believing it watches a folder it does not.
    try {
      await record.subscription;
    } catch (error) {
      await drop(subscriptionId);
      throw error;
    }
    return subscriptionId;
  };

  return { watch, drop };
}

export async function registerFolderIpc(profile: string, entryUrl: string, options: FolderIpcOptions = {}): Promise<FolderRegistry> {
  const registryFs = new NodeArtifactFs(profile);
  const registry = 'native-project-folders.json';
  const recent = new Map<string, Grant>();
  const selected = new Map<string, Grant>();
  const registryBytes = await readFile(join(profile, registry), 'utf8').catch((error: unknown) => {
    if (errorCode(error) !== 'ENOENT') console.error('Caotang could not read its recent-folder list. Starting with none.', error);
    return '[]';
  });
  for (const record of grantsIn(registryBytes)) recent.set(record.id, record);
  const watches = folderWatches();
  const serial = serialQueue();
  const ownWriter = options.ownWriter ?? (() => undefined);

  const updateRecents = (action: (next: Map<string, Grant>) => void): Promise<null> => serial(async () => {
    const next = new Map(recent);
    action(next);
    await registryFs.writeAtomic(registry, JSON.stringify([...next.values()]));
    recent.clear();
    for (const [id, grant] of next) recent.set(id, grant);
    return null;
  });
  const lookup = (id: string): Grant | undefined => selected.get(id) ?? recent.get(id);
  /** The grant this process already holds for a directory, or a new one: the same folder keeps its id however it is reached again. */
  const grantFor = (root: string, info: Stats): Grant => (
    [...recent.values(), ...selected.values()].find((item) => item.root === root && item.dev === info.dev && item.ino === info.ino)
    ?? { id: randomUUID(), name: basename(root), root, dev: info.dev, ino: info.ino }
  );
  const handle = <T,>(name: string, run: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>): void => {
    const refused: FolderReply<T> = { ok: false, error: 'invalid' };
    handleGuarded(`folders:${name}`, (event) => fromStudioFrame(event, entryUrl), refused, (event, ...args) => settle(() => run(event, ...args), refusal));
  };
  function granted(id: unknown): Grant {
    const grant = typeof id === 'string' ? lookup(id) : undefined;
    if (!grant) throw new FolderRefusal('missing');
    return grant;
  }
  async function withPath<T>(id: unknown, path: unknown, writable: boolean, file: boolean, use: (fs: NodeArtifactFs, target: string) => Promise<T>): Promise<T> {
    const grant = granted(id);
    const target = entryPath(grant.root, path, file);
    await checkRoot(grant, writable);
    const fs = new NodeArtifactFs(grant.root);
    if (writable && path !== '' && await heldByOtherWriter(fs, ownWriter)) throw new FolderRefusal('unavailable');
    return use(fs, target);
  }

  handle('pick', async (event, mode) => {
    if (mode !== 'open' && mode !== 'empty') throw new FolderRefusal('invalid');
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) throw new FolderRefusal('invalid');
    const result = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] });
    const picked = result.filePaths[0];
    if (result.canceled || !picked) return null;
    const root = await realpath(picked);
    const grant = grantFor(root, await stat(root));
    await checkRoot(grant, true);
    if (mode === 'empty' && (await readdir(root)).length !== 0) throw new FolderRefusal('invalid');
    if (mode === 'open' && !await new NodeArtifactFs(root).exists('caotang.json')) throw new FolderRefusal('invalid');
    selected.set(grant.id, grant);
    return publicFolder(grant);
  });
  handle('recent', () => [...recent.values()].map(publicFolder));
  handle('remember', (_event, id) => {
    const grant = granted(id);
    return updateRecents((next) => next.set(grant.id, grant));
  });
  handle('forget', (_event, id) => {
    const grant = granted(id);
    // Forgetting edits the list, not the grant. A session that is closing still writes to the folder it was opened from, so the grant
    // goes on working for the rest of this run and only the persisted entry is removed.
    selected.set(grant.id, grant);
    return updateRecents((next) => { next.delete(grant.id); });
  });
  handle('list', (_event, id, path) => withPath(id, path, path === '', false, async (fs, dir): Promise<NativeFolderEntry[]> => {
    const [dirs, files] = await Promise.all([fs.listDirs(dir), fs.listFiles(dir)]);
    return [...dirs.map((name) => ({ kind: 'directory' as const, name })), ...files.map((name) => ({ kind: 'file' as const, name }))];
  }));
  handle('read', (_event, id, path) => withPath(id, path, false, true, (fs, target) => fs.readBytes(target)));
  handle('write', (_event, id, path, bytes) => withPath(id, path, true, true, async (fs, target) => {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > 50 * 1024 * 1024 || target === LOCK) throw new FolderRefusal('invalid');
    await fs.writeBytesAtomic(target, bytes);
    return null;
  }));
  handle('mkdir', (_event, id, path) => withPath(id, path, true, false, async (fs, target) => {
    await fs.ensureDir(target);
    return null;
  }));
  handle('remove', (_event, id, path) => withPath(id, path, true, true, async (fs, target) => {
    if (target === LOCK) throw new FolderRefusal('invalid');
    await fs.remove(target);
    return null;
  }));
  handle('watch', async (event, id) => {
    const grant = granted(id);
    await checkRoot(grant, false);
    return watches.watch(grant, event.sender);
  });
  handle('unwatch', (_event, subscription) => {
    void watches.drop(typeof subscription === 'string' ? subscription : '');
    return null;
  });

  return {
    rootOf: (id) => lookup(id)?.root,
    find: (id) => {
      const grant = lookup(id);
      return grant === undefined ? null : publicFolder(grant);
    },
    /**
     * A folder the operating system handed the app — a file manager's "Open with", a desktop file, a command line — is granted by
     * the rule the picker's own `open` answer follows: a readable folder that holds a `caotang.json`. The grant is remembered, so
     * the projects list can show and reopen it, exactly as a folder opened with the picker is once it opens.
     */
    grantPath: async (root) => {
      let real: string;
      let info: Stats;
      try {
        real = await realpath(root);
        info = await stat(real);
        if (!info.isDirectory()) return { ok: false, error: 'unreadable' };
        if (!await new NodeArtifactFs(real).exists('caotang.json')) return { ok: false, error: 'not-a-project' };
      } catch (error) {
        console.warn('Caotang could not read the folder the system handed it.', error);
        return { ok: false, error: 'unreadable' };
      }
      const grant = grantFor(real, info);
      try {
        await checkRoot(grant, false);
      } catch {
        return { ok: false, error: 'unreadable' };
      }
      selected.set(grant.id, grant);
      // A registry that cannot be written costs the remembered list, never the folder the writer asked for.
      await updateRecents((next) => next.set(grant.id, grant)).catch(() => undefined);
      return { ok: true, value: publicFolder(grant) };
    },
  };
}
