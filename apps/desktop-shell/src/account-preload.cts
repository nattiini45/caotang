import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { AccountBridge } from './account-contract.cjs';

// The sandboxed preload may load no module of its own, so its two helpers are its own (preload.cts has the same two).
const invoke = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);
const listen = <T,>(channel: string) => (listener: (value: T) => void): (() => void) => {
  const notify = (_event: IpcRendererEvent, value: T): void => listener(value);
  ipcRenderer.on(channel, notify);
  return () => { ipcRenderer.off(channel, notify); };
};

const account: AccountBridge = {
  configuredOrigin: invoke('account:configured-origin'),
  restore: invoke('account:restore'),
  begin: invoke('account:begin'),
  check: invoke('account:check'),
  cancel: invoke('account:cancel'),
  signOut: invoke('account:sign-out'),
  rememberKey: invoke('account:remember-key'),
  rememberedKey: invoke('account:remembered-key'),
  forgetKey: invoke('account:forget-key'),
  keychain: invoke('account:keychain'),
  request: invoke('account:request'),
  abort: (id) => { void ipcRenderer.invoke('account:abort', id); },
  publish: invoke('account:publish'),
  takeOpen: invoke('account:take-open'),
  onOpenProject: listen<string>('account:open-project'),
  onCloseRequest: (listener) => listen<undefined>('account:close-request')(() => listener()),
  hide: invoke('account:hide'),
};

contextBridge.exposeInMainWorld('caotangAccount', account);
