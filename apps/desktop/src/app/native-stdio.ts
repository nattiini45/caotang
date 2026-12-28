/**
 * Local-process (stdio) MCP servers from the page's side: the desktop shell's `stdio` bridge
 * ([desktop.md §Local tool servers (stdio MCP)](../../../docs/architecture/desktop.md)).
 *
 * The page never starts a program. It asks the main process to show the native approval dialog and to run an approved
 * command, then talks JSON-RPC over the channel the main process gives back. The browser build has no bridge, so
 * `stdioAvailable()` is false and the add form offers remote servers alone; the client refuses a stdio server there.
 */

import type { StdioChannel, StdioConnectSpec, StdioHost } from '@caotang/mcp-client';
import type { NativeStdioBridge, StdioLaunchSpec, StdioProcessStatus, StdioReply } from '../../../desktop-shell/src/stdio-contract.cjs';

export type { StdioProcessStatus } from '../../../desktop-shell/src/stdio-contract.cjs';

function bridge(): NativeStdioBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  const desktop = window.caotangDesktop;
  return desktop !== undefined && desktop.version >= 9 ? desktop.stdio : undefined;
}

/** One id per page document: a new document claims ownership in the shell, replacing the previous one. */
const DOCUMENT_ID = `doc-${globalThis.crypto.randomUUID()}`;

type StatusListener = (status: StdioProcessStatus) => void;

const statuses = new Map<string, StdioProcessStatus>();
const statusListeners = new Set<StatusListener>();
/** Message and close listeners per connection id, so events of a replacement never reach an older channel. */
const messageHandlers = new Map<string, Set<(message: unknown) => void>>();
const closeHandlers = new Map<string, Set<(info: { readonly detail?: string }) => void>>();
let subscribed: (() => void) | undefined;
/** The page's startup cleanup; a connect waits for a legacy snapshot cleanup before it starts a new channel. */
let cleanup: Promise<void> | undefined;

/**
 * Clears children a previous page left behind. The shell keeps a process alive while this page holds its channel; a reload
 * or a crash ends that page, so the new page closes every process it did not start rather than leaving it untracked.
 */
async function clearStaleProcesses(api: NativeStdioBridge): Promise<void> {
  try {
    // Claim this page document: the shell invalidates the previous page, refuses its pending starts at their next step
    // and ends its children before answering. A successful claim has done all the cleanup; taking a status snapshot
    // afterwards would also see this page's own connections and could close a fresh channel by its own id.
    if (typeof api.claim === 'function') {
      const claimed = await api.claim(DOCUMENT_ID);
      if (claimed.ok) return;
    }
    // A shell without a working claim: fall back to closing the children a previous page left running, by the start id
    // the snapshot names. Connecting waits for this cleanup to finish so a new channel is never closed by it.
    const reply = await api.status();
    if (!reply.ok) return;
    for (const status of reply.value) {
      const current = statuses.get(status.serverKey);
      // Show this start as stopped only when nothing newer reported for the key; a replacement's live status is kept.
      if (current === undefined || current.connectionId === undefined || status.connectionId === undefined || current.connectionId === status.connectionId) {
        statuses.set(status.serverKey, { serverKey: status.serverKey, state: 'stopped' });
      }
      // Name the start this snapshot saw: a replacement started since then has another connection id and is left alone.
      if (status.state === 'running') await api.close(status.serverKey, status.connectionId);
    }
  } catch {
    // A shell that does not answer leaves nothing to clear.
  }
}

/** Listens to the bridge's process status and message events once per page. */
function ensureSubscribed(): void {
  if (subscribed !== undefined) return;
  const api = bridge();
  if (api === undefined) return;
  cleanup = clearStaleProcesses(api);
  const offStatus = api.onStatus((status) => {
    const current = statuses.get(status.serverKey);
    // A stop or failure reported for an older start never overwrites a replacement's live status.
    const staleForAnother = status.state !== 'running' && current !== undefined && current.state === 'running'
      && current.connectionId !== undefined && status.connectionId !== undefined && current.connectionId !== status.connectionId;
    if (!staleForAnother) {
      statuses.set(status.serverKey, status);
      for (const listener of statusListeners) listener(status);
    }
    if (status.state !== 'running') {
      const connectionId = status.connectionId;
      // Close listeners are already scoped by connection id, so an older start's channel is still told it ended.
      const handlers = connectionId === undefined
        ? [...closeHandlers.values()].flatMap((set) => [...set])
        : [...(closeHandlers.get(connectionId) ?? [])];
      for (const handler of handlers) {
        handler({ ...(status.detail === undefined ? {} : { detail: status.detail }) });
      }
    }
  });
  const offMessage = api.onMessage(({ serverKey, connectionId, message }) => {
    const handlers = connectionId === undefined
      ? [...messageHandlers.entries()].filter(([key]) => key.startsWith(`${serverKey}\u0000`)).flatMap(([, set]) => [...set])
      : [...(messageHandlers.get(connectionId) ?? [])];
    for (const handler of handlers) handler(message);
  });
  subscribed = () => {
    offStatus();
    offMessage();
  };
}

