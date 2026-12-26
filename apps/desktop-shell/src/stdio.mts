import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { BrowserWindow as ElectronWindow, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';

import { StdioClientTransport, getDefaultEnvironment } from '@caotang/mcp-client/stdio-node';

import { fromStudioFrame } from './ipc-guard.mjs';
import type { StdioError, StdioLaunchSpec, StdioProcessStatus, StdioReply } from './stdio-contract.cjs';

/**
 * Local-process (stdio) MCP servers — [extensibility.md §3.2, §4 rule 6](../../../docs/architecture/extensibility.md),
 * [desktop.md §Local tool servers (stdio MCP)](../../../docs/architecture/desktop.md).
 *
 * Only native code starts a program, and only one the writer allowed in a native dialog. An approval is kept in the shell's
 * own user-data store (`stdio-approvals.json`), one record per server key, hashed over that key and the exact command,
 * arguments, sorted environment and working folder; it never lives in a project, a bundle, an export or a log. A saved
 * server connects again after a restart with no second dialog; connecting asks again only when that spawn key changed,
 * and removing a server revokes its record. The dialog shows the executable and every argument separately, quoted and
 * complete, or refuses a command too long to show completely. Operations on one server key run one at a time, and a key
 * is reserved before its child starts so two starts can never leave a child no longer reachable for cleanup. The child
 * is spawned with the MCP SDK's StdioClientTransport (no shell, host-safe environment plus the server's own variables),
 * its stderr is kept only as a bounded tail for a failure sentence, and it is killed when the server is closed, removed
 * or disconnected, and when the app quits.
 */

/** The largest stderr tail kept for a failure sentence. */
const STDERR_TAIL = 2000;
/** How many saved approvals are kept at most. */
const APPROVAL_LIMIT = 64;
/** The file this shell keeps its approvals in, inside the app's user-data folder. */
const APPROVAL_FILE = 'stdio-approvals.json';
/** The most text the native approval dialog is shown with; a command that needs more is refused rather than truncated. */
const APPROVAL_TEXT_LIMIT = 6000;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The checked launch spec, or why it is refused. Mirrors `checkStdioSpec` in @caotang/mcp-client; the shell trusts no page. */
function checkSpec(raw: unknown): { readonly ok: true; readonly spec: StdioLaunchSpec } | { readonly ok: false; readonly reason: string } {
  if (!isRecord(raw)) return { ok: false, reason: 'The local server details are not an object.' };
  const key = raw['serverKey'];
  if (typeof key !== 'string' || !/^s_[0-9A-HJKMNP-TV-Z]{10}$/.test(key)) return { ok: false, reason: 'The server key is missing.' };
  const command = raw['command'];
  if (typeof command !== 'string' || command.trim() === '' || command.trim().length > 512 || /[\0\r\n]/.test(command)) {
    return { ok: false, reason: 'The local command must be one line of at most 512 characters.' };
  }
  const argsRaw = raw['args'];
  if (!Array.isArray(argsRaw) || argsRaw.length > 64) return { ok: false, reason: 'The local command takes at most 64 arguments.' };
  const args: string[] = [];
  for (const arg of argsRaw) {
    if (typeof arg !== 'string' || arg.length > 4096 || arg.includes('\0')) return { ok: false, reason: 'An argument is not a valid string.' };
    args.push(arg);
  }
  const envRaw = raw['env'];
  if (!isRecord(envRaw) || Object.keys(envRaw).length > 64) return { ok: false, reason: 'The environment must be an object of at most 64 variables.' };
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(envRaw)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || typeof value !== 'string' || value.length > 8192 || value.includes('\0')) {
      return { ok: false, reason: `The environment variable ${name.slice(0, 40)} is not valid.` };
    }
    env[name] = value;
  }
  const cwdRaw = raw['cwd'];
  if (cwdRaw !== undefined && (typeof cwdRaw !== 'string' || cwdRaw.length > 1024 || cwdRaw.includes('\0'))) {
    return { ok: false, reason: 'The working folder is not a valid path.' };
  }
  const cwd = typeof cwdRaw === 'string' && cwdRaw.trim() !== '' ? cwdRaw : undefined;
  const documentRaw = raw['documentId'];
  if (documentRaw !== undefined && (typeof documentRaw !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(documentRaw))) {
    return { ok: false, reason: 'The page identity for this local server is not valid.' };
  }
  return {
    ok: true,
    spec: { serverKey: key, command: command.trim(), args, env, ...(cwd === undefined ? {} : { cwd }), ...(documentRaw === undefined ? {} : { documentId: documentRaw }) },
  };
}

