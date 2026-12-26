import { contextBridge, ipcRenderer } from 'electron';

import type { DesktopBridge, NativeFolderChange } from './folder-contract.cjs';
import type { EgressChunk, EgressEnd } from './egress-contract.cjs';
import type { McpHostStatus } from './mcp-contract.cjs';
import type { AccountProjects, NativeCommand, NativeWindowState } from './os-contract.cjs';
import type { NativeStdioBridge, StdioMessage, StdioProcessStatus } from './stdio-contract.cjs';
import type { IpcRendererEvent } from 'electron';

// The sandboxed preload may load no module of its own, so the channel names are written here, beside the bridge they serve.

/** A bridge method that is one invoke on `channel`, its arguments passed on as they came. */
const invoke = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

/** A bridge subscription to `channel`: the listener hears each value, and the function it returns stops it hearing. */
const listen = <T,>(channel: string) => (listener: (value: T) => void): (() => void) => {
  const notify = (_event: IpcRendererEvent, value: T): void => listener(value);
  ipcRenderer.on(channel, notify);
  return () => { ipcRenderer.off(channel, notify); };
};

/** Bridge methods that are each one invoke on `<prefix>:<name>`, by the names they share with their channels. */
const invokeAll = <K extends string,>(prefix: string, ...names: K[]) => (
  Object.fromEntries(names.map((name) => [name, invoke(`${prefix}:${name}`)])) as Record<K, ReturnType<typeof invoke>>
);

const mcpStatus = listen<McpHostStatus>('mcp:status');

const bridge: DesktopBridge = {
  version: 9,
  folders: {
    pickFolder: invoke('folders:pick'),
    recentFolders: invoke('folders:recent'),
    rememberFolder: invoke('folders:remember'),
    forgetFolder: invoke('folders:forget'),
    ...invokeAll('folders', 'list', 'read', 'write', 'mkdir', 'remove', 'watch', 'unwatch'),
    onChanged: listen<NativeFolderChange>('folders:changed'),
  },
  vault: invokeAll('vault', 'available', 'put', 'putReplacement', 'putHeaders', 'remove', 'has', 'revision', 'restore', 'headers', 'keyState'),
  mcp: {
    ...invokeAll('mcp', 'start', 'stop', 'status', 'pause', 'resume'),
    onStatus: (listener) => {
      const stop = mcpStatus(listener);
      ipcRenderer.send('mcp:subscribe');
      return () => {
        stop();
        // The main process holds one entry per page; a page that stops listening says so rather than leaving it there.
        ipcRenderer.send('mcp:unsubscribe');
      };
    },
  },
  net: {
    ...invokeAll('net', 'configure', 'start', 'abort'),
    onChunk: listen<EgressChunk>('net:chunk'),
    onEnd: listen<EgressEnd>('net:end'),
  },
  stdio: {
    ...invokeAll('stdio', 'approve', 'connect', 'send', 'close', 'revoke', 'status', 'claim'),
    onMessage: listen<StdioMessage>('stdio:message'),
    onStatus: listen<StdioProcessStatus>('stdio:status'),
  } satisfies NativeStdioBridge,
  os: {
    timeZone: invoke('os:timezone'),
    saveFile: invoke('os:save'),
    takeCommands: invoke('os:commands'),
    onCommand: listen<NativeCommand>('os:command'),
    publish: invoke('os:publish'),
    windowState: invoke('os:window-state'),
    onWindowState: listen<NativeWindowState>('os:window-state'),
    accountProjects: invoke('os:account-projects'),
    onAccountProjects: listen<AccountProjects>('os:account-projects'),
    openAccount: invoke('os:open-account'),
  },
};
contextBridge.exposeInMainWorld('caotangDesktop', bridge);