/** Whether this build can start a local-process (stdio) MCP server: only Caotang for desktop can. */
export function stdioAvailable(): boolean {
  const available = bridge() !== undefined;
  if (available) ensureSubscribed();
  return available;
}

/** The latest status of one local process, or undefined when none is known yet. */
export function stdioStatusOf(serverKey: string): StdioProcessStatus | undefined {
  return statuses.get(serverKey);
}

/** Watches every local process's status: a start, a crash, a stop. */
export function subscribeStdioStatus(listener: StatusListener): () => void {
  ensureSubscribed();
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

function failure(reply: Extract<StdioReply<unknown>, { ok: false }>): Error {
  switch (reply.error) {
    case 'unapproved':
      return new Error(reply.detail ?? 'This local server was not approved in the native dialog. Add it again and choose Allow.');
    case 'spawn-failed':
      return new Error(reply.detail ?? 'The local program could not be started.');
    case 'not-running':
      return new Error(reply.detail ?? 'The local tool server is not running.');
    case 'invalid':
      return new Error(reply.detail ?? 'Caotang for desktop refused this local server request.');
    case 'save-failed':
      return new Error(reply.detail ?? 'Caotang for desktop could not save the change to its local-server approvals.');
  }
}

function toLaunch(spec: StdioConnectSpec): StdioLaunchSpec {
  return {
    serverKey: spec.serverKey,
    command: spec.command,
    args: [...spec.args],
    env: { ...spec.env },
    ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
    documentId: DOCUMENT_ID,
  };
}

/** The stdio port for this page, or undefined in a browser build (and on a shell older than version 9). */
export function desktopStdio(): StdioHost | undefined {
  const api = bridge();
  if (api === undefined) return undefined;
  ensureSubscribed();
  return {
    async approve(spec: StdioConnectSpec): Promise<boolean> {
      const reply = await api.approve(toLaunch(spec));
      if (!reply.ok) throw failure(reply);
      return reply.value.approved;
    },
    async revoke(serverKey: string): Promise<void> {
      const reply = await api.revoke(serverKey);
      if (!reply.ok) throw failure(reply);
    },
    async connect(spec: StdioConnectSpec): Promise<StdioChannel> {
      // A legacy snapshot cleanup finishes before the new channel exists, so it can never name and close that channel.
      await cleanup;
      const reply = await api.connect(toLaunch(spec));
      if (!reply.ok) throw failure(reply);
      const serverKey = spec.serverKey;
      const connectionId = reply.value.connectionId;
      // One start of one server is one connection; its events and cleanup name it, never a replacement's.
      const scope = connectionId ?? `${serverKey}\u0000legacy`;
      const messages = new Set<(message: unknown) => void>();
      const closes = new Set<(info: { readonly detail?: string }) => void>();
      messageHandlers.set(scope, messages);
      closeHandlers.set(scope, closes);
      const forget = (): void => {
        messageHandlers.delete(scope);
        closeHandlers.delete(scope);
      };
      return {
        ...(reply.value.pid === undefined ? {} : { pid: reply.value.pid }),
        async send(message: unknown): Promise<void> {
          const sent = await api.send(serverKey, message, connectionId);
          if (!sent.ok) throw failure(sent);
        },
        async close(): Promise<void> {
          await api.close(serverKey, connectionId);
          forget();
        },
        onMessage(listener) {
          messages.add(listener);
          return () => {
            messages.delete(listener);
          };
        },
        onClose(listener) {
          closes.add(listener);
          const current = statuses.get(serverKey);
          // A process that stopped just before the wire attached its close listener is still told, once, for this start only.
          if (current !== undefined && current.state !== 'running' && (connectionId === undefined || current.connectionId === undefined || current.connectionId === connectionId)) {
            listener({ ...(current.detail === undefined ? {} : { detail: current.detail }) });
          }
          return () => {
            closes.delete(listener);
          };
        },
      };
    },
  };
}

/** Arguments typed one per line in the add form: blank lines are skipped, and a line is kept whole. */
export function stdioArgsFromText(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => line.trim() !== '');
}

/** Environment lines typed as NAME=value in the add form. Returns the first malformed line, if any. */
export function stdioEnvFromText(text: string): { readonly env: Record<string, string>; readonly invalid?: string } {
  const env: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    const at = line.indexOf('=');
    if (at <= 0) return { env, invalid: line };
    env[line.slice(0, at).trim()] = line.slice(at + 1);
  }
  return { env };
}