/**
 * The hash of the spawn key: the server's own key, its command, arguments, sorted environment and working folder. One
 * character or variable changed is a different hash, so the writer is asked again; the same saved server hashes alike
 * across restarts.
 */
export function specHash(spec: StdioLaunchSpec): string {
  const env = Object.keys(spec.env).sort().map((name) => [name, spec.env[name]]);
  return createHash('sha256').update(JSON.stringify({ serverKey: spec.serverKey, command: spec.command, args: spec.args, env, cwd: spec.cwd ?? '' })).digest('hex');
}

/**
 * Everything the writer authorizes, in full: the executable and each argument quoted as JSON on its own line (so spaces,
 * quotes and control characters cannot make two argument lists look alike), the working folder, and only the names of
 * the added environment variables. A command too long to show completely is refused, never cut off or partly shown.
 */
export function describeLaunch(spec: StdioLaunchSpec): { readonly ok: true; readonly detail: string } | { readonly ok: false; readonly reason: string } {
  const lines = [`Command: ${JSON.stringify(spec.command)}`, `Arguments (${spec.args.length}):`];
  for (const [index, arg] of spec.args.entries()) lines.push(`  [${index}] ${JSON.stringify(arg)}`);
  if (spec.cwd !== undefined) lines.push(`Working folder: ${JSON.stringify(spec.cwd)}`);
  const envNames = Object.keys(spec.env).sort();
  lines.push(envNames.length === 0 ? 'Environment: none added' : `Environment (names only): ${envNames.join(', ')}`);
  const detail = lines.join('\n');
  if (detail.length > APPROVAL_TEXT_LIMIT) {
    return { ok: false, reason: 'The command and its arguments are too long to show completely in the approval dialog, so they cannot be approved.' };
  }
  return { ok: true, detail };
}

interface Running {
  readonly connectionId: string;
  /** The page document that started this child; a reload or renderer loss invalidates it. */
  readonly owner: string | undefined;
  readonly transport: StdioClientTransport;
  /** True while this module is closing the child itself (a close, a removal, the app quitting), so its exit is told as `stopped`. */
  closing: boolean;
  /** True once the spawn has succeeded and the process is counted as running by `status`. */
  started: boolean;
  status: StdioProcessStatus;
  stderrTail: string;
}

export interface StdioHostOptions {
  readonly entryUrl: string;
  /** The one window the events go to, or null before one is open. */
  readonly window: () => BrowserWindow | null;
  /** The app's own user-data folder, where the approval records live (`stdio-approvals.json`). */
  readonly userDataDir: string;
}

export interface StdioHost {
  /** Kills every running child: called when the app quits. */
  closeAll(): Promise<void>;
}

type Asked = { readonly kind: 'allow' | 'cancel' } | { readonly kind: 'refused'; readonly detail: string };
type ApproveResult = { readonly ok: true; readonly approved: boolean } | { readonly ok: false; readonly error: 'invalid' | 'save-failed'; readonly detail: string };

/** Replaces a map's contents with another one, keeping the same Map instance. */
function replaceMap(target: Map<string, string>, next: Map<string, string>): void {
  target.clear();
  for (const [key, hash] of next) target.set(key, hash);
}

