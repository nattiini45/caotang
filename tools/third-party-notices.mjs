#!/usr/bin/env node
/**
 * THIRD-PARTY-NOTICES.md, generated from the production dependency tree of what Caotang ships.
 *
 * Run: `node tools/third-party-notices.mjs --write` (writes ./THIRD-PARTY-NOTICES.md). The file is not edited by hand: the test in
 * packages/mcp-server/test/third-party-notices.test.ts regenerates it and fails when the committed copy has drifted from the lockfile.
 *
 * What it covers. The shipped artefacts are the desktop build (apps/desktop, Vite into dist/), the MCP server bundle
 * (packages/mcp-server, one file, with its dependencies inlined), the `caotang` command-line bundle (packages/cli, the same) and
 * the Android app (mobile, the Capacitor shell around the same web build). Their production dependencies are read from
 * `pnpm list --prod`, which walks the same lockfile the build uses, so the list cannot name a package the build does not
 * contain. Development tools are not shipped, so they are not listed. Caotang's own packages are MIT, under LICENSE, and
 * are not repeated here, except the workspace packages that hold third-party work under its own license
 * (VENDORED_WORKSPACE_PACKAGES): the Noto Sans Mono CJK, Noto Emoji, Noto Sans Arabic, Noto Sans Hebrew and ten Indic fonts, under the SIL Open Font License, are listed like any
 * other package.
 *
 * Why each license text is kept. MIT and Apache-2.0 both require the copyright notice and the license to travel with
 * copies of the software, and Apache-2.0 also requires a NOTICE file to be carried when the package has one. So each
 * package's own license file is reproduced. A package with no license file whose README carries the license gets that
 * section verbatim (README_LICENSE_OVERRIDES); any other package with no license file says so and names its declared license.
 *
 * Platform packages. A package published once per platform (`@napi-rs/canvas-linux-x64-gnu`, `-win32-x64-msvc`, …) is installed
 * only for the host, so it is named by its Linux x64 build on every host: the committed copy has to be the same everywhere.
 *
 * Windows. pnpm's `.cmd` shim cannot be spawned directly from node on Windows, so the call goes through `cmd /c`.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * How long `pnpm list` may take before the run is called stalled. A healthy listing of this workspace answers in about a
 * second; the ceiling exists so a child that waits on a lock leaves a line in the log instead of an empty step.
 */
const PNPM_TIMEOUT_MS = 120_000;

/** The workspace packages whose production closure ships. Paths are relative to the repository root. */
export const SHIPPED_FILTERS = ['./apps/desktop', './packages/mcp-server', './packages/cli', './mobile'];

/** The file name the notices take, in the repository and beside every build that ships them. */
export const NOTICES_FILE = 'THIRD-PARTY-NOTICES.md';

const LICENSE_FILE = /^(licen[cs]e|copying|notice)([.-][\w.-]*)?$/i;

/**
 * Third-party files that ship inside a Caotang package rather than as a dependency, so the lockfile does not list them. Each
 * names the file it ships as, its license, its source, and the license text kept beside it in the repository (a path from the
 * repository root), which is reproduced in full. The screenplay PDF embeds Courier Prime, or Cousine when the recipe asks for it. The Noto fonts both PDFs fall
 * back to are vendored workspace packages (VENDORED_WORKSPACE_PACKAGES below), so each is listed once (docs/architecture/screenplay.md §5.3).
 */
