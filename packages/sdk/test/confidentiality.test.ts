/**
 * Confidentiality mode through the SDK path — provider-gateway.md §10. A folder that carries the confidentiality hook
 * must not send plain text to a cloud profile when opened with `openProject`, and a hook change in the live state applies
 * to the next call.
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { ProjectHook } from '@caotang/bus';
import { openProject } from '../src/index.js';
import { writeProjectFixture } from '../../store/test/project-folder-fixture.js';
import { TEST_PROFILE, endpoint } from './endpoint.js';
import { OPENED, lighthouseState, removeDir, tempDir } from './fixture.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) removeDir(dir);
});

const hook = (over: Partial<ProjectHook> = {}): ProjectHook => ({
  id: 'h_0000000000',
  name: 'Confidentiality',
  event: 'provider.before',
  handler: { kind: 'check', check: { kind: 'confidentiality', localOnly: true } },
  onBlock: 'warn',
  failClosed: true,
  enabled: true,
  ...over,
});

async function hookedFolder(hooks: ProjectHook[]): Promise<string> {
  const root = tempDir('confidentiality');
  dirs.push(root);
  const state = lighthouseState({ scenes: 'landing' });
  state.manifest.agent = { hooks };
  await writeProjectFixture(root, state, OPENED);
  return root;
}

const provider = { profile: TEST_PROFILE, apiKey: 'sk-test-0123456789' } as const;

describe('the SDK path under confidentiality mode', () => {
  it('refuses a cloud turn while the folder’s lock is on, with no request sent, and follows a disabled hook on the next turn', async () => {
    const root = await hookedFolder([hook()]);
    const ep = endpoint(() => ({ kind: 'text', text: 'ok' }));
    const project = await openProject({ root, provider, fetch: ep.fetch, approval: 'read-only' });
    try {
      const refused = await project.run('Draft the opening scene of The Friend.').report;
      expect(refused.status).toBe('failed');
      expect(JSON.stringify(refused)).toContain('Confidentiality mode is on');
      expect(ep.requests).toHaveLength(0);

      // What hook.save or hook.delete does to the session's manifest: the gateway reads the hooks again at the next call.
      const live = project.state as unknown as { manifest: { agent?: { hooks?: { enabled: boolean }[] } } };
      live.manifest.agent!.hooks![0]!.enabled = false;
      await project.run('Draft the opening scene of The Friend.').report;
      expect(ep.requests.length).toBeGreaterThan(0);
    } finally {
      await project.close();
    }
  });

  it('pseudonymises a cloud request from the folder’s party map', async () => {
    const root = await hookedFolder([
      hook({ handler: { kind: 'check', check: { kind: 'confidentiality', pseudonyms: [{ from: 'Elena', to: 'Party A' }] } } }),
    ]);
    const ep = endpoint(() => ({ kind: 'text', text: '{"steps":[]}' }));
    const project = await openProject({ root, provider, fetch: ep.fetch, approval: 'read-only' });
    try {
      await project.run('Write a line about Elena and the lighthouse.').report;
      expect(ep.requests.length).toBeGreaterThan(0);
      const sent = ep.requests.map((request) => request.user).join('\n');
      expect(sent).toContain('Party A');
      expect(sent).not.toContain('Elena');
    } finally {
      await project.close();
    }
  });
});
