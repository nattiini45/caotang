/**
 * Save-time validation and clamps for saved filters and project goals — the rules the
 * `binder.saveFilter` and `project.saveGoal` commands apply before they write
 * ([binder-filters.md §2, §5](docs/architecture/binder-filters.md), [goals-progress.md §2.2, §4](docs/architecture/goals-progress.md)).
 *
 * Both functions are pure. They take the draft, the current state and an injected
 * clock, and return either the value to store or the reasons to refuse. The command
 * owns the write; this module owns what a legal write is.
 *
 * A filter's over-long values are clamped and the clamp is reported. A goal over its
 * count is refused, because a goal cannot be truncated.
 */
import { ID_BODY_PATTERN } from '@caotang/ids';
import type { TreeNode } from '@caotang/store';

import { createBinderIndex } from './binder-index.js';
import { FILTER_ROOTS, VOCABULARY_CRITERIA, vocabularyIds, type FilterRoot } from './criteria.js';
import { readCriteria } from './criteria-read.js';
import { isLocalDay, type LocalDay } from './day.js';
import { clampCodePoints, isGiven, isWholeNumber } from './guards.js';
import {
  GOAL_COMPARATORS,
  GOAL_KINDS,
  GOAL_METRICS,
  LIMIT_EXCLUSIONS,
  isResetDayOf,
  sessionGoalProblems,
  type GoalComparator,
  type GoalKind,
  type GoalMetric,
  type LimitExclusion,
  type ProjectGoal,
} from './goal.js';
import type { SavedFilter } from './filter-load.js';
import { MAX_FILTER_NAME_CHARS, MAX_GOALS, MAX_SAVED_FILTERS } from './limits.js';

/** The result of a save check: the value to write, or every reason it may not be written. */
export type SaveOutcome<T> =
  | { readonly ok: true; readonly value: T; readonly clamped: readonly string[] }
  | { readonly ok: false; readonly errors: readonly string[] };

/** The manifest's vocabulary, as the save checks need it. */
export interface VocabularyShape {
  readonly statuses: readonly { readonly id: string }[];
  readonly labels: readonly { readonly id: string }[];
}

/** What a saved filter and a goal each are to the id and count checks they share. */
const FILTER_KIND = { noun: 'saved filter', plural: 'saved filters', idNoun: 'saved-filter', prefix: 'q', max: MAX_SAVED_FILTERS };
const GOAL_KIND: SavedKind = { noun: 'goal', plural: 'goals', idNoun: 'goal', prefix: 'g', max: MAX_GOALS };

type SavedKind = typeof FILTER_KIND;

/**
 * The id a draft is saved under and the entry it updates, if any. Refused for a new entry with no id and no generator, a new id that is
 * not the kind's id shape, and a new entry past the kind's cap.
 */
function identify<T extends { readonly id: string }>(
  draftId: string | undefined,
  context: { readonly existing: readonly T[]; readonly newId?: () => string },
  kind: SavedKind,
  errors: string[],
): { readonly id: string | undefined; readonly existing: T | undefined } {
  const existing = draftId === undefined ? undefined : context.existing.find((entry) => entry.id === draftId);
  const id = draftId ?? context.newId?.();
  if (id === undefined) {
    errors.push(`a new ${kind.noun} needs an id, and no id generator was given`);
  } else if (existing === undefined && !new RegExp(`^${kind.prefix}_${ID_BODY_PATTERN}$`).test(id)) {
    errors.push(`"${id}" is not a ${kind.idNoun} id (${kind.prefix}_ followed by 10 base32 characters)`);
  }
  if (existing === undefined && context.existing.length >= kind.max) {
    errors.push(`a project holds at most ${kind.max} ${kind.plural}`);
  }
  return { id, existing };
}

export interface SavedFilterDraft {
  /** Absent for a new filter; present for an update by id, or a new filter with a chosen id. */
  readonly id?: string;
  readonly name: string;
  /** Untrusted text from the caller, so it is typed as text and checked here. */
  readonly root?: string | null;
  /** The raw criteria as the caller holds them. Checked here, not trusted. */
  readonly criteria: unknown;
}

