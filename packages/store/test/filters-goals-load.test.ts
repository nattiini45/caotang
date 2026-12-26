/**
 * `filters[]` and `goals[]` on load — binder-filters §4, goals-progress §2.2/§3/§9.3.
 *
 * Both arrays hold the author's own saved work, and neither was checked when a
 * `caotang.json` was opened. A manifest carrying `"filters": {}` reached the
 * writer as an object with no `.map` on it, so every save of that project died;
 * a goal missing its `comparator` reached the serializer, which wrote the bare
 * word `undefined` into the file and made the next open unparseable.
 *
 * **The convention locked here is the one `recipes[]` already sets in
 * validate.ts**: a malformed entry is *dropped with a warning* and the load
 * goes on. A refusal would be the wrong answer in both cases, and the specs say
 * so in the same words — binder-filters §4 ("a broken saved query must never
 * block a project load") and goals-progress §3 ("unknown comparator/metric →
 * goal dropped with load warning"). A saved query is a view over the tree, not
 * the tree: a project whose one filter is broken still has documents, and
 * refusing to open it would turn a cosmetic fault into a lost project.
 *
 * The two halves of the rule are kept apart, because the two kinds of field
 * cost different things: a **required** field the entry cannot do without (a
 * filter's `id`, a goal's `comparator`) takes the entry with it, because the
 * serializer writes those unconditionally; an **optional** field that is
 * malformed (a filter's unknown criterion key, a goal's `deadline` or
 * `resetDay`) is dropped on its own and the entry is kept, because the field
 * has a documented meaning when absent.
 *
 * The ids are checked as the bus checks them (`q_`/`g_` + 10 Crockford chars)
 * and must be unique in their array, because an entry the bus would refuse to
 * update or undo is one the author can never edit or delete again. A weekly or
 * monthly goal also has to keep goals-progress §9.3's invariants — it attaches
 * to the manuscript root, counts words, is `at-least` and takes no deadline —
 * for the same reason: every `project.saveGoal` refuses one that does not.
 */

import { describe, expect, it } from 'vitest';
import {
  MANIFEST_FILE,
  MemoryArtifactFs,
  createEmptyManifest,
  createProjectState,
  readProject,
  validateManifest,
  writeProject,
  type Manifest,
  type ProjectGoal,
  type SavedFilter,
} from '../src/index.js';

const T = new Date('2026-10-18T08:00:00.000Z');
const ISO = T.toISOString();

/** A saved filter of the spec's shape (binder-filters §2). */
const GOOD_FILTER: SavedFilter = {
  id: 'q_01H2K3M4N5',
  name: 'Drafts about the sea',
  root: 'manuscript',
  criteria: { statusId: 'draft' },
  createdAt: ISO,
  updatedAt: ISO,
};

/** A project goal of the spec's shape (goals-progress §2.2). */
const GOOD_GOAL: ProjectGoal = {
  id: 'g_01H2K3M4N5',
  nodeId: 'manuscript',
  metric: 'words',
  comparator: 'at-least',
  target: 80_000,
  createdAt: ISO,
  updatedAt: ISO,
};

/** A fresh copy with some fields changed: the validator edits entries in place, so an expectation is never the object under test. */
const filter = (over: Record<string, unknown> = {}): SavedFilter => ({ ...structuredClone(GOOD_FILTER), ...over }) as SavedFilter;
const goal = (over: Record<string, unknown> = {}): ProjectGoal => ({ ...structuredClone(GOOD_GOAL), ...over }) as ProjectGoal;

function base(): Manifest {
  return createEmptyManifest('The Lighthouse Keeper', T);
}

/** Loads a manifest holding these entries; `toStrictEqual` on the kept ones also proves a dropped field is gone, not `undefined`. */
function loadWith(key: 'filters' | 'goals', entries: unknown) {
  const m = base() as unknown as Record<string, unknown>;
  m[key] = entries;
  const r = validateManifest(m, { docFiles: [] });
  expect(r.ok).toBe(true);
  return { kept: r.manifest?.[key], warned: r.warnings.map((w) => w.path) };
}

describe('filters[] and goals[] as a whole', () => {
  it.each<['filters' | 'goals', SavedFilter | ProjectGoal, SavedFilter | ProjectGoal]>([
    ['filters', filter(), GOOD_FILTER],
    ['goals', goal(), GOOD_GOAL],
  ])('keeps a well-formed entry of %s as it is, with no warning, and leaves the input untouched', (key, input, good) => {
    const { kept, warned } = loadWith(key, [input]);
    expect(warned).toEqual([]);
    expect(kept).toEqual([structuredClone(good)]);
    expect(input).toEqual(good);
  });

  it.each<['filters' | 'goals', unknown]>([
    ['filters', {}],
    ['goals', { g_1: goal() }],
  ])('drops a %s value that is not an array, with a warning, and the project still opens', (key, value) => {
    const m = base() as unknown as Record<string, unknown>;
    m[key] = value;
    const r = validateManifest(m, { docFiles: [] });
    expect(r.ok).toBe(true);
    expect(r.warnings.map((w) => w.path)).toContain(key);
    expect(r.manifest).not.toHaveProperty(key);
  });
});

