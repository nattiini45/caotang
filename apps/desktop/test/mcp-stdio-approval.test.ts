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
  const state = { refusal: options.refusal as string | undefined };
  const update = vi.fn(async ({ mcp }: { readonly mcp: McpSettings }): Promise<string | null> => {
    if (state.refusal !== undefined) return state.refusal;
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
  return { app, approve, revoke, state };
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

it('reports a failed rollback as well as the failed add, and retries that key on the next add', async () => {
  const { app, revoke, state } = fixture({ refusal: 'Settings storage is full.' });
  revoke.mockRejectedValueOnce(new Error('approval store locked'));
  const outcome = await app.addServer(localInput);
  expect(outcome.ok).toBe(false);
  if (outcome.ok) return;
  expect(outcome.message).toContain('Settings storage is full.');
  expect(outcome.message).toContain('approval store locked');
  expect(revoke).toHaveBeenCalledTimes(1);
  const retainedKey = revoke.mock.calls[0]?.[0] as string;

  // The store answers again: the next add retries the retained key before approving and saving its own server.
  state.refusal = undefined;
  const second = await app.addServer(localInput);
  expect(second.ok).toBe(true);
  expect(revoke.mock.calls[1]?.[0]).toBe(retainedKey);
  expect(app.client.settings().servers).toHaveLength(1);
});

it('includes a failed rollback in the thrown add error', async () => {
  const { app, revoke } = fixture();
  vi.spyOn(app.client, 'addServer').mockRejectedValueOnce(new Error('unexpected failure'));
  revoke.mockRejectedValueOnce(new Error('approval store locked'));
  await expect(app.addServer(localInput)).rejects.toThrow('unexpected failure The native approval also could not be taken back: approval store locked');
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
