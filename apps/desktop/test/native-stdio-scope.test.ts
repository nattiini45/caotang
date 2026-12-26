/**
 * The page's stdio bridge scopes cleanup and channel calls to one connection id: a stale snapshot clears only the start it
 * saw, and a channel's send and close name its own start, so neither can stop a replacement process.
 */
import { expect, it, vi } from 'vitest';

it('clears a stale process by its connection id and binds channel calls to their own connection', async () => {
  const bridge = {
    status: vi.fn(async () => ({ ok: true as const, value: [{ serverKey: 's_AAAAAAAAAA', connectionId: 'conn-1', state: 'running' as const }] })),
    close: vi.fn(async (..._args: unknown[]) => ({ ok: true as const, value: null })),
    send: vi.fn(async (..._args: unknown[]) => ({ ok: true as const, value: null })),
    connect: vi.fn(async () => ({ ok: true as const, value: { serverKey: 's_AAAAAAAAAA', connectionId: 'conn-2', state: 'running' as const, pid: 42 } })),
    approve: vi.fn(async () => ({ ok: true as const, value: { approved: true } })),
    revoke: vi.fn(async () => ({ ok: true as const, value: null })),
    claim: vi.fn(async (..._args: unknown[]) => ({ ok: true as const, value: null })),
    onMessage: () => () => undefined,
    onStatus: () => () => undefined,
  };
  vi.stubGlobal('window', { caotangDesktop: { version: 9, stdio: bridge } });
  vi.resetModules();
  try {
    const { desktopStdio } = await import('../src/app/native-stdio.js');
    const host = desktopStdio();
    expect(host).toBeDefined();
    // The new page claims ownership before cleaning up anything, naming its own document.
    await vi.waitFor(() => expect(bridge.claim).toHaveBeenCalledWith(expect.stringMatching(/^doc-/)));
    // The stale snapshot is cleared by the connection id it named, never by the key alone.
    await vi.waitFor(() => expect(bridge.close).toHaveBeenCalledWith('s_AAAAAAAAAA', 'conn-1'));
    const channel = await host!.connect({ serverKey: 's_AAAAAAAAAA', command: 'node', args: [], env: {} });
    expect(bridge.connect.mock.calls[0]?.[0]).toMatchObject({ documentId: expect.stringMatching(/^doc-/) });
    await channel.send({ jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(bridge.send).toHaveBeenCalledWith('s_AAAAAAAAAA', { jsonrpc: '2.0', id: 1, method: 'ping' }, 'conn-2');
    await channel.close();
    expect(bridge.close).toHaveBeenLastCalledWith('s_AAAAAAAAAA', 'conn-2');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('does not overwrite a replacement live status when a stale snapshot is cleared', async () => {
  type Status = { readonly serverKey: string; readonly connectionId: string; readonly state: 'running' | 'stopped' | 'failed'; readonly pid?: number; readonly detail?: string };
  let resolveStatus: ((value: { ok: true; value: Status[] }) => void) | undefined;
  let statusListener: ((status: Status) => void) | undefined;
  const bridge = {
    status: vi.fn(() => new Promise<{ ok: true; value: Status[] }>((resolve) => { resolveStatus = resolve; })),
    close: vi.fn(async (..._args: unknown[]) => ({ ok: true as const, value: null })),
    send: vi.fn(async (..._args: unknown[]) => ({ ok: true as const, value: null })),
    connect: vi.fn(async () => ({ ok: true as const, value: { serverKey: 's_AAAAAAAAAA', connectionId: 'conn-2', state: 'running' as const, pid: 77 } })),
    approve: vi.fn(async () => ({ ok: true as const, value: { approved: true } })),
    revoke: vi.fn(async () => ({ ok: true as const, value: null })),
    claim: vi.fn(async (..._args: unknown[]) => ({ ok: true as const, value: null })),
    onMessage: () => () => undefined,
    onStatus: (listener: (status: Status) => void) => {
      statusListener = listener;
      return () => undefined;
    },
  };
  vi.stubGlobal('window', { caotangDesktop: { version: 9, stdio: bridge } });
  vi.resetModules();
  try {
    const { desktopStdio, stdioStatusOf } = await import('../src/app/native-stdio.js');
    expect(desktopStdio()).toBeDefined();
    await vi.waitFor(() => expect(bridge.status).toHaveBeenCalled());
    // The replacement reports itself running before the old snapshot comes back.
    statusListener!({ serverKey: 's_AAAAAAAAAA', connectionId: 'conn-2', state: 'running', pid: 77 });
    resolveStatus!({ ok: true, value: [{ serverKey: 's_AAAAAAAAAA', connectionId: 'conn-1', state: 'running', pid: 42 }] });
    await vi.waitFor(() => expect(bridge.close).toHaveBeenCalledWith('s_AAAAAAAAAA', 'conn-1'));
    expect(stdioStatusOf('s_AAAAAAAAAA')).toMatchObject({ connectionId: 'conn-2', state: 'running', pid: 77 });
  } finally {
    vi.unstubAllGlobals();
  }
});
