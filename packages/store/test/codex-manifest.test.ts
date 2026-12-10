/**
 * codex.md §2's field contracts, on the manifest (validate-codex.ts).
 *
 * Every limit is tested from both sides, so a `>` that should be `>=` fails: the boundary value is accepted and boundary+1 is not.
 * The lenient halves ("coerce" or "keep") are asserted as loudly as the strict ones. The two referential contracts
 * (`attachments`, `sources[].docId`) belong to the loader, after §2 step 4's imports, and are tested through `readProject`.
 */

import { describe, expect, it } from 'vitest';
import {
  CODEX_INCLUDE_POLICIES,
  CODEX_ORIGINS,
  CODEX_TYPES,
  MemoryArtifactFs,
  addDocument,
  createEmptyManifest,
  createProjectState,
  parseCodexFile,
  readProject,
  validateManifest,
  writeProject,
  type CodexEntry,
  type Manifest,
} from '../src/index.js';
import { storeHarness } from '../src/testing.js';
import {
  CODEX_ALIASES_MAX,
  CODEX_DESCRIPTION_MAX,
  CODEX_EXCLUDE_MAX,
  CODEX_NAME_MAX,
  CODEX_SOURCES_MAX,
} from '@caotang/bus';

const ENTRY = 'c_0000000001';
const ENTRY_TWO = 'c_0000000002';
const DOC = 'n_0000000001';
const T0 = new Date('2026-09-29T02:00:00.000Z');

/** A legal entry, with only the field under test overridden. */
const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: ENTRY,
  name: 'Elena',
  aliases: [],
  type: 'character',
  description: 'A keeper.',
  includePolicy: 'detected',
  caseSensitive: false,
  exclude: [],
  attachments: [],
  keywords: [],
  origin: 'manual',
  sources: [],
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
  ...over,
});

const withCodex = (codex: unknown): Manifest => {
  const m = createEmptyManifest('Probe') as unknown as Record<string, unknown>;
  m.codex = codex;
  return m as unknown as Manifest;
};

const report = (codex: unknown) => validateManifest(withCodex(codex), { docFiles: [`${DOC}.md`] });
const loadedCodex = (codex: unknown): CodexEntry[] => (report(codex).manifest as Manifest).codex!;
/**
 * Complaints at one path. The fixture is deep-cloned first because the validator coerces in place: a second run would judge the
 * first run's output and report nothing.
 */
const at = (codex: unknown, path: string) => {
  const r = report(structuredClone(codex));
  return [...r.errors, ...r.warnings].filter((c) => c.path === path);
};

describe('codex[] shape', () => {
  it('accepts a manifest with no codex at all — additive in v1', () => {
    const m = createEmptyManifest('Probe') as unknown as Record<string, unknown>;
    delete m.codex;
    expect(validateManifest(m).ok).toBe(true);
  });

  it('accepts an empty codex array', () => {
    expect(report([]).ok).toBe(true);
  });

  it.each(['not-an-array', 42, {}, null])('refuses codex that is present but not an array (%j)', (wrong) => {
    const r = report(wrong);
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => e.path)).toContain('codex');
  });

  it('refuses an entry that is not an object, and names its position', () => {
    const r = report([entry(), 42]);
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => e.path)).toContain('codex[1]');
  });

  it('numbers a later entry by its real array position, not by its place among the objects', () => {
    const r = report([42, 43, entry({ name: '   ' })]);
    expect(r.errors.map((e) => e.path)).toContain('codex[2].name');
  });
});

