/**
 * The main process's stdio host (desktop.md §Local tool servers): only an approved command runs, the approval is saved in
 * the shell's own user-data store so a saved server reconnects after a restart, a changed spawn key asks again, removing
 * a server revokes the approval, the child's messages reach the page, its running status shows its pid, closing and
 * quitting kill it, a crash is reported as failed, and another frame is refused.
 */
import { mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as StdioNodeModule from '@caotang/mcp-client/stdio-node';

const mock = vi.hoisted(() => {
  type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
  const handlers = new Map<string, Handler>();
  const sent: { channel: string; payload: unknown }[] = [];
  const state = {
    response: 1,
    dialogCalls: 0,
    details: [] as string[],
    holdNext: false,
    release: null as null | (() => void),
  };
  const window = { isDestroyed: () => false, webContents: { send: (channel: string, payload: unknown) => { sent.push({ channel, payload }); } } };
  return { handlers, sent, state, window };
});

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>) => { mock.handlers.set(channel, handler); } },
  BrowserWindow: { fromWebContents: () => mock.window },
  dialog: {
    showMessageBox: async (_window: unknown, options: { detail?: string }) => {
      mock.state.dialogCalls += 1;
      mock.state.details.push(options?.detail ?? '');
      if (mock.state.holdNext) {
        mock.state.holdNext = false;
        return new Promise((resolve) => {
          mock.state.release = () => resolve({ response: mock.state.response });
        });
      }
      return { response: mock.state.response };
    },
  },
}));

const slow = vi.hoisted(() => ({ delayNextClose: false, releaseClose: null as null | (() => void) }));

vi.mock('@caotang/mcp-client/stdio-node', async (importOriginal) => {
  const actual = await importOriginal<typeof StdioNodeModule>();
  class SlowCloseTransport extends actual.StdioClientTransport {
    async close(): Promise<void> {
      if (slow.delayNextClose) {
        slow.delayNextClose = false;
        await new Promise<void>((resolve) => {
          slow.releaseClose = resolve;
        });
      }
      return super.close();
    }
  }
  return { ...actual, StdioClientTransport: SlowCloseTransport };
});

const { registerStdioIpc } = await import('../src/stdio.mjs');

const ENTRY = 'app://caotang/';
const KEY = 's_AAAAAAAAAA';
const FIXTURE = fileURLToPath(new URL('./fixtures/stdio-mcp.mjs', import.meta.url));
const event = { sender: {}, senderFrame: { parent: null, url: ENTRY } };

interface Status { readonly state: string; readonly pid?: number; readonly connectionId?: string }
interface Reply<T> { readonly ok: boolean; readonly value?: T; readonly error?: string; readonly detail?: string }

const start = (userDataDir: string) => registerStdioIpc({ entryUrl: ENTRY, window: () => mock.window as never, userDataDir });
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'caotang-stdio-'));
const call = <T,>(name: string, ...args: unknown[]): Promise<Reply<T>> => mock.handlers.get(`stdio:${name}`)!(event, ...args) as Promise<Reply<T>>;
const spec = (overrides: Record<string, unknown> = {}) => ({ serverKey: KEY, command: process.execPath, args: [FIXTURE], env: {}, ...overrides });

/** A web contents stand-in with real on/once/emit listeners, for renderer-loss tests. */
function contents() {
  const listeners = new Map<string, Set<() => void>>();
  const add = (event: string, listener: () => void): void => {
    const set = listeners.get(event) ?? new Set();
    set.add(listener);
    listeners.set(event, set);
  };
  return {
    on: (event: string, listener: () => void) => add(event, listener),
    once: (event: string, listener: () => void) => {
      const wrapped = () => {
        listeners.get(event)?.delete(wrapped);
        listener();
      };
      add(event, wrapped);
    },
    emit: (event: string): void => {
      for (const listener of [...(listeners.get(event) ?? [])]) listener();
    },
  };
}
const callFrom = <T,>(from: unknown, name: string, ...args: unknown[]): Promise<Reply<T>> =>
  mock.handlers.get(`stdio:${name}`)!({ sender: from, senderFrame: { parent: null, url: ENTRY } }, ...args) as Promise<Reply<T>>;

