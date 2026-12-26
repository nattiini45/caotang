import { expect, it, vi } from 'vitest';

import { addDocument } from '@caotang/store';
import type { ChatChunk } from '@caotang/gateway';
import { fail, isDraftCall, isPlannerCall, userTextOf, type MockScript } from '@caotang/gateway/mock';
import type { Goal, UnattendedJob, UnattendedPolicy } from '@caotang/harness';

import { AgentController } from '../src/app/agent.js';
import { sampleProjectState } from '../src/app/demo.js';
import { overnightJobs } from '../src/app/overnight-jobs.js';
import { controllerFixture, heldDeferred, setupAgentTeardown, when } from './support/agent.js';

setupAgentTeardown();

const LIMITS: UnattendedPolicy['limits'] = { deadline: Date.now() + 3_600_000, maxTokens: 100_000 };
const policy = (applyWriteAuto: boolean): UnattendedPolicy => ({
  limits: LIMITS,
  applyWriteAuto,
  onJobFailure: 'continue',
  pauseAfterProviderFailures: 3,
  role: 'background',
});

interface Call {
  readonly tool: string;
  readonly params: Record<string, unknown>;
  readonly expect: string;
}

/** The planner's replies for one goal job: its iteration's steps, then a plain reply if the turn goes back to it after staging. */
function goalPlanner(intent: string, calls: readonly Call[]): MockScript {
  return {
    match: (req) => isPlannerCall(req) && userTextOf(req).includes(intent),
    respond: (req) => ({
      content: JSON.stringify(req.messages.some((message) => message.role === 'assistant')
        ? { reply: 'Understood.' }
        : { steps: calls }),
    }),
  };
}

function storm() {
  const state = sampleProjectState();
  const node = state.manifest.tree.find((entry) => entry.title === 'The Storm')!;
  return { state, id: node.id };
}

/** The two metadata writes the goal's one iteration proposes: both write-auto, so only the tick lets them apply. */
function planFor(id: string): readonly Call[] {
  return [
    { tool: 'meta.set', params: { targets: [id], status: 'final' }, expect: 'The Storm is final' },
    { tool: 'meta.set', params: { targets: [id], keywords_add: ['finale'] }, expect: 'The Storm is tagged' },
  ];
}

function goalFor(id: string, intent: string, limits: Goal['limits'] = LIMITS): Goal {
  return { id: 'goal-overnight', intent, checks: [{ kind: 'status.all', scope: { mode: 'doc', docIds: [id] }, status: 'final' }], limits };
}

const projectOf = (state: ReturnType<typeof sampleProjectState>): string =>
  JSON.stringify({ tree: state.manifest.tree, documents: [...state.documents].map(([docId, record]) => [docId, record.body, record.revision]) });

it('stages a goal job\'s write cards, reports it stalled with nothing applied, and leaves it ready in the Inbox', async () => {
  const { state, id } = storm();
  const intent = 'Make The Storm final.';
  const f = await controllerFixture({ state, scripts: [goalPlanner(intent, planFor(id))], background: { locks: true } });
  f.controller.attach();
  await new Promise((resolve) => setImmediate(resolve));
  await f.controller.tasksIdle();
  const before = projectOf(state);

  const started = await f.controller.startUnattended([{ kind: 'goal', id: 'goal-1', goal: goalFor(id, intent) }], policy(false));
  expect(started.ok).toBe(true);
  if (!started.ok) return;
  const report = await started.handle.report;

  expect(report.stop).toBeUndefined();
  expect(report.jobs).toMatchObject([{ id: 'goal-1', intent, status: 'done', staged: 2, applied: 0 }]);
  expect(report.jobs[0]?.result).toMatchObject({ status: 'stalled', goal: { id: 'goal-overnight' }, iterations: [{ n: 1 }] });
  // Nothing was applied: the node is unchanged and the task waits in the Inbox with both cards staged for review.
  expect(projectOf(state)).toBe(before);
  expect(state.manifest.tree.find((entry) => entry.id === id)?.status).toBeNull();
  expect(f.controller.taskViews()).toMatchObject([{ status: 'ready', kind: 'unattended', intent, done: 2, total: 2, canReview: true }]);
  expect(f.controller.unattendedState()).toMatchObject({ running: false, done: 1, total: 1, report: { jobs: [{ status: 'done' }] } });
});