// Each limit: the boundary is accepted with no complaint at its path, and one over is warned and kept whole, never refused.
describe('limits (codex.md §2), from both sides', () => {
  const list = (n: number, item: (i: number) => unknown) => Array.from({ length: n }, (_, i) => item(i));
  it.each<[string, (n: number) => Record<string, unknown>, number, string, string]>([
    ['name', (n) => ({ name: 'x'.repeat(n) }), CODEX_NAME_MAX, 'codex[0].name', `over the ${CODEX_NAME_MAX} limit`],
    ['alias count', (n) => ({ aliases: list(n, (i) => `alias-${i}`) }), CODEX_ALIASES_MAX, 'codex[0].aliases', `over the ${CODEX_ALIASES_MAX} limit`],
    ['alias length', (n) => ({ aliases: ['a'.repeat(n)] }), 64, 'codex[0].aliases[0]', 'must be 1–64'],
    ['description', (n) => ({ description: 'd'.repeat(n) }), CODEX_DESCRIPTION_MAX, 'codex[0].description', 'kept whole, not truncated'],
    ['keyword count', (n) => ({ keywords: list(n, (i) => `k${i}`) }), 32, 'codex[0].keywords', 'over the 32 limit'],
    ['keyword length', (n) => ({ keywords: ['k'.repeat(n)] }), 64, 'codex[0].keywords[0]', 'over the 64 limit'],
    ['exclude count', (n) => ({ exclude: list(n, (i) => `phrase ${i}`) }), CODEX_EXCLUDE_MAX, 'codex[0].exclude', `over the ${CODEX_EXCLUDE_MAX} limit`],
    ['source count', (n) => ({ sources: list(n, () => ({ docId: DOC, quote: 'q' })) }), CODEX_SOURCES_MAX, 'codex[0].sources', `over the ${CODEX_SOURCES_MAX} limit`],
  ])('accepts a %s at the limit and warns one over it, keeping the value whole', (_, fields, max, path, said) => {
    expect(report([entry(fields(max))]).ok).toBe(true);
    expect(at([entry(fields(max))], path)).toEqual([]);

    const over = fields(max + 1);
    const r = report([entry(over)]);
    expect(r.ok, 'over the limit is kept, not refused').toBe(true);
    const warned = at([entry(over)], path);
    expect(warned[0]?.fatal).toBe(false);
    expect(warned[0]?.message).toContain(said);
    const [key, value] = Object.entries(over)[0]!;
    expect(((r.manifest as Manifest).codex![0] as unknown as Record<string, unknown>)[key]).toEqual(value);
  });

  it('uses the NODE keyword limits for the count, as §2 states', () => {
    const w = at([entry({ keywords: list(33, (i) => `k${i}`) })], 'codex[0].keywords');
    expect(w[0]?.message).not.toContain('over the 64 limit');
  });
});

describe('name (codex.md §2)', () => {
  it.each(['   ', '\t\n'])('refuses a blank name (%j)', (name) => {
    expect(at([entry({ name })], 'codex[0].name')[0]?.message).toContain('after trim');
  });

  it('refuses a missing or non-string name', () => {
    const missing = entry();
    delete missing.name;
    expect(at([missing], 'codex[0].name')[0]?.fatal).toBe(true);
    expect(at([entry({ name: 42 })], 'codex[0].name')[0]?.fatal).toBe(true);
  });

  it('keeps both entries on a case-insensitive duplicate and renames nothing', () => {
    // §2: "keep both, surface 'duplicate codex name' warning chip; writer never silently renames".
    const codex = [entry(), entry({ id: ENTRY_TWO, name: 'ELENA' })];
    const r = report(codex);
    expect(r.ok, 'a duplicate name must not refuse the load').toBe(true);
    const w = at(codex, 'codex[1].name');
    expect(w).toHaveLength(1);
    expect(w[0]?.fatal).toBe(false);
    // Anchored: a substring match would also pass "renamed duplicate codex name …", the opposite of §2.
    expect(w[0]?.message).toMatch(/^duplicate codex name/);
    expect(w[0]?.message).toContain('nothing is renamed');
    expect(((r.manifest as Manifest).codex as CodexEntry[]).map((e) => e.name)).toEqual(['Elena', 'ELENA']);
  });

  it('names the position of the later entry when it is the duplicate, never the first', () => {
    const codex = [entry(), entry({ id: ENTRY_TWO, name: 'elena' })];
    expect(at(codex, 'codex[0].name')).toHaveLength(0);
    expect(at(codex, 'codex[1].name')).toHaveLength(1);
  });
});

