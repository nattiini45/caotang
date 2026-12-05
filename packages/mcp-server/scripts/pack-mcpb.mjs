#!/usr/bin/env node
/* global process */
// The root lint config gives Node globals to tools/ and to TypeScript only. This script runs under Node and reads `process`,
// so it names that global here rather than widening the config for one file.
/**
 * Packs the MCP server as an MCPB bundle, `dist/caotang-mcp-<version>.mcpb` (extensibility.md §9: the `.mcpb` bundle is the
 * one-click install for a host that reads the format, and it runs the server over stdio, so the host's own process boundary
 * stands in for the bearer token).
 *
 * Run it as `pnpm --filter @caotang/mcp-server run pack`, which builds `dist/caotang-mcp.mjs` first. The bare `pack` is pnpm's own
 * tarball command, and it would never reach this script.
 *
 * The steps, each of which stops the pack when it fails:
 *  1. Stage `dist/mcpb/`: `server/caotang-mcp.mjs` (the built bundle), `server/fonts/` (the CJK, emoji, Arabic, Hebrew and ten Indic fonts
 *     both PDFs set text in: `@caotang/font-noto-cjk`, `@caotang/font-noto-emoji`, `@caotang/font-noto-arabic`,
 *     `@caotang/font-noto-hebrew`, `@caotang/font-noto-devanagari` and the nine `@caotang/font-noto-<script>` packages, staged as `NotoSansMonoCJKsc-Regular.woff`,
 *     `NotoSansMonoCJKsc-Regular-common.woff`, `NotoSansMonoCJKsc-Bold.woff`, `NotoSansMonoCJKsc-Bold-common.woff` (the CJK font's Bold, for bold places of the contact sheet), `NotoEmoji-Regular.woff`, `NotoEmoji-Regular-common.woff`, `NotoColorEmoji.bin` (the colour emoji, `@caotang/font-noto-color-emoji`), `NotoSansArabic-Regular.ttf`, `NotoSansHebrew-Regular.ttf` and `NotoSansDevanagari-Regular.ttf`, where the Node loaders look first, packages/pdf-fonts/src/node-loader.ts),
 *     `server/webp_dec.wasm` (the WebP decoder of `@jsquash/webp`, beside the bundle, where the contact sheet's transcoder looks first,
 *     packages/exporter/src/picture-transcoder-node.ts), `manifest.json`,
 *     `THIRD-PARTY-NOTICES.md` for this bundle's production dependencies (tools/third-party-notices.mjs), and the repository's
 *     LICENSE.
 *  2. Check the manifest against what the bundle is: the version, the Node runtime, the entry point, the settings the arguments read, and the
 *     write switch. Writes are not put on the command line, because a bundle cannot pass a flag conditionally; the manifest
 *     sets `CAOTANG_MCP_ALLOW_WRITES` from the user's "Allow changes" setting instead.
 *  3. Validate the manifest with the MCPB CLI this package pins (`@anthropic-ai/mcpb`).
 *  4. Pack the staged folder with that CLI, and read the result back with its `info` command.
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = resolve(PACKAGE_DIR, '..', '..');

/** The bundle's file names inside the archive. The manifest's entry point must be one of them. */
export const BUNDLE_ENTRY = 'server/caotang-mcp.mjs';
export const BUNDLE_MANIFEST = 'manifest.json';
export const BUNDLE_NOTICES = 'THIRD-PARTY-NOTICES.md';
export const BUNDLE_LICENSE = 'LICENSE';
/**
 * The citation style set: the six styles and the two locale files, each staged under `server/csl/<path>` so the reader's first place
 * finds it (`@caotang/csl/node`).
 */
export const STYLE_FILES = [
  'styles/apa.csl',
  'styles/chicago-author-date.csl',
  'styles/chicago-notes-bibliography.csl',
  'styles/din-1505-2.csl',
  'styles/harvard-cite-them-right.csl',
  'styles/oscola.csl',
  'styles/locales/locales-en-US.xml',
  'styles/locales/locales-de-DE.xml',
];

/** The folder of the PDF fallback fonts, beside the server bundle. */
export const BUNDLE_FONTS = 'server/fonts';
/** The folder of the files the server reads beside its bundle: the WebP decoder. */
export const BUNDLE_SERVER = 'server';