describe('filters[] on load (binder-filters §4)', () => {
  it.each<[string, unknown[], string[], SavedFilter[]]>([
    ['drops a filter that is not a saved filter, and keeps the ones that are', [filter(), { id: 'q_02H2K3M4N5' }, 'not a filter'], ['filters[1]', 'filters[2]'], [filter()]],
    ['drops a filter whose criteria are not an object', [filter({ criteria: 'the sea' })], ['filters[0]'], []],
    ['drops a filter with no id to name it by', [{ name: 'Nameless', criteria: {}, createdAt: ISO, updatedAt: ISO }], ['filters[0]'], []],
    // The bus refuses any other id at every command boundary, so such a filter could never be renamed or undone.
    ['drops a filter whose id is not the shape the bus enforces', [filter({ id: 'banana' }), filter({ id: 'q_NOTANID01' })], ['filters[0]', 'filters[1]'], []],
    ['drops a filter with a blank name, and a second filter that repeats an id', [filter({ name: '   ' }), filter(), filter({ name: 'The second one' })], ['filters[0]', 'filters[2].id'], [filter()]],
    // binder-filters §2: "name ≤ 60 characters", counted in code points as the bus counts them.
    ['drops a filter whose name is longer than the bus accepts', [filter({ name: 'x'.repeat(61) })], ['filters[0]'], []],
    ['keeps a filter whose name is 31 emoji, which is 31 characters and not 62', [filter({ name: '🌊'.repeat(31) })], [], [filter({ name: '🌊'.repeat(31) })]],
    // The writer cannot write a non-finite number as JSON, so the load does not keep one.
    ['drops a filter whose criterion is a number JSON cannot hold', [filter({ criteria: { minWords: Number.POSITIVE_INFINITY } })], ['filters[0]'], []],
    // binder-filters §4: an unknown criterion key is dropped with a notice; kept, a typo would make every replay of the filter refuse.
    ['drops a criterion key this build does not know, and keeps the filter', [filter({ criteria: { statusId: 'draft', minWordz: 100 } })], ['filters[0].criteria.minWordz'], [filter()]],
    ['drops a root it does not know and keeps the filter, which then searches both roots', [filter({ root: 'somewhere-else' })], ['filters[0].root'], [(({ root: _root, ...rest }) => rest)(filter()) as SavedFilter]],
  ])('%s', (_, filters, warnings, expected) => {
    const { kept, warned } = loadWith('filters', filters);
    expect(warned).toEqual(warnings);
    expect(kept).toStrictEqual(expected);
  });
});

