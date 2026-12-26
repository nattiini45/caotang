import { describe, expect, it } from 'vitest';
import { EgressDeniedError } from '@caotang/gateway';
import type { ProjectHook } from '@caotang/bus';
import { ProviderService } from '../src/app/providers.js';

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

describe('a project’s confidentiality mode is installed at the gateway itself', () => {
  it('locks Settings’ model listing before any agent controller exists, follows a hook change live and clears on close', async () => {
    let calls = 0;
    const { service } = await ProviderService.open({
      db: null,
      vault: null,
      fetch: async () => { calls += 1; return Response.json({ data: [{ id: 'test-model' }] }); },
    });
    const cloud = await service.profiles.create({ name: 'Cloud', kind: 'endpoint', preset: 'generic', baseUrl: 'https://llm.example.test/v1', defaultModel: 'test-model' });
    let hooks: ProjectHook[] | undefined = [hook()];
    service.followProject(() => hooks);

    await expect(service.gateway.listModels(cloud.id)).rejects.toBeInstanceOf(EgressDeniedError);
    expect(calls).toBe(0);

    // A hook.save or hook.delete changes the live list: the next call follows it.
    hooks = [hook({ enabled: false })];
    await expect(service.gateway.listModels(cloud.id)).resolves.toEqual([expect.objectContaining({ id: 'test-model' })]);
    expect(calls).toBe(1);
    hooks = [hook()];
    await expect(service.gateway.listModels(cloud.id)).rejects.toBeInstanceOf(EgressDeniedError);

    // The project closes: no lock remains for the next screen.
    service.unfollowProject();
    await expect(service.gateway.listModels(cloud.id)).resolves.toBeDefined();
    expect(calls).toBe(2);
  });
});
