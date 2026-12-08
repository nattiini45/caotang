/**
 * The bundle reader against the spec's own cases (extensions.md §3, §10): every refusal installs nothing, the pin is of the exact
 * bytes, a changed byte changes it, and nothing the package does evaluates a bundle's content.
 */

import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {compareSemver, installCard, knownBadMatch, readBundle, readManifest, updateDiff } from '../src/index.js';

const enc = new TextEncoder();
const text = (value: string): Uint8Array => enc.encode(value);

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  name: 'screenplay-coverage',
  version: '1.0.0',
  title: 'Screenplay coverage',
  description: 'Coverage conventions for screenplays.',
  permissions: ['skills', 'mcp'],
});

const SKILL_MD = ['---', 'name: coverage', 'description: Read a scene like a coverage reader.', '---', '', 'Note the premise, the protagonist and the turning points.', ''].join('\n');

function goodBundle(): Map<string, Uint8Array> {
  return new Map([
    ['manifest.json', text(MANIFEST)],
    ['README.md', text('# Coverage\n\nA pack for coverage readers.')],
    ['skills/coverage/SKILL.md', text(SKILL_MD)],
    ['mcp.json', text(JSON.stringify([{ name: 'coverage-server', url: 'https://example.com/mcp' }]))],
  ]);
}

