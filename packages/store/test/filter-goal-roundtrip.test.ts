/**
 * The round-trip gate for `filters[]` and `goals[]` (store-02). The load drops a malformed saved filter or goal with a warning,
 * which is only safe while the drop list is empty for everything the app writes: so every criterion key and value shape the load
 * tolerates, and every goal shape it keeps, goes through the store's own writer and loader and must come back unchanged.
 *
 * The fixture is derived, not listed: the criterion keys are the bus's `CRITERIA_KEYS`, and the goal enums are covered as
 * `Record<Union, true>`, so a variant the bus gains is in the next run or breaks the typecheck.
 */

import { describe, expect, it } from 'vitest';
import {
  CRITERIA_KEYS,
  type FurnitureRoot,
  type GoalComparatorParam,
  type GoalKindParam,
  type GoalMetricParam,
} from '@caotang/bus';
import {
  MemoryArtifactFs,
  createEmptyManifest,
  createProjectState,
  readProject,
  writeProject,
  type ProjectGoal,
  type SavedFilter,
} from '../src/index.js';

const T = new Date('2026-10-20T08:00:00.000Z');
const ISO = T.toISOString();

/** The bus's own enums, exhaustively: a new variant stops this file compiling, and the last tests check the fixture uses each. */
const GOAL_KINDS: Record<GoalKindParam, true> = { project: true, weekly: true, monthly: true };
const GOAL_METRICS: Record<GoalMetricParam, true> = { words: true, chars: true };
const GOAL_COMPARATORS: Record<GoalComparatorParam, true> = { 'at-least': true, 'at-most': true, about: true };
const FILTER_ROOTS: Record<FurnitureRoot, true> = { manuscript: true, research: true };

/** The five shapes a criterion value can hold (binder-filters §2); every key is exercised with every one. */
const CRITERION_VALUES = {
  string: (key: string): unknown => `probe-${key}`,
  number: (): unknown => 42,
  boolean: (): unknown => true,
  null: (): unknown => null,
  list: (key: string): unknown => [`probe-${key}`],
} as const;
type ValueKind = keyof typeof CRITERION_VALUES;
const VALUE_KINDS = Object.keys(CRITERION_VALUES) as ValueKind[];

/** A saved filter of the shape the store's own `binder.saveFilter` apply writes. */
function savedFilter(
  id: string,
  name: string,
  root: FurnitureRoot | undefined,
  criteria: Record<string, unknown>,
): SavedFilter {
  return {
    id,
    name,
    ...(root !== undefined ? { root } : {}),
    criteria,
    createdAt: ISO,
    updatedAt: ISO,
  };
}

/** A project goal of the shape the store's own `project.saveGoal` apply writes. */
function projectGoal(
  id: string,
  metric: GoalMetricParam,
  comparator: GoalComparatorParam,
  target: number,
  extra: Partial<ProjectGoal> = {},
): ProjectGoal {
  return {
    id,
    nodeId: 'manuscript',
    metric,
    comparator,
    target,
    ...extra,
    createdAt: ISO,
    updatedAt: ISO,
  };
}

/** One filter per value kind, each carrying every criterion key the bus accepts. */
function criteriaOfKind(kind: ValueKind): Record<string, unknown> {
  return Object.fromEntries(CRITERIA_KEYS.map((key) => [key, CRITERION_VALUES[kind](key)]));
}

const FILTERS: SavedFilter[] = [
  savedFilter('q_01H2K3M4N5', 'Every criterion, as a string', 'manuscript', criteriaOfKind('string')),
  savedFilter('q_02H2K3M4N5', 'Every criterion, as a number', 'research', criteriaOfKind('number')),
  savedFilter('q_03H2K3M4N5', 'Every criterion, as a boolean', undefined, criteriaOfKind('boolean')),
  savedFilter('q_04H2K3M4N5', 'Every criterion, as null', undefined, criteriaOfKind('null')),
  savedFilter('q_05H2K3M4N5', 'Every criterion, as a list', 'manuscript', criteriaOfKind('list')),
  savedFilter('q_06H2K3M4N5', 'A filter that matches everything', undefined, {}),
];

