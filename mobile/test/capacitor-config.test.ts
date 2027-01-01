import { describe, expect, it, vi } from 'vitest';

type ShellConfig = {
  android?: { loggingBehavior?: string; webContentsDebuggingEnabled?: boolean };
  plugins?: Record<string, { disabled?: boolean } | undefined>;
};

/** Load the shell config with CAPACITOR_WEBVIEW_DEBUG as a local build would set it. */
async function loadConfig(debug: string | undefined): Promise<ShellConfig> {
  const before = process.env['CAPACITOR_WEBVIEW_DEBUG'];
  if (debug === undefined) delete process.env['CAPACITOR_WEBVIEW_DEBUG'];
  else process.env['CAPACITOR_WEBVIEW_DEBUG'] = debug;
  vi.resetModules();
  try {
    const mod = await import('../capacitor.config.js');
    return mod.default as ShellConfig;
  } finally {
    if (before === undefined) delete process.env['CAPACITOR_WEBVIEW_DEBUG'];
    else process.env['CAPACITOR_WEBVIEW_DEBUG'] = before;
  }
}

describe('the Capacitor shell config', () => {
  it('does not register Capacitor\'s own HTTP or cookie plugins (docs/architecture/mobile.md §4)', async () => {
    const config = await loadConfig(undefined);
    expect(config.plugins?.['CapacitorHttp']?.disabled).toBe(true);
    expect(config.plugins?.['CapacitorCookies']?.disabled).toBe(true);
    // The app draws behind the system bars with SystemBars; it must stay registered.
    expect(config.plugins?.['SystemBars']?.disabled).not.toBe(true);
  });

  it('leaves Capacitor\'s plugin-call logging off and the WebView inspector closed in an ordinary build', async () => {
    const config = await loadConfig(undefined);
    expect(config.android?.loggingBehavior).toBe('none');
    expect(config.android?.webContentsDebuggingEnabled).toBe(false);
  });

  it('opens the WebView inspector for a local build and still leaves plugin-call logging off', async () => {
    const config = await loadConfig('1');
    expect(config.android?.webContentsDebuggingEnabled).toBe(true);
    // The log carries plugin arguments — base64 file bytes, sealed values — so no build turns it on (mobile.md §4).
    expect(config.android?.loggingBehavior).toBe('none');
  });
});
