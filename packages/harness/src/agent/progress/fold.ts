// i18n: package-refs
/**
 * The fold that turns a turn's events into its task list (agent-harness §8): plan cards, status cards, phases and the
 * single in-progress item, normalised at every step. A pure function of the list and the event.
 */

import type { MessageRef } from '@caotang/i18n';

import type { PlanCardView, PlanStepView, StatusCard, StatusState } from '../cards.js';
import type { AgentEvent, TurnPhase } from '../events.js';
import { READ_CALL, firstSentence, groupOf, isSettled, planCallRoot, stepKey, PLAN_KEY, type TaskItem, type TaskList, type TaskState, type Track } from './model.js';
import { clipped, english, phraseFor, plain, type Lines, type NameOf } from './phrases.js';

/** The item state each plan step status shows on the checklist. */
const STEP_STATES: Readonly<Record<PlanStepView['status'], TaskState>> = { done: 'done', refused: 'failed', deferred: 'waiting', ready: 'waiting' };

/** The step's item: its words from the phrase table, its state from the card it is on. */
function itemOfStep(seq: number, step: PlanStepView, existing: TaskItem | undefined, nameOf?: NameOf): TaskItem {
  const words = phraseFor(step.tool, step.params, nameOf);
  const state = STEP_STATES[step.status];
  const reason = step.status === 'refused' && step.error !== undefined ? firstSentence(step.error.message) : '';
  return {
    key: stepKey(seq, step.origin),
    ...words,
    state,
    tool: step.tool,
    ...(existing?.callId !== undefined && state === 'done' ? { callId: existing.callId } : {}),
    ...(reason === '' ? {} : { reason }),
  };
}

/** Replaces the items of one group, in place when the group is there and at the end when it is new. */
function withGroup(items: readonly TaskItem[], seq: number, next: readonly TaskItem[]): readonly TaskItem[] {
  const prefix = `${seq}`;
  const at = items.findIndex((item) => groupOf(item.key) === prefix);
  const rest = items.filter((item) => groupOf(item.key) !== prefix);
  if (at === -1) return [...rest, ...next];
  return [...rest.slice(0, at), ...next, ...rest.slice(at)];
}

function replaceItem(items: readonly TaskItem[], key: string, change: (item: TaskItem) => TaskItem): readonly TaskItem[] {
  return items.map((item) => (item.key === key ? change(item) : item));
}

/** The reads item of a round, from the cards that belong to it. */
function readsItem(list: TaskList, key: string, items: readonly TaskItem[]): readonly TaskItem[] {
  const ids = Object.keys(list.track.owner).filter((id) => list.track.owner[id] === key);
  const states = ids.map((id) => list.track.calls[id]);
  const every = (state: StatusState): boolean => states.length > 0 && states.every((value) => value === state);
  const state: TaskState = states.includes('running') ? 'in_progress' : states.includes('pending-approval') ? 'waiting' : every('failed') ? 'failed' : every('cancelled') ? 'skipped' : 'done';
  const count = ids.length;
  const lines: Lines = count > 1
    ? [
        { id: 'harness.progress.reads.content', message: 'Read the project ({count, plural, one {# read} other {# reads}})', values: { count } },
        { id: 'harness.progress.reads.active', message: 'Reading the project ({count, plural, one {# read} other {# reads}})', values: { count } },
      ]
    : [
        { id: 'harness.progress.reads.one.content', message: 'Read the project' },
        { id: 'harness.progress.reads.one.active', message: 'Reading the project' },
      ];
  const words = plain(...lines);
  return items.some((item) => item.key === key)
    ? replaceItem(items, key, (item) => ({ ...item, ...words, state }))
    : [...items, { key, ...words, state }];
}

/** The state each status card moves its item to. `pending-approval` leaves the item as the plan card put it. */
const CARD_STATES: Readonly<Record<StatusState, TaskState | undefined>> = { 'pending-approval': undefined, running: 'in_progress', done: 'done', failed: 'failed', cancelled: 'skipped' };

function cardState(card: StatusCard, item: TaskItem): TaskItem {
  const state = CARD_STATES[card.status];
  if (state === undefined) return item;
  const reason = card.status === 'failed' && card.error !== undefined ? firstSentence(card.error) : '';
  return { ...item, state, callId: card.callId, ...(reason === '' ? {} : { reason }) };
}

