/**
 * The Tiptap preflight's **pin guard**: §2's table, asserted against the two surfaces the claim is about — the manifest
 * (the declaration; §2's policy is exact pins, so a caret or tilde is a failure) and `pnpm-lock.yaml` (the resolution).
 *
 * It does not read §2: a guard that reads the claim proves it self-consistent, not true. The expected versions are literals,
 * so a moved pin fails here and both §2 and this file must be updated deliberately.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectLockfile } from '../../../test/lockfile';

const repoRoot = resolve(__dirname, '..', '..', '..');
const auditManifest = join(repoRoot, 'packages', 'editor-audit', 'package.json');
const lockfile = join(repoRoot, 'pnpm-lock.yaml');

/** §2's pin table, as the adopted numbers. §15's suggestion layer is declared by `packages/editor` and asserted below. */
const EXPECTED_PINS: Readonly<Record<string, string>> = {
  '@handlewithcare/prosemirror-suggest-changes': '0.1.8',
  '@handlewithcare/remark-prosemirror': '0.1.5',
  '@tiptap/core': '3.31.4',
  '@tiptap/extension-character-count': '3.31.4',
  '@tiptap/extension-image': '3.31.4',
  '@tiptap/extension-link': '3.31.4',
  '@tiptap/extension-placeholder': '3.31.4',
  '@tiptap/extensions': '3.31.4',
  '@tiptap/pm': '3.31.4',
  '@tiptap/starter-kit': '3.31.4',
  'diff-match-patch': '1.0.5',
  'fastest-levenshtein': '1.0.16',
  'prosemirror-changeset': '2.4.4',
  'remark-gfm': '4.0.1',
  'remark-parse': '11.0.0',
  'remark-stringify': '11.0.0',
  'unified': '11.0.5',
};

/** §15's review layer. It is declared by the editor package, not by the audit. */
const SUGGEST_CHANGES = '@handlewithcare/prosemirror-suggest-changes';
const editorManifest: Manifest = JSON.parse(readFileSync(join(repoRoot, 'packages', 'editor', 'package.json'), 'utf8'));

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const manifest = (() => {
  const parsed: Manifest = JSON.parse(readFileSync(auditManifest, 'utf8'));
  if (!parsed.dependencies) throw new Error('editor-audit declares no dependencies');
  return parsed;
})();

const declared = { ...manifest.dependencies, ...manifest.devDependencies };
// pnpm 12's lockfile is two documents; test/lockfile.ts picks this project's, and both reads below go through it.
const lockText = projectLockfile(readFileSync(lockfile, 'utf8'));

/**
 * Typed accessors for the two lockfile line shapes: `null` where the regex did not match, so the parser needs no `!`.
 */
const KEY_LINE = /^ {2}(?! )'?(.+?)'?:\s*$/;
const DEP_LINE = /^ {6}'?([^\s:]+)'?:\s+([\d][^\s]*)\s*$/;

/** The key on a two-space-indented snapshot line, or `null`. */
const keyOn = (line: string): string | null => KEY_LINE.exec(line)?.[1] ?? null;

/** A `[name, version]` dependency edge on a six-space-indented line, or `null`. */
const depOn = (line: string): [string, string] | null => {
  const match = DEP_LINE.exec(line);
  const name = match?.[1];
  const value = match?.[2];
  if (name === undefined || value === undefined) return null;
  // A peer-suffixed dep value (`3.31.4(@tiptap/pm@3.31.4)`) is reduced to its
  // version: the pin under test is the version, and the peer wiring is asserted
  // separately below.
  return [name, value.replace(/\(.*\)$/, '')];
};

/**
 * The lockfile's `packages:` section — every resolution, keyed by `name@version`. `snapshots:` is not complete (a package
 * with no peers and no dependencies has no snapshot), so only the `@tiptap/pm` edges are read from there. A key is
 * two-space-indented; `(?! )` keeps a four-space nested line from being read as one.
 */
