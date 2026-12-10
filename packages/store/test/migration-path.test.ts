/**
 * §6's migration path, exercised with a synthetic registry — [project-format.md §6](docs/architecture/project-format.md): an older
 * manifest is upgraded in memory before steps 3–4 judge it, the state is built from what was judged, and a writer refuses a
 * manifest that still needs the migration. The tests substitute a {@link FormatContext}; each carries a control that holds still.
 */

import { describe, expect, it } from 'vitest';
import {
  FORMAT_VERSION,
  MIGRATIONS,
  MANIFEST_FILE,
  MemoryArtifactFs,
  MigrationError,
  PRODUCTION_FORMAT,
  createEmptyManifest,
  createProjectState,
  readProject,
  runMigrations,
  serializeManifest,
  snapshotFile,
  validateManifest,
  writeProject,
  type FormatContext,
  type Manifest,
  type Migration,
  type MigrationRegistry,
} from '../src/index.js';
import { projectWith } from '../src/testing.js';

const T = new Date('2026-10-04T00:00:00.000Z');
const DOC_ID = 'n_3W8RN2TQ6C';

/** v1 → v2, renaming the `draft` status term to `wip` in the vocabulary only: the nodes keep the old id, and the load must notice. */
const renameStatusTerm: Migration = {
  from: 1,
  to: 2,
  describe: 'rename the "draft" status term to "wip"',
  run(input) {
    const vocabulary = input.vocabulary as { statuses: Record<string, unknown>[]; labels: unknown[] };
    return {
      ...input,
      vocabulary: {
        ...vocabulary,
        statuses: vocabulary.statuses.map((term) =>
          term.id === 'draft' ? { ...term, id: 'wip' } : term,
        ),
      },
    };
  },
};

/** v1 → v2, rewriting titles only, in its own registry so the loader test cannot pass because of the vocabulary rename. */
const retitleNodes: Migration = {
  from: 1,
  to: 2,
  describe: 'append " (migrated)" to every node title',
  run(input) {
    const tree = input.tree as Record<string, unknown>[];
    return { ...input, tree: tree.map((n) => ({ ...n, title: `${String(n.title)} (migrated)` })) };
  },
};

/** A build that knows one step and is at v2. */
const atV2 = (registry: MigrationRegistry): FormatContext => ({ registry, current: 2 });

/** `createEmptyManifest` with one document node, held at `formatVersion: 1`. */
function v1WithStatus(status: string): Record<string, unknown> {
  const base = createEmptyManifest('K', T) as unknown as Record<string, unknown>;
  return {
    ...base,
    formatVersion: 1,
    tree: [
      ...(base.tree as Record<string, unknown>[]),
      {
        id: DOC_ID,
        parentId: 'manuscript',
        type: 'document',
        title: 'The Landing',
        order: 30,
        status,
        label: null,
        keywords: [],
        synopsis: '',
        notes: '',
      },
    ],
  };
}

/** The `docs/*.md` §2 step 4 requires, matching the manifest node exactly. */
const docMarkdown = [
  '---',
  `id: ${DOC_ID}`,
  'title: The Landing',
  'status: draft',
  '---',
  '',
  'The ferry was late, as always.',
  '',
].join('\n');

function folderWith(manifest: Record<string, unknown>): MemoryArtifactFs {
  const fs = new MemoryArtifactFs();
  fs.putFile(MANIFEST_FILE, JSON.stringify(manifest));
  fs.putFile(`docs/${DOC_ID}.md`, docMarkdown);
  return fs;
}

/** A writable state carrying one document, at `formatVersion: 1`. */
function staleState(body: string): ReturnType<typeof createProjectState> {
  const state = projectWith({ title: 'K', now: T, nodes: [{ title: 'The Landing', body, id: DOC_ID }] });
  (state.manifest as unknown as Record<string, unknown>).formatVersion = 1;
  return state;
}

