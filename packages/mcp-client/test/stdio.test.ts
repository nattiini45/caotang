/**
 * Local-process (stdio) MCP servers in the client (extensibility §3.2, §4 rule 6): config load, the browser build's
 * refusal, import/export rules, and a real SDK connection over a stdio host's JSON-RPC channel.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import {
  STDIO_DESKTOP_ONLY,
  createMcpClient,
  createMcpTransport,
  exportServers,
  loadMcpSettings,
  parseServerImport,
  type McpServerConfig,
  type StdioChannel,
  type StdioConnectSpec,
  type StdioHost,
} from '../src/index.js';

const FIXTURE = fileURLToPath(new URL('../../../apps/desktop-shell/test/fixtures/stdio-mcp.mjs', import.meta.url));
const KEY = 's_AAAAAAAAAA';
const NOW = '2026-12-26T10:00:00.000Z';

function stdioStored(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: KEY,
    name: 'Local Tool',
    transport: 'stdio',
    command: process.execPath,
    args: [FIXTURE],
    auth: { kind: 'none' },
    enabled: true,
    trustReads: false,
    pinnedTools: {},
    addedAt: NOW,
    ...overrides,
  };
}

function stdioConfig(): McpServerConfig {
  return {
    key: KEY,
    name: 'Local Tool',
    transport: 'stdio',
    command: process.execPath,
    args: [FIXTURE],
    auth: { kind: 'none' },
    enabled: true,
    trustReads: false,
    pinnedTools: {},
    addedAt: NOW,
  };
}

/** A stdio host that really spawns the fixture script, so the SDK wire is tested over a real child process. */
function nodeHost(): StdioHost & { readonly started: StdioConnectSpec[]; readonly children: ChildProcess[] } {
  const started: StdioConnectSpec[] = [];
  const children: ChildProcess[] = [];
  return {
    started,
    children,
    approve: async () => true,
    connect: async (spec) => {
      started.push(spec);
      const child = spawn(spec.command, [...spec.args], { env: { ...process.env, ...spec.env }, ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }) });
      children.push(child);
      const messages = new Set<(message: unknown) => void>();
      const closes = new Set<(info: { readonly detail?: string }) => void>();
      let buffer = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        buffer += chunk;
        let at: number;
        while ((at = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, at).trim();
          buffer = buffer.slice(at + 1);
          if (line === '') continue;
          let parsed: unknown;
          try { parsed = JSON.parse(line); } catch { continue; }
          for (const listener of messages) listener(parsed);
        }
      });
      child.on('exit', () => {
        for (const listener of closes) listener({ detail: 'the fixture server exited' });
      });
      const channel: StdioChannel = {
        ...(child.pid === undefined ? {} : { pid: child.pid }),
        send: async (message) => { child.stdin.write(`${JSON.stringify(message)}\n`); },
        close: async () => { child.kill(); },
        onMessage: (listener) => { messages.add(listener); return () => messages.delete(listener); },
        onClose: (listener) => { closes.add(listener); return () => closes.delete(listener); },
      };
      return channel;
    },
  };
}

describe('stdio server config', () => {
  it('loads, saves around, and keeps command, arguments, environment and folder', () => {
    const loaded = loadMcpSettings(
      { enabled: true, servers: [stdioStored({ command: 'node', args: ['server.js'], env: { TOKEN: 'secret-value' }, cwd: 'C:/tools' })] },
      NOW,
    );
    expect(loaded.warnings).toEqual([]);
    expect(loaded.settings.servers[0]).toMatchObject({
      transport: 'stdio',
      command: 'node',
      args: ['server.js'],
      env: { TOKEN: 'secret-value' },
      cwd: 'C:/tools',
      auth: { kind: 'none' },
    });
  });

  it('drops a stdio entry with a bad command or a bearer auth, naming why', () => {
    const bad = loadMcpSettings(
      {
        enabled: true,
        servers: [
          stdioStored({ key: 's_BBBBBBBBBB', command: '' }),
          stdioStored({ key: 's_CCCCCCCCCC', auth: { kind: 'bearer', tokenRef: 'mcp:x' } }),
        ],
      },
      NOW,
    );
    expect(bad.settings.servers).toEqual([]);
    expect(bad.warnings.join(' ')).toContain('local command is missing');
    expect(bad.warnings.join(' ')).toContain('no bearer token');
  });

  it('refuses a stdio server in an imported list, and leaves it out of an export', () => {
    const imported = parseServerImport(
      JSON.stringify([{ name: 'Local', transport: 'stdio', command: 'node', args: ['server.js'] }]),
      { existing: [], now: NOW, newKey: () => 's_BBBBBBBBBB' },
    );
    expect(imported.servers).toEqual([]);
    expect(imported.refused[0]?.reason).toContain('transport');

    const http: McpServerConfig = {
      key: 's_DDDDDDDDDD',
      name: 'Remote',
      transport: 'http',
      url: 'https://tools.example/mcp',
      auth: { kind: 'none' },
      enabled: true,
      trustReads: false,
      pinnedTools: {},
      addedAt: NOW,
    };
    const text = exportServers([http, stdioConfig()]);
    expect(text).toContain('tools.example');
    expect(text).not.toContain('Local Tool');
    expect(text).not.toContain(FIXTURE);
  });
});