function onCard(list: TaskList, card: StatusCard, nameOf?: NameOf): TaskList {
  const calls = { ...list.track.calls, [card.id]: card.status };
  let track: Track = { ...list.track, calls };
  let items = list.items;
  let key = track.owner[card.id];
  if (key === undefined) {
    if (card.status === 'pending-approval') {
      return { ...list, track: { ...track, fresh: [...track.fresh, { id: card.id, tool: card.tool }] } };
    }
    if (READ_CALL.test(card.id)) {
      key = `reads:${track.round}`;
      track = { ...track, owner: { ...track.owner, [card.id]: key } };
    } else {
      // A call with no card before it: a write that needs no approval, or a step refused before any card was shown for it.
      const seq = track.groups + 1;
      key = stepKey(seq, 0);
      track = { ...track, groups: seq, owner: { ...track.owner, [card.id]: key } };
      items = [...items, { key, ...phraseFor(card.tool, card.args, nameOf), state: 'pending', tool: card.tool }];
    }
  }
  const next: TaskList = { ...list, items, track };
  const shown = key.startsWith('reads:') ? readsItem(next, key, items) : replaceItem(items, key, (item) => cardState(card, item));
  return finish({ ...next, items: shown }, card.status === 'running' || card.status === 'done');
}

function onPlan(list: TaskList, card: PlanCardView, nameOf?: NameOf): TaskList {
  const { track } = list;
  const pending = card.steps.filter((step) => step.status !== 'done');
  const awaitingLine = phraseFor(pending[0]?.tool ?? card.steps[0]?.tool ?? 'agent.plan', pending[0]?.params ?? {}, nameOf);
  const awaiting: Track['awaiting'] = {
    kind: card.kind,
    steps: pending.length,
    content: awaitingLine.content,
    ...(awaitingLine.contentRef === undefined ? {} : { contentRef: awaitingLine.contentRef }),
  };

  if (card.kind === 'confirm') {
    const step = card.steps[0];
    if (step === undefined) return list;
    const candidate = [...track.fresh].reverse().find((entry) => entry.tool === step.tool);
    let items = list.items;
    let next: Track = { ...track, fresh: [], awaiting };
    if (candidate !== undefined && READ_CALL.test(candidate.id)) {
      // A read the document guard held back: it waits on its round's reads item.
      const key = `reads:${track.round}`;
      next = { ...next, owner: { ...next.owner, [candidate.id]: key }, calls: { ...next.calls, [candidate.id]: 'pending-approval' } };
      return finish({ ...list, track: next, items: readsItem({ ...list, track: next }, key, items) }, false);
    }
    let key: string | undefined;
    if (candidate !== undefined) {
      const seq = track.groups + 1;
      key = stepKey(seq, step.origin);
      next = { ...next, groups: seq, owner: { ...next.owner, [candidate.id]: key } };
      items = [...items, itemOfStep(seq, step, undefined, nameOf)];
    } else {
      // A step of the plan that is running, asking on a card of its own (an external write).
      key = [...items].reverse().find((item) => item.tool === step.tool && (item.state === 'pending' || item.state === 'waiting'))?.key;
    }
    if (key === undefined) return finish({ ...list, track: next }, false);
    const target = key;
    return finish({ ...list, track: next, items: replaceItem(items, target, (item) => (step.status === 'refused' ? itemOfStep(Number(groupOf(target)), step, item, nameOf) : { ...item, state: 'waiting' })) }, false);
  }

  const root = track.fresh[0] === undefined ? undefined : (planCallRoot(track.fresh[0].id) ?? track.fresh[0].id);
  const current = track.plan;
  const reshown = current !== null && (root === undefined ? !current.approved : root === current.root);
  const seq = reshown ? current.seq : track.groups + 1;
  const owner: Record<string, string> = { ...track.owner };
  for (const entry of track.fresh) {
    const tail = /\.(\d+)$/.exec(entry.id)?.[1];
    const step = tail === undefined ? undefined : card.steps.find((candidate) => candidate.index === Number(tail));
    if (step !== undefined) owner[entry.id] = stepKey(seq, step.origin);
  }
  const before = list.items.filter((item) => groupOf(item.key) === `${seq}`);
  const shown = card.steps.map((step) => itemOfStep(seq, step, before.find((item) => item.key === stepKey(seq, step.origin)), nameOf));
  // A step the card no longer holds was dropped before it ran.
  const dropped = before.filter((item) => !shown.some((entry) => entry.key === item.key)).map((item): TaskItem => (item.state === 'done' ? item : { ...item, state: 'skipped' }));
  const next: Track = {
    ...track,
    groups: reshown ? track.groups : seq,
    plan: { seq, root: root ?? current?.root ?? '', approved: false },
    fresh: [],
    owner,
    drafting: null,
    awaiting,
  };
  return finish({ ...list, track: next, items: withGroup(list.items, seq, [...shown, ...dropped]) }, false);
}