export interface SavedFilterSaveContext {
  readonly vocabulary: VocabularyShape;
  readonly existing: readonly SavedFilter[];
  readonly now: Date;
  /** Mints an id for a new filter. Required when the draft carries none. */
  readonly newId?: () => string;
}

/**
 * Create or update a saved filter. Refused for: a malformed id, a missing name, an
 * unknown root, a criterion the build does not know, a malformed criterion value, a
 * vocabulary id the project does not have, or a 51st filter. Over-long text, names and
 * arrays are clamped and each clamp is reported.
 */
export function prepareSavedFilter(draft: SavedFilterDraft, context: SavedFilterSaveContext): SaveOutcome<SavedFilter> {
  const errors: string[] = [];
  const clamped: string[] = [];

  const { id, existing } = identify(draft.id, context, FILTER_KIND, errors);
  const name = readName(draft.name, errors, clamped);

  let root: FilterRoot | undefined;
  if (isGiven(draft.root)) {
    if ((FILTER_ROOTS as readonly string[]).includes(draft.root)) root = draft.root as FilterRoot;
    else errors.push('root must be "manuscript" or "research", or absent for both');
  }

  const reading = readCriteria(draft.criteria);
  for (const key of reading.unknown) errors.push(`unknown criterion "${key}"`);
  errors.push(...reading.malformed);
  clamped.push(...reading.clamped);

  const vocabulary = vocabularyIds(context.vocabulary);
  for (const { key, ids, noun } of VOCABULARY_CRITERIA) {
    const id = reading.criteria[key];
    if (id !== undefined && !vocabulary[ids].has(id)) errors.push(`${key} "${id}" is not a ${noun} in this project`);
  }

  if (errors.length > 0 || id === undefined || name === undefined) return { ok: false, errors };

  const now = context.now.toISOString();
  const value: SavedFilter = {
    id,
    name,
    ...(root !== undefined ? { root } : {}),
    criteria: reading.criteria,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  return { ok: true, value, clamped };
}

function readName(raw: unknown, errors: string[], clamped: string[]): string | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') {
    errors.push('a saved filter needs a name');
    return undefined;
  }
  const fitted = clampCodePoints(raw.trim(), MAX_FILTER_NAME_CHARS);
  if (fitted.clamped) clamped.push(`name clamped to ${MAX_FILTER_NAME_CHARS} characters`);
  return fitted.text;
}

export interface ProjectGoalDraft {
  /** Absent for a new goal; present for an update by id, or a new goal with a chosen id. */
  readonly id?: string;
  readonly nodeId: string;
  /** `words` (the default), `chars` (goals-progress §9.2) or `pages` (goals-progress §11). */
  readonly metric?: string;
  /** `project` (the default), `weekly` or `monthly` (goals-progress §9.3). */
  readonly kind?: string | null;
  /** A weekly goal's reset weekday (0 Sunday to 6 Saturday) or a monthly goal's reset day (1 to 28, or `last`); goals-progress §9.3. */
  readonly resetDay?: number | string | null;
  /** What a section limit leaves out of its count (goals-progress §11); null or absent for none. */
  readonly exclude?: readonly string[] | null;
  readonly comparator: string;
  readonly target: number;
  readonly deadline?: string | null;
  readonly archived?: boolean | null;
}

export interface ProjectGoalSaveContext {
  readonly tree: readonly TreeNode[];
  readonly existing: readonly ProjectGoal[];
  readonly now: Date;
  /** Mints an id for a new goal. Required when the draft carries none. */
  readonly newId?: () => string;
}

/**
 * Create or update a project goal. Refused for: a malformed id; a node that is not the
 * manuscript root or a folder (a missing node counts); an unknown metric, kind or comparator;
 * a target that is not a positive whole number of words; a deadline that is not a real
 * date; a weekly or monthly goal (goals-progress §9.3) that is not on the manuscript root, is
 * not in words, is not `at-least`, or has a deadline; and a 21st goal. Nothing is clamped: a
 * goal's values are either right or refused.
 */