afterEach(() => {
  mock.handlers.clear();
  mock.sent.length = 0;
  mock.state.response = 1;
  mock.state.dialogCalls = 0;
  mock.state.details.length = 0;
  mock.state.holdNext = false;
  mock.state.release = null;
  slow.delayNextClose = false;
  slow.releaseClose = null;
});

describe('stdio host', () => {
  it('refuses to start a command the writer did not allow in the dialog', async () => {
    start(freshDir());
    mock.state.response = 1;
    expect(await call<{ approved: boolean }>('approve', spec())).toEqual({ ok: true, value: { approved: false } });
    const started = await call<Status>('connect', spec());
    expect(started).toMatchObject({ ok: false, error: 'unapproved' });
  });

  it('runs an approved command, passes messages both ways, shows its pid and kills it on close', async () => {
    const host = start(freshDir());
    mock.state.response = 0;
    expect(await call<{ approved: boolean }>('approve', spec())).toEqual({ ok: true, value: { approved: true } });
    const started = await call<Status>('connect', spec());
    expect(started.ok).toBe(true);
    const status = started.value!;
    expect(status.state).toBe('running');
    expect(typeof status.pid).toBe('number');
    expect(mock.sent.some((entry) => entry.channel === 'stdio:status' && (entry.payload as { state: string }).state === 'running')).toBe(true);

    const sent = await call<null>('send', KEY, { jsonrpc: '2.0', id: 1, method: 'server/discover' });
    expect(sent).toEqual({ ok: true, value: null });
    await vi.waitFor(() => {
      expect(mock.sent.some((entry) => entry.channel === 'stdio:message' && (entry.payload as { message?: { id?: number } }).message?.id === 1)).toBe(true);
    });

    expect((await call<Status[]>('status')).value).toEqual([status]);
    await call('close', KEY);
    await vi.waitFor(() => {
      expect(mock.sent.some((entry) => entry.channel === 'stdio:status' && (entry.payload as { state: string }).state === 'stopped')).toBe(true);
    });
    expect((await call<Status[]>('status')).value).toEqual([]);
    expect(await call('send', KEY, { jsonrpc: '2.0', id: 2, method: 'ping' })).toMatchObject({ ok: false, error: 'not-running' });
    await host.closeAll();
  });

  it('reports a crashed child as failed with what it wrote, and closeAll kills a running one', async () => {
    const host = start(freshDir());
    mock.state.response = 0;
    const crash = spec({ command: process.execPath, args: ['-e', 'process.stderr.write("boom"); process.exit(3)'] });
    await call('approve', crash);
    const started = await call<Status>('connect', crash);
    expect(started.ok).toBe(true);
    await vi.waitFor(() => {
      expect(mock.sent.some((entry) => entry.channel === 'stdio:status' && (entry.payload as { state: string }).state === 'failed')).toBe(true);
    });
    const failed = mock.sent.find((entry) => entry.channel === 'stdio:status' && (entry.payload as { state: string }).state === 'failed')?.payload as { detail?: string };
    expect(failed.detail).toContain('boom');

    const good = spec();
    await call('approve', good);
    const second = await call<Status>('connect', good);
    expect(second.ok).toBe(true);
    await host.closeAll();
    await vi.waitFor(() => {
      expect(mock.sent.some((entry) => entry.channel === 'stdio:status' && (entry.payload as { state: string }).state === 'stopped')).toBe(true);
    });
  });

  it('reconnects a saved server after a restart without asking again', async () => {
    const dir = freshDir();
    const first = start(dir);
    mock.state.response = 0;
    await call('approve', spec());
    const started = await call<Status>('connect', spec());
    expect(started.ok).toBe(true);
    await call('close', KEY);
    await first.closeAll();

    // A new run of the app: nothing is in memory, and the saved approval is what lets the same spawn key start again.
    mock.handlers.clear();
    mock.sent.length = 0;
    mock.state.dialogCalls = 0;
    mock.state.response = 1;
    const second = start(dir);
    const again = await call<Status>('connect', spec());
    expect(again.ok).toBe(true);
    expect(again.value?.state).toBe('running');
    expect(mock.state.dialogCalls).toBe(0);
    await second.closeAll();
  });

  it('asks again only when the spawn key changed, and remembers the new approval', async () => {
    const dir = freshDir();
    const first = start(dir);
    mock.state.response = 0;
    await call('approve', spec());
    await first.closeAll();

    mock.handlers.clear();
    mock.sent.length = 0;
    mock.state.dialogCalls = 0;
    // Same server key, one more argument: a different spawn key, so the writer is asked again, and cancelling refuses it.
    const changed = spec({ args: [FIXTURE, '--extra'] });
    const second = start(dir);
    mock.state.response = 1;
    expect(await call<Status>('connect', changed)).toMatchObject({ ok: false, error: 'unapproved' });
    expect(mock.state.dialogCalls).toBe(1);
    mock.state.response = 0;
    const allowed = await call<Status>('connect', changed);
    expect(allowed.ok).toBe(true);
    expect(mock.state.dialogCalls).toBe(2);
    await call('close', KEY);
    await second.closeAll();

    // The new spawn key is remembered too: a third run asks nothing.
    mock.handlers.clear();
    mock.sent.length = 0;
    mock.state.dialogCalls = 0;
    mock.state.response = 1;
    const third = start(dir);
    expect((await call<Status>('connect', changed)).ok).toBe(true);
    expect(mock.state.dialogCalls).toBe(0);
    await third.closeAll();
  });

  it('revokes the saved approval when the server is removed', async () => {
    const dir = freshDir();
    const first = start(dir);
    mock.state.response = 0;
    await call('approve', spec());
    expect((await call<Status>('connect', spec())).ok).toBe(true);
    await call('close', KEY);
    expect(await call<null>('revoke', KEY)).toEqual({ ok: true, value: null });
    await first.closeAll();

    mock.handlers.clear();
    mock.sent.length = 0;
    mock.state.dialogCalls = 0;
    mock.state.response = 1;
    const second = start(dir);
    expect(await call<Status>('connect', spec())).toMatchObject({ ok: false, error: 'unapproved' });
    expect(mock.state.dialogCalls).toBe(1);
    await second.closeAll();
  });

  it('shows every argument separately and quoted in the dialog, and refuses a command too long to show completely', async () => {
    start(freshDir());
    mock.state.response = 1;
    const args = ['plain', 'two words', 'line\nbreak', '"quoted"', '--flag=value'];
    await call('approve', spec({ args }));
    const detail = mock.state.details.at(-1) ?? '';
    expect(detail).toContain(`Command: ${JSON.stringify(process.execPath)}`);
    args.forEach((arg, index) => expect(detail).toContain(`  [${index}] ${JSON.stringify(arg)}`));
    expect(detail).not.toContain('…');

    mock.state.dialogCalls = 0;
    const huge = spec({ args: Array.from({ length: 3 }, () => 'x'.repeat(3000)) });
    const refused = await call<{ approved: boolean }>('approve', huge);
    expect(refused).toMatchObject({ ok: false, error: 'invalid' });
    expect(refused.detail).toContain('too long to show completely');
    expect(mock.state.dialogCalls).toBe(0);
  });

  it('serializes two starts for one key: the dialog is asked once and one child runs', async () => {
    const host = start(freshDir());
    mock.state.response = 0;
    mock.state.holdNext = true;
    const first = call<Status>('connect', spec());
    await vi.waitFor(() => expect(mock.state.release).not.toBeNull());
    const second = call<Status>('connect', spec());
    mock.state.release!();
    const [a, b] = await Promise.all([first, second]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(mock.state.dialogCalls).toBe(1);
    expect((await call<Status[]>('status')).value).toHaveLength(1);
    await host.closeAll();
  });

  it('serializes close behind a start still waiting for approval and leaves no child running', async () => {
    const host = start(freshDir());
    mock.state.response = 0;
    mock.state.holdNext = true;
    const connecting = call<Status>('connect', spec());
    await vi.waitFor(() => expect(mock.state.release).not.toBeNull());
    const closing = call<null>('close', KEY);
    mock.state.release!();
    const [started, closed] = await Promise.all([connecting, closing]);
    expect(started.ok).toBe(true);
    expect(closed.ok).toBe(true);
    expect((await call<Status[]>('status')).value).toEqual([]);
    await host.closeAll();
  });

  it('does not acknowledge revocation when the saved approval cannot be updated', async () => {
    const dir = freshDir();
    const host = start(dir);
    mock.state.response = 0;
    await call('approve', spec());
    await call('close', KEY);
    // The next atomic save writes this temporary name first; a directory there makes that write fail.
    mkdirSync(join(dir, `stdio-approvals.json.${process.pid}.tmp`));
    const refused = await call<null>('revoke', KEY);
    expect(refused).toMatchObject({ ok: false, error: 'save-failed' });
    expect(refused.detail).toContain('could not be removed');
    // The approval is still in force: the same spec starts without another dialog.
    mock.state.response = 1;
    mock.state.dialogCalls = 0;
    const still = await call<Status>('connect', spec());
    expect(still.ok).toBe(true);
    expect(mock.state.dialogCalls).toBe(0);
    await host.closeAll();
  });

  it('closes only the named connection, so a stale close or send leaves its replacement running', async () => {
    const host = start(freshDir());
    mock.state.response = 0;
    const first = await call<Status>('connect', spec());
    expect(first.ok).toBe(true);
    const firstId = first.value?.connectionId;
    expect(typeof firstId).toBe('string');
    const second = await call<Status>('connect', spec());
    expect(second.ok).toBe(true);
    const secondId = second.value?.connectionId;
    expect(secondId).not.toBe(firstId);
    // A send or close naming the older start never reaches its replacement.
    expect(await call('send', KEY, { jsonrpc: '2.0', id: 1, method: 'server/discover' }, firstId)).toMatchObject({ ok: false, error: 'not-running' });
    await call('close', KEY, firstId);
    expect((await call<Status[]>('status')).value?.map((status) => status.connectionId)).toEqual([secondId]);
    expect((await call('send', KEY, { jsonrpc: '2.0', id: 2, method: 'server/discover' }, secondId)).ok).toBe(true);
    await call('close', KEY, secondId);
    expect((await call<Status[]>('status')).value).toEqual([]);
    await host.closeAll();
  });

  it('refuses new starts once quitting has begun and drains the start in flight', async () => {
    const host = start(freshDir());
    mock.state.response = 0;
    mock.state.holdNext = true;
    const first = call<Status>('connect', spec());
    await vi.waitFor(() => expect(mock.state.release).not.toBeNull());
    const closing = host.closeAll();
    // A start asked for after quit began is refused at once, with no dialog and no child.
    const second = await call<Status>('connect', spec({ serverKey: 's_BBBBBBBBBB', args: ['-e', 'process.exit(0)'] }));
    expect(second).toMatchObject({ ok: false, error: 'not-running' });
    expect(mock.state.dialogCalls).toBe(1);
    mock.state.release!();
    const [started] = await Promise.all([first, closing]);
    // The start that was waiting in its dialog when quit began is refused before it spawns anything.
    expect(started).toMatchObject({ ok: false, error: 'not-running' });
    expect((await call<Status[]>('status')).value).toEqual([]);
  });

  it('refuses a replacement connect that was closing the old child when quitting began', async () => {
    const host = start(freshDir());
    mock.state.response = 0;
    expect((await call<Status>('connect', spec())).ok).toBe(true);
    slow.delayNextClose = true;
    const replacing = call<Status>('connect', spec());
    await vi.waitFor(() => expect(slow.releaseClose).not.toBeNull());
    // Quit begins while the serialized connect is awaiting the old child's close, just before it would spawn a replacement.
    const closing = host.closeAll();
    slow.releaseClose!();
    slow.releaseClose = null;
    const [started] = await Promise.all([replacing, closing]);
    expect(started).toMatchObject({ ok: false, error: 'not-running' });
    expect((await call<Status[]>('status')).value).toEqual([]);
  });

  it('does not acknowledge revocation when the saved approvals cannot be read', async () => {
    const dir = freshDir();
    const host = start(dir);
    mock.state.response = 0;
    await call('approve', spec());
    await call('close', KEY);
    await host.closeAll();
    // Replace the saved approvals file with a directory: reading it fails with something other than ENOENT.
    renameSync(join(dir, 'stdio-approvals.json'), join(dir, 'stdio-approvals.json.saved'));
    mkdirSync(join(dir, 'stdio-approvals.json'));
    mock.handlers.clear();
    mock.sent.length = 0;
    // A fresh run cannot read the store: revoking must not report a missing key as success.
    const second = start(dir);
    const refused = await call<null>('revoke', KEY);
    expect(refused).toMatchObject({ ok: false, error: 'save-failed' });
    expect(refused.detail).toContain('could not be read');
    await second.closeAll();
  });

  it('drains a previous page start whose old child is still closing when the page reloads', async () => {
    const host = start(freshDir());
    mock.state.response = 0;
    const oldPage = spec({ documentId: 'doc-old' });
    expect((await call<Status>('connect', oldPage)).ok).toBe(true);
    slow.delayNextClose = true;
    // The old page starts a replacement while its old child is still closing.
    const oldReplacing = call<Status>('connect', oldPage);
    await vi.waitFor(() => expect(slow.releaseClose).not.toBeNull());
    // Reload: the new page claims ownership before the old start resumes.
    const claiming = call<null>('claim', 'doc-new');
    slow.releaseClose!();
    slow.releaseClose = null;
    const [started, claimed] = await Promise.all([oldReplacing, claiming]);
    expect(claimed).toEqual({ ok: true, value: null });
    // The old page's start is refused at its ownership check, so no process is left running without a page.
    expect(started).toMatchObject({ ok: false, error: 'not-running' });
    expect((await call<Status[]>('status')).value).toEqual([]);
    await host.closeAll();
  });

  it('rejects an approval file whose root is not a map of approvals', async () => {
    const dir = freshDir();
    writeFileSync(join(dir, 'stdio-approvals.json'), 'null');
    const host = start(dir);
    mock.state.response = 0;
    const refused = await call<null>('revoke', KEY);
    expect(refused).toMatchObject({ ok: false, error: 'save-failed' });
    expect(refused.detail).toContain('could not be read');
    const approval = await call<{ approved: boolean }>('approve', spec());
    expect(approval).toMatchObject({ ok: false, error: 'save-failed' });
    // Neither the revocation nor the refused approval rewrote the malformed file.
    expect(readFileSync(join(dir, 'stdio-approvals.json'), 'utf8')).toBe('null');
    await host.closeAll();
  });

  it('keeps renderer-loss cleanup active across repeated crashes of the same web contents', async () => {
    const host = start(freshDir());
    mock.state.response = 0;
    const webContents = contents();
    expect((await callFrom<Status>(webContents, 'connect', spec({ documentId: 'doc-1' }))).ok).toBe(true);
    webContents.emit('render-process-gone');
    await vi.waitFor(async () => expect((await callFrom<Status[]>(webContents, 'status')).value).toEqual([]));

    // The recovered renderer claims the same web contents again and starts a server; a second loss must drain it too.
    mock.sent.length = 0;
    expect((await callFrom<null>(webContents, 'claim', 'doc-2')).ok).toBe(true);
    expect((await callFrom<Status>(webContents, 'connect', spec({ documentId: 'doc-2' }))).ok).toBe(true);
    webContents.emit('render-process-gone');
    await vi.waitFor(async () => expect((await callFrom<Status[]>(webContents, 'status')).value).toEqual([]));
    await host.closeAll();
  });

  it('rejects a mixed valid and invalid approval file without trusting or overwriting it', async () => {
    const dir = freshDir();
    const validHash = 'a'.repeat(64);
    const body = { [KEY]: validHash, s_BBBBBBBBBB: 'not-a-hash' };
    writeFileSync(join(dir, 'stdio-approvals.json'), JSON.stringify(body));
    const host = start(dir);
    mock.state.response = 0;
    const refused = await call<null>('revoke', KEY);
    expect(refused).toMatchObject({ ok: false, error: 'save-failed' });
    expect(refused.detail).toContain('could not be read');
    const approval = await call<{ approved: boolean }>('approve', spec());
    expect(approval).toMatchObject({ ok: false, error: 'save-failed' });
    expect(JSON.parse(readFileSync(join(dir, 'stdio-approvals.json'), 'utf8'))).toEqual(body);
    await host.closeAll();
  });

  it('refuses a call from another frame', async () => {
    start(freshDir());
    const other = { sender: {}, senderFrame: { parent: null, url: 'https://evil.example/' } };
    expect(await mock.handlers.get('stdio:approve')!(other, spec())).toMatchObject({ ok: false, error: 'invalid' });
  });
});