describe('aliases (codex.md §2)', () => {
  it('dedupes case-insensitively against the name and each other', () => {
    const build = () => [entry({ aliases: ['Elena', 'elena', 'Lena', 'LENA', 'Kestrel'] })];
    expect(loadedCodex(build())[0]!.aliases).toEqual(['Lena', 'Kestrel']);
    expect(at(build(), 'codex[0].aliases[0]')[0]?.message).toContain("duplicates this entry's own name");
    expect(at(build(), 'codex[0].aliases[1]')[0]?.message).toContain("duplicates this entry's own name");
    expect(at(build(), 'codex[0].aliases[3]')[0]?.message).toContain('duplicate alias');
    expect(at(build(), 'codex[0].aliases[4]')).toEqual([]);
  });

  it('keeps an alias that is another entry’s name, and says which entry wins detection', () => {
    const codex = [entry({ aliases: ['Sten'] }), entry({ id: ENTRY_TWO, name: 'Sten' })];
    expect(loadedCodex(codex)[0]!.aliases).toEqual(['Sten']);
    expect(at(codex, 'codex[0].aliases[0]')[0]?.message).toContain('codex[1]');
  });

  it('refuses an alias list that is not an array of strings', () => {
    expect(at([entry({ aliases: 'Lena' })], 'codex[0].aliases')[0]?.fatal).toBe(true);
    expect(at([entry({ aliases: [42] })], 'codex[0].aliases[0]')[0]?.fatal).toBe(true);
  });
});

describe('description (codex.md §2)', () => {
  it('refuses a non-string description', () => {
    expect(at([entry({ description: 42 })], 'codex[0].description')[0]?.fatal).toBe(true);
  });
});

describe('includePolicy and origin (codex.md §2, closed enums)', () => {
  it('coerces every unknown policy to "detected", and says which value it saw', () => {
    const r = report([entry({ includePolicy: 'sometimes' })]);
    expect(r.ok).toBe(true);
    expect((r.manifest as Manifest).codex![0]!.includePolicy).toBe('detected');
    // The message names the value that arrived, not the value written.
    const w = at([entry({ includePolicy: 'sometimes' })], 'codex[0].includePolicy');
    expect(w[0]?.message).toContain('"sometimes"');
    expect(w[0]?.message).not.toContain('unknown policy "detected"');
  });

  it('coerces a non-string policy the same way', () => {
    expect(loadedCodex([entry({ includePolicy: 7 })])[0]!.includePolicy).toBe('detected');
  });

  it.each(CODEX_INCLUDE_POLICIES)('accepts the policy %s without a word', (policy) => {
    const r = report([entry({ includePolicy: policy })]);
    expect(r.ok).toBe(true);
    expect(r.warnings.filter((w) => w.path === 'codex[0].includePolicy')).toEqual([]);
    expect((r.manifest as Manifest).codex![0]!.includePolicy).toBe(policy);
  });

  it('coerces an unknown origin to "agent", not to "manual"', () => {
    expect(loadedCodex([entry({ origin: 'robot' })])[0]!.origin).toBe('agent');
    expect(at([entry({ origin: 'robot' })], 'codex[0].origin')[0]?.message).toContain('"robot"');
  });

  it('defaults an ABSENT origin to "manual" — a stated default, not a coercion, and silent', () => {
    const without = entry();
    delete without.origin;
    const r = report([without]);
    expect(r.ok).toBe(true);
    expect((r.manifest as Manifest).codex![0]!.origin).toBe('manual');
    expect(r.warnings.filter((w) => w.path === 'codex[0].origin')).toEqual([]);
  });

  it.each(CODEX_ORIGINS)('accepts the origin %s without a coercion', (origin) => {
    const r = report([entry({ origin })]);
    expect((r.manifest as Manifest).codex![0]!.origin).toBe(origin);
    expect(r.warnings.filter((w) => w.path === 'codex[0].origin')).toEqual([]);
  });
});

describe('type (codex.md §2 — a closed enum that is NOT closed on load)', () => {
  it('keeps an unknown type, because a custom type is v0.2 and never dropped', () => {
    const r = report([entry({ type: 'deity' })]);
    expect(r.ok).toBe(true);
    expect((r.manifest as Manifest).codex![0]!.type).toBe('deity');
    expect(at([entry({ type: 'deity' })], 'codex[0].type')[0]?.message).toContain('kept');
  });

  it('writes "other" for a missing type and warns, naming the enum', () => {
    const without = entry();
    delete without.type;
    const r = report([without]);
    expect((r.manifest as Manifest).codex![0]!.type).toBe('other');
    const w = r.warnings.find((x) => x.path === 'codex[0].type');
    for (const member of CODEX_TYPES) expect(w?.message).toContain(member);
  });

  it.each(CODEX_TYPES)('accepts the type %s with no complaint', (type) => {
    expect(report([entry({ type })]).warnings.filter((w) => w.path === 'codex[0].type')).toEqual([]);
  });
});