const GOALS: ProjectGoal[] = [
  // A project goal: no session kind, no reset day — the shape the apply writes.
  projectGoal('g_01H2K3M4N5', 'words', 'at-least', 80_000),
  projectGoal('g_02H2K3M4N5', 'chars', 'at-most', 400_000, { deadline: '2026-12-31' }),
  projectGoal('g_03H2K3M4N5', 'words', 'about', 75_000, { archived: false }),
  // A weekly goal: the reset day is a weekday. A session goal keeps §9.3's invariants, or the loader drops it.
  projectGoal('g_04H2K3M4N5', 'words', 'at-least', 2_000, { kind: 'weekly', resetDay: 0 }),
  projectGoal('g_05H2K3M4N5', 'words', 'at-least', 12_000, { kind: 'weekly', resetDay: 6 }),
  projectGoal('g_06H2K3M4N5', 'words', 'at-least', 9_000, { kind: 'weekly', resetDay: 3, archived: true }),
  // A monthly goal: the reset day is a day of the month, or `last`.
  projectGoal('g_07H2K3M4N5', 'words', 'at-least', 8_000, { kind: 'monthly', resetDay: 1 }),
  projectGoal('g_08H2K3M4N5', 'words', 'at-least', 48_000, { kind: 'monthly', resetDay: 28 }),
  projectGoal('g_09H2K3M4N5', 'words', 'at-least', 7_500, { kind: 'monthly', resetDay: 'last', archived: false }),
  // A session goal with no reset day: the bus hint says to leave it out for the first day of the week.
  projectGoal('g_10H2K3M4N5', 'words', 'at-least', 1_500, { kind: 'weekly' }),
  // A goal on a folder of its own: only a session goal is bound to the manuscript root.
  projectGoal('g_11H2K3M4N5', 'words', 'at-least', 3_000, { nodeId: 'research' }),
];

/** The fixture through the store's own writer. */
async function written(): Promise<MemoryArtifactFs> {
  const manifest = createEmptyManifest('The Lighthouse Keeper', T);
  manifest.filters = FILTERS;
  manifest.goals = GOALS;
  const fs = new MemoryArtifactFs();
  await writeProject(fs, createProjectState(manifest), { now: T });
  return fs;
}

describe('every filter shape the loader tolerates and every goal shape the loader keeps, through the writer and the loader', () => {
  it('comes back with nothing dropped and nothing changed', async () => {
    const loaded = await readProject(await written());

    expect(loaded.report.ok).toBe(true);
    expect(loaded.report.warnings).toEqual([]);
    expect(loaded.state.manifest.filters).toEqual(FILTERS);
    expect(loaded.state.manifest.goals).toEqual(GOALS);
  });

  it('writes them into the manifest as JSON a next open can read', async () => {
    const text = await (await written()).read('caotang.json');
    expect(() => JSON.parse(text)).not.toThrow();
    expect(text).not.toContain('undefined');
  });
});

describe('the fixture covers the whole vocabulary', () => {
  it('covers every criterion key the bus accepts, with every value kind', () => {
    const keys = CRITERIA_KEYS;
    expect(keys.length).toBeGreaterThan(0);

    const kindFilters = FILTERS.slice(0, VALUE_KINDS.length);
    for (const filter of kindFilters) {
      expect(Object.keys(filter.criteria).sort()).toEqual([...keys].sort());
    }

    const kindOf = (value: unknown): string => {
      if (value === null) return 'null';
      if (Array.isArray(value)) return 'list';
      return typeof value;
    };
    expect(kindFilters.map((filter) => kindOf(Object.values(filter.criteria)[0]))).toEqual([...VALUE_KINDS]);
  });

  it('covers every goal kind, metric, comparator and reset-day shape the bus accepts', () => {
    expect(new Set(GOALS.map((goal) => goal.kind ?? 'project'))).toEqual(new Set(Object.keys(GOAL_KINDS)));
    expect(new Set(GOALS.map((goal) => goal.metric))).toEqual(new Set(Object.keys(GOAL_METRICS)));
    expect(new Set(GOALS.map((goal) => goal.comparator))).toEqual(new Set(Object.keys(GOAL_COMPARATORS)));

    expect(GOALS.filter((goal) => goal.kind === 'weekly').map((goal) => goal.resetDay)).toEqual(
      expect.arrayContaining([0, 6]),
    );
    expect(GOALS.filter((goal) => goal.kind === 'monthly').map((goal) => goal.resetDay)).toEqual(
      expect.arrayContaining([1, 28, 'last']),
    );
  });

  it('covers every filter root, with and without one', () => {
    expect(new Set(FILTERS.map((filter) => filter.root ?? 'none'))).toEqual(
      new Set([...Object.keys(FILTER_ROOTS), 'none']),
    );
  });

  it('covers every optional goal field, with and without it', () => {
    expect(GOALS.some((goal) => goal.deadline !== undefined)).toBe(true);
    expect(GOALS.some((goal) => goal.deadline === undefined)).toBe(true);
    expect(GOALS.some((goal) => goal.archived !== undefined)).toBe(true);
    expect(GOALS.some((goal) => goal.archived === undefined)).toBe(true);
  });

  it('covers a session goal with no reset day, and a goal on a folder of its own', () => {
    expect(GOALS.some((goal) => goal.kind === 'weekly' && goal.resetDay === undefined)).toBe(true);
    expect(GOALS.some((goal) => goal.nodeId !== 'manuscript')).toBe(true);
  });
});
