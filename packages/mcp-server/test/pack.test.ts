/**
 * The MCPB bundle. The manifest rules are the ones an install would fail on, so they are checked here before the CLI sees
 * the file; the pack itself runs through the CLI this package pins, and the result is read back through that CLI too.
 */

import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';
import {
  ARABIC_FONT_FILE,
  CJK_BOLD_COMMON_FONT_FILE,
  CJK_BOLD_FONT_FILE,
  CJK_COMMON_FONT_FILE,
  CJK_FONT_FILE,
  COLOUR_EMOJI_FILE,
  DEVANAGARI_FONT_FILE,
  EMOJI_COMMON_FONT_FILE,
  EMOJI_FONT_FILE,
  HEBREW_FONT_FILE,
} from '@caotang/pdf-fonts';
import { NOTO_COLOUR_EMOJI_BYTES } from '../../pdf-fonts/src/coverage/noto-colour-emoji-coverage.js';
import { cjkFontCandidates, emojiFontCandidates } from '@caotang/pdf-fonts/node-loader';
import { styleFileCandidates } from '@caotang/csl/node';
import { WEBP_DECODER_FILE, webpDecoderCandidates } from '@caotang/exporter/picture-transcoder-node';

import {
  BUNDLE_ENTRY,
  BUNDLE_FONTS,
  BUNDLE_SERVER,
  MCPB_NODE_FLAGS,
  manifestProblems,
  mcpbCliPath,
  packBundle,
  runMcpb,
  stageBundle,
} from '../scripts/pack-mcpb.mjs';
import { removeDir, tempDir } from './support.js';

const PACKAGE_DIR = resolve(__dirname, '..');
const REPO_ROOT = resolve(PACKAGE_DIR, '..', '..');
const MANIFEST_PATH = join(PACKAGE_DIR, 'manifest.json');
/** The Node range the repository supports, which the manifest must declare to a host. */
const ROOT_NODE_RANGE = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { engines: { node: string } }).engines.node;
const BUNDLE = { version: '0.1.0', files: [BUNDLE_ENTRY, 'manifest.json'], nodeRange: ROOT_NODE_RANGE };

type Json = Record<string, unknown>;

function realManifest(): Json {
  return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Json;
}

/** The manifest with one edit applied to a fresh copy, so no test changes another's input. */
function edited(change: (manifest: Json) => void): Json {
  const copy = realManifest();
  change(copy);
  return copy;
}

/**
 * A server bundle of varied generated code, so it deflates the way the built one does: one line repeated would compress in a
 * fraction of the time, and the pack's cost is the deflate. The sequence is seeded, so two runs of the test stage the same bytes.
 */
function generatedBundle(bytes: number): string {
  const words = ['compile', 'document', 'binder', 'export', 'scene', 'codex', 'entry', 'project', 'folder', 'selection'];
  let seed = 12345;
  // `Math.imul` keeps the multiply exact in 32 bits: a plain product of a seed near 2^31 is past Number precision, and the
  // rounding would leave the low bits of every later state the same, which used to pick only the odd indices of `words`.
  const next = (): number => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff);
  const lines: string[] = [];
  let size = 0;
  while (size < bytes) {
    const line = `function ${words[next() % words.length]}${next() % 1_000_000}(value) {\n  return ${next() % 1_000_000_000} + "${words[next() % words.length]}";\n}\n`;
    lines.push(line);
    size += line.length;
  }
  return lines.join('');
}

function serverOf(manifest: Json): Json {
  return manifest['server'] as Json;
}

function configOf(manifest: Json): Json {
  return serverOf(manifest)['mcp_config'] as Json;
}

function settingsOf(manifest: Json): Json {
  return manifest['user_config'] as Json;
}

