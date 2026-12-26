import { describe, expect, it } from 'vitest';

import { addDocument } from '@caotang/store';
import { draftScript, plannerScript, userTextOf } from '@caotang/gateway/mock';
import type { MockScript } from '@caotang/gateway/mock';

import type { AgentEvent, Decision, PendingCard } from '../../src/agent/events.js';
import { runUnattendedJobs, stagingDecider, unattendedGoal, unattendedPolicyProblem, type UnattendedJob, type UnattendedJobRunner, type UnattendedPolicy, type UnattendedRunnerOptions } from '../../src/agent/unattended.js';
import { createBudgetMeter, type BudgetMeter } from '../../src/agent/budget.js';
import type { PlanStepView } from '../../src/agent/cards.js';
import type { SourcedRule } from '../../src/rules.js';
import type { Goal } from '../../src/agent/goal.js';
import type { PlanStep } from '../../src/plan.js';
import { createAgentPorts, createAgentSession, createContextPort, createGoalRunner, createHarness, createMemoryRunLog, proposalShapeOk } from '../../src/index.js';
import { CHAPTER_TWO, FRIEND, OPENED, clock, makeState, snapshotOf } from '../fixtures.js';
import { mockGateway } from './gateway.js';
import { answer, prose, steps, transcript } from './scripts.js';

function step(tool: string, risk: string, status: PlanStepView['status'] = 'ready'): PlanStepView {
  return {
    index: 0,
    origin: 0,
    tool,
    expect: '',
    risk,
    params: {},
    status,
    badges: [],
    stale: false,
    cut: false,
  } as PlanStepView;
}

function card(steps: readonly PlanStepView[]): PendingCard {
  return {
    kind: 'plan',
    turnId: 'turn-1',
    card: {
      id: 'card-1',
      turnId: 'turn-1',
      kind: 'plan',
      revision: 0,
      previewRevision: 0,
      from: 0,
      steps,
      approvable: true,
      canAcceptCut: false,
      cut: false,
    } as PendingCard['card'],
  };
}

const RISKS = ['read', 'read-auto', 'write-auto', 'write-confirm'] as const;
const STATUSES: readonly PlanStepView['status'][] = ['ready', 'deferred', 'refused', 'done'];

describe('stagingDecider (agent-harness §14)', () => {
  it('never answers approve for a card holding a write step, over generated cards', async () => {
    const decide = stagingDecider();
    // The property: for every combination of risk, status and count, a card with any write step is never approved.
    for (const riskA of RISKS) {
      for (const riskB of RISKS) {
        for (const status of STATUSES) {
          const pending = card([step('scene.draft', riskA), step('codex.read', riskB, status)]);
          const decision: Decision = await decide(pending);
          const liveWrite = [riskA, riskB].some((risk, i) => risk !== 'read' && (i === 1 ? status : 'ready') !== 'done');
          if (liveWrite) {
            expect(decision.action, `risks ${riskA}/${riskB} status ${status}`).not.toBe('approve');
          }
        }
      }
    }
  });

  it.each<[string, { readonly applyWriteAuto?: boolean } | undefined, readonly PlanStepView[], Decision['action']]>([
    // A read-only card is approved, because the read is what the planner needed.
    ['a read', undefined, [step('scene.read', 'read')], 'approve'],
    ['two reads', undefined, [step('scene.read', 'read'), step('codex.read', 'read')], 'approve'],
    ['a confirm-class write', undefined, [step('scene.draft', 'write-confirm')], 'stage'],
    ['a write-auto write', undefined, [step('meta.set', 'write-auto')], 'stage'],
    // The write-auto opt-in: with it a write-auto card applies, without it the card is staged.
    ['a write-auto write with the tick', { applyWriteAuto: true }, [step('meta.set', 'write-auto')], 'approve'],
    ['a write-auto write with the tick off', { applyWriteAuto: false }, [step('meta.set', 'write-auto')], 'stage'],
    // A confirm-class write is staged even with the tick, and a mixed card takes its write-auto steps with it.
    ['a mixed card with the tick', { applyWriteAuto: true }, [step('meta.set', 'write-auto'), step('scene.draft', 'write-confirm')], 'stage'],
    ['a confirm-class write with the tick', { applyWriteAuto: true }, [step('scene.draft', 'write-confirm')], 'stage'],
    // An external write is cancelled outright: the call is the effect and cannot be staged. An external read is trusted.
    ['an external write', undefined, [step('mcp__notes__save', 'write-confirm')], 'cancel'],
    ['an external read', undefined, [step('mcp__notes__search', 'read')], 'approve'],
  ])('answers %s with %s', async (_name, options, steps, action) => {
    expect((await stagingDecider(options)(card(steps))).action).toBe(action);
  });
});