/** The turn is over: whatever has not run will not. */
function settle(list: TaskList): TaskList {
  const items = list.items.map((item): TaskItem => (item.state === 'pending' || item.state === 'waiting' || item.state === 'in_progress' ? { ...item, state: 'skipped' } : item));
  return finish({ ...list, items, track: { ...list.track, awaiting: null, drafting: null } }, false);
}

/** What each turn phase changes before the list is normalised: a new planner round, a cleared draft, or an approval. */
const PHASE_EFFECTS: Partial<Record<TurnPhase, (list: TaskList) => TaskList>> = {
  planning: (list) => ({ ...list, track: { ...list.track, round: list.track.round + 1, drafting: null } }),
  retrying: (list) => ({ ...list, track: { ...list.track, drafting: null } }),
  running: (list) => ({
    ...list,
    // The writer approved: what waited for a decision now waits its turn.
    items: list.items.map((item): TaskItem => (item.state === 'waiting' ? { ...item, state: 'pending' } : item)),
    track: { ...list.track, plan: list.track.plan === null ? null : { ...list.track.plan, approved: true }, awaiting: null, drafting: null },
  }),
};

function onPhase(list: TaskList, phase: TurnPhase): TaskList {
  let next: TaskList = { ...list, phase };
  const effect = PHASE_EFFECTS[phase];
  if (effect !== undefined) next = effect(next);
  if (isSettled(phase)) return settle(next);
  return finish(next, phase === 'running');
}

/**
 * The normalising pass every fold ends in. The planner row is in progress while the model is being asked and nothing else runs;
 * a running turn always has its next pending item in progress; and no list ever holds two items in progress.
 */
function finish(list: TaskList, promote: boolean): TaskList {
  let items = list.items;
  const running = (item: TaskItem): boolean => item.key !== PLAN_KEY && item.state === 'in_progress';
  if (promote && list.phase === 'running' && !items.some(running)) {
    const next = items.findIndex((item) => item.key !== PLAN_KEY && item.state === 'pending');
    if (next !== -1) items = items.map((item, index) => (index === next ? { ...item, state: 'in_progress' } : item));
  }
  const asking = list.phase === 'planning' || list.phase === 'retrying';
  const contentRef: MessageRef = { id: 'harness.progress.plan.content', message: 'Plan' };
  if (asking && !items.some((item) => item.key === PLAN_KEY)) {
    items = [{ key: PLAN_KEY, content: 'Plan', activeForm: 'Planning', contentRef, state: 'in_progress' }, ...items];
  }
  const busy = items.some(running);
  const activeFormRef: MessageRef =
    list.track.drafting !== null
      ? { id: 'harness.progress.plan.drafting', message: 'Drafting “{scene}”', values: { scene: clipped(list.track.drafting) } }
      : list.phase === 'retrying'
        ? { id: 'harness.progress.plan.retrying', message: 'Trying again' }
        : { id: 'harness.progress.plan.active', message: 'Planning' };
  const activeForm = english(activeFormRef);
  items = items.map((item) =>
    item.key === PLAN_KEY ? { ...item, contentRef, activeForm, activeFormRef, state: asking && !busy ? 'in_progress' : 'done' } : item,
  );
  const last = items.map(running).lastIndexOf(true);
  items = items.map((item, index) => (running(item) && index !== last ? { ...item, state: 'pending' } : item));
  return { ...list, items };
}

/**
 * Folds one event into a turn's task list. An event for another turn returns the list unchanged, as `reduceTurn` does, so a
 * caller may pass every event through every list it holds. Events that change nothing the list shows (a streamed delta) return
 * the list itself.
 */
export function reduceTaskList(list: TaskList, event: AgentEvent, nameOf?: NameOf): TaskList {
  if (event.turnId !== list.turnId) return list;
  switch (event.type) {
    case 'turn':
      return onPhase(list, event.phase);
    case 'model.call':
      return list.modelCalls.used === event.used && list.modelCalls.limit === event.limit
        ? list
        : { ...list, modelCalls: { used: event.used, limit: event.limit } };
    case 'draft.delta': {
      // Only the first delta of a draft names a scene: the rest change nothing the header shows.
      const scene = nameOf === undefined ? event.docTitle : nameOf(event.docTitle);
      return event.start === true && list.track.drafting !== scene ? finish({ ...list, track: { ...list.track, drafting: scene } }, false) : list;
    }
    case 'card':
      return onCard(list, event.card, nameOf);
    case 'plan':
      return onPlan(list, event.card, nameOf);
    case 'report': {
      const phase = isSettled(list.phase) ? list.phase : event.report.status === 'cancelled' ? 'cancelled' : event.report.status === 'failed' ? 'failed' : 'done';
      return settle({ ...list, phase });
    }
    default:
      return list;
  }
}