/**
 * How long one MCPB CLI call may take before it is called stalled. Validating, packing and reading a bundle of this size takes
 * a fraction of a second; the ceiling exists so a child that never answers leaves a line naming it instead of a silent step.
 */
const MCPB_TIMEOUT_MS = 120_000;

/**
 * The V8 switches every MCPB CLI child runs under.
 *
 * `pack` ends with `process.exit(0)` the instant its synchronous deflate of the bundle returns, and V8 compiles in the
 * background by default: when a compile job is still allocating at that instant it parks in V8's collection barrier, which
 * only the main thread can serve, while the main thread is inside `process.exit` joining the platform's worker threads. The
 * two wait on each other, so the child never exits — after writing and printing the whole archive. It was one `pack` in six
 * and only ever `pack`, because it is the one command that follows seconds of deflate with an immediate exit; `validate` and
 * `info` do no such work. Compiling on the main thread leaves no job for the exit to wait on, so the child stops when it says
 * it has.
 */
export const MCPB_NODE_FLAGS = Object.freeze(['--single-threaded']);

/** The one switch a manifest must carry for writes: the setting it reads, and the variable it sets from it. */
export const WRITE_SETTING = 'allow_writes';
export const WRITE_VARIABLE = 'CAOTANG_MCP_ALLOW_WRITES';
export const DIRECT_WRITE_SETTING = 'allow_direct_writes';
export const DIRECT_WRITE_VARIABLE = 'CAOTANG_MCP_ALLOW_DIRECT_WRITES';

/**
 * Every problem with a manifest for this bundle. An empty list means the manifest is one the bundle can run from. The
 * checks are the ones a wrong manifest would fail at install time, so they run here before the CLI sees the file.
 *
 * @param {unknown} manifest the parsed manifest.json
 * @param {{ version: string; files: readonly string[]; nodeRange?: string }} bundle the version the package declares, the files staged,
 *   and the Node range the repository supports (when the check should hold the manifest to it)
 * @returns {string[]}
 */