it('applies write-auto steps of a goal job only when the writer ticked it, and names the goal passed with the writes counted', async () => {
  const { state, id } = storm();
  const intent = 'Make The Storm final.';
  const f = await controllerFixture({ state, scripts: [goalPlanner(intent, planFor(id))], background: { locks: true } });
  f.controller.attach();
  await new Promise((resolve) => setImmediate(resolve));
  await f.controller.tasksIdle();

  const started = await f.controller.startUnattended([{ kind: 'goal', id: 'goal-1', goal: goalFor(id, intent) }], policy(true));
  expect(started.ok).toBe(true);
  if (!started.ok) return;
  const report = await started.handle.report;

  expect(report.stop).toBeUndefined();
  expect(report.jobs).toMatchObject([{ id: 'goal-1', status: 'done', staged: 0, applied: 2 }]);
  expect(report.jobs[0]?.result).toMatchObject({ status: 'passed', goal: { id: 'goal-overnight' } });
  expect(state.manifest.tree.find((entry) => entry.id === id)).toMatchObject({ status: 'final', keywords: ['finale'] });
  expect(f.controller.taskViews()).toMatchObject([{ status: 'completed', kind: 'unattended', total: 0 }]);
});

it('fails a goal job whose limits are not the run\'s, before any model request, and keeps the project untouched', async () => {
  const { state, id } = storm();
  const intent = 'Make The Storm final.';
  const f = await controllerFixture({ state, scripts: [], background: { locks: true } });
  f.controller.attach();
  await new Promise((resolve) => setImmediate(resolve));
  await f.controller.tasksIdle();
  const before = projectOf(state);

  const goal = goalFor(id, intent, { maxModelCalls: 3 });
  const started = await f.controller.startUnattended([{ kind: 'goal', id: 'goal-1', goal }], policy(false));
  expect(started.ok).toBe(true);
  if (!started.ok) return;
  const report = await started.handle.report;

  expect(report.stop).toBeUndefined();
  expect(report.jobs).toMatchObject([{ id: 'goal-1', status: 'failed', staged: 0, applied: 0 }]);
  expect(report.jobs[0]?.reason).toContain('does not carry this goal’s limits');
  expect(projectOf(state)).toBe(before);
  expect(f.controller.taskViews()).toMatchObject([{ status: 'failed', kind: 'unattended' }]);
});

it('marks a goal job cancelled when the writer stops the run, and cancels its task', async () => {
  const { state, id } = storm();
  const intent = 'Make The Storm final.';
  const reached = heldDeferred();
  const release = heldDeferred();
  const held: MockScript = {
    match: (req) => isPlannerCall(req) && userTextOf(req).includes(intent),
    respond: () => (async function* (): AsyncGenerator<ChatChunk> {
      reached.resolve();
      await release.promise;
      yield { delta: JSON.stringify({ steps: planFor(id) }) };
      yield { finishReason: 'stop' };
    })(),
  };
  const f = await controllerFixture({ state, scripts: [held], background: { locks: true } });
  f.controller.attach();
  await new Promise((resolve) => setImmediate(resolve));
  await f.controller.tasksIdle();
  const before = projectOf(state);

  const started = await f.controller.startUnattended([{ kind: 'goal', id: 'goal-1', goal: goalFor(id, intent) }, { kind: 'goal', id: 'goal-2', goal: goalFor(id, intent) }], policy(false));
  expect(started.ok).toBe(true);
  if (!started.ok) return;
  await reached.promise;
  f.controller.stopUnattended();
  release.resolve();
  const report = await started.handle.report;

  expect(report.stop).toEqual({ reason: 'writer' });
  expect(report.jobs.map((row) => row.status)).toEqual(['failed', 'skipped']);
  expect(report.jobs[0]?.reason).toContain('stopped the run');
  expect(projectOf(state)).toBe(before);
  expect(f.controller.taskViews()).toMatchObject([{ status: 'cancelled', kind: 'unattended' }]);
});

