/**
 * The Tiptap preflight's bundle audit: §2's "zero cloud calls" policy turned into a measurement. The §10 extension set is
 * built in `beforeAll` and the emitted bytes are read, so a cloud SDK pulled in transitively is caught where a grep of
 * the source would pass.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';

const packageRoot = resolve(__dirname, '..');
const distDir = join(packageRoot, 'dist');

/**
 * The needles: each Tiptap Cloud / Pro surface §2 names, plus the network primitives a cloud call must go through.
 * Matched as whole words, because substrings cried wolf on the shipped stack (`collaboration` in prosemirror-history's
 * prose, `yjs` inside `linkifyjs`) — and a needle list that cries wolf gets deleted, which is how a cloud SDK ships.
 */
const CLOUD_NEEDLES = [
  { needle: '@tiptap-cloud', why: 'Tiptap Cloud SDK' },
  { needle: '@hocuspocus', why: 'Tiptap Cloud collaboration server client' },
  { needle: 'tiptap.cloud', why: 'Tiptap Cloud host' },
  { needle: 'api.tiptap.cloud', why: 'Tiptap Cloud API host' },
  { needle: 'cloud.tiptap.dev', why: 'Tiptap Cloud dev host' },
  { needle: '@tiptap-pro', why: 'Tiptap Pro paid namespace' },
  // Collaboration runtime; `collaboration` alone is not a needle.
  { needle: 'y-prosemirror', why: 'Yjs ProseMirror binding' },
  { needle: 'y-websocket', why: 'Yjs websocket provider' },
  { needle: 'y-indexeddb', why: 'Yjs persistence provider' },
  { needle: 'HocuspocusProvider', why: 'Tiptap Cloud provider class' },
  { needle: 'CollaborationExtension', why: 'Tiptap paid collaboration extension' },
  // Tiptap's paid extensions, which §2 says are absent from this stack.
  { needle: '@tiptap/extension-collaboration', why: 'paid collaboration extension' },
  { needle: '@tiptap/extension-ai', why: 'paid AI Toolkit extension' },
  { needle: '@tiptap/suggestion', why: 'paid suggestion layer' },
  { needle: 'TrackedChanges', why: 'paid Tracked Changes surface' },
  { needle: 'tracked-changes', why: 'paid Tracked Changes module' },
];

/** Network primitives a cloud call must go through. */
const NETWORK_NEEDLES = [
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'navigator.sendBeacon',
];

/** `yjs` / `Yjs` as standalone identifiers, not as a tail of `linkifyjs`. */
const YJS_NEEDLES = [/\by-?js\b/i, /\bYjs\b/];

/**
 * A needle that names an npm package matches only in a module-specifier position (`from '…'`, `import('…')`,
 * `require('…')`): Vite 8's rolldown keeps Tiptap's JSDoc, which mentions `@tiptap/extension-collaboration` in prose.
 * Hostnames, class names and network primitives keep the substring match, since they show up as loose text.
 */
function isPackageNeedle(needle: string): boolean {
  return needle.includes('/') && !needle.includes('.');
}