const POLICY: UnattendedPolicy = {
  limits: { deadline: Date.now() + 3_600_000, maxTokens: 100_000 },
  applyWriteAuto: false,
  onJobFailure: 'continue',
  pauseAfterProviderFailures: 3,
  role: 'background',
};

describe('unattendedPolicyProblem (agent-harness §14)', () => {
  const base = POLICY;

  it.each([
    ['a deadline', { maxTokens: 100_000 }, /deadline/],
    ['a token or cost limit', { deadline: Date.now() + 3_600_000 }, /limit/],
  ])('refuses a run without %s before any request', (_missing, limits, said) => {
    expect(unattendedPolicyProblem({ ...base, limits } as UnattendedPolicy)).toMatch(said);
  });

  it('accepts a deadline with either limit', () => {
    expect(unattendedPolicyProblem(base)).toBeUndefined();
    expect(unattendedPolicyProblem({ ...base, limits: { deadline: Date.now() + 3_600_000, maxCostUsd: 2 } })).toBeUndefined();
  });
});

describe('runUnattendedJobs (agent-harness §14)', () => {
  const job = (id: string): UnattendedJob => ({ kind: 'intent', id, intent: `job ${id}` });
  const policy = POLICY;
  const okOutcome = { ok: true as const, report: {} as never, staged: 2, applied: 0 };
  /** Runs one intent job per id under POLICY (with `changes`), on a fresh meter at time 0 unless `options` says otherwise. */
  const runJobs = (ids: readonly string[], options: Partial<UnattendedRunnerOptions> & Pick<UnattendedRunnerOptions, 'runJob'>, changes: Partial<UnattendedPolicy> = {}) =>
    runUnattendedJobs(ids.map(job), { ...policy, ...changes }, { meter: createBudgetMeter(policy.limits), now: () => 0, ...options });

  it('runs the jobs one at a time and reports each staged count', async () => {
    const order: string[] = [];
    const report = await runJobs(['a', 'b'], {
      runJob: async (j) => {
        order.push(j.id);
        return okOutcome;
      },
    });
    expect(order).toEqual(['a', 'b']);
    expect(report.jobs.map((row) => row.status)).toEqual(['done', 'done']);
    expect(report.jobs[0]?.staged).toBe(2);
    expect(report.stop).toBeUndefined();
  });

  it('the deadline ends the run before the next job and names the stop in the report', async () => {
    let clock = 0;
    const report = await runJobs(['a', 'b', 'c'], {
      now: () => clock,
      runJob: async () => {
        clock = 10_001;
        return okOutcome;
      },
    }, { limits: { ...policy.limits, deadline: 10_000 } });
    expect(report.jobs.map((row) => row.status)).toEqual(['done', 'skipped', 'skipped']);
    expect(report.jobs[2]).toEqual({ id: 'c', intent: 'job c', status: 'skipped', staged: 0, applied: 0, reason: 'The deadline passed.' });
    expect(report.stop).toEqual({ reason: 'deadline' });
  });

  it('three consecutive provider failures pause the run with the reason, and nothing else is tried', async () => {
    const calls: string[] = [];
    const report = await runJobs(['a', 'b', 'c', 'd'], {
      runJob: async (j) => {
        calls.push(j.id);
        return { ok: false as const, reason: 'the provider is unreachable', providerFailure: true };
      },
    });
    expect(calls).toEqual(['a', 'b', 'c']);
    expect(report.stop).toEqual({ reason: 'provider' });
    expect(report.jobs.at(-1)?.status).toBe('paused');
    expect(report.jobs.at(-1)?.reason).toContain('the provider is unreachable');
  });

  it('a non-provider failure does not count toward the pause, and the run continues', async () => {
    let flip = false;
    const report = await runJobs(['a', 'b', 'c', 'd'], {
      runJob: async () => {
        flip = !flip;
        return flip ? { ok: false as const, reason: 'the planner reply did not parse', providerFailure: true } : { ok: false as const, reason: 'the plan was empty' };
      },
    });
    expect(report.stop).toBeUndefined();
    expect(report.jobs).toHaveLength(4);
  });

  it('the writer’s stop ends the whole run, not only the current job', async () => {
    const controller = new AbortController();
    const report = await runJobs(['a', 'b'], {
      signal: controller.signal,
      runJob: async () => {
        controller.abort();
        return okOutcome;
      },
    });
    expect(report.stop).toEqual({ reason: 'writer' });
    expect(report.jobs[1]?.status).toBe('skipped');
    expect(report.jobs[1]?.reason).toBe('The writer stopped the run.');
  });

  it('a meter that stopped ends the run before the next job', async () => {
    const meter = createBudgetMeter(policy.limits);
    const report = await runJobs(['a', 'b'], {
      meter,
      runJob: async () => {
        meter.stop({ dimension: 'tokens', limit: 100_000, spent: 100_001 });
        return okOutcome;
      },
    });
    expect(report.jobs[1]?.status).toBe('skipped');
    expect(report.jobs[1]?.reason).toBe('The run reached its limit.');
    expect((report.stop as { dimension: string }).dimension).toBe('tokens');
  });

  it('Resume after an interruption runs only the unfinished jobs, with no duplicates', async () => {
    const order: string[] = [];
    const report = await runJobs(['a', 'b', 'c'], {
      completedJobIds: ['a'],
      runJob: async (j) => {
        order.push(j.id);
        return okOutcome;
      },
    });
    expect(order).toEqual(['b', 'c']);
    expect(report.jobs.map((row) => row.status)).toEqual(['done', 'done', 'done']);
    expect(report.jobs[0]?.reason).toBe('Finished before the interruption.');
  });

  it('onJobFailure stop skips the rest after the first failure', async () => {
    const report = await runJobs(['a', 'b'], { runJob: async () => ({ ok: false as const, reason: 'the plan was empty' }) }, { onJobFailure: 'stop' });
    expect(report.jobs.map((row) => row.status)).toEqual(['failed', 'skipped']);
    expect(report.jobs.map((row) => row.reason)).toEqual(['the plan was empty', 'The run stops on a failed job.']);
  });

  it('keeps the staged and applied counts a failed job left in its report row, and zero when it left none', async () => {
    const kept = await runJobs(['a'], { runJob: async () => ({ ok: false as const, reason: 'the plan was cut short', staged: 2, applied: 1 }) });
    expect(kept.jobs).toEqual([{ id: 'a', intent: 'job a', status: 'failed', staged: 2, applied: 1, reason: 'the plan was cut short' }]);
    const empty = await runJobs(['a'], { runJob: async () => ({ ok: false as const, reason: 'nothing was staged' }) });
    expect(empty.jobs).toEqual([{ id: 'a', intent: 'job a', status: 'failed', staged: 0, applied: 0, reason: 'nothing was staged' }]);
  });
});

