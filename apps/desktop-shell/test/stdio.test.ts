/**
 * The main process's stdio host (desktop.md §Local tool servers): only an approved command runs, the child's messages reach the
 * page, its running status shows its pid, closing kills it, a crash is reported as failed, and another frame is refused.
 */
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => {
  type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
  const handlers = new Map<string, Handler>();
  const sent: { channel: string; payload: unknown }[] = [];
  const state = { response: 1 };
  const window = { isDestroyed: () => false, webContents: { send: (channel: string, payload: unknown) => { sent.push({ channel, payload }); } } };
  return { handlers, sent, state, window };
});

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>) => { mock.handlers.set(channel, handler); } },
  BrowserWindow: { fromWebContents: () => mock.window },
  dialog: { showMessageBox: async () => ({ response: mock.state.response }) },
}));

const { registerStdioIpc } = await import('../src/stdio.mjs');

const ENTRY = 'app://caotang/';
const KEY = 's_AAAAAAAAAA';
const FIXTURE = fileURLToPath(new URL('./fixtures/stdio-mcp.mjs', import.meta.url));
const event = { sender: {}, senderFrame: { parent: null, url: ENTRY } };
interface Status { readonly state: string; readonly pid?: number }
const call = <T,>(name: string, ...args: unknown[]): Promise<T> => mock.handlers.get(`stdio:${name}`)!(event, ...args) as Promise<T>;
const reply = <T,>(name: string, ...args: unknown[]): Promise<{ ok: boolean; value?: T; error?: string; detail?: string }> => call<{ ok: boolean; value?: T; error?: string; detail?: string }>(name, ...args);
const spec = (overrides: Record<string, unknown> = {}) => ({ serverKey: KEY, command: process.execPath, args: [FIXTURE], env: {}, ...overrides });

afterEach(async () => {
  mock.handlers.clear();
  mock.sent.length = 0;
  mock.state.response = 1;
});

describe('stdio host', () => {
  it('refuses to start a command the writer did not allow in the dialog', async () => {
    registerStdioIpc({ entryUrl: ENTRY, window: () => mock.window as never });
    mock.state.response = 1;
    expect(await call('approve', spec())).toEqual({ ok: true, value: { approved: false } });
    const started = await reply<Status>('connect', spec());
    expect(started).toMatchObject({ ok: false, error: 'unapproved' });
  });

  it('runs an approved command, passes messages both ways, shows its pid and kills it on close', async () => {
    const host = registerStdioIpc({ entryUrl: ENTRY, window: () => mock.window as never });
    mock.state.response = 0;
    expect(await call('approve', spec())).toEqual({ ok: true, value: { approved: true } });
    const started = await reply<Status>('connect', spec());
    expect(started.ok).toBe(true);
    const status = started.value!;
    expect(status.state).toBe('running');
    expect(typeof status.pid).toBe('number');
    expect(mock.sent.some((entry) => entry.channel === 'stdio:status' && (entry.payload as { state: string }).state === 'running')).toBe(true);

    const sent = await reply<null>('send', KEY, { jsonrpc: '2.0', id: 1, method: 'server/discover' });
    expect(sent).toEqual({ ok: true, value: null });
    await vi.waitFor(() => {
      expect(mock.sent.some((entry) => entry.channel === 'stdio:message' && (entry.payload as { message?: { id?: number } }).message?.id === 1)).toBe(true);
    });

    expect((await reply<Status[]>('status')).value).toEqual([status]);
    await call('close', KEY);
    await vi.waitFor(() => {
      expect(mock.sent.some((entry) => entry.channel === 'stdio:status' && (entry.payload as { state: string }).state === 'stopped')).toBe(true);
    });
    expect((await reply<Status[]>('status')).value).toEqual([]);
    expect(await reply<null>('send', KEY, { jsonrpc: '2.0', id: 2, method: 'ping' })).toMatchObject({ ok: false, error: 'not-running' });
    await host.closeAll();
  });

  it('reports a crashed child as failed with what it wrote, and closeAll kills a running one', async () => {
    const host = registerStdioIpc({ entryUrl: ENTRY, window: () => mock.window as never });
    mock.state.response = 0;
    const crash = spec({ command: process.execPath, args: ['-e', 'process.stderr.write("boom"); process.exit(3)'] });
    await call('approve', crash);
    const started = await reply<Status>('connect', crash);
    expect(started.ok).toBe(true);
    await vi.waitFor(() => {
      expect(mock.sent.some((entry) => entry.channel === 'stdio:status' && (entry.payload as { state: string }).state === 'failed')).toBe(true);
    });
    const failed = mock.sent.find((entry) => entry.channel === 'stdio:status' && (entry.payload as { state: string }).state === 'failed')?.payload as { detail?: string };
    expect(failed.detail).toContain('boom');

    const good = spec();
    await call('approve', good);
    const second = await reply<Status>('connect', good);
    expect(second.ok).toBe(true);
    await host.closeAll();
    await vi.waitFor(() => {
      expect(mock.sent.some((entry) => entry.channel === 'stdio:status' && (entry.payload as { state: string }).state === 'stopped')).toBe(true);
    });
  });

  it('refuses a call from another frame', async () => {
    registerStdioIpc({ entryUrl: ENTRY, window: () => mock.window as never });
    const other = { sender: {}, senderFrame: { parent: null, url: 'https://evil.example/' } };
    expect(await mock.handlers.get('stdio:approve')!(other, spec())).toMatchObject({ ok: false, error: 'invalid' });
  });
});