describe('the seam is production by default, and stays that way', () => {
  it('defaults to the shipped registry at the shipped version', () => {
    // A fake step seeded into `MIGRATIONS` to make a test pass would make the branch live in production.
    expect(PRODUCTION_FORMAT.registry).toBe(MIGRATIONS);
    expect(PRODUCTION_FORMAT.current).toBe(FORMAT_VERSION);
    expect(MIGRATIONS).toEqual([]);
  });

  it('the production build still validates a v1 manifest without migration', () => {
    const report = validateManifest(v1WithStatus('draft'), { docFiles: [`${DOC_ID}.md`] });
    expect(report.migrations).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('a substituted context runs the step the production one cannot', () => {
    const report = validateManifest(v1WithStatus('draft'), {
      format: atV2([renameStatusTerm]),
      docFiles: [`${DOC_ID}.md`],
    });
    expect(report.migrations.map((m) => `${m.from}→${m.to}`)).toEqual(['1→2']);
  });
});

describe('step 3 judges the vocabulary the migration produced', () => {
  it('raises the unknown-vocabulary warning the renamed term causes', () => {
    // The node still says `draft`, which the migrated vocabulary no longer defines.
    const report = validateManifest(v1WithStatus('draft'), {
      format: atV2([renameStatusTerm]),
      docFiles: [`${DOC_ID}.md`],
    });

    const warning = report.warnings.find((w) => w.path === 'tree[3].status');
    expect(warning).toBeDefined();
    expect(warning?.message).toContain('unknown vocabulary id "draft"');
    expect(report.ok).toBe(true);
  });

  it('control: the same manifest raises no such warning when nothing migrated', () => {
    const report = validateManifest(v1WithStatus('draft'), { docFiles: [`${DOC_ID}.md`] });
    expect(report.warnings).toEqual([]);
  });
});

describe('the state is built from the manifest that was validated', () => {
  it('carries the migrated titles, not the ones on disk', async () => {
    const loaded = await readProject(folderWith(v1WithStatus('draft')), {
      format: atV2([retitleNodes]),
    });

    expect(loaded.report.migrations).toHaveLength(1);
    expect(loaded.state.manifest.formatVersion).toBe(2);
    expect(loaded.state.manifest.tree[0]?.title).toBe('K (migrated)');
  });

  it('control: with nothing to migrate the state carries the titles on disk', async () => {
    const loaded = await readProject(folderWith(v1WithStatus('draft')));
    expect(loaded.report.migrations).toEqual([]);
    expect(loaded.state.manifest.tree[0]?.title).toBe('K');
  });
});

describe('§6 writer version boundaries', () => {
  it('refuses to stamp the current version over a manifest that has not been migrated', () => {
    const stale = { ...createEmptyManifest('K', T), formatVersion: 1 } as Manifest;
    expect(() => serializeManifest(stale, atV2([renameStatusTerm]))).toThrow(MigrationError);
    expect(() => serializeManifest(stale, atV2([renameStatusTerm]))).toThrow(/has not\s+been migrated/);
  });

  it('refuses a manifest that is already newer than this build', () => {
    const ahead = { ...createEmptyManifest('K', T), formatVersion: FORMAT_VERSION + 1 };
    expect(() => serializeManifest(ahead, PRODUCTION_FORMAT)).toThrow(/newer than this build/);
  });

  it('control: the migrated manifest writes at the version it actually reached', () => {
    const stale = { ...createEmptyManifest('K', T), formatVersion: 1 } as unknown as Record<string, unknown>;
    const { manifest } = runMigrations([renameStatusTerm], stale, 2);
    const text = serializeManifest(manifest as unknown as Manifest, atV2([renameStatusTerm]));

    expect(text).toContain('\n  "formatVersion": 2,');
    expect(text).toContain('"id": "wip"');
  });

  it('control: a manifest at the highest supported version still writes it', () => {
    const manifest = { ...createEmptyManifest('K', T), formatVersion: FORMAT_VERSION };
    expect(serializeManifest(manifest)).toContain(`\n  "formatVersion": ${FORMAT_VERSION},`);
  });

  it('a refused artifact write creates no manifest and shifts no snapshot', async () => {
    // `writeProject` serializes before it rotates, so a refusal leaves the ladder alone. The folder is seeded first: in an empty
    // folder there is nothing to rotate, and the test would pass with the order reversed.
    const fs = new MemoryArtifactFs();
    const seeded = createProjectState(createEmptyManifest('K', T));
    await writeProject(fs, seeded, { snapshotCount: 3 });

    // A second, *stale* state — same project, never migrated — refused at v2.
    const stale = createProjectState({ ...createEmptyManifest('K', T), formatVersion: 1 } as Manifest);
    const before = await fs.read(MANIFEST_FILE);

    await expect(writeProject(fs, stale, { format: atV2([renameStatusTerm]) })).rejects.toThrow(MigrationError);
    expect(await fs.exists(MANIFEST_FILE)).toBe(true);
    expect(await fs.read(MANIFEST_FILE)).toBe(before);
    expect(await fs.exists(snapshotFile(1))).toBe(false);
  });

  it('and a refused write is not free: the documents and the prunes have already run', async () => {
    // A characterisation, not an endorsement: the manifest is serialized after the documents are written and codex files pruned,
    // so a refusal still costs those. The day the check is hoisted above the writes, this test fails.
    const fs = new MemoryArtifactFs();
    await writeProject(fs, staleState('The ferry was late, as always.'), { snapshotCount: 3 });
    // A codex file the writer has no entry for, which a prune removes.
    fs.putFile('codex/c_VANSHED002.md', 'front matter gone wrong\n');

    const stale = staleState('The ferry was late, and the light was late with it.');
    await expect(writeProject(fs, stale, { format: atV2([renameStatusTerm]) })).rejects.toThrow(MigrationError);

    expect(await fs.read(`docs/${DOC_ID}.md`)).toContain('the light was late with it');
    expect(await fs.exists('codex/c_VANSHED002.md')).toBe(false);
  });
});
