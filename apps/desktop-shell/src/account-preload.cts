import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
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
  publish: (projects) => ipcRenderer.invoke('account:publish', projects),
  takeOpen: () => ipcRenderer.invoke('account:take-open'),
  onOpenProject: (listener) => {
    const notify = (_event: IpcRendererEvent, projectId: string): void => listener(projectId);
    ipcRenderer.on('account:open-project', notify);
    return () => { ipcRenderer.off('account:open-project', notify); };
  },
  onCloseRequest: (listener) => {
    const notify = (): void => listener();
    ipcRenderer.on('account:close-request', notify);
    return () => { ipcRenderer.off('account:close-request', notify); };
  },
  hide: () => ipcRenderer.invoke('account:hide'),
};

contextBridge.exposeInMainWorld('caotangAccount', account);