export function manifestProblems(manifest, bundle) {
  const problems = [];
  if (!isRecord(manifest)) return ['the manifest is not a JSON object'];
  if (manifest['manifest_version'] !== '0.3') problems.push('manifest_version must be "0.3"');
  if (manifest['name'] !== 'caotang-mcp') problems.push('name must be "caotang-mcp"');
  if (manifest['version'] !== bundle.version) {
    problems.push(`version is ${JSON.stringify(manifest['version'])}, but the package is ${bundle.version}`);
  }
  if (!isRecord(manifest['author']) || typeof manifest['author']['name'] !== 'string') problems.push('author.name is required');

  const compatibility = isRecord(manifest['compatibility']) ? manifest['compatibility'] : undefined;
  const runtimes = compatibility === undefined ? undefined : isRecord(compatibility['runtimes']) ? compatibility['runtimes'] : undefined;
  const node = runtimes === undefined ? undefined : runtimes['node'];
  if (typeof node !== 'string' || node.trim() === '') {
    problems.push('compatibility.runtimes.node is required: a host needs to know which Node version runs this server');
  } else if (bundle.nodeRange !== undefined && node !== bundle.nodeRange) {
    problems.push(`compatibility.runtimes.node is ${JSON.stringify(node)}, but the repository supports ${bundle.nodeRange}`);
  }

  const server = isRecord(manifest['server']) ? manifest['server'] : undefined;
  if (server === undefined) return [...problems, 'server is required'];
  if (server['type'] !== 'node') problems.push('server.type must be "node"');
  if (server['entry_point'] !== BUNDLE_ENTRY) problems.push(`server.entry_point must be "${BUNDLE_ENTRY}"`);
  if (typeof server['entry_point'] === 'string' && !bundle.files.includes(server['entry_point'])) {
    problems.push(`the bundle does not contain ${server['entry_point']}`);
  }

  const config = isRecord(server['mcp_config']) ? server['mcp_config'] : undefined;
  if (config === undefined || typeof config['command'] !== 'string') return [...problems, 'server.mcp_config.command is required'];
  const args = Array.isArray(config['args']) ? config['args'].filter((arg) => typeof arg === 'string') : [];
  if (!args.includes('serve') || !args.includes('--stdio')) problems.push('server.mcp_config.args must run "serve --stdio"');
  if (!args.includes('--project') || !args.includes('${user_config.project_folder}')) {
    problems.push('server.mcp_config.args must pass --project ${user_config.project_folder}');
  }
  if (args.includes('--allow-writes')) {
    problems.push('--allow-writes must not be fixed in args: writes are set by the user, through the environment variable');
  }
  const env = isRecord(config['env']) ? config['env'] : {};
  if (env[WRITE_VARIABLE] !== `\${user_config.${WRITE_SETTING}}`) {
    problems.push(`server.mcp_config.env.${WRITE_VARIABLE} must be "\${user_config.${WRITE_SETTING}}"`);
  }
  if (env[DIRECT_WRITE_VARIABLE] !== `\${user_config.${DIRECT_WRITE_SETTING}}`) {
    problems.push(`server.mcp_config.env.${DIRECT_WRITE_VARIABLE} must be "\${user_config.${DIRECT_WRITE_SETTING}}"`);
  }

  const settings = isRecord(manifest['user_config']) ? manifest['user_config'] : {};
  const writes = isRecord(settings[WRITE_SETTING]) ? settings[WRITE_SETTING] : undefined;
  if (writes === undefined) {
    problems.push(`user_config.${WRITE_SETTING} is required, so that writes are a setting the user chooses`);
  } else {
    if (writes['type'] !== 'boolean') problems.push(`user_config.${WRITE_SETTING}.type must be "boolean"`);
    if (writes['default'] !== false) problems.push(`user_config.${WRITE_SETTING}.default must be false: read-only until the user turns writes on`);
    if (writes['required'] === true) problems.push(`user_config.${WRITE_SETTING} must not be required`);
  }
  const directWrites = isRecord(settings[DIRECT_WRITE_SETTING]) ? settings[DIRECT_WRITE_SETTING] : undefined;
  if (directWrites === undefined) {
    problems.push(`user_config.${DIRECT_WRITE_SETTING} is required, so that direct writes are a setting the user deliberately chooses`);
  } else {
    if (directWrites['type'] !== 'boolean') problems.push(`user_config.${DIRECT_WRITE_SETTING}.type must be "boolean"`);
    if (directWrites['default'] !== false) problems.push(`user_config.${DIRECT_WRITE_SETTING}.default must be false: writes stage in an agent session until the user turns direct writes on`);
    if (directWrites['required'] === true) problems.push(`user_config.${DIRECT_WRITE_SETTING} must not be required`);
  }
  if (!isRecord(settings['project_folder']) || settings['project_folder']['type'] !== 'directory') {
    problems.push('user_config.project_folder must be a directory setting');
  }
  return problems;
}

/**
 * Writes the staged bundle folder. The bundle and the notices are copied in; the manifest is checked before it is copied,
 * so a wrong manifest never reaches the staging folder.
 *
 * @param {{ outDir: string; serverBundle: string; manifestPath: string; version: string; notices: string; license: string; fonts?: readonly string[]; serverFiles?: readonly string[]; styleFiles?: readonly string[]; nodeRange?: string }} input
 * @returns {{ staging: string; files: string[] }}
 */