describe('readBundle', () => {
  it('reads a well-formed bundle: the manifest, the skills, the servers, the readme and the pin', () => {
    const read = readBundle(goodBundle());
    expect(read.errors).toEqual([]);
    const bundle = read.bundle!;
    expect(bundle.manifest.name).toBe('screenplay-coverage');
    expect(bundle.skills.map((skill) => skill.folder)).toEqual(['coverage']);
    expect(bundle.servers).toEqual([{ name: 'coverage-server', url: 'https://example.com/mcp', auth: 'none' }]);
    expect(bundle.readme).toContain('coverage readers');
    expect(bundle.pin).toMatch(/^[0-9a-f]{64}$/);
    expect(bundle.source).toBe('caotang');
  });

  it('a changed byte changes the pin', () => {
    const one = readBundle(goodBundle()).bundle!;
    const files = goodBundle();
    files.set('README.md', text('# Coverage!\n\nA pack for coverage readers.'));
    const two = readBundle(files).bundle!;
    expect(two.pin).not.toBe(one.pin);
  });

  it('refuses a newer manifestVersion by name and never reads it as 1', () => {
    const files = goodBundle();
    files.set('manifest.json', text(MANIFEST.replace('"manifestVersion":1', '"manifestVersion":2')));
    const read = readBundle(files);
    expect(read.bundle).toBeUndefined();
    expect(read.errors.some((error) => error.code === 'bad_manifest' && error.message.includes('manifestVersion'))).toBe(true);
  });

  it.each([
    ['hooks:check'],
    ['hooks:mcp'],
    ['macros'],
  ] as const)('refuses the %s permission as not supported in this build', (permission) => {
    const files = goodBundle();
    files.set('manifest.json', text(MANIFEST.replace('"skills","mcp"', `"skills","mcp","${permission}"`).replace('"skills", "mcp"', `"skills", "mcp", "${permission}"`)));
    const read = readBundle(files);
    expect(read.errors).toContainEqual({ code: 'unsupported_permission', permission });
  });

  it('refuses an unknown permission value by name', () => {
    const files = goodBundle();
    files.set('manifest.json', text(MANIFEST.replace('"mcp"', '"network"')));
    const read = readBundle(files);
    expect(read.errors.some((error) => error.code === 'bad_manifest' && error.message.includes('network'))).toBe(true);
  });

  it('refuses a skill part without the skills permission, and an mcp.json without mcp', () => {
    const files = goodBundle();
    files.set('manifest.json', text(JSON.stringify({ manifestVersion: 1, name: 'pack', version: '1.0.0', title: 'Pack', description: 'd', permissions: [] })));
    const read = readBundle(files);
    expect(read.errors).toContainEqual({ code: 'undeclared', part: 'skills', permission: 'skills' });
    expect(read.errors).toContainEqual({ code: 'undeclared', part: 'mcp', permission: 'mcp' });
  });

  it('refuses a server carrying a token, a header or a trust flag, never ignoring them', () => {
    for (const key of ['token', 'headers', 'trustReads']) {
      const files = goodBundle();
      files.set('mcp.json', text(JSON.stringify([{ name: 's', url: 'https://example.com/mcp', [key]: 'x' }])));
      const read = readBundle(files);
      expect(read.errors.some((error) => error.code === 'bad_mcp' && error.message.includes(key)), key).toBe(true);
    }
  });

  it('refuses zip-slip, absolute, drive-letter, backslash and dot paths', () => {
    for (const path of ['../escape', '/absolute', 'C:/drive', 'back\\slash', 'a/./b', 'a/../b']) {
      const files = goodBundle();
      files.set(path, text('x'));
      const read = readBundle(files);
      expect(read.errors.some((error) => error.code === 'bad_path'), path).toBe(true);
    }
  });

  it('refuses paths that collide after case folding or Unicode normalisation', () => {
    const files = goodBundle();
    files.set('README.md', text('one'));
    files.set('readme.md', text('two'));
    expect(readBundle(files).errors.some((error) => error.code === 'bad_path')).toBe(true);
  });

  it('refuses a file that is not valid UTF-8 text', () => {
    const files = goodBundle();
    files.set('skills/coverage/binary.bin', new Uint8Array([0xff, 0xfe, 0x00, 0x61]));
    const read = readBundle(files);
    expect(read.errors).toContainEqual({ code: 'not_text', path: 'skills/coverage/binary.bin' });
  });

  it('refuses a bundle over the 2 MB decompressed cap', () => {
    const files = goodBundle();
    files.set('README.md', new Uint8Array(2 * 1024 * 1024).fill(0x61));
    const read = readBundle(files);
    expect(read.errors.some((error) => error.code === 'too_large')).toBe(true);
  });

  it('refuses more than 50 skills', () => {
    const files = goodBundle();
    files.delete('skills/coverage/SKILL.md');
    for (let index = 0; index < 51; index += 1) {
      files.set(`skills/s${index}/SKILL.md`, text(SKILL_MD.replace('name: coverage', `name: s${index}`)));
    }
    const read = readBundle(files);
    expect(read.errors.some((error) => error.code === 'too_large' && error.limit.includes('50 skills'))).toBe(true);
  });

  it('reads each skill with the project skill reader, so a bad one is refused in its words', () => {
    const files = goodBundle();
    files.set('skills/coverage/SKILL.md', text('no front matter here'));
    const read = readBundle(files);
    expect(read.errors.some((error) => error.code === 'bad_skill')).toBe(true);
  });

  it('honours caotang.minVersion: an older build refuses with the version it needs', () => {
    const files = goodBundle();
    const manifest = JSON.parse(MANIFEST);
    manifest.caotang = { minVersion: '2.0.0' };
    files.set('manifest.json', text(JSON.stringify(manifest)));
    expect(readBundle(files, { caotangVersion: '1.4.0' }).errors).toContainEqual({ code: 'needs_newer_caotang', minVersion: '2.0.0' });
    expect(readBundle(files, { caotangVersion: '2.0.0' }).errors).toEqual([]);
  });

  it('refuses a bundle whose pin is on the shipped known-bad list, with the reason', () => {
    const good = readBundle(goodBundle()).bundle!;
    const read = readBundle(goodBundle(), { knownBad: [{ pin: good.pin, reason: 'withdrawn: copies text it has no right to' }] });
    expect(read.bundle).toBeUndefined();
    expect(read.errors).toContainEqual({ code: 'known_bad', reason: 'withdrawn: copies text it has no right to' });
  });

  it('refuses a file the bundle shape does not know', () => {
    const files = goodBundle();
    files.set('payload.js', text('alert(1)'));
    const read = readBundle(files);
    expect(read.errors.some((error) => error.code === 'bad_path' && error.path === 'payload.js')).toBe(true);
  });

  it('carries the parts a Claude plugin import skipped, named with their reasons', () => {
    const read = readBundle(goodBundle(), { source: 'claude-plugin', skipped: [{ path: 'agents/reviewer.md', why: 'agents are not imported' }] });
    expect(read.bundle!.source).toBe('claude-plugin');
    expect(read.bundle!.skipped).toEqual([{ path: 'agents/reviewer.md', why: 'agents are not imported' }]);
  });
});