describe('the bundle manifest', () => {
  it('is valid for the bundle it packs: stdio, the project folder, and writes off by default', () => {
    expect(manifestProblems(realManifest(), BUNDLE)).toEqual([]);
  });

  it('says its prompts are generated, because the server builds each from the open project and the manifest has no text for one', () => {
    expect(realManifest()['prompts_generated']).toBe(true);
    expect(realManifest()['prompts']).toBeUndefined();
  });

  it('declares the package version, as the server advertises it', () => {
    const pkg = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')) as { version: string };
    expect(realManifest()['version']).toBe(pkg.version);
  });

  it('declares the Node runtime a host needs, in the range the repository supports', () => {
    const compatibility = realManifest()['compatibility'] as Json;
    expect(compatibility['runtimes']).toEqual({ node: ROOT_NODE_RANGE });
  });

  it('turns writes on from the user’s setting, never on the command line', () => {
    const config = configOf(realManifest());
    expect(config['args']).not.toContain('--allow-writes');
    expect(config['env']).toEqual({
      CAOTANG_MCP_ALLOW_WRITES: '${user_config.allow_writes}',
      CAOTANG_MCP_ALLOW_DIRECT_WRITES: '${user_config.allow_direct_writes}',
    });
    expect(settingsOf(realManifest())['allow_writes']).toMatchObject({ type: 'boolean', default: false, required: false });
    expect(settingsOf(realManifest())['allow_direct_writes']).toMatchObject({ type: 'boolean', default: false, required: false });
  });

  it.each<[string, (manifest: Json) => void, string]>([
    [
      'writes on by default',
      (m) => {
        (settingsOf(m)['allow_writes'] as Json)['default'] = true;
      },
      'default must be false',
    ],
    [
      'writes fixed on the command line',
      (m) => {
        (configOf(m)['args'] as string[]).push('--allow-writes');
      },
      '--allow-writes must not be fixed',
    ],
    [
      'no environment switch for writes',
      (m) => {
        delete configOf(m)['env'];
      },
      'CAOTANG_MCP_ALLOW_WRITES',
    ],
    [
      'no author',
      (m) => {
        delete m['author'];
      },
      'author.name is required',
    ],
    [
      'a version the package does not have',
      (m) => {
        m['version'] = '9.9.9';
      },
      'version is',
    ],
    [
      'an entry point the bundle does not have',
      (m) => {
        serverOf(m)['entry_point'] = 'server/other.mjs';
      },
      'server.entry_point must be',
    ],
    [
      'no stdio transport',
      (m) => {
        (configOf(m)['args'] as string[]).splice(2, 1);
      },
      'must run "serve --stdio"',
    ],
    [
      'a write setting the user must set',
      (m) => {
        (settingsOf(m)['allow_writes'] as Json)['required'] = true;
      },
      'must not be required',
    ],
    [
      'no Node runtime',
      (m) => {
        delete m['compatibility'];
      },
      'compatibility.runtimes.node',
    ],
    [
      'a Node runtime the repository does not support',
      (m) => {
        ((m['compatibility'] as Json)['runtimes'] as Json)['node'] = '>=99';
      },
      'compatibility.runtimes.node',
    ],
  ])('refuses a manifest with %s', (_label, change, message) => {
    const problems = manifestProblems(edited(change), BUNDLE);
    expect(problems.join('\n')).toContain(message);
  });

  it('is refused as a whole when it is not an object', () => {
    expect(manifestProblems('not a manifest', BUNDLE)).toEqual(['the manifest is not a JSON object']);
  });
});