describe('goals[] on load (goals-progress §2.2 and §3)', () => {
  const session = { kind: 'weekly', resetDay: 1 };
  it.each<[string, unknown[], string[], ProjectGoal[]]>([
    [
      'drops a goal whose comparator, metric or kind this build does not know (goals-progress §3)',
      [goal({ comparator: 'roughly' }), goal({ id: 'g_02H2K3M4N5', metric: 'sentences' }), goal({ id: 'g_03H2K3M4N5', kind: 'yearly' })],
      ['goals[0]', 'goals[1]', 'goals[2]'],
      [],
    ],
    // goals-progress §11: a pages metric and a valid exclusion list are kept; an unknown, repeated, empty or session exclusion
    // would be refused by the bus, so the goal is dropped.
    [
      'keeps a section limit with pages and exclusions, and drops one whose exclusions the bus would refuse',
      [
        goal({ metric: 'pages', exclude: ['footnotes', 'captions'] }),
        goal({ id: 'g_02H2K3M4N5', exclude: ['chapters'] }),
        goal({ id: 'g_03H2K3M4N5', exclude: ['footnotes', 'footnotes'] }),
        goal({ id: 'g_04H2K3M4N5', exclude: [] }),
        goal({ id: 'g_05H2K3M4N5', ...session, exclude: ['footnotes'] }),
      ],
      ['goals[1].exclude', 'goals[2].exclude', 'goals[3].exclude', 'goals[4].exclude'],
      [goal({ metric: 'pages', exclude: ['footnotes', 'captions'] })],
    ],
    ['drops a goal missing its comparator, a field it cannot do without', [(({ comparator: _c, ...rest }) => rest)(goal())], ['goals[0]'], []],
    ['drops a goal whose id is not the shape the bus enforces, and a second goal that repeats an id', [goal({ id: 'banana' }), goal(), goal({ target: 40_000 })], ['goals[0]', 'goals[2].id'], [goal()]],
    ['drops a goal whose target is not a positive whole number', [goal({ target: 0 }), goal({ id: 'g_02H2K3M4N5', target: 'lots' })], ['goals[0]', 'goals[1]'], []],
    // An id is taken only by a goal that is kept, so a later goal reusing a dropped goal's id is not a duplicate.
    ['keeps a well-formed goal whose id a dropped goal had carried', [goal({ target: 0 }), goal()], ['goals[0]'], [goal()]],
    // goals-progress §2.2: a dangling goal is kept and flagged, and never blocks a load.
    ['keeps a goal whose node is gone, and says so', [goal({ nodeId: 'n_GONE000001' })], ['goals[0].nodeId'], [goal({ nodeId: 'n_GONE000001' })]],
    // goals-progress §2.2: only weekly and monthly goals carry a reset day.
    ['drops a project goal that carries a reset day', [goal({ resetDay: 3 })], ['goals[0]'], []],
    // A malformed reset day is dropped alone, leaving the goal on its window's default day.
    [
      'keeps a session goal with a reset day, and drops a malformed one without dropping the goal',
      [
        goal({ kind: 'weekly', resetDay: 0 }),
        goal({ id: 'g_02H2K3M4N5', kind: 'weekly', resetDay: 9 }),
        goal({ id: 'g_03H2K3M4N5', kind: 'monthly', resetDay: 'last' }),
        goal({ id: 'g_04H2K3M4N5', kind: 'monthly', resetDay: 31 }),
      ],
      ['goals[1].resetDay', 'goals[3].resetDay'],
      [
        goal({ kind: 'weekly', resetDay: 0 }),
        goal({ id: 'g_02H2K3M4N5', kind: 'weekly' }),
        goal({ id: 'g_03H2K3M4N5', kind: 'monthly', resetDay: 'last' }),
        goal({ id: 'g_04H2K3M4N5', kind: 'monthly' }),
      ],
    ],
    // The bus reads a null reset day or deadline as absent (goals-progress §4), so the load does too, and says nothing.
    ['reads a null reset day as absent', [goal({ kind: 'weekly', resetDay: null })], [], [goal({ kind: 'weekly' })]],
    ['reads a null deadline as absent', [goal({ deadline: null })], [], [goal()]],
    ['reads a null deadline on a session goal as absent too', [goal({ ...session, deadline: null })], [], [goal(session)]],
    // goals-progress §9.3: a session goal attaches to the manuscript, counts words and is at-least, or the bus refuses every save of it.
    [
      'drops a session goal that breaks a §9.3 invariant the bus enforces on every save',
      [
        goal({ ...session, nodeId: 'n_GONE000001' }),
        goal({ ...session, id: 'g_02H2K3M4N5', metric: 'chars' }),
        goal({ ...session, id: 'g_03H2K3M4N5', kind: 'monthly', comparator: 'at-most' }),
      ],
      ['goals[0]', 'goals[1]', 'goals[2]'],
      [],
    ],
    // §9.3's no-deadline rule is the one an optional field can repair: the deadline goes and the goal stays.
    ['drops the deadline a session goal cannot carry, and keeps the goal', [goal({ ...session, deadline: '2027-01-01' })], ['goals[0].deadline'], [goal(session)]],
    // manifest.ts: "Absent (an older manifest) means words."
    ['gives an absent metric the meaning the spec gives it — words', [(({ metric: _m, ...rest }) => rest)(goal())], [], [goal()]],
    ['drops a deadline that is not a day, and keeps the goal it was on', [goal({ deadline: '2026-02-30' })], ['goals[0].deadline'], [goal()]],
  ])('%s', (_, goals, warnings, expected) => {
    const { kept, warned } = loadWith('goals', goals);
    expect(warned).toEqual(warnings);
    expect(kept).toStrictEqual(expected);
  });
});

describe('a manifest whose filters or goals are malformed still saves', () => {
  it('loads, saves, and the file it wrote is JSON a next open can read', async () => {
    // The whole point: neither array was checked on load, so the values below
    // reached the writer, and the save either died on them or wrote a manifest
    // the next open could not parse.
    const fs = new MemoryArtifactFs();
    await writeProject(fs, createProjectState(base()), { now: T });
    const manifest = JSON.parse(await fs.read(MANIFEST_FILE)) as Record<string, unknown>;
    manifest['filters'] = {};
    manifest['goals'] = [{ id: 'g_01H2K3M4N5', nodeId: 'manuscript' }];
    fs.putFile(MANIFEST_FILE, JSON.stringify(manifest, null, 2));

    const loaded = await readProject(fs);
    expect(loaded.state.manifest.filters).toBeUndefined();
    expect(loaded.state.manifest.goals).toEqual([]);

    await writeProject(fs, loaded.state, { now: T });

    const written = await fs.read(MANIFEST_FILE);
    expect(() => JSON.parse(written)).not.toThrow();
    expect(written).not.toContain('undefined');
  });
});