export const BUNDLED_ASSETS = Object.freeze([
  Object.freeze({
    name: 'Lucide (10 inline shell SVG icons)',
    version: '53fab88ff9d1b48f4704b5b5b560d6b4d560bf4c',
    license: 'ISC',
    repository: 'https://github.com/lucide-icons/lucide',
    shippedAs: 'apps/desktop/src/components/shell/modern/icons.tsx',
    licenseFile: 'site/stages/LICENSE-LUCIDE',
  }),
  Object.freeze({
    name: 'Lucide (9 inline shared SVG icons)',
    version: '53fab88ff9d1b48f4704b5b5b560d6b4d560bf4c',
    license: 'ISC',
    repository: 'https://github.com/lucide-icons/lucide',
    shippedAs: 'apps/desktop/src/components/panel-glyph.tsx',
    licenseFile: 'site/stages/LICENSE-LUCIDE',
  }),
  Object.freeze({
    name: 'Courier Prime Regular (font)',
    version: '3.018',
    license: 'OFL-1.1',
    repository: 'https://github.com/quoteunquoteapps/CourierPrime',
    shippedAs: 'packages/screenplay/src/fonts/courier-prime-regular.ts',
    licenseFile: 'packages/screenplay/src/fonts/OFL.txt',
  }),
  Object.freeze({
    name: 'Cousine Regular (font)',
    version: '1.241',
    license: 'OFL-1.1',
    repository: 'https://github.com/googlefonts/cousine',
    shippedAs: 'packages/screenplay/src/fonts/cousine-regular.ts',
    licenseFile: 'packages/screenplay/src/fonts/OFL-Cousine.txt',
  }),
  // halls.md §8.1, csl.md §14: the six citation styles and the two locale files a compile renders citations with. They ship as data,
  // never as code, and the licence asks for a mention of the CSL project with a link to https://citationstyles.org/ and for the
  // authors' and contributors' listings the style files themselves carry — both of which this entry's own text and the files hold.
  Object.freeze({
    name: 'Citation Style Language styles (APA, Chicago author-date, Chicago notes and bibliography, DIN 1505-2, Cite Them Right Harvard, OSCOLA)',
    version: 'citation-style-language/styles, master at import',
    license: 'CC-BY-SA-3.0',
    repository: 'https://github.com/citation-style-language/styles',
    shippedAs: 'packages/csl/styles/apa.csl',
    licenseFile: 'packages/csl/styles/LICENSE-CC-BY-SA-3.0.txt',
    homePage: 'https://citationstyles.org/',
    note:
      'The files are unmodified copies from the repository, so each one still carries its own `cs:info` block: the style\'s title and ' +
      'the authors and contributors who wrote it, exactly as the licence requires them to be kept.',
  }),
  Object.freeze({
    name: 'Citation Style Language locales (en-US and de-DE term sets)',
    version: 'citation-style-language/locales, master at import',
    license: 'CC-BY-SA-3.0',
    repository: 'https://github.com/citation-style-language/locales',
    shippedAs: 'packages/csl/styles/locales/locales-en-US.xml',
    licenseFile: 'packages/csl/styles/LICENSE-CC-BY-SA-3.0.txt',
    homePage: 'https://citationstyles.org/',
  }),
  Object.freeze({
    name: 'inklewriter-to-ink (Inklewriter JSON to Ink converter)',
    version: 'f62fcfd51d3391ba8ad4c7192778451d9f6769b7',
    license: 'MIT',
    repository: 'https://github.com/inkle/inklewriter-to-ink',
    shippedAs: 'packages/import-inklewriter/src/inklewriter-convert.ts',
    licenseFile: 'packages/import-inklewriter/src/LICENSE-INKLEWRITER',
  }),
]);

/**
 * The runtime every package of Caotang for desktop carries (#401): Electron and the Chromium inside it. Neither is a dependency
 * of the studio's own code — Electron is a development dependency that ships as the application binary — so the lockfile never
 * lists them, and the package root carries their own licence files exactly as Electron publishes them. Chromium's text is the
 * aggregated `LICENSES.chromium.html` (thousands of files' worth); reproducing it here would be a second copy of a file that
 * travels with the binary, so the entry names where it ships instead.
 *
 * The Android app links the AndroidX libraries (mobile.md §3), which no lockfile lists. An entry that names the workspace packages
 * it ships with (`for`) is carried only by a document generated for those packages, so the Android app's copy never names Electron
 * and the web build's copy never names the AndroidX libraries.
 */