const EVAL_INTENT_SCENES = 'Draft The Storm and Scene 1.';
const EVAL_INTENT_SYNOPSES = 'Synopsize all five scenes.';
const EVAL_GOAL_INTENT = 'Bring Scene 2 up to length.';
const EVAL_TITLES = ['The Landing', 'The Storm', 'The Friend', 'Scene 1', 'Scene 2'];
const SCENE_STEPS = [
  { tool: 'scene.draft', params: { doc: 'The Storm', instruction: 'Rain.', mode: 'continue' }, expect: 'The Storm continues' },
  { tool: 'scene.draft', params: { doc: 'Scene 1', instruction: 'Wind.', mode: 'continue' }, expect: 'Scene 1 continues' },
] as const;
const GOAL_STEP = { tool: 'scene.draft', params: { doc: 'Scene 2', instruction: 'Ferry.', mode: 'continue' }, expect: 'Scene 2 continues' } as const;
const SYNOPSIS_STEP = { tool: 'synopsis.fill', params: { docs: EVAL_TITLES, source: 'text', max_words: 20 }, expect: 'every scene has a synopsis' } as const;
/** The mock's answers to the three scene drafts the jobs ask for. */
const SCENE_PROSE = draftScript((req) => {
  if (req.responseFormat !== 'text') return undefined;
  const text = userTextOf(req);
  if (text.includes('Brief: Rain.')) return 'The lamp failed again.';
  if (text.includes('Brief: Wind.')) return 'The wind rose.';
  if (text.includes('Brief: Ferry.')) return 'The ferry came in.';
  return undefined;
});