it('counts a failed model call in a goal iteration as a provider failure, pausing after three in a row', async () => {
  const { state, id } = storm();
  const intent = 'Make The Storm final.';
  const failing: MockScript = { ...fail('network'), match: (req) => isPlannerCall(req) && userTextOf(req).includes(intent) };
  const f = await controllerFixture({ state, scripts: [failing], background: { locks: true } });
  f.controller.attach();
  await new Promise((resolve) => setImmediate(resolve));
  await f.controller.tasksIdle();
  const before = projectOf(state);

  const jobs: readonly UnattendedJob[] = [1, 2, 3, 4].map((n) => ({ kind: 'goal' as const, id: `goal-${n}`, goal: goalFor(id, intent) }));
  const started = await f.controller.startUnattended(jobs, policy(false));
  expect(started.ok).toBe(true);
  if (!started.ok) return;
  const report = await started.handle.report;

  expect(report.jobs.map((row) => row.status)).toEqual(['failed', 'failed', 'failed', 'paused']);
  expect(report.jobs[0]?.reason).toContain('Could not reach mock://caotang');
  expect(report.jobs[3]?.reason).toContain('The provider failed 3 times in a row');
  expect(report.stop).toEqual({ reason: 'provider' });
  expect(projectOf(state)).toBe(before);
});

/** The prototype that defines the controller's background session, so a case can make that session's submit throw. */
interface BackgroundPrototype {
  backgroundSession(this: unknown, sessionId: string, own: unknown): Promise<object | string>;
}
function backgroundPrototype(): BackgroundPrototype {
  let proto: object | null = AgentController.prototype;
  while (proto !== null) {
    if (Object.getOwnPropertyDescriptor(proto, 'backgroundSession') !== undefined) return proto as unknown as BackgroundPrototype;
    proto = Object.getPrototypeOf(proto) as object | null;
  }
  throw new Error('the controller has no backgroundSession');
}

it('keeps the run going after repeated local failures instead of pausing it as a provider outage', async () => {
  const { state, id } = storm();
  const intent = 'Make The Storm final.';
  const f = await controllerFixture({ state, scripts: [], background: { locks: true } });
  f.controller.attach();
  await new Promise((resolve) => setImmediate(resolve));
  await f.controller.tasksIdle();
  const before = projectOf(state);
  const proto = backgroundPrototype();
  const original = proto.backgroundSession;
  vi.spyOn(proto, 'backgroundSession').mockImplementation(async function (this: unknown, sessionId: string, own: unknown) {
    const session = await original.call(this, sessionId, own);
    if (typeof session === 'string') return session;
    return { ...session, submit: async () => { throw new Error('the local store refused'); } };
  });

  // Continue on failure is the dialog's policy: a local failure is not a provider outage, so every job runs and the queue does not pause.
  const jobs: readonly UnattendedJob[] = [1, 2, 3, 4].map((n) => ({ kind: 'goal' as const, id: `goal-${n}`, goal: goalFor(id, intent) }));
  const started = await f.controller.startUnattended(jobs, policy(false));
  expect(started.ok).toBe(true);
  if (!started.ok) return;
  const report = await started.handle.report;

  expect(report.jobs.map((row) => row.status)).toEqual(['failed', 'failed', 'failed', 'failed']);
  expect(report.jobs.every((row) => row.reason?.includes('the local store refused'))).toBe(true);
  expect(report.stop).toBeUndefined();
  expect(projectOf(state)).toBe(before);
});


/** The planner's replies for one intent job: its steps, then a plain reply after staging. */
function intentPlanner(intent: string, calls: readonly Call[]): MockScript {
  return {
    match: (req) => isPlannerCall(req) && userTextOf(req).includes(`Request: ${intent}`),
    respond: (req) => ({
      content: JSON.stringify(req.messages.some((message) => message.role === 'assistant')
        ? { reply: 'Understood.' }
        : { steps: calls }),
    }),
  };
}

it('stages a single write-auto step in both an intent job and a goal job instead of letting the loop run it at once', async () => {
  const { state, id } = storm();
  const intentIntent = 'Mark The Storm final.';
  const goalIntent = 'Make The Storm final.';
  const single: readonly Call[] = [{ tool: 'meta.set', params: { targets: [id], status: 'final' }, expect: 'The Storm is final' }];
  const f = await controllerFixture({
    state,
    scripts: [intentPlanner(intentIntent, single), goalPlanner(goalIntent, single)],
    background: { locks: true },
  });
  f.controller.attach();
  await new Promise((resolve) => setImmediate(resolve));
  await f.controller.tasksIdle();
  const before = projectOf(state);

  const jobs: readonly UnattendedJob[] = [
    { kind: 'intent', id: 'intent-1', intent: intentIntent },
    { kind: 'goal', id: 'goal-1', goal: goalFor(id, goalIntent) },
  ];
  const started = await f.controller.startUnattended(jobs, policy(false));
  expect(started.ok).toBe(true);
  if (!started.ok) return;
  const report = await started.handle.report;

  expect(report.stop).toBeUndefined();
  expect(report.jobs).toMatchObject([
    { id: 'intent-1', status: 'done', staged: 1, applied: 0 },
    { id: 'goal-1', status: 'done', staged: 1, applied: 0 },
  ]);
  expect(report.jobs[1]?.result).toMatchObject({ status: 'stalled' });
  // Neither the lone write-auto step of the intent nor the goal's was applied before review.
  expect(projectOf(state)).toBe(before);
  expect(state.manifest.tree.find((entry) => entry.id === id)?.status).toBeNull();
  expect(f.controller.taskViews()).toMatchObject([
    { kind: 'unattended', status: 'ready', total: 1, done: 1 },
    { kind: 'unattended', status: 'ready', total: 1, done: 1 },
  ]);
});


