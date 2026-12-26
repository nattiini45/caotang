import { createHash } from 'node:crypto';
import { BrowserWindow as ElectronWindow, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';

import { StdioClientTransport, getDefaultEnvironment } from '../../../packages/mcp-client/node_modules/@modelcontextprotocol/client/dist/stdio.mjs';

import { fromStudioFrame } from './ipc-guard.mjs';
import type { StdioError, StdioLaunchSpec, StdioProcessStatus, StdioReply } from './stdio-contract.cjs';

/**
 * Local-process (stdio) MCP servers — [extensibility.md §3.2, §4 rule 6](../../../docs/architecture/extensibility.md),
 * [desktop.md §Local tool servers (stdio MCP)](../../../docs/architecture/desktop.md).
 *
 * Only native code starts a program, and only one the writer allowed in a native dialog: a command is approved by hash of its
 * exact command, arguments, environment and working folder, kept in this process's memory for this run. The child is spawned
 * with the MCP SDK's StdioClientTransport (no shell, host-safe environment plus the server's own variables), its stderr is
 * kept only as a bounded tail for a failure sentence, and it is killed when the server is closed, removed or disconnected, and
 * when the app quits. The page talks raw JSON-RPC over the channel; protocol handling, pins, trust and review stay above the wire.
 */

/** The largest stderr tail kept for a failure sentence. */
const STDERR_TAIL = 2000;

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
  return { ok: true, spec: { serverKey: key, command: command.trim(), args, env, ...(cwd === undefined ? {} : { cwd }) } };
}

/** The hash of exactly what the writer allowed: command, arguments, sorted environment and working folder. */
function specHash(spec: StdioLaunchSpec): string {
  const env = Object.keys(spec.env).sort().map((name) => [name, spec.env[name]]);
  return createHash('sha256').update(JSON.stringify({ command: spec.command, args: spec.args, env, cwd: spec.cwd ?? '' })).digest('hex');
}

interface Running {
  readonly transport: StdioClientTransport;
  /** True while this module is closing the child itself (a close, a removal, the app quitting), so its exit is told as `stopped`. */
  closing: boolean;
  status: StdioProcessStatus;
  stderrTail: string;
}

export interface StdioHostOptions {
  readonly entryUrl: string;
  /** The one window the events go to, or null before one is open. */
  readonly window: () => BrowserWindow | null;
}

export interface StdioHost {
  /** Kills every running child: called when the app quits. */
  closeAll(): Promise<void>;
}