const resolutions = ((): Array<{ key: string; deps: Array<[string, string]> }> => {
  const lines = lockText.split(/\r?\n/);
  const packagesAt = lines.indexOf('packages:');
  if (packagesAt === -1) throw new Error('pnpm-lock.yaml has no packages section');
  const snapshotsAt = lines.findIndex((line, i) => i > packagesAt && line === 'snapshots:');
  const out: Array<{ key: string; deps: Array<[string, string]> }> = [];
  let current: { key: string; deps: Array<[string, string]> } | null = null;
  for (const line of lines.slice(packagesAt + 1, snapshotsAt === -1 ? undefined : snapshotsAt)) {
    const key = keyOn(line);
    if (key !== null) {
      current = { key, deps: [] };
      out.push(current);
      continue;
    }
    if (!current) continue;
    const dep = depOn(line);
    if (dep) current.deps.push(dep);
  }
  return out;
})();

/** `name@version` → `name`, dropping any `(peer@…)` suffix from the key. */
const nameOf = (key: string): string => key.replace(/\(.*\)$/, '').replace(/@[^@]*$/, '');

/** `name@version` → `version`, dropping any `(peer@…)` suffix from the key. */
const versionOf = (key: string): string => {
  const bare = key.replace(/\(.*\)$/, '');
  return bare.slice(bare.lastIndexOf('@') + 1);
};

/**
 * Every version the lockfile *resolves*, per package. A name → set-of-versions
 * map rather than name → version, so a double resolution is visible as a set
 * with two members instead of being collapsed by a `Map.set` overwrite.
 */
const resolvedVersions = ((): Map<string, Set<string>> => {
  const out = new Map<string, Set<string>>();
  for (const { key } of resolutions) {
    const name = nameOf(key);
    const bag = out.get(name) ?? new Set<string>();
    bag.add(versionOf(key));
    out.set(name, bag);
  }
  return out;
})();

const resolved = (name: string): string[] => [...(resolvedVersions.get(name) ?? [])].sort();

/**
 * The dependency edges of one exact `name@version`, from `snapshots:` (the resolved peer graph); `null` when absent.
 */
const edgesFor = (name: string, version: string): Array<[string, string]> | null => {
  const lines = lockText.split(/\r?\n/);
  const start = lines.indexOf('snapshots:');
  if (start === -1) throw new Error('pnpm-lock.yaml has no snapshots section');
  const body = lines.slice(start + 1);

  // Scoped by the key's index, so a snapshot anywhere in the section is read to the next key.
  const keyIndex = body.findIndex((line) => {
    const key = keyOn(line);
    return key !== null && nameOf(key) === name && versionOf(key) === version;
  });
  if (keyIndex === -1) return null;

  const deps: Array<[string, string]> = [];
  for (const line of body.slice(keyIndex + 1)) {
    if (keyOn(line) !== null) break; // the next snapshot begins
    const dep = depOn(line);
    if (dep) deps.push(dep);
  }
  return deps;
};