/** The project the three jobs work on: five documents, and two scenes of its own for the eval. */
function evalProject(): { readonly state: ReturnType<typeof makeState>; readonly sceneTwo: string } {
  const state = makeState();
  // The same project identity in both runs, so the two states can be compared byte for byte.
  state.manifest.project = {
    ...state.manifest.project,
    id: 'p_EVALPROJ01',
    identifier: { ...state.manifest.project.identifier, uuid: 'urn:uuid:00000000-0000-4000-8000-000000000000' },
  };
  addDocument(state, { parentId: CHAPTER_TWO, title: 'Scene 1', body: 'Scene 1 text.', now: OPENED, id: 'n_SCEN100001' });
  addDocument(state, { parentId: CHAPTER_TWO, title: 'Scene 2', body: 'Scene 2 text.', now: OPENED, id: 'n_SCEN200001' });
  return { state, sceneTwo: 'n_SCEN200001' };
}

/** The three jobs' scripts: a fresh mock gateway answers each session with its own job's replies. */
function evalScripts(jobId: string): readonly MockScript[] {
  if (jobId === 'scenes') return [transcript(EVAL_INTENT_SCENES, [steps(...SCENE_STEPS), answer('Understood.')]), SCENE_PROSE];
  if (jobId === 'synopses') return [transcript(EVAL_INTENT_SYNOPSES, [steps(SYNOPSIS_STEP), answer('Understood.')]), prose('Document "', 'A quiet synopsis.')];
  // The goal's iteration 1 proposes its step; a later call after staging is answered so the turn ends.
  return [
    plannerScript((req) => (req.messages.filter((message) => message.role === 'assistant').length > 0 ? answer('Understood.') : steps(GOAL_STEP))),
    SCENE_PROSE,
  ];
}

const evalGoal = (sceneTwo: string): Goal => ({
  id: 'goal-overnight',
  intent: EVAL_GOAL_INTENT,
  checks: [{ kind: 'words.between', scope: { mode: 'doc', docIds: [sceneTwo] }, min: 5 }],
  limits: POLICY.limits,
});

/** A session over `state` with its own harness and gateway; the run's meter is the one passed in when given. */
async function evalSession(
  state: ReturnType<typeof makeState>,
  scripts: readonly MockScript[],
  options: { readonly decide: (pending: PendingCard) => Promise<Decision>; readonly emit?: (event: AgentEvent) => void; readonly meter?: BudgetMeter; readonly sessionId: string; readonly stageEveryWrite?: boolean },
) {
  const harness = createHarness({ state, ports: createAgentPorts(), clock: clock.now });
  const gateway = await mockGateway([...scripts]);
  return createAgentSession({
    harness,
    gateway,
    context: createContextPort({ state }),
    decide: options.decide,
    ...(options.emit === undefined ? {} : { emit: options.emit }),
    ...(options.meter === undefined ? {} : { meter: options.meter }),
    sessionId: options.sessionId,
    maxModelCalls: 16,
    ...(options.stageEveryWrite === true ? { stageEveryWrite: true } : {}),
  });
}

interface StagedCard {
  readonly kind: 'plan' | 'confirm';
  readonly steps: readonly { readonly step: PlanStep; readonly proposal: unknown }[];
}