export function stageBundle(input) {
  const manifest = JSON.parse(readFileSync(input.manifestPath, 'utf8'));
  const problems = manifestProblems(manifest, { version: input.version, files: [BUNDLE_ENTRY, BUNDLE_MANIFEST], nodeRange: input.nodeRange });
  if (problems.length > 0) throw new Error(`the manifest is not valid for this bundle:\n  - ${problems.join('\n  - ')}`);

  const staging = join(input.outDir, 'mcpb');
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(join(staging, 'server'), { recursive: true });
  copyFileSync(input.serverBundle, join(staging, BUNDLE_ENTRY));
  copyFileSync(input.manifestPath, join(staging, BUNDLE_MANIFEST));
  writeFileSync(join(staging, BUNDLE_NOTICES), input.notices);
  copyFileSync(input.license, join(staging, BUNDLE_LICENSE));
  const files = [BUNDLE_ENTRY, BUNDLE_MANIFEST, BUNDLE_NOTICES, BUNDLE_LICENSE];
  // The PDFs' fallback fonts, each under its own name.
  for (const font of input.fonts ?? []) {
    const staged = `${BUNDLE_FONTS}/${basename(font)}`;
    mkdirSync(join(staging, BUNDLE_FONTS), { recursive: true });
    copyFileSync(font, join(staging, staged));
    files.push(staged);
  }
  // The citation style set, under the paths its reader asks for: `server/csl/styles/apa.csl`.
  for (const file of input.styleFiles ?? []) {
    // The path the reader asks for, under `server/csl/`: a file the set's own folder holds keeps its subpath
    // (`styles/locales/locales-en-US.xml`), and anything else is staged by its name.
    const normalized = file.replaceAll('\\', '/');
    const at = normalized.lastIndexOf('/styles/');
    const relative = at === -1 ? basename(normalized) : normalized.slice(at + '/styles/'.length);
    const staged = `${BUNDLE_SERVER}/csl/styles/${relative}`;
    mkdirSync(dirname(join(staging, staged)), { recursive: true });
    copyFileSync(file, join(staging, staged));
    files.push(staged);
  }
  // The files the server reads beside its bundle, each under its own name.
  for (const file of input.serverFiles ?? []) {
    const staged = `${BUNDLE_SERVER}/${basename(file)}`;
    copyFileSync(file, join(staging, staged));
    files.push(staged);
  }
  return { staging, files };
}

/**
 * Where the pinned MCPB CLI's entry point is, in this package's own dependencies. The package does not export its
 * `package.json`, so the path is the one its `bin` entry names, and a missing install is reported as such.
 */
export function mcpbCliPath(packageDir = PACKAGE_DIR) {
  const cli = join(packageDir, 'node_modules', '@anthropic-ai', 'mcpb', 'dist', 'cli', 'cli.js');
  if (!existsSync(cli)) throw new Error(`the MCPB CLI is not installed at ${cli}: run pnpm install`);
  return cli;
}