export const RUNTIME_NOTICES = Object.freeze([
  Object.freeze({
    name: 'Electron',
    version: '45.4.1',
    license: 'MIT',
    repository: 'https://github.com/electron/electron',
    shipsAs: 'the application binary; LICENSE.electron.txt and LICENSES.chromium.html sit at the root of every Caotang for desktop package (Resources on macOS)',
    licenseFile: 'apps/desktop-shell/LICENSE-ELECTRON',
    for: ['./apps/desktop', './packages/mcp-server', './packages/cli'],
  }),
  Object.freeze({
    name: 'Chromium',
    version: '156.0.8078.100',
    license: 'BSD-3-Clause and others',
    repository: 'https://chromium.googlesource.com/chromium/src/+/main/LICENSE',
    shipsAs: 'inside Electron, as the application binary; its aggregated licence ships beside it as LICENSES.chromium.html',
    licenseNote:
      'Chromium\'s aggregated licence text ships inside every Caotang for desktop package as LICENSES.chromium.html, exactly as Electron publishes it, so it travels with the binary rather than being reproduced here.',
    for: ['./apps/desktop', './packages/mcp-server', './packages/cli'],
  }),
  Object.freeze({
    name: 'AndroidX (Jetpack)',
    version: 'activity 1.13.0, appcompat 1.8.0, browser 1.10.0, coordinatorlayout 1.3.0, core 1.19.1, core-splashscreen 1.2.0, fragment 1.9.1, webkit 1.17.1, window 1.5.1',
    license: 'Apache-2.0',
    repository: 'https://developer.android.com/jetpack',
    shipsAs: 'compiled into the Caotang for Android app, with the AndroidX libraries they pull in, which carry the same licence',
    licenseFile: 'mobile/android/LICENSE-ANDROIDX',
    for: ['./mobile'],
  }),
]);

/**
 * Dual-licensed packages Caotang uses under the permissive side. The notice names the license it is used under, so a
 * reader does not take the GPL side of the declared expression to be an obligation. Each entry is a decision, and it is
 * reviewed when the package changes. `jszip` (MIT OR GPL-3.0-or-later) is used under MIT, through `docx`.
 */
export const ELECTED_LICENSES = Object.freeze({
  jszip: 'MIT',
});

/**
 * Workspace packages that vendor third-party work: they are linked like Caotang's own packages, but carry their own license,
 * so they are listed with it. `@caotang/font-noto-cjk` is Noto Sans Mono CJK SC (OFL-1.1), in vendor/noto-sans-cjk,
 * `@caotang/font-noto-emoji` is Noto Emoji (OFL-1.1), in vendor/noto-emoji, `@caotang/font-noto-color-emoji` is Noto Color Emoji compiled to PDF operators (OFL-1.1), in vendor/noto-color-emoji, `@caotang/font-noto-arabic` is Noto Sans Arabic (OFL-1.1), in
 * vendor/noto-sans-arabic, `@caotang/font-noto-hebrew` is Noto Sans Hebrew (OFL-1.1), in vendor/noto-sans-hebrew, and
 * `@caotang/font-noto-devanagari` is Noto Sans Devanagari (OFL-1.1), in vendor/noto-sans-devanagari. `@caotang/font-comic-lettering`
 * is Comic Neue and Bangers (OFL-1.1, one licence file for each), in vendor/comic-lettering.
 */
export const VENDORED_WORKSPACE_PACKAGES = Object.freeze([
  '@caotang/font-noto-cjk',
  '@caotang/font-noto-emoji',
  '@caotang/font-noto-color-emoji',
  '@caotang/font-noto-arabic',
  '@caotang/font-noto-hebrew',
  '@caotang/font-noto-devanagari',
  '@caotang/font-noto-bengali',
  '@caotang/font-noto-gurmukhi',
  '@caotang/font-noto-gujarati',
  '@caotang/font-noto-oriya',
  '@caotang/font-noto-tamil',
  '@caotang/font-noto-telugu',
  '@caotang/font-noto-kannada',
  '@caotang/font-noto-malayalam',
  '@caotang/font-noto-sinhala',
  '@caotang/font-comic-lettering',
]);

