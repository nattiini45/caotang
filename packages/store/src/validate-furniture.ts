/**
 * Step 3's furniture: the author's saved work beside the tree — `filters[]` (binder-filters §4), `goals[]` (goals-progress §2.2/§3),
 * `macros[]` (extensibility.md §10), `agent.rules` and `agent.hooks` (agent-harness.md §4, hooks.md §5) and the picture registry
 * (pictures.md §2.1).
 *
 * One convention for all of them: an entry that cannot be read is dropped with a warning that names it, and the load goes on — a
 * broken saved query, goal, macro or rule must never block a project. An optional field that is malformed goes on its own and the
 * entry stays, because the field's absence has a documented meaning. An id is checked as the bus checks it and must be unique: an id
 * no command accepts makes the entry uneditable, and the undo of its deletion refuses.
 */

import {
  CRITERIA_KEYS,
  HOOKS_MAX,
  HOOK_EVENTS_RUN,
  MACROS_MAX,
  filterNameFits,
  readHook,
  readMacro,
  type FurnitureRoot,
  type GoalComparatorParam,
  type GoalKindParam,
  type GoalMetricParam,
} from '@caotang/bus';
import { isGeneratedId, isRecord } from '@caotang/ids';
import { readAssetLinks, readAssetRecords, validateLinkSet } from '@caotang/pictures';
import { parseRules } from './agent-rules.js';
import { isJsonNumber } from './json-value.js';
import { dropInvalid, isBoolean, isIsoDate, isString, oneOf, type Report } from './validate-shared.js';

// The values binder-filters §2 and goals-progress §2.2/§9.3 name, restated
// here for the load. The bus owns the same lists at the command boundary, where
// a value outside them is *refused*; these are the load's copy, and the load's
// half is the tolerant one — a value the bus would refuse is a value a hand
// edit, a sync conflict or a foreign writer put there, and the answer is to
// drop the entry that carries it, not to refuse the project. `satisfies` ties
// every entry to the bus's own union, so a value the bus does not know cannot
// be listed here.
const FILTER_ROOTS = ['manuscript', 'research'] as const satisfies readonly FurnitureRoot[];
const GOAL_COMPARATORS = ['at-least', 'at-most', 'about'] as const satisfies readonly GoalComparatorParam[];
const GOAL_METRICS = ['words', 'chars'] as const satisfies readonly GoalMetricParam[];
const GOAL_KINDS = ['project', 'weekly', 'monthly'] as const satisfies readonly GoalKindParam[];

/** goals-progress §9.3: what a weekly or monthly goal must be, which the bus enforces on every save and every undo. */
const RECURRING_RULES: ReadonlyArray<readonly [string, (goal: Record<string, unknown>) => boolean]> = [
  ['attaches to the manuscript root', (goal) => goal['nodeId'] === 'manuscript'],
  ['counts words', (goal) => goal['metric'] === 'words'],
  ['is at-least', (goal) => goal['comparator'] === 'at-least'],
];

/**
 * A saved-filter or goal id of the shape the bus enforces at every command
 * boundary (`q_`/`g_` + 10 Crockford chars, binder-filters §2, goals-progress
 * §2.2). An id of another shape loads as a record no command can update, and
 * the undo of a delete of it refuses (the inverse replays the draft through the
 * same checks) — so the author could never edit it again, and could not take
 * back the deletion either. The load drops the entry with a warning. A codex id
 * of the wrong shape is refused more loudly — it fails the whole load — because
 * a codex entry has no half-measures: the manifest names it, so the load cannot
 * carry on without it.
 */
function isFurnitureId(prefix: 'q' | 'g', v: unknown): v is string {
  return typeof v === 'string' && v.startsWith(`${prefix}_`) && isGeneratedId(v);
}

/**
 * A criterion value the writer can write back as JSON (binder-filters §2). A number has to be finite: `JSON.stringify` writes NaN
 * and Infinity as `null`, and JSON parses `1e400` to Infinity.
 */
