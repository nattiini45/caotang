import { contextBridge, ipcRenderer } from 'electron';
import type { AccountBridge } from './account-contract.cjs';

const account: AccountBridge = {
  configuredOrigin: () => ipcRenderer.invoke('account:configured-origin'),
  restore: (origin) => ipcRenderer.invoke('account:restore', origin),
  begin: (origin) => ipcRenderer.invoke('account:begin', origin),
  check: () => ipcRenderer.invoke('account:check'),
  cancel: () => ipcRenderer.invoke('account:cancel'),
  signOut: () => ipcRenderer.invoke('account:sign-out'),
  rememberKey: (account, key) => ipcRenderer.invoke('account:remember-key', account, key),
  rememberedKey: (account) => ipcRenderer.invoke('account:remembered-key', account),
  forgetKey: (account) => ipcRenderer.invoke('account:forget-key', account),
  keychain: () => ipcRenderer.invoke('account:keychain'),
  request: (request) => ipcRenderer.invoke('account:request', request),
  abort: (id) => { void ipcRenderer.invoke('account:abort', id); },
};

contextBridge.exposeInMainWorld('caotangAccount', account);
