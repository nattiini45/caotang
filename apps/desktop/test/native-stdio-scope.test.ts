/**
 * The page's stdio bridge scopes cleanup and channel calls to one connection id: a stale snapshot clears only the start
 * it saw, a channel's send and close name its own start, and a successful claim skips the snapshot entirely so a new
 * page's own connection is never closed by its own reload cleanup.
 */
import { expect, it, vi } from 'vitest';

type Status = { readonly serverKey: string; readonly connectionId: string; readonly state: 'running' | 'stopped' | 'failed'; readonly pid?: number; readonly detail?: string };

function fakeBridge(overrides: Record<string, unknown> = {}) {
  return {
    status: vi.fn(async () => ({ ok: true as const, value: [] as Status[] })),
    close: vi.fn(async (..._args: unknown[]) => ({ ok: true as const, value: null })),
    send: vi.fn(async (..._args: unknown[]) => ({ ok: true as const, value: null })),
    connect: vi.fn(async () => ({ ok: true as const, value: { serverKey: 's_AAAAAAAAAA', connectionId: 'conn-2', state: 'running' as const, pid: 42 } })),
    approve: vi.fn(async () => ({ ok: true as const, value: { approved: true } })),
    revoke: vi.fn(async () => ({ ok: true as const, value: null })),
    onMessage: () => () => undefined,
    onStatus: () => () => undefined,
    ...overrides,
  };
}

it('clears a legacy stale snapshot by its connection id and binds channel calls to their own connection', async () => {
  const bridge = fakeBridge({
    status: vi.fn(async () => ({ ok: true as const, value: [{ serverKey: 's_AAAAAAAAAA', connectionId: 'conn-1', state: 'running' as const }] })),
  });
  vi.stubGlobal('window', { caotangDesktop: { version: 9, stdio: bridge } });
  vi.resetModules();
  try {
    const { desktopStdio } = await import('../src/app/native-stdio.js');
    const host = desktopStdio();
    expect(host).toBeDefined();
    // A shell without claim: the stale snapshot is cleared by the connection id it named, never by the key alone.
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
  let resolveStatus: ((value: { ok: true; value: Status[] }) => void) | undefined;
  let statusListener: ((status: Status) => void) | undefined;
  const bridge = fakeBridge({
    status: vi.fn(() => new Promise<{ ok: true; value: Status[] }>((resolve) => { resolveStatus = resolve; })),
    onStatus: (listener: (status: Status) => void) => {
      statusListener = listener;
      return () => undefined;
    },
  });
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

it('after a successful claim, takes no snapshot that could close the new page own connection', async () => {
  let resolveStatus: ((value: { ok: true; value: Status[] }) => void) | undefined;
  const bridge = fakeBridge({
    claim: vi.fn(async () => ({ ok: true as const, value: null })),
    status: vi.fn(() => new Promise<{ ok: true; value: Status[] }>((resolve) => { resolveStatus = resolve; })),
    connect: vi.fn(async () => ({ ok: true as const, value: { serverKey: 's_AAAAAAAAAA', connectionId: 'conn-2', state: 'running' as const, pid: 77 } })),
  });
  vi.stubGlobal('window', { caotangDesktop: { version: 9, stdio: bridge } });
  vi.resetModules();
  try {
    const { desktopStdio } = await import('../src/app/native-stdio.js');
    const host = desktopStdio();
    expect(host).toBeDefined();
    await vi.waitFor(() => expect(bridge.claim).toHaveBeenCalledWith(expect.stringMatching(/^doc-/)));
    // The page reconnects immediately after its claim; the shell already drained foreign children before answering.
    const channel = await host!.connect({ serverKey: 's_AAAAAAAAAA', command: 'node', args: [], env: {} });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // If a snapshot were taken, it could name this very connection; resolving it here would close the fresh channel.
    resolveStatus?.({ ok: true, value: [{ serverKey: 's_AAAAAAAAAA', connectionId: 'conn-2', state: 'running', pid: 77 }] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(bridge.status).not.toHaveBeenCalled();
    expect(bridge.close).not.toHaveBeenCalled();
    await channel.close();
    expect(bridge.close).toHaveBeenLastCalledWith('s_AAAAAAAAAA', 'conn-2');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('waits for a legacy snapshot cleanup before connecting a new channel', async () => {
  let resolveStatus: ((value: { ok: true; value: Status[] }) => void) | undefined;
  const bridge = fakeBridge({
    status: vi.fn(() => new Promise<{ ok: true; value: Status[] }>((resolve) => { resolveStatus = resolve; })),
  });
  vi.stubGlobal('window', { caotangDesktop: { version: 9, stdio: bridge } });
  vi.resetModules();
  try {
    const { desktopStdio } = await import('../src/app/native-stdio.js');
    const host = desktopStdio();
    expect(host).toBeDefined();
    const connecting = host!.connect({ serverKey: 's_AAAAAAAAAA', command: 'node', args: [], env: {} });
    await vi.waitFor(() => expect(bridge.status).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The channel is not opened until the old snapshot cleanup has finished.
    expect(bridge.connect).not.toHaveBeenCalled();
    resolveStatus!({ ok: true, value: [] });
    const channel = await connecting;
    expect(bridge.connect).toHaveBeenCalledTimes(1);
    await channel.close();
  } finally {
    vi.unstubAllGlobals();
  }
});