/** Registers the `stdio` channels for the studio's own top frame. */
export function registerStdioIpc(options: StdioHostOptions): StdioHost {
  /** serverKey → spawn-key hash the writer allowed in a native dialog. Saved in the shell's own user-data folder. */
  const approvals = new Map<string, string>();
  const approvalPath = join(options.userDataDir, APPROVAL_FILE);
  /** True once the saved approvals were read reliably; a missing file is an empty store, any other failure leaves it unknown. */
  let storeLoaded = false;
  /**
   * Reads the saved approvals into `approvals`. Only a missing file (ENOENT) counts as an empty store; an unreadable
   * path or a file that is not valid JSON leaves the store unknown with its reason, so a missing grant is never
   * inferred from a store that could not be read and a revocation cannot claim success it did not achieve.
   */
  const readApprovals = (): { readonly ok: true } | { readonly ok: false; readonly detail: string } => {
    let text: string;
    try {
      text = readFileSync(approvalPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        replaceMap(approvals, new Map());
        storeLoaded = true;
        return { ok: true };
      }
      storeLoaded = false;
      return { ok: false, detail: `The saved local-server approvals could not be read: ${messageOf(error)}` };
    }
    let stored: unknown;
    try {
      stored = JSON.parse(text);
    } catch (error) {
      storeLoaded = false;
      return { ok: false, detail: `The saved local-server approvals could not be read: ${messageOf(error)}` };
    }
    if (!isRecord(stored)) {
      // Valid JSON that is not an object of approvals is a malformed store, not an empty one: reporting it as empty
      // would let a revocation claim a missing grant and let the next approval overwrite the file without a word.
      storeLoaded = false;
      return { ok: false, detail: 'The saved local-server approvals could not be read: the file does not hold a map of approvals.' };
    }
    // Every entry must be a valid approval: one malformed entry makes the whole store unknown, never a silently smaller
    // map that the next approval would write over or a revocation would claim to have handled.
    const entries = Object.entries(stored);
    if (entries.length > APPROVAL_LIMIT) {
      storeLoaded = false;
      return { ok: false, detail: 'The saved local-server approvals could not be read: the file holds more approvals than Caotang keeps.' };
    }
    for (const [key, hash] of entries) {
      if (!/^s_[0-9A-HJKMNP-TV-Z]{10}$/.test(key) || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) {
        storeLoaded = false;
        return { ok: false, detail: 'The saved local-server approvals could not be read: an entry in the file is not a valid approval.' };
      }
    }
    const next = new Map(entries as readonly (readonly [string, string])[]);
    replaceMap(approvals, next);
    storeLoaded = true;
    return { ok: true };
  };
  readApprovals();
  /** The store as it stands, reloading it when an earlier read failed; a grant is trusted or missing only on a reliable read. */
  const ensureStore = (): { readonly ok: true } | { readonly ok: false; readonly detail: string } =>
    storeLoaded ? { ok: true } : readApprovals();
  /** Writes the approval file atomically: a temporary file in the same folder, then one rename over the old copy. */
  const writeApprovals = (next: Map<string, string>): void => {
    mkdirSync(options.userDataDir, { recursive: true });
    const body = Object.fromEntries([...next.entries()].slice(-APPROVAL_LIMIT));
    const temporary = `${approvalPath}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify(body, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(temporary, approvalPath);
    } catch (error) {
      try {
        rmSync(temporary, { force: true });
      } catch {
        // The write failed; the temporary name is best-effort cleanup only.
      }
      throw error;
    }
  };
  const running = new Map<string, Running>();
  /** One promise chain per server key, so starts, closes and revocations for one key never overlap. */
  const keyOps = new Map<string, Promise<void>>();
  /** Set at the start of closeAll: from then on no connect is admitted or spawns, and running children are drained. */
  let shuttingDown = false;
  /** Every start gets its own id; closes and sends name the start they mean, so a stale one never touches a replacement. */
  let nextConnection = 0;
  /** The page document that currently owns local starts; undefined until a page claims it (older shells and tests). */
  let activeOwner: string | undefined;
  /** Web contents whose renderer loss is already watched, so each one is hooked once. */
  const watchedSenders = new WeakSet<object>();
  /** A start may run only for the page that currently owns starts; once a reload happens the old page's owner is gone. */
  const ownerAlive = (owner: string | undefined): boolean => activeOwner === undefined || (owner !== undefined && owner === activeOwner);

  /**
   * Drains every operation already admitted and ends each child that does not belong to `owner` (every child when
   * `owner` is undefined, for renderer loss). Pending starts of the previous page are refused at their next ownership
   * check, and any child they started before noticing is closed here, so a reload cannot leave a process with no page.
   */
  async function drainForeign(owner: string | undefined): Promise<void> {
    for (;;) {
      await Promise.all([...keyOps.values()]);
      const foreign = [...running.entries()].filter(([, entry]) => owner === undefined || entry.owner !== owner).map(([serverKey]) => serverKey);
      if (foreign.length === 0 && keyOps.size === 0) break;
      if (foreign.length > 0) await Promise.all(foreign.map((serverKey) => serialize(serverKey, () => end(serverKey, 'stopped'))));
    }
  }

  const serialize = <T,>(serverKey: string, action: () => Promise<T>): Promise<T> => {
    const previous = keyOps.get(serverKey) ?? Promise.resolve();
    const next = previous.then(action, action);
    const settled = next.then(() => undefined, () => undefined);
    keyOps.set(serverKey, settled);
    void settled.then(() => {
      if (keyOps.get(serverKey) === settled) keyOps.delete(serverKey);
    });
    return next;
  };

  const refuse = <T,>(error: StdioError, detail?: string): StdioReply<T> => ({ ok: false, error, ...(detail === undefined ? {} : { detail }) });

  const broadcastStatus = (status: StdioProcessStatus): void => {
    const window = options.window();
    if (window !== null && !window.isDestroyed()) window.webContents.send('stdio:status', status);
  };

  /** Watches one web contents for renderer loss: its owner is invalidated and every child it owns is drained. */
  const watchSender = (sender: unknown): void => {
    if (sender === null || typeof sender !== 'object' || watchedSenders.has(sender)) return;
    // A persistent listener: the same web contents can lose its renderer again after a reload or restart, and every
    // loss must invalidate the owner and drain the children the lost renderer started.
    const emitter = sender as { on?: (event: string, listener: () => void) => void };
    if (typeof emitter.on !== 'function') return;
    watchedSenders.add(sender);
    emitter.on('render-process-gone', () => {
      activeOwner = `lost-${(nextConnection += 1)}`;
      void drainForeign(undefined);
    });
  };

  const register = (channel: string, run: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown> | unknown): void => {
    ipcMain.handle(`stdio:${channel}`, async (event, ...args) => {
      if (!fromStudioFrame(event, options.entryUrl)) return refuse('invalid');
      watchSender(event.sender);
      return run(event, ...args);
    });
  };

  /** The writer's answer, asked in a native dialog that lists the executable and every argument in full. */
  const ask = async (event: IpcMainInvokeEvent, spec: StdioLaunchSpec): Promise<Asked> => {
    const described = describeLaunch(spec);
    if (!described.ok) return { kind: 'refused', detail: described.reason };
    const window = ElectronWindow.fromWebContents(event.sender);
    if (window === null) return { kind: 'refused', detail: 'The approval dialog could not be opened.' };
    try {
      const result = await dialog.showMessageBox(window, {
        type: 'warning',
        title: 'Caotang',
        message: 'Allow Caotang to start this local tool server?',
        detail: `${described.detail}\n\nThe program runs on this computer with your user account. Allow it only if you trust it.`,
        buttons: ['Allow', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      return result.response === 0 ? { kind: 'allow' } : { kind: 'cancel' };
    } catch (error) {
      console.warn('Caotang could not open the approval dialog.', error);
      return { kind: 'refused', detail: 'The approval dialog could not be opened.' };
    }
  };

  /** The writer's answer to a new spawn key: written to the shell's own store before the approval counts here. */
  const approve = async (event: IpcMainInvokeEvent, spec: StdioLaunchSpec): Promise<ApproveResult> => {
    // A store that cannot be read is not overwritten with a new grant that would drop records it could not see.
    const loaded = ensureStore();
    if (!loaded.ok) return { ok: false, error: 'save-failed', detail: loaded.detail };
    const asked = await ask(event, spec);
    if (asked.kind === 'refused') return { ok: false, error: 'invalid', detail: asked.detail };
    if (asked.kind === 'cancel') return { ok: true, approved: false };
    const next = new Map(approvals);
    next.delete(spec.serverKey);
    next.set(spec.serverKey, specHash(spec));
    const kept = new Map([...next.entries()].slice(-APPROVAL_LIMIT));
    try {
      writeApprovals(kept);
    } catch (error) {
      return { ok: false, error: 'save-failed', detail: `The approval could not be saved: ${messageOf(error)}` };
    }
    replaceMap(approvals, kept);
    return { ok: true, approved: true };
  };

  register('approve', async (event, raw) => {
    const checked = checkSpec(raw);
    if (!checked.ok) return refuse<{ readonly approved: boolean }>('invalid', checked.reason);
    const outcome = await approve(event, checked.spec);
    if (!outcome.ok) return refuse<{ readonly approved: boolean }>(outcome.error, outcome.detail);
    return { ok: true, value: { approved: outcome.approved } };
  });

  /**
   * Removes one server's saved approval: the store is reloaded when it was unreadable (a missing key is only trusted
   * after a reliable read), the file is written before memory changes, and a failure leaves it approved.
   */
  const removeApproval = (serverKey: string): { readonly ok: true } | { readonly ok: false; readonly detail: string } => {
    const loaded = ensureStore();
    if (!loaded.ok) return { ok: false, detail: loaded.detail };
    if (!approvals.has(serverKey)) return { ok: true };
    const next = new Map(approvals);
    next.delete(serverKey);
    try {
      writeApprovals(next);
    } catch (error) {
      return { ok: false, detail: messageOf(error) };
    }
    replaceMap(approvals, next);
    return { ok: true };
  };

  const end = async (serverKey: string, state: 'stopped' | 'failed', detail?: string): Promise<void> => {
    const entry = running.get(serverKey);
    if (entry === undefined) return;
    entry.closing = true;
    running.delete(serverKey);
    try {
      await entry.transport.close();
    } catch {
      // A child that already died is nothing to close; the status below is what the page hears.
    }
    const status: StdioProcessStatus = { serverKey, state, connectionId: entry.connectionId, ...(entry.status.pid === undefined ? {} : { pid: entry.status.pid }), ...(detail === undefined ? {} : { detail }) };
    broadcastStatus(status);
  };

  register('connect', async (event, raw) => {
    const checked = checkSpec(raw);
    if (!checked.ok) return refuse<StdioProcessStatus>('invalid', checked.reason);
    const { spec } = checked;
    const quitRefusal = (): StdioReply<StdioProcessStatus> => refuse('not-running', 'Caotang is quitting, so the local tool server was not started.');
    const ownerRefusal = (): StdioReply<StdioProcessStatus> => refuse('not-running', 'The page that asked for this local server is no longer open, so the program was not started.');
    // Once shutdown has begun, or once the page that asked has been replaced, no new start is accepted, queued or spawned.
    if (shuttingDown) return quitRefusal();
    if (!ownerAlive(spec.documentId)) return ownerRefusal();
    return serialize(spec.serverKey, async (): Promise<StdioReply<StdioProcessStatus>> => {
      if (shuttingDown) return quitRefusal();
      if (!ownerAlive(spec.documentId)) return ownerRefusal();
      const loaded = ensureStore();
      if (!loaded.ok) return refuse<StdioProcessStatus>('save-failed', loaded.detail);
      // A saved server whose spawn key is unchanged starts with no dialog; a new key asks the writer once, in the dialog.
      if (approvals.get(spec.serverKey) !== specHash(spec)) {
        const outcome = await approve(event, spec);
        if (!outcome.ok) return refuse<StdioProcessStatus>(outcome.error, outcome.detail);
        if (!outcome.approved) return refuse<StdioProcessStatus>('unapproved', 'The local server was not approved in the native dialog.');
      }
      // A dialog can stay open while quitting begins or the page reloads: check again before anything is stopped or spawned.
      if (shuttingDown) return quitRefusal();
      if (!ownerAlive(spec.documentId)) return ownerRefusal();
      // One child per configured server: a connect while one runs ends the old one first.
      if (running.has(spec.serverKey)) await end(spec.serverKey, 'stopped', 'replaced by a new connection');
      // Quitting or a reload can begin while the old child is closing: the replacement never starts after that.
      if (shuttingDown) return quitRefusal();
      if (!ownerAlive(spec.documentId)) return ownerRefusal();
      const transport = new StdioClientTransport({
        command: spec.command,
        args: [...spec.args],
        env: { ...getDefaultEnvironment(), ...spec.env },
        ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
        stderr: 'pipe',
      });
      const connectionId = `conn-${(nextConnection += 1)}`;
      const entry: Running = {
        connectionId,
        owner: spec.documentId,
        transport,
        closing: false,
        started: false,
        status: { serverKey: spec.serverKey, state: 'stopped', connectionId },
        stderrTail: '',
      };
      // Reserve the key before the spawn is awaited: no other operation for this key can begin, and a crash handler
      // knows which entry is current, so a superseded child can never forward messages under this key.
      running.set(spec.serverKey, entry);
      const stderr = transport.stderr;
      stderr?.on('data', (chunk: Buffer | string) => {
        entry.stderrTail = `${entry.stderrTail}${String(chunk)}`.slice(-STDERR_TAIL);
      });
      transport.onmessage = (message: unknown) => {
        if (entry.closing || running.get(spec.serverKey) !== entry) return;
        const window = options.window();
        if (window !== null && !window.isDestroyed()) window.webContents.send('stdio:message', { serverKey: spec.serverKey, connectionId: entry.connectionId, message });
      };
      transport.onerror = (error: Error) => {
        entry.stderrTail = `${entry.stderrTail}\n${messageOf(error)}`.trim().slice(-STDERR_TAIL);
      };
      transport.onclose = () => {
        if (entry.closing || running.get(spec.serverKey) !== entry) return;
        // The child exited on its own: a crash or a program that ended. The writer sees it stopped with the last error output.
        running.delete(spec.serverKey);
        const detail = entry.stderrTail.trim() === '' ? 'The local tool server stopped.' : entry.stderrTail.trim().split(/\r?\n/).slice(-3).join(' ');
        broadcastStatus({ serverKey: spec.serverKey, state: 'failed', connectionId: entry.connectionId, ...(entry.status.pid === undefined ? {} : { pid: entry.status.pid }), detail });
      };
      try {
        await transport.start();
      } catch (error) {
        if (running.get(spec.serverKey) === entry) running.delete(spec.serverKey);
        entry.closing = true;
        const detail = entry.stderrTail.trim() === '' ? messageOf(error) : entry.stderrTail.trim().split(/\r?\n/).slice(-3).join(' ');
        return refuse<StdioProcessStatus>('spawn-failed', detail);
      }
      // Quitting or the page leaving while the child was starting: close the child at once rather than leaving it
      // running with no page holding its channel.
      if (shuttingDown || !ownerAlive(spec.documentId)) {
        if (running.get(spec.serverKey) === entry) running.delete(spec.serverKey);
        entry.closing = true;
        await transport.close().catch(() => undefined);
        return shuttingDown ? quitRefusal() : ownerRefusal();
      }
      const pid = transport.pid ?? undefined;
      entry.started = true;
      entry.status = { serverKey: spec.serverKey, state: 'running', connectionId: entry.connectionId, ...(pid === undefined ? {} : { pid }) };
      broadcastStatus(entry.status);
      return { ok: true, value: entry.status };
    });
  });

  register('send', async (_event, serverKey, message, connectionId) => {
    const entry = typeof serverKey === 'string' ? running.get(serverKey) : undefined;
    if (entry === undefined || !entry.started || entry.closing) return refuse<null>('not-running', 'The local tool server is not running.');
    // A send from an older connection never reaches its replacement.
    if (typeof connectionId === 'string' && entry.connectionId !== connectionId) return refuse<null>('not-running', 'The local tool server is not running.');
    try {
      await entry.transport.send(message as Parameters<StdioClientTransport['send']>[0]);
      return { ok: true, value: null };
    } catch (error) {
      return refuse<null>('not-running', messageOf(error));
    }
  });

  register('close', async (_event, serverKey, connectionId) => {
    if (typeof serverKey !== 'string') return refuse<null>('invalid');
    if (connectionId !== undefined && typeof connectionId !== 'string') return refuse<null>('invalid');
    return serialize(serverKey, async (): Promise<StdioReply<null>> => {
      const entry = running.get(serverKey);
      // A close naming an older start (a stale snapshot, an old page) never ends its replacement.
      if (entry !== undefined && connectionId !== undefined && entry.connectionId !== connectionId) return { ok: true, value: null };
      await end(serverKey, 'stopped');
      return { ok: true, value: null };
    });
  });

  register('revoke', async (_event, serverKey) => {
    if (typeof serverKey !== 'string') return refuse<null>('invalid');
    return serialize(serverKey, async (): Promise<StdioReply<null>> => {
      await end(serverKey, 'stopped');
      const removed = removeApproval(serverKey);
      if (!removed.ok) {
        return refuse<null>('save-failed', `The local server was stopped, but its saved approval could not be removed: ${removed.detail}`);
      }
      return { ok: true, value: null };
    });
  });

  register('claim', async (_event, documentId) => {
    if (typeof documentId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(documentId)) return refuse<null>('invalid');
    // A new page document takes ownership; the previous document's pending starts are refused at their next step and
    // its running children are ended before this claim answers, so reload cleanup waits for all of it.
    activeOwner = documentId;
    await drainForeign(documentId);
    return { ok: true, value: null };
  });

  register('status', () => ({ ok: true, value: [...running.values()].filter((entry) => entry.started && !entry.closing).map((entry) => entry.status) }));

  return {
    async closeAll(): Promise<void> {
      // Stop accepting starts first (synchronously), then drain every operation already admitted (including a start
      // waiting for its dialog), then stop each remaining child; queued connects see the flag and spawn nothing.
      shuttingDown = true;
      await Promise.all([...keyOps.values()]);
      for (;;) {
        const keys = [...running.keys()];
        if (keys.length > 0) await Promise.all(keys.map((serverKey) => serialize(serverKey, () => end(serverKey, 'stopped'))));
        await Promise.all([...keyOps.values()]);
        if (running.size === 0 && keyOps.size === 0) break;
      }
    },
  };
}