describe('goal jobs in an unattended run (agent-harness §14)', () => {
  it('runs the job hand it is given with the staging stop rule', async () => {
    const goal: Goal = { ...evalGoal('n_SCEN200001'), stallAfter: 3 };
    let seen: Goal | undefined;
    const report = await runUnattendedJobs([{ kind: 'goal', id: 'g', goal }], POLICY, {
      meter: createBudgetMeter(POLICY.limits),
      runJob: async (job) => {
        seen = job.kind === 'goal' ? job.goal : undefined;
        return { ok: true as const, report: {} as never, staged: 1, applied: 0 };
      },
    });
    expect(seen?.stallAfter).toBe(1);
    expect(seen?.maxIterations).toBe(goal.maxIterations);
    expect(seen?.checks).toEqual(goal.checks);
    expect(unattendedGoal(goal)).toEqual({ ...goal, stallAfter: 1 });
    expect(report.jobs[0]?.intent).toBe(EVAL_GOAL_INTENT);
  });

  it('three jobs — two intents and a goal — stage exactly what approving live would show, and the morning review yields the same project', async () => {
    // The interactive run: one project, every card approved as it arrives, the goal passing on its first iteration.
    const live = evalProject();
    const goal = evalGoal(live.sceneTwo);
    const liveCards = new Map<string, PendingCard[]>();
    const liveSubmit = async (id: string, intent: string): Promise<string> => {
      const seen: PendingCard[] = [];
      const session = await evalSession(live.state, evalScripts(id), {
        decide: async (pending) => { seen.push(pending); return { action: 'approve' }; },
        sessionId: `live.${id}`,
      });
      const report = await session.submit(intent);
      liveCards.set(id, seen);
      return report.status;
    };
    expect(await liveSubmit('scenes', EVAL_INTENT_SCENES)).toBe('applied');
    expect(await liveSubmit('synopses', EVAL_INTENT_SYNOPSES)).toBe('applied');
    const liveGoalCards: PendingCard[] = [];
    const liveGoalMeter = createBudgetMeter(POLICY.limits);
    const liveGoalSession = await evalSession(live.state, evalScripts('goal'), {
      decide: async (pending) => { liveGoalCards.push(pending); return { action: 'approve' }; },
      meter: liveGoalMeter,
      sessionId: 'live.goal',
    });
    const liveGoalRun = await createGoalRunner().start(goal, { session: liveGoalSession, state: live.state, meter: liveGoalMeter, withheld: () => new Set() });
    liveCards.set('goal', liveGoalCards);
    expect(liveGoalRun.status).toBe('passed');
    expect(liveGoalRun.iterations).toHaveLength(1);

    // The unattended run over a fresh project of the same shape: the staging decider answers every card, nothing applies.
    const overnight = evalProject();
    const before = snapshotOf(overnight.state);
    const meter = createBudgetMeter(POLICY.limits);
    const staged = new Map<string, StagedCard[]>();
    let runGoal: Goal | undefined;
    const runJob: UnattendedJobRunner = async (job, decide, signal) => {
      const cards: StagedCard[] = [];
      const session = await evalSession(overnight.state, evalScripts(job.id), {
        decide,
        meter,
        stageEveryWrite: true,
        sessionId: `unattended.${job.id}`,
        emit: (event) => {
          if (event.type === 'staged') cards.push({ kind: event.kind, steps: event.steps });
        },
      });
      staged.set(job.id, cards);
      const stagedCount = (): number => cards.reduce((count, card) => count + card.steps.length, 0);
      if (job.kind === 'goal') {
        runGoal = job.goal;
        const run = await createGoalRunner().start(job.goal, {
          session,
          state: overnight.state,
          meter,
          ...(signal === undefined ? {} : { signal }),
          withheld: () => new Set(),
        });
        if (run.status === 'failed' || run.status === 'refused' || run.status === 'cancelled') return { ok: false, reason: run.reason };
        const applied = run.iterations.reduce((count, iteration) => count + iteration.report.steps.filter((step) => step.status === 'done').length, 0);
        return { ok: true, report: run, staged: stagedCount(), applied };
      }
      const report = await session.submit(job.intent, signal === undefined ? {} : { signal });
      if (report.status === 'failed' || report.status === 'cancelled') return { ok: false, reason: report.summary };
      return { ok: true, report, staged: stagedCount(), applied: report.steps.filter((step) => step.status === 'done').length };
    };
    const jobs: readonly UnattendedJob[] = [
      { kind: 'intent', id: 'scenes', intent: EVAL_INTENT_SCENES },
      { kind: 'intent', id: 'synopses', intent: EVAL_INTENT_SYNOPSES },
      { kind: 'goal', id: 'goal', goal },
    ];
    const report = await runUnattendedJobs(jobs, POLICY, { meter, runJob });

    // Every job finished its staged pass, the goal under the staging stop rule, and nothing reached the project.
    expect(report.stop).toBeUndefined();
    expect(report.jobs.map((row) => row.status)).toEqual(['done', 'done', 'done']);
    expect(report.jobs.map((row) => row.staged)).toEqual([2, 1, 1]);
    expect(report.jobs.map((row) => row.applied)).toEqual([0, 0, 0]);
    expect(runGoal?.stallAfter).toBe(1);
    const goalResult = report.jobs[2]?.result;
    expect(goalResult).toMatchObject({ status: 'stalled', goal: { id: goal.id } });
    expect((goalResult as { iterations: readonly unknown[] }).iterations).toHaveLength(1);
    expect(snapshotOf(overnight.state)).toBe(before);

    // What was staged is exactly the cards approving live showed: same cards, same steps, a usable draft for each.
    for (const job of jobs) {
      const liveShown = liveCards.get(job.id) ?? [];
      const cards = staged.get(job.id) ?? [];
      expect(cards.map((card) => card.kind), job.id).toEqual(liveShown.map((card) => card.kind));
      const asSteps = (card: { readonly tool: string; readonly params: Record<string, unknown>; readonly expect: string }) => ({ tool: card.tool, params: card.params, expect: card.expect });
      expect(cards.flatMap((card) => card.steps.map((entry) => asSteps(entry.step))), job.id).toEqual(
        liveShown.flatMap((pending) => pending.card.steps.map(asSteps)),
      );
      for (const card of cards) {
        for (const entry of card.steps) expect(proposalShapeOk(entry.step.tool, entry.proposal), `${job.id} ${entry.step.tool}`).toBe(true);
      }
    }

    // The morning review: each staged card opens through submitStaged and an approval applies it, with no model call.
    for (const job of jobs) {
      for (const card of staged.get(job.id) ?? []) {
        const reviewer = await evalSession(overnight.state, [], { decide: async () => ({ action: 'approve' }), sessionId: `review.${job.id}` });
        const reviewed = await reviewer.submitStaged(
          job.kind === 'intent' ? job.intent : job.goal.intent,
          { steps: card.steps.map((entry) => entry.step) },
          card.steps.map((entry) => entry.proposal),
          card.steps.map(() => ({})),
        );
        expect(reviewed.status, job.id).toBe('applied');
        expect(reviewed.modelCalls, job.id).toBe(0);
      }
    }
    expect(snapshotOf(overnight.state)).toBe(snapshotOf(live.state));
  });
});