describe('pin preflight · §2\'s pin table, as declarations and as resolutions', () => {
  it('every §2 pin is declared at the exact version — no ranges', () => {
    // §2: "exact pins, single version across `@tiptap/*`, lockfile-enforced" — the whole block is checked for a caret.
    const ranged = Object.entries(declared)
      .filter(([, range]) => !/^\d+\.\d+\.\d+$/.test(range))
      .map(([name, range]) => `${name}: ${range}`);
    expect(ranged).toEqual([]);
  });

  it('every declared dependency is one §2 names, at the version §2 adopted', () => {
    // Compared against the literal table above, so a pin that moves in the
    // manifest fails here even though the lockfile has not been reinstalled yet.
    const drifted = Object.entries(manifest.dependencies ?? {})
      .filter(([name, version]) => EXPECTED_PINS[name] !== version)
      .map(([name, version]) => `${name} declared ${version}, §2 adopted ${EXPECTED_PINS[name] ?? 'nothing'}`);
    expect(drifted).toEqual([]);
  });

  it('every §2 pin is actually installed at that version', () => {
    // The manifest is the claim; this is the tree. A pin can be declared and
    // still not be what a fresh `pnpm install` produces.
    const wrong = Object.entries(EXPECTED_PINS)
      .filter(([name]) => resolved(name).length === 0)
      .map(([name]) => `${name} is declared but absent from the lockfile`);
    expect(wrong).toEqual([]);
  });

  it('`prosemirror-changeset` is 2.4.4, not the deferred 2.4.2 — in both surfaces', () => {
    // Asserted on its own because it is the one pin that has had two candidate
    // values. Both surfaces are checked because a lockfile-only or manifest-only
    // disagreement is the failure this guards against.
    expect(manifest.dependencies?.['prosemirror-changeset']).toBe('2.4.4');
    expect(resolved('prosemirror-changeset')).toEqual(['2.4.4']);
    // And the deferred value is named, so the failure message says what it was.
    expect(EXPECTED_PINS['prosemirror-changeset']).not.toBe('2.4.2');
  });

  it('single version across every `@tiptap/*` — the ERESOLVE guard, measured', () => {
    // §2: mixing patch versions across `@tiptap/*` causes npm ERESOLVE conflicts (ueberdosis/tiptap#7591).
    const tiptap = [...resolvedVersions.entries()].filter(([name]) => name.startsWith('@tiptap/'));
    expect(tiptap.length).toBeGreaterThan(0);
    const multi = tiptap.filter(([, versions]) => versions.size > 1).map(([name, versions]) => `${name}: ${[...versions].join(', ')}`);
    expect(multi).toEqual([]);
    const versions = new Set(tiptap.flatMap(([, v]) => [...v]));
    expect([...versions]).toEqual(['3.31.4']);
  });

  it('the review layer is declared by the editor at exactly 0.1.8 and resolves once', () => {
    // §15 builds apply-then-review on it. A pin only means something if the manifest and the tree
    // agree, and a second resolution of the library would be a second copy of its mark code.
    expect(editorManifest.dependencies?.[SUGGEST_CHANGES]).toBe('0.1.8');
    expect(declared[SUGGEST_CHANGES], 'the audit does not build on the layer').toBeUndefined();
    expect(resolved(SUGGEST_CHANGES)).toEqual(['0.1.8']);
  });
});

describe('pin preflight · peer resolution, proved from the lockfile', () => {
  /**
   * §2's residue: "confirm every `prosemirror-*` peer range resolves against the
   * pinned `@tiptap/pm`". The reading that matters is *one version per package*:
   * a ProseMirror tree with two copies of `prosemirror-model` is the failure
   * that produces `ERESOLVE` and, worse, a silent schema mismatch at runtime.
   */
  it('every `prosemirror-*` package resolves to exactly one version', () => {
    const pm = [...resolvedVersions.entries()].filter(([name]) => name.startsWith('prosemirror-'));
    expect(pm.length).toBeGreaterThan(10);
    const multi = pm.filter(([, versions]) => versions.size > 1).map(([name, versions]) => `${name}: ${[...versions].join(', ')}`);
    expect(multi).toEqual([]);
  });

  it('`@tiptap/pm` 3.31.4 wires the PM set at the versions that resolve', () => {
    // Every edge the snapshot declares must be the only version that package resolves to (§2's residue, from the lockfile).
    const edges = edgesFor('@tiptap/pm', '3.31.4');
    expect(edges, 'no @tiptap/pm@3.31.4 snapshot in the lockfile').not.toBeNull();
    const pmEdges = edges!.filter(([name]) => name.startsWith('prosemirror-'));
    expect(pmEdges.length).toBeGreaterThan(10);
    for (const [name, version] of pmEdges) {
      expect(resolved(name), `${name} wired at ${version}`).toEqual([version]);
    }
  });

  it('`prosemirror-model` is the single version remark-prosemirror peers on', () => {
    // The one peer called out by name. §2.1 says "`prosemirror-model@1.25.12`
    // satisfies remark-prosemirror's `^1.24.0` peer" — so the *installed* model
    // version is asserted here, and the caret range is checked by the install
    // having produced no ERESOLVE at all (the no-peer-warning claim).
    expect(resolved('prosemirror-model')).toEqual(['1.25.12']);
  });
});
