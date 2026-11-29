import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { accountOrigin, accountProjects, createAccountPort } from './account-port.mjs';
import type { AccountProjects } from './account-contract.cjs';
import { fromStudioFrame } from './ipc-guard.mjs';
import { openAccountVault } from './vault.mjs';

export const ACCOUNT_ORIGIN = 'app://account';
export const ACCOUNT_ENTRY = `${ACCOUNT_ORIGIN}/account/index.html`;
export const ACCOUNT_STUDIO = `${ACCOUNT_ORIGIN}/account/studio.html`;
declare const __CAOTANG_ACCOUNT_ORIGIN__: string;

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface AccountHost {
  open(projectId?: unknown): void;
  projects(): AccountProjects;
  onProjects(listener: (projects: AccountProjects) => void): void;
  start(): void;
  /** Ends a hidden account document, so closing the last visible window still quits the app. */
  closeIfHidden(): void;
}

export async function registerAccountWindow(isQuitting: () => boolean, mainOpen: () => boolean): Promise<AccountHost> {
  let window: BrowserWindow | null = null;
  let ready = false;
  let pending: string | null = null;
  let listed: AccountProjects = { state: 'none', projects: [] };
  const listeners = new Set<(projects: AccountProjects) => void>();
  const profile = app.getPath('userData');
  const vault = await openAccountVault(profile);
  const port = createAccountPort({ vault, openBrowser: (url) => shell.openExternal(url) });
  const configured = accountOrigin(__CAOTANG_ACCOUNT_ORIGIN__);
  const allowed = (event: Electron.IpcMainInvokeEvent) => window?.webContents === event.sender && fromStudioFrame(event, ACCOUNT_ENTRY);
  const handler = (name: string, run: (value: unknown) => unknown) => {
    ipcMain.handle(`account:${name}`, (event, value: unknown) => allowed(event) ? run(value) : undefined);
  };
  const publish = (next: AccountProjects) => {
    listed = next;
    for (const listener of listeners) listener(next);
  };
  handler('configured-origin', () => configured);
  handler('restore', port.restore);
  handler('begin', port.begin);
  handler('check', port.check);
  handler('cancel', port.cancel);
  handler('sign-out', port.signOut);
  ipcMain.handle('account:remember-key', (event, account: unknown, key: unknown) => allowed(event) ? port.rememberKey(account, key) : false);
  handler('remembered-key', port.rememberedKey);
  handler('forget-key', port.forgetKey);
  handler('keychain', port.keychain);
  handler('request', port.request);
  handler('abort', port.abort);
  handler('publish', (value) => {
    const next = accountProjects(value);
    if (next) publish(next);
  });
  handler('take-open', () => {
    ready = true;
    const project = pending;
    pending = null;
    return project;
  });
  handler('hide', () => {
    if (mainOpen()) window?.hide();
    else window?.destroy();
  });

  const create = (show: boolean): BrowserWindow => {
    const next = new BrowserWindow({
      title: 'Caotang', width: 1200, height: 830, minWidth: 380, minHeight: 440, show,
      webPreferences: {
        preload: join(import.meta.dirname, 'account-preload.cjs'),
        sandbox: true, contextIsolation: true, nodeIntegration: false,
        webSecurity: true, webviewTag: false, backgroundThrottling: false,
      },
    });
    window = next;
    ready = false;
    next.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    next.webContents.on('will-frame-navigate', (event) => {
      if (event.isMainFrame || event.url !== ACCOUNT_STUDIO) event.preventDefault();
    });
    next.webContents.on('will-redirect', (event) => event.preventDefault());
    next.on('close', (event) => {
      if (isQuitting() || !ready) return;
      event.preventDefault();
      next.webContents.send('account:close-request');
    });
    next.on('closed', () => {
      window = null;
      ready = false;
      publish({ state: 'none', projects: [] });
    });
    void next.loadURL(ACCOUNT_ENTRY).catch(() => {
      next.destroy();
      if (show) dialog.showErrorBox('Caotang', 'The account window could not be opened.');
    });
    return next;
  };

  return {
    open(projectId?: unknown) {
      const project = typeof projectId === 'string' && ID.test(projectId) ? projectId : null;
      const current = window ?? create(true);
      if (current.isMinimized()) current.restore();
      current.show();
      current.focus();
      if (project === null) return;
      if (ready) current.webContents.send('account:open-project', project);
      else pending = project;
    },
    projects: () => listed,
    onProjects(listener) { listeners.add(listener); },
    closeIfHidden() {
      if (window !== null && !window.isVisible()) window.destroy();
    },
    start() {
      if (window === null && (configured !== null || existsSync(join(profile, 'native-account-vault.json')))) create(false);
    },
  };
}