/**
 * A criterion value the writer can write back as JSON (binder-filters §2's criteria).
 *
 * The bus's own check is stricter about *which* keys exist and what each one
 * means; this one is about the shape, because a criterion value the writer
 * cannot write is a filter the writer cannot save. A number has to be finite:
 * `JSON.stringify` writes NaN and Infinity as `null`, so keeping one would let
 * the next save silently change the value — and JSON itself parses `1e400` to
 * Infinity, which is how a file can carry one.
 */
function isCriterionValue(v: unknown): boolean {
  return v === null || isJsonNumber(v) || isString(v) || isBoolean(v) || (Array.isArray(v) && v.every(isString));
}

/**
 * binder-filters §2's `SavedFilter`: the fields the writer writes unconditionally, with a name the bus would accept
 * (`filterNameFits` counts it exactly as the bus does).
 */
/**
 * binder-filters §2's `SavedFilter`: the fields it cannot do without.
 *
 * The root is not among them, and neither are the timestamps' *values* — those
 * are checked here because the writer writes them unconditionally, so a filter
 * without them is a filter the writer cannot write back. The name has to be one
 * the writer could show: the bus refuses a blank one at save, and a name longer
 * than its limit, so neither can arrive from the writer — only from a hand edit
 * or a foreign writer. The length is the bus's own rule (`filterNameFits`), so
 * the load counts a name exactly as the bus counts it.
 */
function isSavedFilter(v: unknown): v is Record<string, unknown> & { id: string; criteria: Record<string, unknown> } {
  if (!isRecord(v) || !isFurnitureId('q', v['id'])) return false;
  const name = v['name'];
  if (typeof name !== 'string' || name.trim() === '' || !filterNameFits(name)) return false;
  const criteria = v['criteria'];
  if (!isRecord(criteria) || !Object.values(criteria).every(isCriterionValue)) return false;
  return isIsoDate(v['createdAt']) && isIsoDate(v['updatedAt']);
}

/**
 * A calendar day, `YYYY-MM-DD`, that the calendar agrees with (goals-progress §2.2's `deadline`).
 *
 * The shape alone is not enough: `2026-02-30` is a day-shaped string that names
 * no day, and a goal whose deadline names none is a goal that can never be
 * overdue.
 */
