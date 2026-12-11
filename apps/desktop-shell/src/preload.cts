import { contextBridge, ipcRenderer } from 'electron';

import type { DesktopBridge, NativeFolderChange } from './folder-contract.cjs';
import type { EgressChunk, EgressEnd } from './egress-contract.cjs';
import type { McpHostStatus } from './mcp-contract.cjs';
import type { AccountProjects, NativeCommand, NativeWindowState } from './os-contract.cjs';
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

const mcpStatus = listen<McpHostStatus>('mcp:status');

const bridge: DesktopBridge = {
  version: 8,
  folders: {
    pickFolder: invoke('folders:pick'),
    recentFolders: invoke('folders:recent'),
    rememberFolder: invoke('folders:remember'),
    forgetFolder: invoke('folders:forget'),
    list: invoke('folders:list'),
    read: invoke('folders:read'),
    write: invoke('folders:write'),
    mkdir: invoke('folders:mkdir'),
    remove: invoke('folders:remove'),
    watch: invoke('folders:watch'),
    unwatch: invoke('folders:unwatch'),
    onChanged: listen<NativeFolderChange>('folders:changed'),
  },
  vault: {
    available: invoke('vault:available'),
    put: invoke('vault:put'),
    putReplacement: invoke('vault:putReplacement'),
    putHeaders: invoke('vault:putHeaders'),
    remove: invoke('vault:remove'),
    has: invoke('vault:has'),
    revision: invoke('vault:revision'),
    restore: invoke('vault:restore'),
    headers: invoke('vault:headers'),
    keyState: invoke('vault:keyState'),
  },
  mcp: {
    start: invoke('mcp:start'),
    stop: invoke('mcp:stop'),
    status: invoke('mcp:status'),
    pause: invoke('mcp:pause'),
    resume: invoke('mcp:resume'),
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
    configure: invoke('net:configure'),
    start: invoke('net:start'),
    abort: invoke('net:abort'),
    onChunk: listen<EgressChunk>('net:chunk'),
    onEnd: listen<EgressEnd>('net:end'),
  },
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
