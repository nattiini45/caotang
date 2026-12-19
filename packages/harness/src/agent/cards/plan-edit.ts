/**
 * The editable plan (agent-harness §2): the names a step writes, the dependency badge a superseded step puts on later
 * steps that name it, and one edit applied to the state. Pure over plan data; refused edits name what was wrong and
 * change nothing.
 */

import { err, ok, type Result } from '@caotang/bus';

import type { PlanStep } from '../../plan.js';
import type { CallParams } from '../../types.js';
import { isRecord } from '../../util.js';
import { contextOverridesOk } from '../context.js';
import { MODEL_BACKED_TOOLS, RESOLVE_BADGE, type EditableSteps, type PlanEdit, type Superseded } from './plan-model.js';

/** The step's params as one list of lowercased strings, at any depth. A reference is a string, so this finds every name a step names. */
function referencesOf(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof value === 'string') out.add(value.trim().toLowerCase());
  else if (Array.isArray(value)) for (const item of value) referencesOf(item, out);
  else if (isRecord(value)) for (const item of Object.values(value)) referencesOf(item, out);
  return out;
}

type NameSink = (value: unknown) => void;

const eachOf = (value: unknown, add: NameSink): void => {
  if (Array.isArray(value)) for (const item of value) add(item);
};

const docAndTargets = (params: CallParams, add: NameSink): void => {
  add(params['doc']);
  eachOf(params['targets'], add);
};

/** Where each tool that writes or creates names keeps them in its params. */
const NAMES_BY_TOOL: Readonly<Record<string, (params: CallParams, add: NameSink) => void>> = {
  'doc.import': (params, add) => add(params['title']),
  'binder.restructure': (params, add) => eachOf(params['ops'], (op) => {
    if (isRecord(op) && op['action'] === 'create') add(op['title']);
  }),
  'scene.draft': docAndTargets,
  'notes.append': docAndTargets,
  'meta.set': docAndTargets,
  'synopsis.fill': (params, add) => eachOf(params['docs'], add),
  'codex.write': (params, add) => eachOf(params['entries'], (entry) => {
    if (isRecord(entry)) add(entry['name']);
  }),
};

/**
 * The names a step writes or creates: the things a later step may name. A title a step creates
 * is a name, and so is a document a step writes into.
 */
export function namesOf(step: PlanStep): Set<string> {
  const names = new Set<string>();
  const collect = Object.hasOwn(NAMES_BY_TOOL, step.tool) ? NAMES_BY_TOOL[step.tool] : undefined;
  collect?.(step.params, (value) => {
    if (typeof value === 'string' && value.trim() !== '') names.add(value.trim().toLowerCase());
  });
  return names;
}


/**
 * The check, as a pure pass over plan data. A later step that names something a superseded
 * step created or wrote carries the "will re-resolve at execution" badge: anchors and names are
 * re-resolved when the step runs (edit-anchors §3), so the badge is a warning, not a refusal.
 */
export function dependencyBadges(steps: readonly PlanStep[], origins: readonly number[], superseded: readonly Superseded[]): string[][] {
  return steps.map((step, index) => {
    const reads = referencesOf(step.params);
    const origin = origins[index] ?? index;
    const dependent = superseded.some((gone) => gone.origin < origin && [...namesOf(gone.step)].some((name) => reads.has(name)));
    return dependent ? [RESOLVE_BADGE] : [];
  });
}

function cloneAt(value: unknown, path: readonly string[], replacement: unknown): unknown {
  if (path.length === 0) return replacement;
  const [head, ...rest] = path as [string, ...string[]];
  if (Array.isArray(value)) {
    const copy = [...value];
    const index = Number(head);
    copy[index] = cloneAt(copy[index], rest, replacement);
    return copy;
  }
  const base: Record<string, unknown> = isRecord(value) ? value : {};
  return { ...base, [head]: cloneAt(base[head], rest, replacement) };
}

/**
 * One edit, applied to the state. A change of a step's tool, expectation or params supersedes the
 * step it changes. A change to a model-backed step's params marks its proposal stale, so the loop
 * drafts it again before the card is shown. A step that is not model-backed has no draft to go stale:
 * its preflight is run again when the card is shown, so its edit leaves the flag clear, and a changed
 * tool drops the proposal the old tool staged. Refused edits name what was wrong, and change nothing.
 * An edit may not touch a step that has run, and a reorder may not move anything across one.
 */