/** Runs the MCPB CLI with the given arguments. A non-zero exit or a stall throws with what the CLI printed. */
export function runMcpb(args, options = {}) {
  const cli = options.cli ?? mcpbCliPath();
  const started = Date.now();
  // The CLI's own stdin is closed, never inherited: a child that reads it would otherwise wait for a terminal that a factory
  // step does not have. The ceiling turns a stall into a line that names the command and what it printed. The switches keep
  // the child's own exit from waiting on a compile job it started in the background (MCPB_NODE_FLAGS).
  const timeout = options.timeoutMs ?? MCPB_TIMEOUT_MS;
  const result = spawnSync(process.execPath, [...MCPB_NODE_FLAGS, cli, ...args], {
    encoding: 'utf8',
    cwd: options.cwd ?? PACKAGE_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
    killSignal: 'SIGKILL',
  });
  if (result.error !== undefined || result.status !== 0) {
    const took =
      result.error?.code === 'ETIMEDOUT'
        ? ` did not answer within ${timeout / 1000} s`
        : ` exited ${String(result.status)}`;
    throw new Error(`mcpb ${args.join(' ')}${took} after ${((Date.now() - started) / 1000).toFixed(1)} s:\n${result.stdout ?? ''}${result.stderr ?? ''}`.trimEnd());
  }
  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

/**
 * The whole pack: stage, validate and pack. Returns the path of the bundle and what `mcpb info` reported. `notices` is the
 * text of THIRD-PARTY-NOTICES.md for this bundle; the CLI passes the generated one.
 */
export function packBundle(input) {
  const { staging } = stageBundle(input);
  runMcpb(['validate', join(staging, BUNDLE_MANIFEST)], input.mcpb === undefined ? {} : { cli: input.mcpb });
  const output = join(input.outDir, `caotang-mcp-${input.version}.mcpb`);
  rmSync(output, { force: true });
  runMcpb(['pack', staging, output], input.mcpb === undefined ? {} : { cli: input.mcpb });
  if (!existsSync(output) || statSync(output).size === 0) throw new Error(`the pack did not write ${output}`);
  const info = runMcpb(['info', output], input.mcpb === undefined ? {} : { cli: input.mcpb });
  return { bundle: output, info };
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The Node range the repository supports, when its root package.json can be read beside this package. */
function supportedNodeRange() {
  try {
    const root = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
    return typeof root?.engines?.node === 'string' ? root.engines.node : undefined;
  } catch {
    return undefined;
  }
}

/** One line per phase on stderr, so a step that never finishes still says how far it got. */
function phase(what) {
  process.stderr.write(`pack-mcpb: ${what}\n`);
}

async function main() {
  const { version } = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'));
  const outDir = join(PACKAGE_DIR, 'dist');
  const manifestPath = join(PACKAGE_DIR, BUNDLE_MANIFEST);
  const nodeRange = supportedNodeRange();
  // The manifest is checked before the build is looked for, so a manifest a host cannot run from is refused in its own words.
  const problems = manifestProblems(JSON.parse(readFileSync(manifestPath, 'utf8')), {
    version,
    files: [BUNDLE_ENTRY, BUNDLE_MANIFEST],
    nodeRange,
  });
  if (problems.length > 0) throw new Error(`the manifest is not valid for this bundle:\n  - ${problems.join('\n  - ')}`);
  const serverBundle = join(outDir, 'caotang-mcp.mjs');
  if (!existsSync(serverBundle)) {
    throw new Error(`${serverBundle} is missing: run the bundle build first (pnpm --filter @caotang/mcp-server build)`);
  }
  phase('listing the production tree for the notices');
  const { generateNotices } = await import('../../../tools/third-party-notices.mjs');
  const notices = generateNotices({ root: REPO_ROOT, filters: ['./packages/mcp-server'] });
  phase('staging, validating, packing and reading the bundle');
  const result = packBundle({
    outDir,
    serverBundle,
    manifestPath,
    version,
    nodeRange,
    notices,
    license: join(REPO_ROOT, 'LICENSE'),
    serverFiles: [createRequire(import.meta.url).resolve('@jsquash/webp/codec/dec/webp_dec.wasm')],
    // The citation style set (csl.md §14) under its own folder, where `@caotang/csl/node` reads it from first. The styles and locale
    // files are CC BY-SA 3.0 data and their attribution is in the bundle's notices, which the packed manifest carries.
    styleFiles: STYLE_FILES.map((path) => createRequire(import.meta.url).resolve(`@caotang/csl/${path}`)),
    fonts: [
      createRequire(import.meta.url).resolve('@caotang/font-noto-cjk/NotoSansMonoCJKsc-Regular.woff'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-cjk/NotoSansMonoCJKsc-Regular-common.woff'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-cjk/NotoSansMonoCJKsc-Bold.woff'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-cjk/NotoSansMonoCJKsc-Bold-common.woff'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-emoji/NotoEmoji-Regular.woff'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-emoji/NotoEmoji-Regular-common.woff'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-color-emoji/NotoColorEmoji.bin'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-arabic/NotoSansArabic-Regular.ttf'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-hebrew/NotoSansHebrew-Regular.ttf'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-devanagari/NotoSansDevanagari-Regular.ttf'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-bengali/NotoSansBengali-Regular.ttf'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-gurmukhi/NotoSansGurmukhi-Regular.ttf'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-gujarati/NotoSansGujarati-Regular.ttf'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-oriya/NotoSansOriya-Regular.ttf'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-tamil/NotoSansTamil-Regular.ttf'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-telugu/NotoSansTelugu-Regular.ttf'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-kannada/NotoSansKannada-Regular.ttf'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-malayalam/NotoSansMalayalam-Regular.ttf'),
      createRequire(import.meta.url).resolve('@caotang/font-noto-sinhala/NotoSansSinhala-Regular.ttf'),
      ...['ComicNeue-Regular', 'ComicNeue-Italic', 'ComicNeue-Bold', 'ComicNeue-BoldItalic', 'Bangers-Regular'].map((face) =>
        createRequire(import.meta.url).resolve(`@caotang/font-comic-lettering/${face}.woff`),
      ),
    ],
  });
  process.stdout.write(`packed ${result.bundle}\n${result.info}`);
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => {
    process.stderr.write(`pack-mcpb: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
