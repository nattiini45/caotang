/**
 * Local-process (stdio) MCP servers in the client (extensibility §3.2, §4 rule 6): config load, the browser build's
 * refusal, import/export rules, and a real SDK connection over a stdio host's JSON-RPC channel.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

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
function nodeHost(): StdioHost & { readonly started: StdioConnectSpec[] } {
  const started: StdioConnectSpec[] = [];
  return {
    started,
    approve: async () => true,
    connect: async (spec) => {
      started.push(spec);
      const child = spawn(spec.command, [...spec.args], { env: { ...process.env, ...spec.env }, ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }) });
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
      child.on('close', () => {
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

  it('fails with a clear message when no stdio host exists', async () => {
    const client = createMcpClient({ settings: { enabled: true, servers: [stdioConfig()] } });
    const health = await client.connect(KEY);
    expect(health.state).toBe('failed');
    expect(health.state === 'failed' ? health.reason : undefined).toBe('local');
    expect(health.detail).toBe(STDIO_DESKTOP_ONLY);
  });
});
