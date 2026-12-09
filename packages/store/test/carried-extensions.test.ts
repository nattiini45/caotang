import { describe, expect, it } from 'vitest';

import { BUNDLE_BYTES_MAX } from '@caotang/extensions';

import {
  MemoryArtifactFs,
  addDocument,
  cloneProjectState,
  createEmptyManifest,
  createProjectState,
  readProject,
  exportProjectZip,
  importProjectZip,
  writeProject,
  type ProjectState,
} from '../src/index.js';
import { MemoryIndexedDb } from '../src/runtime/memory-idb.js';
import { commitProject, openRuntimeStore, readProjectState, writeProjectState } from '../src/runtime/store.js';

const NOW = new Date('2026-10-01T00:00:00.000Z');
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const dec = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes);

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  name: 'coverage-pack',
  version: '1.0.0',
  title: 'Coverage pack',
  description: 'A coverage skill.',
  permissions: ['skills'],
});

function project(): ProjectState {
  const state = createProjectState(createEmptyManifest('The Lighthouse Keeper', NOW));
  addDocument(state, { parentId: 'manuscript', title: 'Overture', body: 'Cold open.', now: NOW });
  return state;
}

function withCarried(): ProjectState {
  const state = project();
  state.carriedExtensions.set('coverage-pack', [
    { path: 'manifest.json', bytes: enc(MANIFEST) },
    { path: 'skills/coverage/SKILL.md', bytes: enc('---\r\nname: coverage\r\ndescription: Covers.\r\n---\r\n# Coverage\r\n') },
  ]);
  return state;
}

describe('carried extensions in a project folder', () => {
  it('loads what a save wrote, byte for byte, CRLF included', async () => {
    const fs = new MemoryArtifactFs();
    await writeProject(fs, withCarried(), { now: NOW });
    expect(await fs.exists('.agents/extensions/coverage-pack/manifest.json')).toBe(true);
    const read = await readProject(fs);
    const files = read.state.carriedExtensions.get('coverage-pack');
    expect(files?.map((file) => file.path)).toEqual(['manifest.json', 'skills/coverage/SKILL.md']);
    expect(dec(files?.[1]?.bytes)).toBe('---\r\nname: coverage\r\ndescription: Covers.\r\n---\r\n# Coverage\r\n');
  });

  it('writes nothing of it on an unchanged save', async () => {
    const fs = new MemoryArtifactFs();
    await writeProject(fs, withCarried(), { now: NOW });
    const read = await readProject(fs);
    const report = await writeProject(fs, cloneProjectState(read.state), { now: NOW });
    expect(report.written.filter((path) => path.startsWith('.agents/extensions/'))).toEqual([]);
  });

  it('never writes the folder for a project that carries none', async () => {
    const fs = new MemoryArtifactFs();
    await writeProject(fs, project(), { now: NOW });
    expect(await fs.exists('.agents')).toBe(false);
  });

  it('leaves a folder over the byte cap on disk, named in a notice', async () => {
    const fs = new MemoryArtifactFs();
    await writeProject(fs, withCarried(), { now: NOW });
    const big = 'x'.repeat(BUNDLE_BYTES_MAX);
    await fs.writeBytesAtomic('.agents/extensions/coverage-pack/big.txt', enc(big));
    const read = await readProject(fs);
    expect(read.state.carriedExtensions.get('coverage-pack')).toBeUndefined();
    expect(read.notices.some((notice) => notice.path === '.agents/extensions/coverage-pack')).toBe(true);
  });

  it('ignores a folder whose name is not a valid extension name', async () => {
    const fs = new MemoryArtifactFs();
    await writeProject(fs, withCarried(), { now: NOW });
    await fs.writeBytesAtomic('.agents/extensions/BadName/manifest.json', enc(MANIFEST));
    const read = await readProject(fs);
    expect([...read.state.carriedExtensions.keys()]).toEqual(['coverage-pack']);
  });
});

describe('carried extensions in a bundle', () => {
  it('ride the export and the import byte for byte', async () => {
    const zip = await exportProjectZip(withCarried(), { now: NOW });
    const imported = await importProjectZip(zip.bytes);
    const loaded = await readProject(imported.fs);
    const files = loaded.state.carriedExtensions.get('coverage-pack');
    expect(files?.map((file) => file.path)).toEqual(['manifest.json', 'skills/coverage/SKILL.md']);
    expect(dec(files?.[0]?.bytes)).toBe(MANIFEST);
  });
});

describe('carried extensions in the runtime store', () => {
  it('round-trips byte for byte, and a structural commit carries them across', async () => {
    const store = await openRuntimeStore(new MemoryIndexedDb(), 'carried-test');
    try {
      const state = withCarried();
      await writeProjectState(store, state, { now: NOW });
      const id = state.manifest.project.id;
      const read = await readProjectState(store, id);
      const files = read.carriedExtensions.get('coverage-pack');
      expect(files?.map((file) => file.path)).toEqual(['manifest.json', 'skills/coverage/SKILL.md']);
      expect(dec(files?.[1]?.bytes)).toBe('---\r\nname: coverage\r\ndescription: Covers.\r\n---\r\n# Coverage\r\n');
      await commitProject(store, { projectId: id, manifest: state.manifest, now: NOW });
      const after = await readProjectState(store, id);
      expect(after.carriedExtensions.get('coverage-pack')?.map((file) => file.path)).toEqual(['manifest.json', 'skills/coverage/SKILL.md']);
    } finally {
      store.close();
    }
  });
});