export function applyEdit(state: EditableSteps, edit: PlanEdit): Result<EditableSteps, string> {
  const count = state.steps.length;
  const inRange = (index: number): boolean => Number.isInteger(index) && index >= 0 && index < count;
  const ran = (index: number): boolean => state.completed.includes(state.origins[index] ?? index);
  if (edit.op === 'reorder') {
    if (!inRange(edit.from) || !inRange(edit.to)) return err(`reorder names steps ${edit.from + 1} and ${edit.to + 1}, and the plan has ${count}`);
    for (let index = Math.min(edit.from, edit.to); index <= Math.max(edit.from, edit.to); index += 1) {
      if (ran(index)) return err(`step ${index + 1} has already run, so the steps around it cannot move past it: a reorder can only move steps that have not run yet`);
    }
    const move = <T>(items: readonly T[]): T[] => {
      const copy = [...items];
      const [moved] = copy.splice(edit.from, 1);
      copy.splice(edit.to, 0, moved as T);
      return copy;
    };
    return ok({ ...state, steps: move(state.steps), origins: move(state.origins), proposals: move(state.proposals), stale: move(state.stale) });
  }
  if (!inRange(edit.index)) return err(`step ${edit.index + 1} is not in the plan, which has ${count}`);
  if (ran(edit.index)) return err(`step ${edit.index + 1} has already run, so it cannot be ${edit.op === 'drop' ? 'dropped' : 'changed'}`);
  if (edit.op === 'drop') {
    if (count === 1) return err('a plan needs at least one step, so the last step cannot be dropped: reject the card instead');
    const removed = state.steps[edit.index] as PlanStep;
    const without = <T>(items: readonly T[]): T[] => items.filter((_, index) => index !== edit.index);
    return ok({
      ...state,
      steps: without(state.steps),
      origins: without(state.origins),
      proposals: without(state.proposals),
      stale: without(state.stale),
      superseded: [...state.superseded, { origin: state.origins[edit.index] ?? edit.index, step: removed }],
    });
  }
  // set
  if (edit.op === 'set' && (edit.path.length === 0 || !['tool', 'expect', 'params'].includes(edit.path[0] as string))) {
    return err('a step can be edited at tool, expect or params, and the path must start with one of them');
  }
  const current = state.steps[edit.index] as PlanStep;
  if (edit.op === 'context' && !contextOverridesOk(edit.overrides)) return err('context choices need document or codex references with stable ids');
  const next = edit.op === 'context' ? { ...current, contextOverrides: structuredClone(edit.overrides) } : cloneAt(current, edit.path, edit.value) as PlanStep;
  if (typeof next.tool !== 'string' || typeof next.expect !== 'string' || !isRecord(next.params)) {
    return err('an edit must leave the step with a tool name, an expectation and an object of params');
  }
  const changed = JSON.stringify(next) !== JSON.stringify(current);
  if (!changed) return ok(state);
  const steps = state.steps.map((step, index) => (index === edit.index ? next : step));
  // Only a model-backed step's draft can go stale (see MODEL_BACKED_TOOLS). Its draft was staged for the tool it had, so a
  // change of tool also drops that proposal: the draft for the new tool is made again, or none is needed.
  // An expectation is a label the card shows; no draft reads it, so editing it leaves the draft and its flag as they are.
  const drafted = edit.op === 'context' || edit.path[0] !== 'expect';
  const toolChanged = next.tool !== current.tool;
  const stale = state.stale.map((flag, index) => (index !== edit.index ? flag : drafted ? MODEL_BACKED_TOOLS.has(next.tool) : flag));
  const proposals = toolChanged ? state.proposals.map((proposal, index) => (index === edit.index ? undefined : proposal)) : state.proposals;
  const origin = state.origins[edit.index] ?? edit.index;
  const rewrite = state.hookRewrites?.[origin];
  const hookRewrites = rewrite !== undefined && rewrite.tool === next.tool && current.params[rewrite.field] !== next.params[rewrite.field]
    ? state.hookRewrites?.map((entry, at) => at === origin ? { ...rewrite, edited: true as const } : entry)
    : state.hookRewrites;
  return ok({
    ...state,
    steps,
    proposals,
    stale,
    superseded: [...state.superseded, { origin, step: current }],
    ...(hookRewrites === undefined ? {} : { hookRewrites }),
  });
}
