import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryIndexedDb, openRuntimeStore, createEmptyManifest, createProjectState, exportProjectZip } from '@caotang/store';

import { importBundle, openProject } from '../src/app/lifecycle.js';
import type { ProjectSession } from '../src/app/session.js';

const sessions: ProjectSession[] = [];

beforeEach(() => {
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('window', new EventTarget());
  const held = new Set<string>();
  vi.stubGlobal('navigator', { locks: { request: (name: string, _options: unknown, callback: () => Promise<void>) => {
    if (held.has(name)) return Promise.reject(new Error('The lease is still held.'));
    held.add(name);
    return callback().finally(() => held.delete(name));
  } } });
});

afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close();
  vi.unstubAllGlobals();
});

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  name: 'coverage-pack',
  version: '1.0.0',
  title: 'Coverage pack',
  description: 'A coverage skill.',
  permissions: ['skills'],
});

async function bundleWithCarried(): Promise<Uint8Array> {
  const state = createProjectState(createEmptyManifest('Carried Book'));
  state.carriedExtensions.set('coverage-pack', [
    { path: 'manifest.json', bytes: new TextEncoder().encode(MANIFEST) },
    { path: 'skills/coverage/SKILL.md', bytes: new TextEncoder().encode('---\nname: coverage\ndescription: Covers.\n---\n# Coverage\n') },
  ]);
  const result = await exportProjectZip(state);
  return result.bytes;
}

it('keeps a browser-imported project’s carried extension through storing, a close and a reopen (extensions.md §7)', async () => {
  const store = await openRuntimeStore(new MemoryIndexedDb());
  try {
    const bytes = await bundleWithCarried();
    const outcome = await importBundle(store, bytes, 'carried.caotang');
    if (outcome.kind !== 'opened') throw new Error(`import did not open: ${outcome.kind}`);
    const first = outcome.opened.session;
    sessions.push(first);
    expect(first.state.carriedExtensions.size).toBe(1);
    await first.close();
    sessions.splice(0);

    const reopened = await openProject(store, first.projectId);
    sessions.push(reopened);
    expect(reopened.state.carriedExtensions.size).toBe(1);
    const files = reopened.state.carriedExtensions.get('coverage-pack');
    expect(files?.map((file) => file.path).sort()).toEqual(['manifest.json', 'skills/coverage/SKILL.md']);
    expect(new TextDecoder().decode(files?.find((file) => file.path === 'manifest.json')?.bytes)).toBe(MANIFEST);
  } finally {
    store.close();
  }
});
