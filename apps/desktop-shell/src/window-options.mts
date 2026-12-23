import type { WebPreferences } from 'electron';

/**
 * The web preferences every window of the desktop shell runs with: sandboxed, context-isolated, no Node in the page and no
 * webviews, each window naming its own preload. Timers keep running while a window is hidden: the main window is closed to the
 * tray and scheduled task runs are the page's timers, so the tray would otherwise promise work that never happens
 * (desktop.md §The tray and scheduled task runs).
 */
export function sandboxedWindow(preload: string): WebPreferences {
  return {
    preload,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    webviewTag: false,
    backgroundThrottling: false,
  };
}
