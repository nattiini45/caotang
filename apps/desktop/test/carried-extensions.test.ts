import { describe, expect, it } from 'vitest';

import { carriedNotices, carriedReview, readCarriedExtensions, readCarriedState, type CarriedFs } from '../src/app/carried-extensions.js';

function memfs(tree: Record<string, string>): CarriedFs {
  const files = new Map(Object.entries(tree).map(([path, text]) => [path, new TextEncoder().encode(text)]));
  const dirs = (dir: string): string[] => {
    const prefix = `${dir}/`;
    const out = new Set<string>();
    for (const path of files.keys()) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      if (rest.includes('/')) out.add(rest.split('/')[0] as string);
    }
    return [...out].sort();
  };
  return {
    async listFiles(dir) {
      const prefix = `${dir}/`;
      return [...files.keys()].filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/')).map((path) => path.slice(prefix.length)).sort();
    },
    async listDirs(dir) {
      return dirs(dir);
    },
    async readBytes(path) {
      const bytes = files.get(path);
      if (bytes === undefined) throw new Error(`missing ${path}`);
      return bytes;
    },
  };
}

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  name: 'coverage-pack',
  version: '1.0.0',
  title: 'Coverage pack',
  description: 'A coverage skill.',
  permissions: ['skills'],
});

const tree: Record<string, string> = {
  'caotang.json': '{}',
  '.agents/extensions/coverage-pack/manifest.json': MANIFEST,
  '.agents/extensions/coverage-pack/skills/coverage/SKILL.md': '---\nname: coverage\ndescription: Covers.\n---\n# Coverage\n',
  '.agents/extensions/broken/manifest.json': '{not json',
};

describe('readCarriedExtensions', () => {
  it('reads a valid carried bundle and ignores a broken one without dropping it', async () => {
    const reads = await readCarriedExtensions(memfs(tree));
    expect(reads.map((read) => read.name).sort()).toEqual(['broken', 'coverage-pack']);
    const good = reads.find((read) => read.name === 'coverage-pack');
    expect(good?.bundle?.pin).toMatch(/^[0-9a-f]{64}$/);
    expect(reads.find((read) => read.name === 'broken')?.bundle).toBeUndefined();
  });

  it('reads nothing when the project carries none', async () => {
    expect(await readCarriedExtensions(memfs({ 'caotang.json': '{}' }))).toEqual([]);
  });
});

describe('carriedReview', () => {
  it('is reviewed only when an installed extension of the same name carries the pin', async () => {
    const reads = await readCarriedExtensions(memfs(tree));
    const good = reads.find((read) => read.name === 'coverage-pack');
    if (good === undefined) throw new Error('missing read');
    expect(carriedReview(good, []).state).toBe('unreviewed');
    const row = { name: 'coverage-pack', pin: good.bundle?.pin } as never;
    expect(carriedReview(good, [row]).state).toBe('reviewed');
    const other = { name: 'coverage-pack', pin: 'f'.repeat(64) } as never;
    expect(carriedReview(good, [other]).state).toBe('unreviewed');
    const wrongName = { name: 'other-pack', pin: good.bundle?.pin } as never;
    expect(carriedReview(good, [wrongName]).state).toBe('unreviewed');
  });

  it('ignores a folder that never read as a bundle', async () => {
    const reads = await readCarriedExtensions(memfs(tree));
    const broken = reads.find((read) => read.name === 'broken');
    if (broken === undefined) throw new Error('missing read');
    expect(carriedReview(broken, []).state).toBe('ignored');
  });
});

describe('readCarriedState and carriedNotices', () => {
  const carried = new Map([
    ['coverage-pack', [
      { path: 'manifest.json', bytes: new TextEncoder().encode(MANIFEST) },
      { path: 'skills/coverage/SKILL.md', bytes: new TextEncoder().encode('---\nname: coverage\ndescription: Covers.\n---\n# Coverage\n') },
    ]],
  ]);

  it('reads the state\u2019s bytes through the bundle reader', () => {
    const reads = readCarriedState(carried);
    expect(reads.map((read) => read.name)).toEqual(['coverage-pack']);
    expect(reads[0]?.bundle?.pin).toMatch(/^[0-9a-f]{64}$/);
  });

  it('names unreviewed and update rows for the banner and hides the rest', () => {
    const reads = readCarriedState(carried);
    const pin = reads[0]?.bundle?.pin;
    expect(carriedNotices(reads, []).map((row) => row.kind)).toEqual(['unreviewed']);
    const match = { name: 'coverage-pack', pin } as never;
    expect(carriedNotices(reads, [match])).toEqual([]);
    const stale = { name: 'coverage-pack', pin: 'f'.repeat(64) } as never;
    expect(carriedNotices(reads, [stale]).map((row) => row.kind)).toEqual(['update']);
  });
});