describe('the MCPB CLI this package pins', () => {
  it('is installed at the exact version declared in package.json, with no range', () => {
    const pkg = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')) as { devDependencies: Record<string, string> };
    const declared = pkg.devDependencies['@anthropic-ai/mcpb'];
    expect(declared).toMatch(/^\d+\.\d+\.\d+$/);
    const installed = JSON.parse(readFileSync(join(PACKAGE_DIR, 'node_modules', '@anthropic-ai', 'mcpb', 'package.json'), 'utf8')) as {
      version: string;
    };
    expect(installed.version).toBe(declared);
    expect(existsSync(mcpbCliPath(PACKAGE_DIR))).toBe(true);
  });

  it('names a CLI that never answers, instead of waiting for it', () => {
    // A step that stalls must leave a line behind: the command, how long it waited and whatever the child printed. The
    // ceiling is the same one a real pack runs under, shortened here so the test need not wait for it.
    const dir = tempDir('pack-stall');
    try {
      const cli = join(dir, 'stall.mjs');
      writeFileSync(cli, 'setInterval(() => {}, 1000);\n');
      expect(() => runMcpb(['validate', 'manifest.json'], { cli, timeoutMs: 300 })).toThrow(
        /mcpb validate manifest\.json did not answer within 0\.3 s after [\d.]+ s/,
      );
    } finally {
      removeDir(dir);
    }
  });

  it('runs its child with no compiler in the background, so the child’s own exit cannot wait on one', () => {
    // `pack` finishes with `process.exit(0)` the moment its synchronous zip returns. An exit that lands while V8 still has a
    // compile job mid-allocation deadlocks against the collection that job is waiting for (MCPB_NODE_FLAGS, pack-mcpb.mjs).
    // A fixture that reports its own switches shows what the child really runs under, not just what the script asks for.
    const dir = tempDir('pack-args');
    try {
      const cli = join(dir, 'report-args.mjs');
      writeFileSync(cli, 'process.stdout.write(JSON.stringify(process.execArgv));\n');
      const printed = runMcpb(['pack', 'directory', 'bundle.mcpb'], { cli });
      expect(JSON.parse(printed)).toEqual([...MCPB_NODE_FLAGS]);
      expect(MCPB_NODE_FLAGS).toContain('--single-threaded');
    } finally {
      removeDir(dir);
    }
  });
});