/** The label a notice taken from a README carries in place of a license file name. */
export const README_NOTICE_NAME = 'README (licence section)';

/**
 * Packages whose tarball ships no license file but whose README carries the license, keyed `name@version`. The text is the
 * README's license section copied verbatim (HTML entities included, as the README spells them), so the copyright line
 * travels with the copy as MIT requires. It is used only when the package ships no license file, and an entry is checked
 * again whenever the version changes: a new version gets no override until someone reads its README.
 */
export const README_LICENSE_OVERRIDES = Object.freeze({
  'hash.js@1.1.7': [
    'This software is licensed under the MIT License.',
    '',
    'Copyright Fedor Indutny, 2014.',
    '',
    'Permission is hereby granted, free of charge, to any person obtaining a',
    'copy of this software and associated documentation files (the',
    '"Software"), to deal in the Software without restriction, including',
    'without limitation the rights to use, copy, modify, merge, publish,',
    'distribute, sublicense, and/or sell copies of the Software, and to permit',
    'persons to whom the Software is furnished to do so, subject to the',
    'following conditions:',
    '',
    'The above copyright notice and this permission notice shall be included',
    'in all copies or substantial portions of the Software.',
    '',
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS',
    'OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF',
    'MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN',
    'NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,',
    'DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR',
    'OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE',
    'USE OR OTHER DEALINGS IN THE SOFTWARE.',
  ].join('\n'),
  'isarray@1.0.0': [
    '(MIT)',
    '',
    'Copyright (c) 2013 Julian Gruber &lt;julian@juliangruber.com&gt;',
    '',
    'Permission is hereby granted, free of charge, to any person obtaining a copy of',
    'this software and associated documentation files (the "Software"), to deal in',
    'the Software without restriction, including without limitation the rights to',
    'use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies',
    'of the Software, and to permit persons to whom the Software is furnished to do',
    'so, subject to the following conditions:',
    '',
    'The above copyright notice and this permission notice shall be included in all',
    'copies or substantial portions of the Software.',
    '',
    'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
    'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
    'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
    'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
    'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,',
    'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE',
    'SOFTWARE.',
  ].join('\n'),
});

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** The platform suffix of a package published once per platform, and the builds the notices name it by, in order. */
const PLATFORM_SUFFIX = /(?<=[-/])(?:android|darwin|freebsd|linux|netbsd|openbsd|win32)-[a-z0-9]+(?:-[a-z0-9]+)?$/;
const REFERENCE_PLATFORMS = ['linux-x64-gnu', 'linux-x64'];

/** The name a platform package is listed under: its reference build where the parent declares one beside it, else its own. */
function referenceName(name, declared) {
  if (!PLATFORM_SUFFIX.test(name)) return name;
  return REFERENCE_PLATFORMS.map((platform) => name.replace(PLATFORM_SUFFIX, platform)).find((candidate) => declared.has(candidate)) ?? name;
}

/**
 * The production tree of the given workspace packages, as `pnpm list --json` prints it. `root` is the repository root,
 * where pnpm must run so that `--filter` resolves.
 */
export function listProductionTree(root, filters = SHIPPED_FILTERS) {
  const args = ['list', '--prod', '--depth', 'Infinity', '--json'];
  for (const filter of filters) args.push('--filter', filter);
  const options = { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] };
  const command = process.platform === 'win32' ? 'cmd' : 'pnpm';
  const commandArgs = process.platform === 'win32' ? ['/c', 'pnpm', ...args] : args;
  const result = spawnSync(command, commandArgs, { ...options, timeout: PNPM_TIMEOUT_MS, killSignal: 'SIGTERM' });
  // A stalled pnpm prints nothing on a pipe, so a run that never returns reads as a silent step. The timeout turns it into a
  // line that names the command and shows what the child did say (see docs/decisions.md, "A child that never answers").
  if (result.error !== undefined || result.status !== 0) {
    const took = result.error?.code === 'ETIMEDOUT' ? ` did not answer within ${PNPM_TIMEOUT_MS / 1000} s` : ` exited ${String(result.status)}`;
    throw new Error(`pnpm ${args.join(' ')}${took}:
${result.stdout ?? ''}${result.stderr ?? ''}`.trimEnd());
  }
  return JSON.parse(result.stdout);
}