/** A package needle matched as a module specifier; anything else as plain text. */
function needleHits(bundle: string, needle: string): boolean {
  if (!isPackageNeedle(needle)) return bundle.includes(needle);
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^\\w$.])(?:from|import|require)\\s*\\(?\\s*['"\`]${escaped}['"\`]`).test(bundle);
}

let bundleFiles: string[] = [];
let bundleText = '';
let chunks: Array<{ name: string; bytes: number }> = [];

beforeAll(async () => {
  // Vite's JS API, because `spawnSync` refuses the `pnpm.cmd` shim without a shell on Windows.
  await build({
    configFile: join(packageRoot, 'vite.config.ts'),
    root: packageRoot,
    logLevel: 'warn',
  });

  bundleFiles = readdirSync(distDir).filter((name) => name.endsWith('.js'));
  bundleText = bundleFiles.map((name) => readFileSync(join(distDir, name), 'utf8')).join('\n');
  chunks = bundleFiles.map((name) => ({
    name,
    bytes: statSync(join(distDir, name)).size,
  }));
}, 180_000);

describe('preflight · the bundle audit', () => {
  it('the §10 extension set actually builds', () => {
    expect(existsSync(distDir)).toBe(true);
    expect(bundleFiles.length).toBeGreaterThan(0);
    // A smaller bundle would mean the extensions were tree-shaken out and the audit audited nothing.
    expect(bundleText.length).toBeGreaterThan(100_000);
  });

  it('zero Tiptap Cloud / Pro network fetches in the bundle', () => {
    const found: string[] = [];
    for (const { needle, why } of CLOUD_NEEDLES) {
      if (needleHits(bundleText, needle)) found.push(`${needle} (${why})`);
    }
    for (const needle of NETWORK_NEEDLES) {
      if (bundleText.includes(needle)) found.push(`${needle} (network primitive)`);
    }
    for (const pattern of YJS_NEEDLES) {
      if (pattern.test(bundleText)) found.push(`${pattern.source} (Yjs runtime)`);
    }
    // Named individually so a failure says which surface appeared.
    expect(found).toEqual([]);
  });

  it('the needle matcher still has teeth -- fires on a real import, quiet on prose', () => {
    // Both halves: a matcher that matches nothing and one that matches prose both report no failures.
    // It fires on a paid package referenced as a specifier, in every form a bundler emits it.
    for (const emitted of [
      `import x from "@tiptap/extension-collaboration";`,
      `import"@tiptap/extension-collaboration";`,
      `const m = await import('@tiptap/extension-collaboration');`,
      `const m = require("@tiptap-cloud/sdk");`,
    ]) {
      expect(needleHits(emitted, '@tiptap/extension-collaboration') || needleHits(emitted, '@tiptap-cloud/sdk'), emitted)
        .toBe(true);
    }

    // It is quiet on prose: the JSDoc Tiptap ships, copied from the bundle verbatim.
    const jsdoc =
      '* **Important**: If the `@tiptap/extension-collaboration` package is used, make sure to remove\n' +
      '* the `undo-redo` extension, as it is not compatible with the `collaboration` extension.';
    expect(needleHits(jsdoc, '@tiptap/extension-collaboration')).toBe(false);

    // A hostname is not a package name, so it keeps the substring match.
    expect(isPackageNeedle('@tiptap/extension-collaboration')).toBe(true);
    expect(isPackageNeedle('tiptap.cloud')).toBe(false);
    expect(needleHits('const u = "https://tiptap.cloud/api"', 'tiptap.cloud')).toBe(true);
  });

  it('the false-positive needles are still absent — the sharp ones just are not `collaboration`', () => {
    // The needles that tripped are still checked, in a form the shipped stack's own strings do not match.
    expect(bundleText).not.toMatch(/y-prosemirror|y-websocket/);
    // `collaboration` does legitimately appear (prosemirror-history's doc comment, UndoRedo's storage key).
    expect(bundleText.includes('collaboration')).toBe(true);
  });

  it('no bare `fetch(` to a remote origin — the generic cloud escape hatch', () => {
    // `fetch` appears legitimately in library code, so the assertion is on a remote call, not the word.
    const remoteFetches = [...bundleText.matchAll(/fetch\(\s*["'`](https?:)?\/\//g)];
    expect(remoteFetches.map((m) => m[0])).toEqual([]);
  });

  it('`diff-match-patch` really is lazy — a separate, non-empty chunk', () => {
    // §2 requires it lazy-loaded; an elided dynamic import would emit an empty chunk.
    const lazy = chunks.find((chunk) => chunk.name.startsWith('diff-match-patch'));
    expect(lazy, 'no diff-match-patch chunk emitted').toBeDefined();
    expect(lazy!.bytes).toBeGreaterThan(10_000);

    // Absent from the main chunk, read on its own: the main chunk keeps the `import()` loader, so the assertion is on the
    // implementation, not on the name.
    const mainChunk = bundleFiles.find((name) => name === 'audit.js');
    expect(mainChunk).toBeDefined();
    const mainText = readFileSync(join(distDir, mainChunk!), 'utf8');
    expect(mainText).toMatch(/import\("\.\/diff-match-patch-[^"]+\.js"\)/);
    expect(mainText).not.toMatch(/diff_match_patch\(/);
    expect(mainText).not.toMatch(/diff_match_patch_halfMatch/);
  });

  it('the bundle is dominated by ProseMirror, not by a vendor SDK', () => {
    // The PM stack plus the §10 extensions cost this much unminified; a pin with a transitive tree moves it.
    const main = chunks.find((chunk) => chunk.name === 'audit.js');
    expect(main).toBeDefined();
    expect(main!.bytes).toBeGreaterThan(500_000);
  });
});