describe('readManifest', () => {
  it('refuses a prototype-pollution key by name', () => {
    const read = readManifest('{"manifestVersion":1,"name":"x","version":"1.0.0","title":"t","description":"d","permissions":[],"__proto__":{}}');
    expect(read.errors.some((message) => message.includes('__proto__'))).toBe(true);
  });
});

describe('the install card model', () => {
  it('summarises plainly, then carries the whole bundle as plain text', () => {
    const files = goodBundle();
    const bundle = readBundle(files).bundle!;
    const texts = new Map([...files.entries()].map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]));
    const card = installCard(bundle, texts);
    expect(card.summary).toBe('1 skill, 1 suggested MCP server; asks for: skills, mcp');
    expect(card.parts.map((part) => part.title)).toEqual(['manifest.json', 'README.md', 'skills/coverage/SKILL.md', 'mcp.json']);
    expect(card.parts.find((part) => part.title === 'skills/coverage/SKILL.md')!.text).toContain('turning points');
    expect(card.unusedPermissions).toEqual([]);
  });

  it('names a declared permission no part uses as unused', () => {
    const files = goodBundle();
    files.delete('mcp.json');
    const bundle = readBundle(files).bundle!;
    const texts = new Map([...files.entries()].map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]));
    expect(installCard(bundle, texts).unusedPermissions).toEqual(['mcp']);
  });

  it('the update diff names added, removed and changed files, and a downgrade', () => {
    const before = new Map([['a.md', 'one'], ['b.md', 'two']]);
    const after = new Map([['b.md', 'TWO'], ['c.md', 'three']]);
    const files = goodBundle();
    const bundle = readBundle(files).bundle!;
    const older = { ...bundle, manifest: { ...bundle.manifest, version: '1.2.0' } };
    const newer = { ...bundle, manifest: { ...bundle.manifest, version: '1.1.0' } };
    const diff = updateDiff(older, newer, before, after);
    expect(diff.added).toEqual(['c.md']);
    expect(diff.removed).toEqual(['a.md']);
    expect(diff.changed).toEqual(['b.md']);
    expect(diff.downgrade).toBe(true);
  });
});

describe('known-bad', () => {
  it('matches a pin exactly, or a name-and-version pair', () => {
    const list = [{ pin: 'abc', reason: 'one' }, { name: 'pack', version: '1.0.0', reason: 'two' }];
    expect(knownBadMatch(list, 'abc', 'other', '9.9.9')?.reason).toBe('one');
    expect(knownBadMatch(list, 'def', 'pack', '1.0.0')?.reason).toBe('two');
    expect(knownBadMatch(list, 'def', 'pack', '1.0.1')).toBeUndefined();
  });
});

describe('compareSemver', () => {
  it('orders numerically, not lexically', () => {
    expect(compareSemver('1.10.0', '1.9.0')).toBeGreaterThan(0);
    expect(compareSemver('1.0.0', '1.0.0')).toBe(0);
    expect(compareSemver('0.9.9', '1.0.0')).toBeLessThan(0);
  });
});

describe('the package never evaluates bundle content', () => {
  it('has no eval, no new Function, no dynamic import and no Worker in its source', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const dir = fileURLToPath(new URL('../src/', import.meta.url));
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.ts')) continue;
      const source = readFileSync(join(dir, file), 'utf8');
      expect(source, file).not.toMatch(/\beval\s*\(/);
      expect(source, file).not.toContain('new Function');
      expect(source, file).not.toMatch(/\bimport\s*\(/);
      expect(source, file).not.toContain('Worker');
    }
  });
});
