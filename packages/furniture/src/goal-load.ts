/**
 * Load-time tolerance for the manifest's `goals[]` — [goals-progress.md §3](docs/architecture/goals-progress.md),
 * [project-format.md §2, §6](docs/architecture/project-format.md).
 *
 * Rules, in the owning spec's words: an unknown comparator or metric drops the goal with a
 * load warning, and the dropped goal is not written back on save; a dangling `nodeId` keeps
 * the goal and flags it; an unknown field is kept in memory and dropped on the next save
 * (project-format §6); and a broken goal never blocks a project load. The reader never throws.
 *
 * The notices are plain text (see `noticeText`), so a value a manifest controls cannot reach
 * a notice unflattened.
 */
import { unknownKeys } from '@caotang/ids';
import type { LoadNotice, TreeNode } from '@caotang/store';

import { createBinderIndex } from './binder-index.js';
import { isLocalDay } from './day.js';
import { isGiven, isStamp, isWholeNumber, keptValues, noticeText, readManifestList, unknownFieldNotice } from './guards.js';
import {
  GOAL_COMPARATORS,
  GOAL_KINDS,
  GOAL_METRICS,
  LIMIT_EXCLUSIONS,
  sessionGoalProblems,
  type GoalComparator,
  type GoalKind,
  type GoalResetDay,
  type LimitExclusion,
  type ProjectGoal,
} from './goal.js';

export interface ProjectGoalLoad {
  readonly goals: readonly ProjectGoal[];
  readonly notices: readonly LoadNotice[];
}

const GOAL_KEYS: ReadonlySet<string> = new Set([
  'id',
  'nodeId',
  'metric',
  'kind',
  'resetDay',
  'exclude',
  'comparator',
  'target',
  'deadline',
  'archived',
  'createdAt',
  'updatedAt',
]);

/**
 * `tree` is optional. When it is given, a goal whose target is missing or is not a
 * folder gets a notice. The goal is still kept: a missing folder is a dangling id, which
 * the spec says must never block a load.
 */
export function parseProjectGoals(raw: unknown, tree?: readonly TreeNode[]): ProjectGoalLoad {
  const goals: ProjectGoal[] = [];
  const index = tree === undefined || !Array.isArray(raw) ? undefined : createBinderIndex(tree);
  const notices = readManifestList(raw, { field: 'goals', noun: 'project goal', plural: 'project goals' }, (entry, path) => {
    const read = readGoal(entry);
    if (read.ok === false) return [{ path, message: `project goal dropped on load: ${read.reason}; it is not written back` }];
    const unknownFields = unknownKeys(entry, GOAL_KEYS);
    const kept = keptValues(entry, unknownFields);
    goals.push(kept !== undefined ? { ...read.goal, unknownFields: kept } : read.goal);
    return [
      ...unknownFields.map((key) => unknownFieldNotice(path, key)),
      ...(index !== undefined && !index.isGoalTarget(read.goal.nodeId)
        ? [
            {
              path: `${path}.nodeId`,
              message: `goal target "${noticeText(read.goal.nodeId)}" is missing or is not a folder; the goal is kept and flagged, and matches nothing`,
            },
          ]
        : []),
    ];
  });
  return { goals, notices };
}

type GoalRead = { ok: true; goal: ProjectGoal } | { ok: false; reason: string };

function readGoal(entry: Record<string, unknown>): GoalRead {
  if (typeof entry.id !== 'string' || entry.id === '') return { ok: false, reason: 'id must be a non-empty string' };
  if (typeof entry.nodeId !== 'string' || entry.nodeId === '') {
    return { ok: false, reason: 'nodeId must be a non-empty string' };
  }
  if (typeof entry.metric !== 'string' || !(GOAL_METRICS as readonly string[]).includes(entry.metric)) {
    return { ok: false, reason: `unknown metric "${noticeText(entry.metric)}"` };
  }
  if (isGiven(entry.kind) && !(GOAL_KINDS as readonly unknown[]).includes(entry.kind)) {
    return { ok: false, reason: `unknown kind "${noticeText(entry.kind)}"` };
  }
  if (!(GOAL_COMPARATORS as readonly unknown[]).includes(entry.comparator)) {
    return { ok: false, reason: `unknown comparator "${noticeText(entry.comparator)}"` };
  }
  if (!isWholeNumber(entry.target) || entry.target <= 0) {
    return { ok: false, reason: 'target must be a positive whole number of words' };
  }
  if (isGiven(entry.deadline) && !isLocalDay(entry.deadline)) {
    return { ok: false, reason: 'deadline must be a date in YYYY-MM-DD form' };
  }
  if (isGiven(entry.archived) && typeof entry.archived !== 'boolean') {
    return { ok: false, reason: 'archived must be true or false' };
  }
  if (!isStamp(entry.createdAt)) return { ok: false, reason: 'createdAt must be an ISO-8601 instant' };
  if (!isStamp(entry.updatedAt)) return { ok: false, reason: 'updatedAt must be an ISO-8601 instant' };

  // goals-progress §11: exclusions are a non-empty list of the four names with no repeats, on a project goal only.
  let exclude: LimitExclusion[] | undefined;
  if (isGiven(entry.exclude)) {
    const list = entry.exclude;
    const known = (value: unknown): boolean => typeof value === 'string' && (LIMIT_EXCLUSIONS as readonly string[]).includes(value);
    if (!Array.isArray(list) || list.length === 0 || !list.every(known) || new Set(list).size !== list.length) {
      return { ok: false, reason: `exclude must be a non-empty list of ${LIMIT_EXCLUSIONS.join(', ')} with no repeats` };
    }
    exclude = list as LimitExclusion[];
  }

  const problems = sessionGoalProblems({
    kind: typeof entry.kind === 'string' ? entry.kind : undefined,
    nodeId: entry.nodeId,
    metric: entry.metric,
    comparator: String(entry.comparator),
    hasDeadline: isGiven(entry.deadline),
    resetDay: entry.resetDay,
    exclude: entry.exclude,
  });
  if (problems.length > 0) return { ok: false, reason: problems[0] ?? 'a session goal breaks its rules' };

  const kind = typeof entry.kind === 'string' && entry.kind !== 'project' ? (entry.kind as GoalKind) : undefined;
  // goals-progress §9.3: a goal saved before reset days existed has none, and keeps the default window.
  const resetDay = isGiven(entry.resetDay) ? (entry.resetDay as GoalResetDay) : undefined;
  const goal: ProjectGoal = {
    id: entry.id,
    nodeId: entry.nodeId,
    metric: entry.metric === 'chars' ? 'chars' : entry.metric === 'pages' ? 'pages' : 'words',
    ...(kind !== undefined ? { kind } : {}),
    ...(resetDay !== undefined ? { resetDay } : {}),
    ...(exclude !== undefined ? { exclude } : {}),
    comparator: entry.comparator as GoalComparator,
    target: entry.target,
    ...(typeof entry.deadline === 'string' ? { deadline: entry.deadline } : {}),
    ...(typeof entry.archived === 'boolean' ? { archived: entry.archived } : {}),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
  return { ok: true, goal };
}
