/**
 * THIRD-PARTY-NOTICES.md is generated from the lockfile (tools/third-party-notices.mjs), and the MCP bundle ships a copy of
 * it. A committed copy that no longer matches the production tree names the wrong packages, so this guard regenerates the
 * document and compares. When it fails, run `node tools/third-party-notices.mjs --write` and commit the result.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  BUNDLED_ASSETS,
  bundledAssetNotices,
  describePackage,
  externalPackages,
  ELECTED_LICENSES,
  generateNotices,
  NOTICES_FILE,
  renderNotices,
  runtimeNoticesFor,
} from '../../../tools/third-party-notices.mjs';

const repoRoot = resolve(__dirname, '../../..');

describe('THIRD-PARTY-NOTICES.md', () => {
  it('is the document the generator writes from the lockfile, so it cannot drift from what ships', () => {
    const committed = readFileSync(resolve(repoRoot, NOTICES_FILE), 'utf8').replace(/\r\n/g, '\n');
    const generated = generateNotices({ root: repoRoot });
    // Control: the generator found packages. An empty tree would make both sides agree on nothing.
    const count = Number(/^## Packages \((\d+)\)$/m.exec(generated)?.[1]);
    expect(count).toBeGreaterThan(100);
    expect(committed, 'run `node tools/third-party-notices.mjs --write` and commit the result').toBe(generated);
  }, 120_000);

  // hash.js 1.1.7 and isarray 1.0.0 ship no license file; their READMEs carry the license, and its copyright line must
  // travel with the copy. The overrides are keyed by name@version, so a bare fixture directory exercises the same path
  // whether or not the package sits in the current dependency tree.
  it.each([
    ['hash.js', '1.1.7', 'Copyright Fedor Indutny, 2014.'],
    ['isarray', '1.0.0', 'Copyright (c) 2013 Julian Gruber'],
  ])('carries the README license section of %s@%s with its copyright line', (name, version, copyright) => {
    const path = mkdtempSync(join(tmpdir(), `notices-${name}-`));
    try {
      writeFileSync(join(path, 'package.json'), JSON.stringify({ name, version, license: 'MIT' }));
      const described = describePackage({ name, version, path });
      expect(described.files).toHaveLength(1);
      expect(described.files[0]?.name).toBe('README (licence section)');
      expect(described.files[0]?.text).toContain(copyright);
      expect(described.files[0]?.text).toContain('Permission is hereby granted, free of charge');
      // The rendered document carries it under the package's own heading.
      const rendered = renderNotices([described]);
      expect(rendered).toContain(`### ${name}@${version}`);
      expect(rendered).toContain(copyright);
      expect(rendered).not.toContain('This package ships no license file.');
    } finally {
      rmSync(path, { recursive: true, force: true });
    }
  });

  it('names only bundled files that exist, each where the notices say it ships', () => {
    expect(BUNDLED_ASSETS.length).toBeGreaterThan(0);
    for (const asset of BUNDLED_ASSETS) expect(existsSync(resolve(repoRoot, asset.shippedAs)), asset.shippedAs).toBe(true);
    const rendered = renderNotices([], { filters: [], assets: bundledAssetNotices(repoRoot) });
    for (const asset of BUNDLED_ASSETS) expect(rendered).toContain(`Shipped as \`${asset.shippedAs}\``);
    const [first] = BUNDLED_ASSETS;
    if (first === undefined) throw new Error('no bundled asset');
    // A moved or renamed file stops the generator, as a missing license file does, rather than leaving a stale line.
    const moved = { ...first, shippedAs: first.shippedAs.replace(/[^/]+$/, 'renamed-font.otf') };
    expect(() => bundledAssetNotices(repoRoot, [moved])).toThrow(`is shipped as ${moved.shippedAs}, which does not exist`);
  });

  it('carries the CJK font copyright holder and Reserved Font Name, which the OFL requires in each copy', () => {
    for (const text of [
      readFileSync(resolve(repoRoot, 'vendor/noto-sans-cjk/LICENSE'), 'utf8'),
      readFileSync(resolve(repoRoot, NOTICES_FILE), 'utf8'),
    ]) {
      expect(text).toContain("Copyright 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'.");
    }
  });

  it('leaves jszip elected under MIT', () => {
    expect(ELECTED_LICENSES.jszip).toBe('MIT');
  });

  it('leaves an optional package out when its platform package is not installed', () => {
    const path = mkdtempSync(join(tmpdir(), 'notices-optional-'));
    try {
      writeFileSync(join(path, 'package.json'), JSON.stringify({ name: 'present', version: '1.0.0', license: 'MIT', optionalDependencies: { 'present-linux-arm64': '1.0.0' } }));
      const tree = [
        {
          dependencies: {
            present: {
              version: '1.0.0',
              path,
              dependencies: { 'present-linux-arm64': { version: '1.0.0', path: join(path, 'not-installed') } },
            },
          },
        },
      ];
      expect(externalPackages(tree).map((entry) => entry.name)).toEqual(['present']);
    } finally {
      rmSync(path, { recursive: true, force: true });
    }
  });

  // pnpm installs only the host's build of a package published once per platform, and lists the others as absent. The committed
  // copy is compared on Linux and on Windows, so every host has to name the same one.
  it.each(['linux-x64-gnu', 'linux-arm64-musl', 'win32-x64-msvc', 'darwin-arm64'])('names a platform package by its Linux x64 build on a %s host', (host) => {
    const path = mkdtempSync(join(tmpdir(), 'notices-platform-'));
    try {
      const builds = ['darwin-arm64', 'linux-arm64-musl', 'linux-x64-gnu', 'linux-x64-musl', 'win32-x64-msvc'].map((platform) => `canvas-${platform}`);
      const installed = join(path, host);
      mkdirSync(installed);
      writeFileSync(join(path, 'package.json'), JSON.stringify({ name: 'canvas', version: '1.0.0', optionalDependencies: Object.fromEntries(builds.map((name) => [name, '1.0.0'])) }));
      writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: `canvas-${host}`, version: '1.0.0', license: 'MIT' }));
      const children = Object.fromEntries(builds.map((name) => [name, { version: '1.0.0', path: name === `canvas-${host}` ? installed : join(path, 'absent', name) }]));
      const listed = externalPackages([{ dependencies: { canvas: { version: '1.0.0', path, dependencies: children } } }]);
      expect(listed.map((entry) => entry.name)).toEqual(['canvas', 'canvas-linux-x64-gnu']);
      expect(listed[1]?.path).toBe(installed);
    } finally {
      rmSync(path, { recursive: true, force: true });
    }
  });

  it('keeps the name of a platform package that has no Linux x64 build beside it', () => {
    const path = mkdtempSync(join(tmpdir(), 'notices-platform-only-'));
    try {
      writeFileSync(join(path, 'package.json'), JSON.stringify({ name: 'watch', version: '1.0.0', optionalDependencies: { 'watch-darwin-arm64': '1.0.0', 'other-linux-x64': '1.0.0' } }));
      const children = { 'watch-darwin-arm64': { version: '1.0.0', path }, 'other-linux-x64': { version: '1.0.0', path: join(path, 'absent') } };
      const listed = externalPackages([{ dependencies: { watch: { version: '1.0.0', path, dependencies: children } } }]);
      expect(listed.map((entry) => entry.name)).toEqual(['watch', 'watch-darwin-arm64']);
    } finally {
      rmSync(path, { recursive: true, force: true });
    }
  });

  // The Android app links the AndroidX libraries, which no lockfile lists (mobile.md §3). The web build's copy of the notices
  // must not name a library it does not contain, and the Android copy must carry the licence text with the copyright line.
  it('carries the Android libraries only in a document generated for the mobile package', () => {
    expect(runtimeNoticesFor(repoRoot, ['./apps/desktop']).map((entry) => entry.name)).not.toContain('AndroidX (Jetpack)');
    expect(runtimeNoticesFor(repoRoot, ['./apps/desktop']).map((entry) => entry.name)).toContain('Electron');
    expect(runtimeNoticesFor(repoRoot, ['./mobile']).map((entry) => entry.name)).not.toContain('Electron');
    const mobile = runtimeNoticesFor(repoRoot, ['./apps/desktop', './mobile']);
    const android = mobile.find((entry) => entry.name === 'AndroidX (Jetpack)');
    expect(android?.license).toBe('Apache-2.0');
    expect(android?.text).toContain('Copyright (C) The Android Open Source Project');
    expect(android?.text).toContain('Apache License');
  });
});