it('stages a goal job’s write that a Settings allow rule covers, instead of auto-approving it without the decider', async () => {
  const { state, id } = storm();
  const intent = 'Make The Storm final.';
  const f = await controllerFixture({
    state,
    scripts: [goalPlanner(intent, planFor(id))],
    // The writer's own Settings › Agent allow rule covers the metadata tool the goal's plan uses; mode ask, tick off.
    session: { appRules: () => [{ effect: 'allow', tool: 'meta.set', note: 'My reviewed metadata workflow' }] },
    background: { locks: true },
  });
  f.controller.attach();
  await new Promise((resolve) => setImmediate(resolve));
  await f.controller.tasksIdle();
  const before = projectOf(state);

  const started = await f.controller.startUnattended([{ kind: 'goal', id: 'goal-1', goal: goalFor(id, intent) }], policy(false));
  expect(started.ok).toBe(true);
  if (!started.ok) return;
  const report = await started.handle.report;

  expect(report.stop).toBeUndefined();
  expect(report.jobs).toMatchObject([{ id: 'goal-1', status: 'done', staged: 2, applied: 0 }]);
  expect(report.jobs[0]?.result).toMatchObject({ status: 'stalled' });
  expect(projectOf(state)).toBe(before);
  expect(state.manifest.tree.find((entry) => entry.id === id)?.status).toBeNull();
  expect(f.controller.taskViews()).toMatchObject([{ status: 'ready', kind: 'unattended', total: 2 }]);
});

it('runs a dialog goal over a manuscript larger than the scan guard, under the line’s whole-manuscript consent', async () => {
  const state = sampleProjectState();
  for (let index = 1; index <= 19; index += 1) {
    addDocument(state, { parentId: 'manuscript', title: `Extra ${index}`, body: `Extra ${index} text.`, now: new Date() });
  }
  expect(state.manifest.tree.filter((node) => node.type === 'document').length).toBeGreaterThan(20);
  const target = state.manifest.tree.find((node) => node.type === 'document')!.id;
  const intent = 'Keep the codex mentioned.';
  const parsed = overnightJobs(`goal: ${intent}`, LIMITS, ['codex.never-mentioned']);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) return;
  expect(parsed.jobs[0]).toMatchObject({ kind: 'goal', id: 'job-1', goal: { intent, checks: [{ kind: 'coherence.clean', scope: { mode: 'full' }, checks: ['codex.never-mentioned'] }] } });
  const f = await controllerFixture({
    state,
    scripts: [goalPlanner(intent, [{ tool: 'meta.set', params: { targets: [target], keywords_add: ['mentioned'] }, expect: 'the document is tagged' }])],
    background: { locks: true },
  });
  f.controller.attach();
  await new Promise((resolve) => setImmediate(resolve));
  await f.controller.tasksIdle();

  const started = await f.controller.startUnattended(parsed.jobs, policy(false));
  expect(started.ok).toBe(true);
  if (!started.ok) return;
  const report = await started.handle.report;

  // Admission admitted the over-guard scope the goal: line consented to: the iteration ran and staged its card.
  expect(report.stop).toBeUndefined();
  expect(report.jobs).toMatchObject([{ id: 'job-1', status: 'done', staged: 1, applied: 0 }]);
  expect(report.jobs[0]?.reason).toBeUndefined();
  expect(report.jobs[0]?.result).toMatchObject({ status: 'stalled' });
  expect(f.controller.taskViews()).toMatchObject([{ status: 'ready', kind: 'unattended', total: 1 }]);
});