describe('stdio on the client', () => {
  it('refuses to add a stdio server where the host has no stdio port (the browser build)', async () => {
    const client = createMcpClient({ settings: { enabled: true, servers: [] } });
    const result = await client.addServer({ name: 'Local', transport: 'stdio', command: 'node', args: ['server.js'] });
    expect(result).toEqual({ ok: false, error: STDIO_DESKTOP_ONLY });
  });

  it('adds a stdio server when a stdio host exists', async () => {
    const host = nodeHost();
    const client = createMcpClient({ settings: { enabled: true, servers: [] }, stdio: host });
    const result = await client.addServer({ name: 'Local', transport: 'stdio', command: 'node', args: ['server.js'], env: { A: '1' }, cwd: 'C:/tools' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({ name: 'Local', transport: 'stdio', command: 'node', args: ['server.js'], env: { A: '1' }, cwd: 'C:/tools' });
  });

  it('keeps the key the desktop app minted before the native approval', async () => {
    const host = nodeHost();
    const client = createMcpClient({ settings: { enabled: true, servers: [] }, stdio: host });
    const result = await client.addServer({ name: 'Local', transport: 'stdio', key: 's_ZZZZZZZZZZ', command: 'node', args: ['server.js'] });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.key).toBe('s_ZZZZZZZZZZ');
    const taken = await client.addServer({ name: 'Other', transport: 'stdio', key: 's_ZZZZZZZZZZ', command: 'other' });
    expect(taken.ok).toBe(false);
  });

  it('connects, reviews and calls a tool over a local stdio server', async () => {
    const host = nodeHost();
    const client = createMcpClient({ settings: { enabled: true, servers: [stdioConfig()] }, stdio: host });
    const health = await client.connect(KEY);
    expect(health.state).toBe('connected');
    const review = client.review(KEY);
    expect(review?.tools.map((tool) => tool.toolName)).toEqual(['ping']);
    const approved = await client.approveReview(KEY, review!.fingerprint);
    expect(approved.ok).toBe(true);
    const called = await createMcpTransport(client).callTool(KEY, 'ping', { note: 'hi' });
    expect(called.isError).toBe(false);
    expect(called.content).toEqual([{ type: 'text', text: 'pong:{"note":"hi"}' }]);
    expect(host.started[0]).toMatchObject({ serverKey: KEY, command: process.execPath });
    await client.close();
  });

  it('closes a stdio channel that arrives after tools were turned off', async () => {
    let resolveConnect: ((channel: StdioChannel) => void) | undefined;
    let closeCalls = 0;
    const host: StdioHost = {
      approve: async () => true,
      connect: () => new Promise<StdioChannel>((resolve) => { resolveConnect = resolve; }),
    };
    const client = createMcpClient({ settings: { enabled: true, servers: [stdioConfig()] }, stdio: host });
    const connecting = client.connect(KEY);
    await vi.waitFor(() => expect(resolveConnect).toBeDefined());
    await client.setMasterEnabled(false);
    const channel: StdioChannel = {
      send: () => new Promise<void>(() => undefined),
      close: async () => { closeCalls += 1; },
      onMessage: () => () => undefined,
      onClose: () => () => undefined,
    };
    resolveConnect!(channel);
    await connecting;
    expect(closeCalls).toBe(1);
    expect(client.healthOf(KEY)).toMatchObject({ state: 'configured' });
    expect(client.listTools(KEY)).toEqual([]);
  });

  it('closes a local channel still initialising when tools are turned off', async () => {
    let closeCalls = 0;
    let sendCalled = false;
    const closes = new Set<() => void>();
    const channel: StdioChannel = {
      send: () => { sendCalled = true; return new Promise<void>(() => undefined); },
      close: async () => { closeCalls += 1; for (const listener of [...closes]) listener(); },
      onMessage: () => () => undefined,
      onClose: (listener) => {
        const wrapped = (): void => listener({ detail: 'closed' });
        closes.add(wrapped);
        return () => closes.delete(wrapped);
      },
    };
    const host: StdioHost = { approve: async () => true, connect: async () => channel };
    const client = createMcpClient({ settings: { enabled: true, servers: [stdioConfig()] }, stdio: host, listTimeoutMs: 2_000 });
    const connecting = client.connect(KEY);
    await vi.waitFor(() => expect(sendCalled).toBe(true));
    await client.setMasterEnabled(false);
    // The channel is closed by the teardown itself, without waiting for the handshake to time out.
    expect(closeCalls).toBeGreaterThanOrEqual(1);
    await connecting;
    expect(client.healthOf(KEY)).toMatchObject({ state: 'configured' });
  });

  it('demotes a healthy local server and clears its tools when the idle process exits', async () => {
    const host = nodeHost();
    const client = createMcpClient({ settings: { enabled: true, servers: [stdioConfig()] }, stdio: host });
    await client.connect(KEY);
    const review = client.review(KEY);
    expect((await client.approveReview(KEY, review!.fingerprint)).ok).toBe(true);
    expect(client.healthOf(KEY)?.state).toBe('healthy');
    expect(client.listTools(KEY)).toHaveLength(1);
    host.children[0]!.kill();
    await vi.waitFor(() => expect(client.healthOf(KEY)?.state).toBe('failed'), { timeout: 5000 });
    expect(client.healthOf(KEY)).toMatchObject({ state: 'failed', reason: 'local' });
    expect(client.listTools(KEY)).toEqual([]);
    expect(client.indexedTools().tools).toEqual([]);
    const again = await client.connect(KEY);
    expect(again.state).toBe('healthy');
    expect(host.started).toHaveLength(2);
    await client.close();
  });

  it('does not report an intentional disconnect as a failed process', async () => {
    const host = nodeHost();
    const client = createMcpClient({ settings: { enabled: true, servers: [stdioConfig()] }, stdio: host });
    await client.connect(KEY);
    await client.approveReview(KEY, client.review(KEY)!.fingerprint);
    await client.disconnect(KEY);
    expect(client.healthOf(KEY)).toMatchObject({ state: 'configured' });
    expect(client.listTools(KEY)).toEqual([]);
    await client.close();
  });

  it('fails with a clear message when no stdio host exists', async () => {
    const client = createMcpClient({ settings: { enabled: true, servers: [stdioConfig()] } });
    const health = await client.connect(KEY);
    expect(health.state).toBe('failed');
    expect(health.state === 'failed' ? health.reason : undefined).toBe('local');
    expect(health.detail).toBe(STDIO_DESKTOP_ONLY);
  });
});

/** A scripted MCP server over a stdio channel: lists tools, resources and prompts, and can hold resources/list open. */
function scriptedHost(options: { readonly holdResources?: boolean } = {}) {
  let connects = 0;
  let closes = 0;
  let releaseResources: (() => void) | undefined;
  const host: StdioHost = {
    approve: async () => true,
    connect: async () => {
      connects += 1;
      const messages = new Set<(message: unknown) => void>();
      const closeListeners = new Set<(info: { readonly detail?: string }) => void>();
      const deliver = (message: unknown): void => {
        for (const listener of messages) listener(message);
      };
      const channel: StdioChannel = {
        send: async (message) => {
          const msg = message as { id?: number; method?: string; params?: { protocolVersion?: string } };
          if (msg.id === undefined) return;
          if (msg.method === 'server/discover') deliver({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
          else if (msg.method === 'initialize') {
            deliver({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false }, prompts: { listChanged: false } }, serverInfo: { name: 'scripted', version: '1.0.0' } } });
          } else if (msg.method === 'tools/list') {
            deliver({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'ping', description: 'Ping.', inputSchema: { type: 'object' } }] } });
          } else if (msg.method === 'resources/list') {
            if (options.holdResources) releaseResources = () => deliver({ jsonrpc: '2.0', id: msg.id, result: { resources: [] } });
            else deliver({ jsonrpc: '2.0', id: msg.id, result: { resources: [] } });
          } else if (msg.method === 'resources/templates/list') {
            deliver({ jsonrpc: '2.0', id: msg.id, result: { resourceTemplates: [] } });
          } else if (msg.method === 'prompts/list') {
            deliver({ jsonrpc: '2.0', id: msg.id, result: { prompts: [] } });
          } else {
            deliver({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
          }
        },
        close: async () => {
          closes += 1;
          for (const listener of [...closeListeners]) listener({ detail: 'closed' });
        },
        onMessage: (listener) => { messages.add(listener); return () => messages.delete(listener); },
        onClose: (listener) => { closeListeners.add(listener); return () => closeListeners.delete(listener); },
      };
      return channel;
    },
  };
  return { host, stats: () => ({ connects, closes }), holding: () => releaseResources !== undefined, release: () => releaseResources?.() };
}

describe('stdio wire disposal', () => {
  it('does not reopen a disposed stdio wire when catalog work continues after tools are turned off', async () => {
    const scripted = scriptedHost({ holdResources: true });
    const client = createMcpClient({ settings: { enabled: true, servers: [stdioConfig()] }, stdio: scripted.host, listTimeoutMs: 10_000 });
    const connecting = client.connect(KEY);
    await vi.waitFor(() => expect(scripted.holding()).toBe(true));
    // Turning external tools off closes the wire while resources/list is still in flight; prompts/list comes after it.
    const disabling = client.setMasterEnabled(false);
    await new Promise((resolve) => setTimeout(resolve, 30));
    scripted.release();
    await Promise.all([disabling, connecting]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(scripted.stats()).toEqual({ connects: 1, closes: 1 });
    expect(client.healthOf(KEY)).toMatchObject({ state: 'configured' });
    expect(client.listTools(KEY)).toEqual([]);
  });
});