describe('staging and packing', () => {
  it('stages nothing for a manifest that is not valid for the bundle', () => {
    const outDir = tempDir('pack-refused');
    try {
      const badManifest = join(outDir, 'manifest.json');
      writeFileSync(badManifest, JSON.stringify(edited((m) => void delete m['author'])));
      expect(() =>
        stageBundle({
          outDir,
          serverBundle: MANIFEST_PATH,
          manifestPath: badManifest,
          version: '0.1.0',
          notices: '# notices\n',
          license: join(REPO_ROOT, 'LICENSE'),
        }),
      ).toThrow('author.name is required');
      expect(existsSync(join(outDir, 'mcpb'))).toBe(false);
    } finally {
      removeDir(outDir);
    }
  });

  it('stages nothing for a manifest that does not declare its Node runtime', () => {
    const outDir = tempDir('pack-no-runtime');
    try {
      const badManifest = join(outDir, 'manifest.json');
      writeFileSync(badManifest, JSON.stringify(edited((m) => void delete m['compatibility'])));
      expect(() =>
        stageBundle({
          outDir,
          serverBundle: MANIFEST_PATH,
          manifestPath: badManifest,
          version: '0.1.0',
          notices: '# notices\n',
          license: join(REPO_ROOT, 'LICENSE'),
        }),
      ).toThrow('compatibility.runtimes.node');
      expect(existsSync(join(outDir, 'mcpb'))).toBe(false);
    } finally {
      removeDir(outDir);
    }
  });

  it('stages the PDF fallback fonts in server/fonts/, each under its own name', () => {
    const outDir = tempDir('pack-fonts');
    try {
      const serverBundle = join(outDir, 'caotang-mcp.mjs');
      writeFileSync(serverBundle, '#!/usr/bin/env node\n');
      const cjk = join(outDir, 'NotoSansMonoCJKsc-Regular.woff');
      const emoji = join(outDir, 'NotoEmoji-Regular.woff');
      writeFileSync(cjk, 'cjk');
      writeFileSync(emoji, 'emoji');
      const { staging, files } = stageBundle({
        outDir,
        serverBundle,
        manifestPath: MANIFEST_PATH,
        version: '0.1.0',
        notices: '# notices\n',
        license: join(REPO_ROOT, 'LICENSE'),
        fonts: [cjk, emoji],
      });
      // The literal paths, not the constant: the Node loader reads `fonts/` beside the server bundle, by name.
      expect(files).toContain('server/fonts/NotoSansMonoCJKsc-Regular.woff');
      expect(files).toContain('server/fonts/NotoEmoji-Regular.woff');
      expect(readFileSync(join(staging, 'server', 'fonts', 'NotoEmoji-Regular.woff'), 'utf8')).toBe('emoji');
    } finally {
      removeDir(outDir);
    }
  });

  it('stages the WebP decoder beside the server bundle, where the contact sheet’s transcoder looks first', () => {
    // The two sides of the contract, each from its own package: the pack's folder, and the transcoder's first candidate.
    expect(BUNDLE_SERVER).toBe(dirname(BUNDLE_ENTRY));
    expect(WEBP_DECODER_FILE).toBe('webp_dec.wasm');
    const outDir = tempDir('pack-webp');
    try {
      const serverBundle = join(outDir, 'caotang-mcp.mjs');
      writeFileSync(serverBundle, '#!/usr/bin/env node\n');
      const decoder = join(outDir, WEBP_DECODER_FILE);
      writeFileSync(decoder, 'decoder');
      const { staging, files } = stageBundle({
        outDir,
        serverBundle,
        manifestPath: MANIFEST_PATH,
        version: '0.1.0',
        notices: '# notices\n',
        license: join(REPO_ROOT, 'LICENSE'),
        serverFiles: [decoder],
      });
      expect(files).toContain('server/webp_dec.wasm');
      const candidates = webpDecoderCandidates(pathToFileURL(join(staging, BUNDLE_ENTRY)).href);
      expect(candidates[0]).toBe(join(staging, 'server', WEBP_DECODER_FILE));
      expect(readFileSync(candidates[0] ?? '', 'utf8')).toBe('decoder');
    } finally {
      removeDir(outDir);
    }
  });

  it('has the one WebP decoder to stage, from @jsquash/webp, a real WebAssembly file of 138 KB', () => {
    const wasm = createRequire(import.meta.url).resolve('@jsquash/webp/codec/dec/webp_dec.wasm');
    expect([...readFileSync(wasm).subarray(0, 4)]).toEqual([0x00, 0x61, 0x73, 0x6d]);
    expect(statSync(wasm).size).toBe(137960);
  });

  it('has the CJK font in Regular and Bold and the emoji font, each with its common file, and one Arabic, one Hebrew and one Devanagari font to stage, from their packages, 26.6 MB together', () => {
    const require = createRequire(import.meta.url);
    const sizes = [
      `@caotang/font-noto-cjk/${CJK_FONT_FILE}`,
      `@caotang/font-noto-cjk/${CJK_COMMON_FONT_FILE}`,
      `@caotang/font-noto-cjk/${CJK_BOLD_FONT_FILE}`,
      `@caotang/font-noto-cjk/${CJK_BOLD_COMMON_FONT_FILE}`,
      `@caotang/font-noto-emoji/${EMOJI_FONT_FILE}`,
      `@caotang/font-noto-emoji/${EMOJI_COMMON_FONT_FILE}`,
      `@caotang/font-noto-arabic/${ARABIC_FONT_FILE}`,
      `@caotang/font-noto-hebrew/${HEBREW_FONT_FILE}`,
      `@caotang/font-noto-devanagari/${DEVANAGARI_FONT_FILE}`,
    ].map((specifier) => statSync(require.resolve(specifier)).size);
    expect(sizes).toEqual([10692940, 1956568, 10786312, 1968608, 579236, 298992, 142140, 16836, 184228]);
    // 13.9 MB without the CJK Bold (#253), which adds 12.8 MB; against 25,065,212 bytes of four font files before the two PDFs shared one of each.
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThan(26_700_000);
  });

  it('has the colour emoji file to stage, from its package: the 8 MB budget and the pinned size', () => {
    const file = createRequire(import.meta.url).resolve(`@caotang/font-noto-color-emoji/${COLOUR_EMOJI_FILE}`);
    expect(statSync(file).size).toBe(NOTO_COLOUR_EMOJI_BYTES);
    expect(statSync(file).size).toBeLessThanOrEqual(8 * 1024 * 1024);
  });

  it('stages the fonts where the Node loader looks first, from the server bundle it stages', () => {
    // The two sides of the contract, each from its own package: the pack's folder and entry, and the loader's first candidate.
    expect(BUNDLE_FONTS).toBe('server/fonts');
    expect(BUNDLE_ENTRY).toBe('server/caotang-mcp.mjs');
    expect(`${dirname(BUNDLE_ENTRY)}/fonts`).toBe(BUNDLE_FONTS);
    const outDir = tempDir('pack-font-contract');
    try {
      const serverBundle = join(outDir, 'caotang-mcp.mjs');
      writeFileSync(serverBundle, '#!/usr/bin/env node\n');
      const fonts = [CJK_FONT_FILE, EMOJI_FONT_FILE].map((file) => {
        const path = join(outDir, file);
        writeFileSync(path, file);
        return path;
      });
      const { staging } = stageBundle({
        outDir,
        serverBundle,
        manifestPath: MANIFEST_PATH,
        version: '0.1.0',
        notices: '# notices\n',
        license: join(REPO_ROOT, 'LICENSE'),
        fonts,
      });
      const entryUrl = pathToFileURL(join(staging, BUNDLE_ENTRY)).href;
      for (const [file, candidates] of [
        [CJK_FONT_FILE, cjkFontCandidates(entryUrl)],
        [EMOJI_FONT_FILE, emojiFontCandidates(entryUrl)],
      ] as const) {
        expect(candidates[0]).toBe(join(staging, 'server', 'fonts', file));
        expect(readFileSync(candidates[0] ?? '', 'utf8')).toBe(file);
      }
    } finally {
      removeDir(outDir);
    }
  });

  it('packs a bundle through the pinned CLI, and the archive unpacks to the same four files, the two fonts, the WebP decoder and the citation style set, with the same notices', () => {
    const outDir = tempDir('pack-run');
    const unpacked = tempDir('pack-unpacked');
    try {
      const serverBundle = join(outDir, 'caotang-mcp.mjs');
      writeFileSync(serverBundle, '#!/usr/bin/env node\nconsole.log("caotang-mcp fixture");\n');
      const notices = '# Third-party notices\n\nFixture notices for the pack test.\n';
      const fonts = [CJK_FONT_FILE, EMOJI_FONT_FILE].map((file) => {
        const path = join(outDir, file);
        writeFileSync(path, `fixture ${file}`);
        return path;
      });
      const decoder = join(outDir, WEBP_DECODER_FILE);
      writeFileSync(decoder, 'fixture decoder');
      const style = join(outDir, 'apa.csl');
      writeFileSync(style, '<style>fixture</style>');
      const { bundle, info } = packBundle({
        outDir,
        serverBundle,
        manifestPath: MANIFEST_PATH,
        version: '0.1.0',
        notices,
        license: join(REPO_ROOT, 'LICENSE'),
        fonts,
        serverFiles: [decoder],
        styleFiles: [style],
      });
      expect(bundle).toBe(join(outDir, 'caotang-mcp-0.1.0.mcpb'));
      expect(existsSync(bundle)).toBe(true);
      expect(info).toContain('caotang-mcp');

      runMcpb(['unpack', bundle, unpacked]);
      for (const file of [BUNDLE_ENTRY, 'manifest.json', 'THIRD-PARTY-NOTICES.md', 'LICENSE']) {
        expect(existsSync(join(unpacked, file)), `${file} is in the bundle`).toBe(true);
      }
      for (const file of ['server/fonts/NotoSansMonoCJKsc-Regular.woff', 'server/fonts/NotoEmoji-Regular.woff', 'server/webp_dec.wasm', 'server/csl/styles/apa.csl']) {
        expect(existsSync(join(unpacked, file)), `${file} is in the bundle`).toBe(true);
      }
      // The installed server finds the style set where its reader looks first (csl.md §14, `@caotang/csl/node`).
      expect(readFileSync(styleFileCandidates('styles/apa.csl', pathToFileURL(join(unpacked, BUNDLE_ENTRY)).href)[0] ?? '', 'utf8')).toBe('<style>fixture</style>');
      // The installed server finds them where its loader looks first.
      expect(readFileSync(cjkFontCandidates(pathToFileURL(join(unpacked, BUNDLE_ENTRY)).href)[0] ?? '', 'utf8')).toBe(`fixture ${CJK_FONT_FILE}`);
      expect(readFileSync(emojiFontCandidates(pathToFileURL(join(unpacked, BUNDLE_ENTRY)).href)[0] ?? '', 'utf8')).toBe(`fixture ${EMOJI_FONT_FILE}`);
      expect(readFileSync(webpDecoderCandidates(pathToFileURL(join(unpacked, BUNDLE_ENTRY)).href)[0] ?? '', 'utf8')).toBe('fixture decoder');
      expect(readFileSync(join(unpacked, 'THIRD-PARTY-NOTICES.md'), 'utf8')).toBe(notices);
      expect(readFileSync(join(unpacked, 'manifest.json'), 'utf8')).toBe(readFileSync(MANIFEST_PATH, 'utf8'));
    } finally {
      removeDir(outDir);
      removeDir(unpacked);
    }
    // Four CLI processes (validate, pack, info, unpack): each is about a second on Windows, and more under a full parallel run.
  }, 60_000);

  it('packs a bundle of this size again and again, and every pack ends', () => {
    // The bug this pins: `pack` wrote and printed the whole archive and then never exited, one run in six on the real
    // bundle, because its own exit waited on a compile job V8 had started in the background (MCPB_NODE_FLAGS, scripts/pack-mcpb.mjs).
    // A run that deadlocks is caught by the pack's own ceiling, so a regression fails here, cheaply, instead of in a factory step.
    const outDir = tempDir('pack-repeats');
    try {
      const require = createRequire(import.meta.url);
      const serverBundle = join(outDir, 'caotang-mcp.mjs');
      // A bundle of the built one's order of size, varied the way it is, plus the four CJK fonts: about 36 MB staged against the
      // step's 42 MB, which also stages the colour emoji, the other fonts and the WebP decoder. Staging the emoji too would
      // overshoot the step and take 2.5 times as long, and the deterministic test above is the real guard.
      writeFileSync(serverBundle, generatedBundle(10 * 1024 * 1024));
      const fonts = [CJK_FONT_FILE, CJK_COMMON_FONT_FILE, CJK_BOLD_FONT_FILE, CJK_BOLD_COMMON_FONT_FILE].map((file) =>
        require.resolve(`@caotang/font-noto-cjk/${file}`),
      );
      const { staging } = stageBundle({
        outDir,
        serverBundle,
        manifestPath: MANIFEST_PATH,
        version: '0.1.0',
        notices: '# notices\n',
        license: join(REPO_ROOT, 'LICENSE'),
        fonts,
      });
      for (let run = 1; run <= 10; run += 1) {
        expect(
          () => runMcpb(['pack', staging, join(outDir, `caotang-mcp-repeats-${run}.mcpb`)], { timeoutMs: 20_000 }),
          `pack ${run} of 10 ends`,
        ).not.toThrow();
      }
    } finally {
      removeDir(outDir);
    }
    // The envelope has to cover what it holds: ten packs of up to 20 s each, plus the staging, or a slow runner would fail
    // the test's own bound and report "Test timed out" instead of the pack that did not end.
  }, 240_000);
});