export function prepareProjectGoal(draft: ProjectGoalDraft, context: ProjectGoalSaveContext): SaveOutcome<ProjectGoal> {
  const errors: string[] = [];
  const index = createBinderIndex(context.tree);

  const { id, existing } = identify(draft.id, context, GOAL_KIND, errors);
  if (!index.isGoalTarget(draft.nodeId)) {
    errors.push(`goal target "${draft.nodeId}" must be the manuscript root or a folder`);
  }
  const metric: GoalMetric | undefined =
    draft.metric === undefined || draft.metric === 'words'
      ? 'words'
      : (GOAL_METRICS as readonly string[]).includes(draft.metric)
        ? (draft.metric as GoalMetric)
        : undefined;
  if (metric === undefined) errors.push(`unknown metric "${draft.metric}"; goals measure words, characters or pages`);
  let kind: GoalKind = 'project';
  if (isGiven(draft.kind)) {
    if ((GOAL_KINDS as readonly string[]).includes(draft.kind)) kind = draft.kind as GoalKind;
    else errors.push(`unknown kind "${draft.kind}"; a goal is project, weekly or monthly`);
  }
  const comparator = (GOAL_COMPARATORS as readonly string[]).includes(draft.comparator)
    ? (draft.comparator as GoalComparator)
    : undefined;
  if (comparator === undefined) errors.push(`unknown comparator "${draft.comparator}"`);
  if (!isWholeNumber(draft.target) || draft.target <= 0) {
    errors.push('target must be a positive whole number of words');
  }
  let deadline: LocalDay | undefined;
  if (isGiven(draft.deadline)) {
    if (isLocalDay(draft.deadline)) deadline = draft.deadline;
    else errors.push('deadline must be a real date in YYYY-MM-DD form');
  }
  if (isGiven(draft.archived) && typeof draft.archived !== 'boolean') {
    errors.push('archived must be true or false');
  }
  // goals-progress §11: exclusions are a non-empty list of the four names with no repeats.
  let exclude: LimitExclusion[] | undefined;
  if (isGiven(draft.exclude)) {
    const list = draft.exclude;
    const known = (value: unknown): boolean => typeof value === 'string' && (LIMIT_EXCLUSIONS as readonly string[]).includes(value);
    if (!Array.isArray(list) || list.length === 0 || !list.every(known) || new Set(list).size !== list.length) {
      errors.push(`exclude must be a non-empty list of ${LIMIT_EXCLUSIONS.join(', ')} with no repeats`);
    } else {
      exclude = list as LimitExclusion[];
    }
  }
  errors.push(
    ...sessionGoalProblems({
      kind,
      nodeId: draft.nodeId,
      metric: draft.metric ?? 'words',
      comparator: draft.comparator,
      hasDeadline: isGiven(draft.deadline),
      resetDay: draft.resetDay,
      exclude: draft.exclude,
    }),
  );
  const resetDay =
    (kind === 'weekly' || kind === 'monthly') && isGiven(draft.resetDay) && isResetDayOf(kind, draft.resetDay)
      ? draft.resetDay
      : undefined;

  if (errors.length > 0 || id === undefined || comparator === undefined || metric === undefined) return { ok: false, errors };

  const now = context.now.toISOString();
  const value: ProjectGoal = {
    id,
    nodeId: draft.nodeId,
    metric,
    ...(kind !== 'project' ? { kind } : {}),
    ...(resetDay !== undefined ? { resetDay } : {}),
    ...(exclude !== undefined ? { exclude } : {}),
    comparator,
    target: draft.target,
    ...(deadline !== undefined ? { deadline } : {}),
    ...(draft.archived === true ? { archived: true } : {}),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  return { ok: true, value, clamped: [] };
}