describe('no automatic approval in a session that stages every write (agent-harness §14)', () => {
  const RULE: SourcedRule = { effect: 'allow', tool: 'notes.replace', source: 'app', note: 'My reviewed notes workflow' };
  const REPLACE: PlanStep = { tool: 'notes.replace', params: { doc: FRIEND, notes: 'The writer’s replacement.' }, expect: 'The notes are replaced.' };
  const INTENT = 'Replace the notes.';

  /** Mode ask, an app allow rule covering the tool, and one planner turn; the decider records every card it is asked. */
  async function ruleSession(options: { readonly stageEveryWrite?: boolean }) {
    const state = makeState();
    const harness = createHarness({ state, ports: createAgentPorts(), clock: clock.now, rules: () => ({ rules: [RULE] }) });
    const gateway = await mockGateway([transcript(INTENT, [steps(REPLACE), answer('Understood.')])]);
    const asked: PendingCard[] = [];
    const events: AgentEvent[] = [];
    const session = createAgentSession({
      harness,
      gateway,
      context: createContextPort({ state }),
      mode: 'ask',
      runLog: { port: createMemoryRunLog(), projectId: 'project' },
      decide: async (pending) => {
        asked.push(pending);
        return options.stageEveryWrite === true ? stagingDecider({ applyWriteAuto: false })(pending) : { action: 'approve' };
      },
      emit: (event) => events.push(event),
      ...(options.stageEveryWrite === true ? { stageEveryWrite: true } : {}),
    });
    const notes = (): string => state.manifest.tree.find((node) => node.id === FRIEND)?.notes ?? '';
    return { session, harness, asked, events, notes };
  }

  it('keeps the foreground ask-mode allow rule approving the card, as before', async () => {
    const r = await ruleSession({});
    const report = await r.session.submit(INTENT);
    expect(report.status).toBe('applied');
    expect(r.asked).toHaveLength(0);
    expect(report.cards).toMatchObject([{ kind: 'auto', decision: 'auto' }]);
    expect(r.notes()).toBe('The writer’s replacement.');
  });

  it('stages the write an app allow rule covers instead of approving it without the decider', async () => {
    const r = await ruleSession({ stageEveryWrite: true });
    const report = await r.session.submit(INTENT);
    // The staging decider is asked even though the mode is ask and a Settings allow covers the tool; it stages, so nothing applies.
    expect(r.asked).toHaveLength(1);
    expect(report.status).toBe('replied');
    expect(report.cards.some((card) => card.decision === 'auto')).toBe(false);
    expect(report.cards).toMatchObject([{ decision: 'staged' }]);
    expect(report.staged).toHaveLength(1);
    expect(r.events.filter((event) => event.type === 'staged')).toHaveLength(1);
    expect(r.notes()).toBe('');
  });
});