function isCalendarDay(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [year, month, day] = v.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** A reset day for the goal's window: a weekday (0–6) for a weekly goal, a day of the month (1–28, or `last`) for a monthly one. */
function isResetDay(window: string, v: unknown): boolean {
  const whole = typeof v === 'number' && Number.isInteger(v);
  if (window === 'weekly') return whole && v >= 0 && v <= 6;
  return v === 'last' || (whole && v >= 1 && v <= 28);
}

/**
 * binder-filters §4: a filter missing a required field is dropped; an unknown criterion key or root goes on its own, and the filter
 * searches on the rest, or both roots. The key list is the bus's own export.
 */
/**
 * Step 3's `filters[]` — [binder-filters §4](docs/architecture/binder-filters.md).
 *
 * ## The convention, and why it is this one
 *
 * A saved filter is a *view* over the tree, not the tree. binder-filters §4 says
 * it in so many words: "malformed criterion objects → the whole filter is
 * dropped with a load warning (a broken saved query must never block a project
 * load)". So a malformed filter is dropped with a warning and the load goes on,
 * which is the same convention `recipes[]` already sets in this file.
 *
 * ## The two halves of the rule
 *
 * - A **required** field the filter cannot do without (its `id`, its `name`,
 *   its `criteria`, its two stamps) takes the filter with it: the writer writes
 *   those unconditionally, so a filter that is missing one is a filter the
 *   writer cannot write back without inventing a value.
 * - An **optional** field that is malformed (the `root`, a criterion key this
 *   build does not know) is dropped on its own and the filter is kept, because
 *   the field has a documented meaning when it is absent — an unscoped filter
 *   searches both roots, and a filter without one criterion searches on the
 *   rest. binder-filters §4: "unknown criteria keys are dropped with the
 *   one-time unknown-field notice". The key list is the bus's own export, so
 *   the load and the command boundary read one record of it.
 *
 * The id is checked as the bus checks it and must be unique in the array: an
 * id no command accepts makes the filter uneditable, and the undo of a delete
 * of it refuses, and a repeated id makes every update-by-id target the first
 * match only.
 */
export function validateFilters(source: Record<string, unknown>, warn: Report): void {
  const raw = source['filters'];
  if (dropInvalid(source, 'filters', Array.isArray, 'filters', 'expected an array of saved filters; dropped', warn)) return;
  if (!Array.isArray(raw)) return;
  const seenIds = new Set<string>();
  source['filters'] = raw.filter((filter, i) => {
    if (!isSavedFilter(filter)) {
      warn(`filters[${i}]`, 'not a saved filter (an id "q_" + 10 base32 chars, a name the bus accepts, criteria, createdAt, updatedAt); dropped');
      return false;
    }
    const id = filter.id;
    if (seenIds.has(id)) {
      warn(`filters[${i}].id`, `duplicate id "${id}"; dropped, and the first filter keeps it`);
      return false;
    }
    seenIds.add(id);
    for (const key of Object.keys(filter.criteria)) {
      if ((CRITERIA_KEYS as readonly string[]).includes(key)) continue;
      warn(`filters[${i}].criteria.${key}`, `unknown criterion "${key}"; dropped, and the filter searches on the rest`);
      delete filter.criteria[key];
    }
    const root = filter['root'];
    dropInvalid(filter, 'root', oneOf(FILTER_ROOTS), `filters[${i}].root`, `unknown root ${JSON.stringify(root)}; dropped, and the filter searches both roots`, warn);
    return true;
  });
}

/**
 * goals-progress §2.2/§3: a goal missing a required field, with an unknown comparator, metric or kind, or a recurring goal breaking
 * §9.3's invariants, is dropped. A malformed reset day, deadline or `archived` goes on its own; a recurring goal's deadline goes the
 * same way, being the one invariant an optional field can repair. A dangling nodeId is kept and flagged, never a refusal.
 */
/**
 * Step 3's `goals[]` — [goals-progress §2.2 and §3](docs/architecture/goals-progress.md).
 *
 * The convention is the one `filters[]` above uses and the one `recipes[]`
 * already set: a goal that cannot be read is dropped with a warning, and the
 * load goes on. goals-progress §3 names it for the two fields it cares most
 * about — "unknown comparator/metric → goal dropped with load warning" — and
 * §2.2 names the one case that is *not* a drop: "dangling nodeId → kept but
 * flagged 'target missing' in the UI, matches nothing (same posture as unknown
 * vocabulary ids; never blocks load)".
 *
 * The optional fields are dropped one by one rather than taking the goal with
 * them: a deadline that names no day makes a goal open-ended, an `archived`
 * that is not a boolean makes it un-archived, and a `resetDay` that names no
 * day in the goal's window makes it reset on the window's default day — each
 * is the field's documented meaning when it is absent.
 *
 * The id is checked as the bus checks it (`g_` + 10 Crockford chars) and must
 * be unique in the array, and a weekly or monthly goal must keep §9.3's
 * invariants — manuscript root, `words`, `at-least`, no deadline — because
 * every `project.saveGoal` and its undo inverse refuse one that does not: a
 * loaded goal the bus refuses is a goal the author can never edit, or undo the
 * deletion of, again. The deadline is the one invariant an optional field can
 * repair, so it is dropped on its own and the goal is kept.
 *
 * An id is registered as taken only by a goal that is kept, so a goal dropped
 * over another field does not make a later, well-formed goal with the same id
 * a duplicate of a goal that is not there.
 */
export function validateGoals(source: Record<string, unknown>, nodeIds: ReadonlySet<string>, warn: Report): void {
  const raw = source['goals'];
  if (dropInvalid(source, 'goals', Array.isArray, 'goals', 'expected an array of project goals; dropped', warn)) return;
  if (!Array.isArray(raw)) return;
  const seenIds = new Set<string>();
  source['goals'] = raw.filter((goal, i) => {
    const at = `goals[${i}]`;
    const drop = (message: string, path = at): false => {
      warn(path, message);
      return false;
    };
    if (!isRecord(goal)) return drop('not a project goal; dropped');
    if (!isFurnitureId('g', goal['id'])) return drop('expected an id "g_" + 10 base32 chars; goal dropped');
    const id = goal['id'];
    if (seenIds.has(id)) return drop(`duplicate id "${id}"; dropped, and the first goal keeps it`, `${at}.id`);
    if (typeof goal['nodeId'] !== 'string' || goal['nodeId'] === '') return drop('expected the node id it counts; goal dropped');
    if (!oneOf(GOAL_COMPARATORS)(goal['comparator'])) return drop(`expected a comparator of ${GOAL_COMPARATORS.join(', ')}; goal dropped`);
    const target = goal['target'];
    if (typeof target !== 'number' || !Number.isSafeInteger(target) || target <= 0) return drop('expected a target of a positive whole number; goal dropped');
    if (!isIsoDate(goal['createdAt']) || !isIsoDate(goal['updatedAt'])) return drop('expected ISO-8601 createdAt and updatedAt; goal dropped');
    // manifest.ts: an absent metric (an older manifest) means words, and the writer writes the metric unconditionally.
    // it is the meaning the spec already gives the absence.
    if (goal['metric'] === undefined) goal['metric'] = 'words';
    else if (!oneOf(GOAL_METRICS)(goal['metric'])) return drop(`expected a metric of ${GOAL_METRICS.join(', ')}; goal dropped`);
    const kind = goal['kind'];
    if (kind !== undefined && !oneOf(GOAL_KINDS)(kind)) return drop(`expected a kind of ${GOAL_KINDS.join(', ')}; goal dropped`);
    const window = (kind ?? 'project') as (typeof GOAL_KINDS)[number];
    // goals-progress §4: a null reset day reads as absent, so it goes quietly.
    // goes quietly and the goal keeps its window.
    if (goal['resetDay'] === null) delete goal['resetDay'];
    if (goal['resetDay'] !== undefined) {
      if (window === 'project') return drop('a project goal carries no reset day; goal dropped');
      dropInvalid(goal, 'resetDay', (v) => isResetDay(window, v), `${at}.resetDay`, 'expected a weekday (0–6) for a weekly goal, or a day of the month (1–28, or "last") for a monthly one; dropped, and the goal resets on its window’s default day', warn);
    }
    if (window !== 'project') {
      const broken = RECURRING_RULES.find(([, holds]) => !holds(goal))?.[0];
      if (broken !== undefined) return drop(`a ${window} goal ${broken} (goals-progress §9.3), and the bus refuses one that does not; goal dropped`);
      dropInvalid(goal, 'deadline', (v) => v === null, `${at}.deadline`, `a ${window} goal recurs, so it takes no deadline; dropped, and the goal is kept`, warn);
    }
    // `null` is the bus's "no deadline", the same as an absent field, so it goes quietly.
    if (goal['deadline'] === null) delete goal['deadline'];
    dropInvalid(goal, 'deadline', isCalendarDay, `${at}.deadline`, 'expected a calendar day (YYYY-MM-DD); dropped, and the goal is open-ended', warn);
    dropInvalid(goal, 'archived', isBoolean, `${at}.archived`, 'expected true or false; dropped', warn);
    // is the author's, and the folder it named may come back.
    // --- the node it counts ----------------------------------------------
    // §2.2: a dangling nodeId is kept and flagged, never a refusal — the goal
    // is the author's, and the folder it named may come back.
    if (!nodeIds.has(goal['nodeId'])) {
      warn(`${at}.nodeId`, `the node "${goal['nodeId']}" is not in this project; kept, and the goal matches nothing`);
    }
    // Registered only by a goal that is kept, so a later goal with the same id is not a duplicate of one that is not there.
    seenIds.add(id);
    return true;
  });
}

/**
 * A capped list read item by item through the bus's own reader: an unreadable or repeated item is dropped with a warning by `keep`,
 * the list stops at its cap, and with nothing left the key is removed, as in a project that never had one.
 */
function keepReadable(owner: Record<string, unknown>, key: string, at: string, noun: string, max: number, warn: Report, keep: (item: unknown, where: string) => unknown): void {
  const raw = owner[key];
  if (dropInvalid(owner, key, Array.isArray, at, `expected an array of ${noun}; dropped`, warn)) return;
  if (!Array.isArray(raw)) return;
  const kept: unknown[] = [];
  for (const [i, item] of raw.entries()) {
    const where = `${at}[${i}]`;
    if (kept.length >= max) {
      warn(where, `more than ${max} ${noun}; the rest are dropped`);
      break;
    }
    const value = keep(item, where);
    if (value !== undefined) kept.push(value);
  }
  if (kept.length === 0) delete owner[key];
  else owner[key] = kept;
}

/**
 * extensibility.md §10: `readMacro` is the check `macro.save` runs, so a macro the load keeps is one the bus would accept. Whether the
 * tools it names exist is the harness's question, asked every time the macro runs. A second macro with a kept id or slug is dropped.
 */
export function validateMacros(source: Record<string, unknown>, warn: Report): void {
  const ids = new Set<string>();
  const slugs = new Set<string>();
  keepReadable(source, 'macros', 'macros', 'macros', MACROS_MAX, warn, (item, where) => {
    const read = readMacro(item, true);
    if (!read.ok) {
      warn(where, `${read.error.message} (${read.error.target ?? 'macro'}); macro dropped`);
      return undefined;
    }
    const macro = read.value;
    if (ids.has(macro.id as string) || slugs.has(macro.slug)) {
      warn(where, `duplicate id or slug "${macro.slug}"; dropped, and the first macro keeps it`);
      return undefined;
    }
    ids.add(macro.id as string);
    slugs.add(macro.slug);
    return macro;
  });
}

/**
 * agent-harness.md §4 and hooks.md §5. A dropped rule or hook is a restriction lost, so the warning is the only place the writer
 * learns of it. A rule scoped to a node the tree no longer holds is kept and flagged, and an unknown key on `agent` is kept.
 */
/**
 * Step 3's `agent.rules` — [agent-harness.md §4](docs/architecture/agent-harness.md), Rules.
 *
 * The convention is the one `filters[]` sets: a rule that cannot be read is dropped with a warning that names it, and the load goes
 * on. A dropped rule is a restriction lost, so the warning is the only place the writer learns of it. A rule whose subtree names a
 * node the tree no longer holds is kept and flagged: it is inert, and it never blocks a load. An `allow` rule is dropped with a
 * warning, since this build has none and a project file may never grant the agent power. An unknown key on `agent` is kept as it is.
 */
export function validateAgent(source: Record<string, unknown>, nodeIds: ReadonlySet<string>, warn: Report): void {
  const agent = source['agent'];
  if (dropInvalid(source, 'agent', isRecord, 'agent', 'expected an object; dropped', warn)) return;
  if (!isRecord(agent)) return;
  validateHooks(agent, warn);
  if (agent['rules'] === undefined) return;
  const parsed = parseRules(agent['rules'], { at: 'agent.rules' });
  for (const message of parsed.warnings) {
    const at = /^[^:]*/.exec(message)?.[0] ?? 'agent.rules';
    warn(at, message.slice(at.length).replace(/^:s*/, ''));
  }
  parsed.rules.forEach((rule, i) => {
    if (rule.scope !== undefined && 'subtree' in rule.scope && !nodeIds.has(rule.scope.subtree)) {
      warn(`agent.rules[${i}].scope`, `names a binder node (${rule.scope.subtree}) that is not in this project, so the rule has no effect`);
    }
  });
  agent['rules'] = parsed.rules.map((rule) => ({ ...rule }));
}

/**
 * Step 3's `agent.hooks` — [hooks.md §5](docs/architecture/hooks.md).
 *
 * The convention is the one `macros[]` sets: a hook that cannot be read is dropped with a warning that names it, and the load goes on. The
 * check is the bus's own `readHook`, the one `hook.save` runs, so a hook the load keeps is one the bus would accept. That includes the
 * rule that a project file holds only the `check` handler: a hook of any other kind is dropped here, so a folder someone else shares
 * can never carry a handler that runs anything. A dropped hook is a rule the agent is no longer held to, so the warning is the only
 * place the writer learns of it. A hook for an event this build does not run yet is kept and flagged. A second hook with a kept hook's
 * id is dropped. With no hook left the key is removed.
 */
function validateHooks(agent: Record<string, unknown>, warn: Report): void {
  const ids = new Set<string>();
  keepReadable(agent, 'hooks', 'agent.hooks', 'hooks', HOOKS_MAX, warn, (item, where) => {
    const called = isRecord(item) && typeof item['name'] === 'string' ? ` "${item['name'].slice(0, 60)}"` : '';
    const read = readHook(item, true);
    if (!read.ok) {
      warn(where, `hook${called} dropped: ${read.error.message} (${read.error.target ?? 'hook'})`);
      return undefined;
    }
    const hook = read.value;
    if (ids.has(hook.id as string)) {
      warn(where, `hook${called} dropped: another hook has the same id, and the first keeps it`);
      return undefined;
    }
    ids.add(hook.id as string);
    if (!(HOOK_EVENTS_RUN as readonly string[]).includes(hook.event)) {
      warn(where, `hook${called} runs at ${hook.event}, which this build does not run yet; it is kept and has no effect`);
    }
    return hook;
  });
}

/**
 * pictures.md §2.1: nothing here refuses a project or deletes an entry. A record or link that cannot be read moves to
 * `unreadableAssets` / `unreadableAssetLinks` exactly as stored, and the serializer writes it back. A link naming a picture or binder
 * item that is not there is kept and named: an undo may bring the item back, and the file may be mid-restore.
 */
export function validatePictures(source: Record<string, unknown>, nodeIds: ReadonlySet<string>, warn: Report): void {
  const keep = (key: 'unreadableAssets' | 'unreadableAssetLinks', unreadable: readonly unknown[]): void => {
    const earlier = Array.isArray(source[key]) ? (source[key] as unknown[]) : [];
    if (earlier.length + unreadable.length > 0) source[key] = [...earlier, ...unreadable];
  };

  let assetIds: ReadonlySet<string> | undefined;
  if (source['assets'] !== undefined) {
    const read = readAssetRecords(source['assets']);
    for (const notice of read.notices) warn(notice.path, notice.message);
    source['assets'] = [...read.records];
    keep('unreadableAssets', read.unreadable);
    assetIds = new Set(read.records.map((record) => record.id));
  }
  if (source['assetLinks'] !== undefined) {
    const read = readAssetLinks(source['assetLinks']);
    for (const notice of read.notices) warn(notice.path, notice.message);
    source['assetLinks'] = [...read.links];
    keep('unreadableAssetLinks', read.unreadable);
    // The reader already names a repeated id and a second card; the rest are the dangling references it cannot see.
    const context = assetIds === undefined ? { nodeIds } : { nodeIds, assetIds };
    for (const issue of validateLinkSet(read.links, context)) {
      if (issue.code === 'unknown-asset' || issue.code === 'unknown-node' || issue.code === 'card-target') {
        warn(issue.path, `${issue.message}; kept as written`);
      }
    }
  }
}