describe('sources (codex.md §2)', () => {
  it('refuses a malformed source object', () => {
    expect(at([entry({ sources: [42] })], 'codex[0].sources[0]')[0]?.fatal).toBe(true);
    expect(at([entry({ sources: [{ quote: 'q' }] })], 'codex[0].sources[0].docId')[0]?.fatal).toBe(true);
    expect(at([entry({ sources: [{ docId: DOC }] })], 'codex[0].sources[0].quote')[0]?.fatal).toBe(true);
  });
});

describe('ids and timestamps', () => {
  it('refuses a codex id that is not "c_" + 10 Crockford, because the id is a filename', () => {
    expect(at([entry({ id: 'c_x' })], 'codex[0].id')[0]?.message).toContain('Crockford');
    expect(at([entry({ id: 'n_0000000001' })], 'codex[0].id')[0]?.fatal).toBe(true);
  });

  it('refuses a duplicate entry id — two entries on one id is one redundancy file', () => {
    const r = report([entry(), entry({ name: 'Sten' })]);
    expect(r.ok).toBe(false);
    expect(r.errors.map((e) => e.path)).toContain('codex[1].id');
  });

  it('warns on a malformed timestamp and says the field is ignored, never refusing', () => {
    const r = report([entry({ createdAt: 'not-a-date' })]);
    expect(r.ok).toBe(true);
    expect(r.warnings.find((w) => w.path === 'codex[0].createdAt')?.message).toContain('ignoring field');
  });

  it('accepts an entry carrying no timestamps at all — the §5.4 rebuild case', () => {
    const without = entry();
    delete without.createdAt;
    delete without.updatedAt;
    const r = report([without]);
    expect(r.ok).toBe(true);
    expect(r.warnings.filter((w) => w.path.startsWith('codex'))).toEqual([]);
  });
});

describe('the manifest path is reached, and named', () => {
  it('names the field path of a violation in a caotang.json that would have loaded before', () => {
    const r = report([entry({ includePolicy: 'sometimes' })]);
    expect(r.warnings.find((x) => x.path === 'codex[0].includePolicy')?.path).toBe('codex[0].includePolicy');
    expect(r.ok).toBe(true);
  });

  it('is reached for an entry beyond the first, with its own index', () => {
    const codex = [entry(), entry({ id: ENTRY_TWO, name: 'Sten', keywords: ['k'.repeat(65)] })];
    expect(at(codex, 'codex[1].keywords[0]')).toHaveLength(1);
    expect(at(codex, 'codex[0].keywords[0]')).toHaveLength(0);
  });
});

// §2 step 4 imports orphan documents after validation returns, so an attachment to a document that exists only as a file is
// dangling to `validateManifest` and resolved a step later: dropping it in step 3 would delete the link step 4 exists to keep.
describe('referential rules live in the loader, not in step 3', () => {
  it('keeps an attachment to a document that step 4 has not adopted yet', async () => {
    const state = createProjectState(createEmptyManifest('Keeper', T0));
    // The document has to exist as a file for step 4 to import it.
    addDocument(state, { parentId: 'manuscript', title: 'Adrift', body: 'x', now: T0, id: 'n_0RPHAN0001' });
    state.manifest.codex = [{ ...(entry() as unknown as CodexEntry), attachments: ['n_0RPHAN0001'] }];
    const fs = new MemoryArtifactFs();
    await writeProject(fs, state, { now: T0 });

    // Now make it an orphan: the file stays, the tree entry goes.
    const manifest = JSON.parse(await fs.read('caotang.json')) as Record<string, unknown>;
    manifest['tree'] = (manifest['tree'] as Array<Record<string, unknown>>).filter((n) => n['id'] !== 'n_0RPHAN0001');

    const { state: loaded } = await readProject(fs, { manifestText: JSON.stringify(manifest, null, 2), now: T0 });
    expect(loaded.documents.has('n_0RPHAN0001')).toBe(true);
    expect(loaded.manifest.codex![0]!.attachments).toEqual(['n_0RPHAN0001']);
  });

  it('drops a genuinely dangling attachment, with a notice, and never blocks the load', async () => {
    const state = createProjectState(createEmptyManifest('Keeper', T0));
    state.manifest.codex = [
      { ...(entry() as unknown as CodexEntry), attachments: ['n_NOSUCHNODE'], sources: [{ docId: 'n_ALSONO', quote: 'q' }] },
    ];
    const fs = new MemoryArtifactFs();
    await writeProject(fs, state, { now: T0 });
    const { state: loaded, notices } = await readProject(fs, { now: T0 });
    expect(loaded.manifest.codex![0]!.attachments).toEqual([]);
    expect(loaded.manifest.codex![0]!.sources).toEqual([]);
    expect(notices.some((n) => n.path === 'codex.c_0000000001.attachments')).toBe(true);
    expect(notices.some((n) => n.path === 'codex.c_0000000001.sources')).toBe(true);
  });

  it('leaves a resolving attachment and a resolving source entirely alone', async () => {
    const state = createProjectState(createEmptyManifest('Keeper', T0));
    addDocument(state, { parentId: 'manuscript', title: 'Landing', body: 'x', now: T0, id: DOC });
    state.manifest.codex = [{ ...(entry() as unknown as CodexEntry), attachments: [DOC], sources: [{ docId: DOC, quote: 'q' }] }];
    const fs = new MemoryArtifactFs();
    await writeProject(fs, state, { now: T0 });
    const { state: loaded, notices } = await readProject(fs, { now: T0 });
    expect(loaded.manifest.codex![0]!.attachments).toEqual([DOC]);
    expect(loaded.manifest.codex![0]!.sources).toEqual([{ docId: DOC, quote: 'q' }]);
    expect(notices.filter((n) => n.path.includes('codex'))).toEqual([]);
  });
});