/** The planner's first request proposes one synopsis fill; the request after staging does what `afterStaging` returns. */
function stagedThen(intent: string, afterStaging: () => ReturnType<MockScript['respond']>): MockScript {
  let calls = 0;
  return {
    match: (req) => isPlannerCall(req) && userTextOf(req).includes(intent),
    respond: () => {
      calls += 1;
      return calls === 1
        ? { content: JSON.stringify({ steps: [{ tool: 'synopsis.fill', params: { docs: ['The Storm'], source: 'text', max_words: 20 }, expect: 'The Storm has a synopsis' }] }) }
        : afterStaging();
    },
  };
}
const SYNOPSIS_DRAFT: MockScript = { match: isDraftCall, respond: () => ({ content: 'A quiet synopsis.' }) };

it('keeps the staged count of a goal that staged a card and then failed on the planner call', async () => {
  const { state, id } = storm();
  const intent = 'Fill The Storm’s synopsis.';
  const f = await controllerFixture({
    state,
    scripts: [stagedThen(intent, () => ({ content: '', error: { kind: 'network', detail: 'simulated' } })), SYNOPSIS_DRAFT],
    background: { locks: true },
  });
  f.controller.attach();
  await new Promise((resolve) => setImmediate(resolve));
  await f.controller.tasksIdle();
  const before = projectOf(state);

  const goal: Goal = { id: 'goal-overnight', intent, checks: [{ kind: 'synopsis.filled', scope: { mode: 'doc', docIds: [id] } }], limits: LIMITS };
  const started = await f.controller.startUnattended([{ kind: 'goal', id: 'goal-1', goal }], policy(false));
  expect(started.ok).toBe(true);
  if (!started.ok) return;
  const report = await started.handle.report;

  // The card was staged before the planner call failed: the report row counts it, and the Inbox still holds it for review.
  expect(report.stop).toBeUndefined();
  expect(report.jobs).toMatchObject([{ id: 'goal-1', status: 'failed', staged: 1, applied: 0 }]);
  expect(report.jobs[0]?.reason).toContain('the model call failed');
  expect(projectOf(state)).toBe(before);
  expect(f.controller.taskViews()).toMatchObject([{ status: 'ready', kind: 'unattended', total: 1, done: 1 }]);
});

it('keeps the staged count of a cancelled goal, with its card still waiting in the Inbox', async () => {
  const { state, id } = storm();
  const intent = 'Fill The Storm’s synopsis.';
  const release = heldDeferred();
  const f = await controllerFixture({
    state,
    scripts: [
      stagedThen(intent, () => (async function* (): AsyncGenerator<ChatChunk> {
        await release.promise;
        yield { delta: JSON.stringify({ reply: 'Understood.' }) };
        yield { finishReason: 'stop' };
      })()),
      SYNOPSIS_DRAFT,
    ],
    background: { locks: true },
  });
  f.controller.attach();
  await new Promise((resolve) => setImmediate(resolve));
  await f.controller.tasksIdle();
  const before = projectOf(state);

  const goal: Goal = { id: 'goal-overnight', intent, checks: [{ kind: 'synopsis.filled', scope: { mode: 'doc', docIds: [id] } }], limits: LIMITS };
  const started = await f.controller.startUnattended([{ kind: 'goal', id: 'goal-1', goal }, { kind: 'goal', id: 'goal-2', goal }], policy(false));
  expect(started.ok).toBe(true);
  if (!started.ok) return;
  // Wait until the first card is staged and durable, then stop the run while the rest of the turn waits on the planner.
  await when(f.controller, (snapshot) => snapshot.tasks.some((task) => task.done === 1));
  f.controller.stopUnattended();
  release.resolve();
  const report = await started.handle.report;

  expect(report.stop).toEqual({ reason: 'writer' });
  expect(report.jobs.map((row) => row.status)).toEqual(['failed', 'skipped']);
  expect(report.jobs[0]).toMatchObject({ id: 'goal-1', status: 'failed', staged: 1, applied: 0 });
  expect(report.jobs[0]?.reason).toContain('stopped the run');
  expect(projectOf(state)).toBe(before);
  // What it staged stays reviewable in the Inbox, and the report row counts it.
  expect(f.controller.taskViews()).toMatchObject([{ status: 'ready', kind: 'unattended', total: 1, done: 1 }]);
});