/** Registers the `stdio` channels for the studio's own top frame. */
export function registerStdioIpc(options: StdioHostOptions): StdioHost {
  /** Hashes of the commands the writer allowed in a native dialog in this run. Nothing is approved before a dialog. */
  const approved = new Set<string>();
  const running = new Map<string, Running>();

  const refuse = <T,>(error: StdioError, detail?: string): StdioReply<T> => ({ ok: false, error, ...(detail === undefined ? {} : { detail }) });

  const broadcastStatus = (status: StdioProcessStatus): void => {
    const window = options.window();
    if (window !== null && !window.isDestroyed()) window.webContents.send('stdio:status', status);
  };

  const register = (channel: string, run: (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown> | unknown): void => {
    ipcMain.handle(`stdio:${channel}`, async (event, ...args) => (
      fromStudioFrame(event, options.entryUrl) ? run(event, ...args) : refuse('invalid')
    ));
  };

  register('approve', async (event, raw) => {
    const checked = checkSpec(raw);
    if (!checked.ok) return refuse<{ readonly approved: boolean }>('invalid', checked.reason);
    const { spec } = checked;
    const window = ElectronWindow.fromWebContents(event.sender);
    if (window === null) return refuse<{ readonly approved: boolean }>('invalid');
    const commandLine = [spec.command, ...spec.args].join(' ');
    const envNames = Object.keys(spec.env).sort();
    const detail = [
      commandLine.length > 800 ? `${commandLine.slice(0, 800)}…` : commandLine,
      ...(spec.cwd === undefined ? [] : [`Working folder: ${spec.cwd}`]),
      ...(envNames.length === 0 ? [] : [`Environment: ${envNames.join(', ')}`]),
    ].join('\n');
    let answer: number;
    try {
      const result = await dialog.showMessageBox(window, {
        type: 'warning',
        title: 'Caotang',
        message: 'Allow Caotang to start this local tool server?',
        detail: `${detail}\n\nThe program runs on this computer with your user account. Allow it only if you trust it.`,
        buttons: ['Allow', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      answer = result.response;
    } catch (error) {
      console.warn('Caotang could not open the approval dialog.', error);
      return refuse<{ readonly approved: boolean }>('invalid', 'The approval dialog could not be opened.');
    }
    if (answer !== 0) return { ok: true, value: { approved: false } };
    approved.add(specHash(spec));
    return { ok: true, value: { approved: true } };
  });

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
    const status: StdioProcessStatus = { serverKey, state, ...(entry.status.pid === undefined ? {} : { pid: entry.status.pid }), ...(detail === undefined ? {} : { detail }) };
    broadcastStatus(status);
  };

  register('connect', async (_event, raw) => {
    const checked = checkSpec(raw);
    if (!checked.ok) return refuse<StdioProcessStatus>('invalid', checked.reason);
    const { spec } = checked;
    if (!approved.has(specHash(spec))) {
      return refuse<StdioProcessStatus>('unapproved', 'This local server was not approved in the native dialog. Add it again and choose Allow.');
    }
    // One child per configured server: a connect while one runs ends the old one first.
    if (running.has(spec.serverKey)) await end(spec.serverKey, 'stopped', 'replaced by a new connection');
    const transport = new StdioClientTransport({
      command: spec.command,
      args: [...spec.args],
      env: { ...getDefaultEnvironment(), ...spec.env },
      ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
      stderr: 'pipe',
    });
    const entry: Running = {
      transport,
      closing: false,
      status: { serverKey: spec.serverKey, state: 'running' },
      stderrTail: '',
    };
    const stderr = transport.stderr;
    stderr?.on('data', (chunk: Buffer | string) => {
      entry.stderrTail = `${entry.stderrTail}${String(chunk)}`.slice(-STDERR_TAIL);
    });
    transport.onmessage = (message) => {
      const window = options.window();
      if (window !== null && !window.isDestroyed()) window.webContents.send('stdio:message', { serverKey: spec.serverKey, message });
    };
    transport.onerror = (error) => {
      entry.stderrTail = `${entry.stderrTail}\n${messageOf(error)}`.trim().slice(-STDERR_TAIL);
    };
    transport.onclose = () => {
      if (entry.closing || running.get(spec.serverKey) !== entry) return;
      // The child exited on its own: a crash or a program that ended. The writer sees it stopped with the last error output.
      running.delete(spec.serverKey);
      const detail = entry.stderrTail.trim() === '' ? 'The local tool server stopped.' : entry.stderrTail.trim().split(/\r?\n/).slice(-3).join(' ');
      broadcastStatus({ serverKey: spec.serverKey, state: 'failed', ...(entry.status.pid === undefined ? {} : { pid: entry.status.pid }), detail });
    };
    try {
      await transport.start();
    } catch (error) {
      const detail = entry.stderrTail.trim() === '' ? messageOf(error) : entry.stderrTail.trim().split(/\r?\n/).slice(-3).join(' ');
      return refuse<StdioProcessStatus>('spawn-failed', detail);
    }
    const pid = transport.pid ?? undefined;
    entry.status = { serverKey: spec.serverKey, state: 'running', ...(pid === undefined ? {} : { pid }) };
    running.set(spec.serverKey, entry);
    broadcastStatus(entry.status);
    return { ok: true, value: entry.status };
  });

  register('send', async (_event, serverKey, message) => {
    const entry = typeof serverKey === 'string' ? running.get(serverKey) : undefined;
    if (entry === undefined) return refuse<null>('not-running', 'The local tool server is not running.');
    try {
      await entry.transport.send(message as Parameters<StdioClientTransport['send']>[0]);
      return { ok: true, value: null };
    } catch (error) {
      return refuse<null>('not-running', messageOf(error));
    }
  });

  register('close', async (_event, serverKey) => {
    if (typeof serverKey !== 'string') return refuse<null>('invalid');
    await end(serverKey, 'stopped');
    return { ok: true, value: null };
  });

  register('status', () => ({ ok: true, value: [...running.values()].map((entry) => entry.status) }));

  return {
    async closeAll(): Promise<void> {
      await Promise.all([...running.keys()].map((serverKey) => end(serverKey, 'stopped')));
    },
  };
}
