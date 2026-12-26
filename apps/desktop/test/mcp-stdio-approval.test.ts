/**
 * The MCP app's local-process (stdio) approval bookkeeping: an approval granted for a server that is not saved is
 * taken back, and a removal whose revocation the shell refuses leaves the server in place so it can be retried.
 */
import { expect, it, vi } from 'vitest';
import { EMPTY_MCP_SETTINGS, type McpSettings, type StdioHost } from '@caotang/mcp-client';

import { McpApp, type McpKeyPort, type McpSettingsPort } from '../src/app/mcp.js';
import { setupEnglish } from './support/i18n.js';

setupEnglish();

function fixture(options: { refusal?: string } = {}) {
  let value = EMPTY_MCP_SETTINGS;
  const update = vi.fn(async ({ mcp }: { readonly mcp: McpSettings }): Promise<string | null> => {
    if (options.refusal !== undefined) return options.refusal;
    value = mcp;
    return null;
  });
  const settings: McpSettingsPort = { current: () => value, update };
  const keys: McpKeyPort = {
    put: async () => undefined,
    reveal: async () => undefined,
    has: async () => false,
    remove: async () => undefined,
  };
  const approve = vi.fn(async () => true);
  const revoke = vi.fn(async () => undefined);
  const stdio: StdioHost = {
    approve,
    connect: async () => { throw new Error('connect is not used in this test'); },
    revoke,
  };
  const app = new McpApp({ settings, keys, stdio });
  return { app, approve, revoke };
}

const localInput = { name: 'Local', transport: 'stdio' as const, command: 'node', args: ['server.js'] };

it('takes back the native approval when saving the added local server is refused', async () => {
  const { app, revoke } = fixture({ refusal: 'Settings storage is full.' });
  const outcome = await app.addServer(localInput);
  expect(outcome).toEqual({ ok: false, message: 'Settings storage is full.' });
  expect(revoke).toHaveBeenCalledTimes(1);
  expect(revoke).toHaveBeenCalledWith(expect.stringMatching(/^s_[0-9A-HJKMNP-TV-Z]{10}$/));
  expect(app.client.settings().servers).toEqual([]);
});

it('takes back the native approval when adding the local server throws', async () => {
  const { app, revoke } = fixture();
  vi.spyOn(app.client, 'addServer').mockRejectedValueOnce(new Error('unexpected failure'));
  await expect(app.addServer(localInput)).rejects.toThrow('unexpected failure');
  expect(revoke).toHaveBeenCalledTimes(1);
  expect(app.client.settings().servers).toEqual([]);
});

it('keeps the server and reports the failure when its approval cannot be revoked', async () => {
  const { app, revoke } = fixture();
  const added = await app.addServer(localInput);
  expect(added.ok).toBe(true);
  if (!added.ok) return;
  revoke.mockRejectedValueOnce(new Error('The local server was stopped, but its saved approval could not be removed.'));
  await expect(app.removeServer(added.server.key)).rejects.toThrow('could not be removed');
  expect(app.client.settings().servers).toHaveLength(1);
  await app.removeServer(added.server.key);
  expect(app.client.settings().servers).toEqual([]);
});