describe('the trigger has already fired', () => {
  it('the row said nothing could write a codex[] entry; codex.upsert does, and validates nothing', () => {
    const TICK = 1_760_000_000_000;
    const h = storeHarness({
      state: createProjectState(createEmptyManifest('Probe'), { now: new Date(TICK) }),
      clock: { now: () => TICK },
      createdAt: TICK,
      permission: { approvedPlan: false, confirmed: true },
    });

    // Aliases duplicated case-insensitively against the name: the command accepts them and the loader dedupes them.
    const result = h.send('codex.upsert', {
      entries: [{ action: 'create', name: 'Elena', aliases: ['Elena', 'elena', 'Lena'], type: 'character', description: 'A keeper.' }],
    });
    expect(result.ok).toBe(true);
    expect(h.state.manifest.codex).toHaveLength(1);

    const r = validateManifest(h.state.manifest, { docFiles: [] });
    expect(r.ok).toBe(true);
    expect((r.manifest as Manifest).codex![0]!.aliases).toEqual(['Lena']);

    // 21 exclude phrases: the command refuses the batch, and the loader's warning stays for a manifest a hand edit wrote.
    const tooMany = h.send('codex.upsert', {
      entries: [{ action: 'create', name: 'Mara', exclude: Array.from({ length: 21 }, (_, i) => `phrase ${i}`), type: 'character' }],
    });
    expect(tooMany.ok).toBe(false);
    expect(h.state.manifest.codex).toHaveLength(1);

    const handWritten = structuredClone(h.state.manifest);
    handWritten.codex![0]!.exclude = Array.from({ length: 21 }, (_, i) => `phrase ${i}`);
    const warned = validateManifest(handWritten, { docFiles: [] });
    expect(warned.warnings.find((w) => w.path === 'codex[0].exclude')?.message).toContain('over the 20 limit');
  });
});

// If either surface grows a second copy of §2's coercion, this stops being true.
describe('one implementation of each coercion', () => {
  const file = (...lines: string[]) => parseCodexFile(['---', 'id: c_0000000001', 'name: Elena', ...lines, '---', '', 'x', ''].join('\n'));

  it('the manifest path and the redundancy-file path agree on the same unknown value', () => {
    const parsed = file('includePolicy: sometimes');
    expect(parsed.frontMatter.includePolicy).toBe('detected');
    expect(loadedCodex([entry({ includePolicy: 'sometimes' })])[0]!.includePolicy).toBe(parsed.frontMatter.includePolicy);
  });

  it('the file path keeps an unknown type and defaults an empty one, like the manifest path', () => {
    expect(file('type: deity').frontMatter.type).toBe('deity');
    expect(file('type:').frontMatter.type).toBe('other');
    expect(loadedCodex([entry({ type: 'deity' })])[0]!.type).toBe('deity');
  });
});