/**
 * Every external package in the tree, once per name and version, sorted by name then version. Workspace links (`link:`)
 * are Caotang's own packages and are skipped, except a vendored one (VENDORED_WORKSPACE_PACKAGES), which is listed at the
 * version its package.json declares. The `path` of each is the package's directory, where its license file lives. An installed
 * platform build stands in for its reference build (`referenceName`) when that one is not installed, so its `path` is used.
 */
export function externalPackages(tree) {
  const found = new Map();
  const optionalNames = (path) => {
    if (typeof path !== 'string' || !existsSync(join(path, 'package.json'))) return new Set();
    return new Set(Object.keys(JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')).optionalDependencies ?? {}));
  };
  const visit = (dependencies, parentPath, directOptional = false) => {
    const optional = optionalNames(parentPath);
    for (const [name, dependency] of Object.entries(dependencies ?? {})) {
      let version = dependency.version;
      if (typeof version === 'string' && version.startsWith('link:') && VENDORED_WORKSPACE_PACKAGES.includes(name) && typeof dependency.path === 'string') {
        version = JSON.parse(readFileSync(join(dependency.path, 'package.json'), 'utf8')).version;
      }
      // pnpm list names every platform-specific optional dependency, installed or not, as an ordinary child. An uninstalled
      // optional package is not in this build and has no package.json to describe; a missing required dependency still fails there.
      const isOptional = directOptional || optional.has(name);
      const shipped = typeof dependency.path === 'string' && (!isOptional || existsSync(dependency.path));
      if (typeof version === 'string' && !version.startsWith('link:') && shipped) {
        const listed = isOptional ? referenceName(name, optional) : name;
        // An installed reference build describes itself, so the other builds add nothing.
        if (listed === name || !existsSync(dependencies[listed]?.path ?? '')) {
          const listedVersion = listed === name ? version : (dependencies[listed]?.version ?? version);
          const key = `${listed}@${listedVersion}`;
          if (!found.has(key)) found.set(key, { name: listed, version: listedVersion, path: dependency.path });
        }
      }
      visit(dependency.dependencies, dependency.path);
      visit(dependency.optionalDependencies, dependency.path, true);
    }
  };
  for (const project of tree) {
    visit(project.dependencies, project.path);
    visit(project.optionalDependencies, project.path, true);
  }
  return [...found.values()].sort((a, b) => compareText(a.name, b.name) || compareText(a.version, b.version));
}

/** Reads one package's declared license, repository and its license and notice files. */
export function describePackage(record) {
  const manifest = JSON.parse(readFileSync(join(record.path, 'package.json'), 'utf8'));
  const license = licenseOf(manifest);
  const repository = repositoryOf(manifest);
  const files = readdirSync(record.path)
    .filter((entry) => LICENSE_FILE.test(entry) && statSync(join(record.path, entry)).isFile())
    .sort(compareText)
    .map((entry) => ({ name: entry, text: normalizeText(readFileSync(join(record.path, entry), 'utf8')) }));
  const override = README_LICENSE_OVERRIDES[`${record.name}@${record.version}`];
  if (files.length === 0 && override !== undefined) files.push({ name: README_NOTICE_NAME, text: override });
  const elected = ELECTED_LICENSES[record.name];
  const used = elected !== undefined && license.includes(' OR ') ? `${elected} (elected from ${license})` : license;
  return { name: record.name, version: record.version, license: used, repository, files };
}

/** The SPDX-style license a package declares, or `UNKNOWN` when it declares none. */
function licenseOf(manifest) {
  if (typeof manifest.license === 'string') return manifest.license;
  if (isRecord(manifest.license) && typeof manifest.license.type === 'string') return manifest.license.type;
  if (Array.isArray(manifest.licenses)) {
    const types = manifest.licenses.map((item) => (isRecord(item) ? item.type : undefined)).filter((type) => typeof type === 'string');
    if (types.length > 0) return types.join(' OR ');
  }
  return 'UNKNOWN';
}

function repositoryOf(manifest) {
  const repository = typeof manifest.repository === 'string' ? manifest.repository : isRecord(manifest.repository) ? manifest.repository.url : undefined;
  const url = typeof repository === 'string' && repository !== '' ? repository : typeof manifest.homepage === 'string' ? manifest.homepage : '';
  return url.replace(/^git\+/, '').replace(/\.git$/, '').replace(/^git:\/\//, 'https://').replace(/^ssh:\/\/git@/, 'https://');
}

/**
 * The notices document for the given packages. It is deterministic: the same packages and the same license files give the
 * same bytes, on any machine, so a committed copy can be compared with a fresh one.
 */
export function renderNotices(packages, { filters = SHIPPED_FILTERS, assets = [], runtime = [] } = {}) {
  const lines = [];
  lines.push('# Third-party notices');
  lines.push('');
  lines.push(
    'Caotang is MIT-licensed (see LICENSE). The software listed here is third-party code that ships inside the Caotang builds named ' +
      'below. Each entry keeps its own license. Where a package ships a license or notice file, its text is reproduced below in full.',
  );
  lines.push('');
  lines.push(`Generated by \`node tools/third-party-notices.mjs --write\` from the lockfile, for the production dependencies of ${filters.map((filter) => `\`${filter.replace(/^\.\//, '')}\``).join(' and ')}. Do not edit by hand.`);
  lines.push('');
  lines.push(`## Packages (${packages.length})`);
  lines.push('');
  lines.push('| Package | Version | License |');
  lines.push('| --- | --- | --- |');
  for (const pkg of packages) lines.push(`| ${pkg.name} | ${pkg.version} | ${pkg.license} |`);
  lines.push('');
  lines.push('## License texts');
  for (const pkg of packages) {
    lines.push('');
    lines.push(`### ${pkg.name}@${pkg.version}`);
    lines.push('');
    lines.push(`License: ${pkg.license}${pkg.repository === '' ? '' : `. Source: ${pkg.repository}`}`);
    if (pkg.files.length === 0) {
      lines.push('');
      lines.push('This package ships no license file. Its package.json declares the license above.');
      continue;
    }
    for (const file of pkg.files) {
      lines.push('');
      lines.push(`${file.name}:`);
      lines.push('');
      const fence = fenceFor(file.text);
      lines.push(`${fence}text`);
      lines.push(file.text.replace(/\n+$/, ''));
      lines.push(fence);
    }
  }
  if (assets.length > 0) {
    lines.push('');
    lines.push(`## Bundled files (${assets.length})`);
    lines.push('');
    lines.push('These ship inside Caotang\'s own packages, not as dependencies, so the lockfile does not list them.');
    for (const asset of assets) {
      lines.push('');
      lines.push(`### ${asset.name} ${asset.version}`);
      lines.push('');
      // An asset whose licence asks for a specific attribution gets its own sentence under the licence line. The CSL project's
      // licences require "a clear mention of the CSL project and a link to https://citationstyles.org/", and the files keep their
      // authors' and contributors' own listings (halls.md §8.1).
      lines.push(
        asset.homePage === undefined
          ? `License: ${asset.license}. Source: ${asset.repository}. Shipped as \`${asset.shippedAs}\`.`
          : `License: ${asset.license}. Source: ${asset.repository}. Shipped as \`${asset.shippedAs}\`. The Citation Style Language project: ${asset.homePage}.`,
      );
      lines.push('');
      if (asset.note !== undefined) {
        lines.push(asset.note);
        lines.push('');
      }
      const fence = fenceFor(asset.text);
      lines.push(`${fence}text`);
      lines.push(asset.text.replace(/\n+$/, ''));
      lines.push(fence);
    }
  }
  if (runtime.length > 0) {
    lines.push('');
    lines.push('## The runtime');
    lines.push('');
    lines.push('The runtime each build runs on, and the platform libraries compiled into it. Each entry keeps its own licence files.');
    for (const entry of runtime) {
      lines.push('');
      lines.push(`### ${entry.name} ${entry.version}`);
      lines.push('');
      lines.push(`License: ${entry.license}. Source: ${entry.repository}. Ships as ${entry.shipsAs}.`);
      if (entry.text === undefined) {
        lines.push('');
        lines.push(entry.licenseNote);
        continue;
      }
      lines.push('');
      const fence = fenceFor(entry.text);
      lines.push(`${fence}text`);
      lines.push(entry.text.replace(/\n+$/, ''));
      lines.push(fence);
    }
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * The bundled assets with their license texts, read from `root`. Each asset's `shippedAs` file must exist, as its license
 * file must, so the notices never name a file that is not in the repository: a renamed or moved asset fails here.
 */
export function bundledAssetNotices(root = REPO_ROOT, assets = BUNDLED_ASSETS) {
  return assets.map((asset) => {
    if (!existsSync(join(root, asset.shippedAs))) {
      throw new Error(`third-party notices: ${asset.name} is shipped as ${asset.shippedAs}, which does not exist`);
    }
    return { ...asset, text: normalizeText(readFileSync(join(root, asset.licenseFile), 'utf8')) };
  });
}

/**
 * The runtime entries a document for `filters` carries: one that names the packages it ships with (`for`) is left out of any
 * other document, and one that names none is in every document.
 */
export function runtimeNoticesFor(root = REPO_ROOT, filters = SHIPPED_FILTERS) {
  return runtimeNotices(root).filter((entry) => entry.for === undefined || entry.for.some((filter) => filters.includes(filter)));
}

/** Generates the document for the shipped packages in `root`. */
export function generateNotices({ root = REPO_ROOT, filters = SHIPPED_FILTERS } = {}) {
  const packages = externalPackages(listProductionTree(root, filters)).map(describePackage);
  return renderNotices(packages, { filters, assets: bundledAssetNotices(root), runtime: runtimeNoticesFor(root, filters) });
}

/** The runtime entries whose licence text is kept in `root`; an entry without one carries the note instead. */
export function runtimeNotices(root = REPO_ROOT, entries = RUNTIME_NOTICES) {
  return entries.map((entry) => (entry.licenseFile === undefined ? entry : { ...entry, text: normalizeText(readFileSync(join(root, entry.licenseFile), 'utf8')) }));
}

function fenceFor(text) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  return '`'.repeat(longest + 1);
}

function normalizeText(text) {
  // A leading byte-order mark is not part of the license text. The code point is spelt in ASCII, so the source holds no invisible character.
  const bom = String.fromCharCode(0xfeff);
  // Line endings are normalized already; trailing horizontal whitespace is not license content and must not dirty diff checks.
  return (text.startsWith(bom) ? text.slice(1) : text).replace(/\r\n?/g, '\n').replace(/[^\S\n]+(?=\n)/g, '');
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Code-unit order, so the sort does not depend on the locale. */
function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Run directly: `node tools/third-party-notices.mjs [--write]`. With --write the repository copy is replaced; without it the
// document is printed, so a reviewer can diff it.
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const text = generateNotices();
  if (process.argv.includes('--write')) {
    writeFileSync(join(REPO_ROOT, NOTICES_FILE), text);
    process.stdout.write(`wrote ${NOTICES_FILE} (${text.length} characters)\n`);
  } else {
    process.stdout.write(text);
  }
}
