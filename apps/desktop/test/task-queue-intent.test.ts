import { describe, expect, it, vi } from 'vitest';
import type { PlanOnlyResult, PlanStep, StageOnlyResult } from '@caotang/harness';
import type { ProjectState } from '@caotang/store';

import { TaskQueue, type ScheduledQueueTask, type TaskAgent } from '../src/app/task-queue.js';
import { TaskStore, asTaskRecord, type TaskRecord } from '../src/app/task-store.js';
import { viewOf } from '../src/app/task-model.js';
import { deferred } from './support/async.js';
import { memoryDb } from './support/session.js';

const PROJECT = 'p_TASKPROJ01';
const INTENT = 'Draft the opening scene.';
const step: PlanStep = { tool: 'scene.draft', params: { doc: 'Scene', instruction: 'Open.', mode: 'draft' }, expect: 'A draft' };
const scheduled = (cap = 3): ScheduledQueueTask => ({ taskId: 't_TESTTASK01', cap, hash: 'a'.repeat(64), permission: 'ask' });
const NO_TOKENS = { promptTokens: 0, completionTokens: 0, requests: 0 };
const PLAN: PlanOnlyResult = { plan: { steps: [step] }, refusals: [], stopped: false, modelCalls: 1, tokens: { promptTokens: 100, completionTokens: 20, requests: 1 } };
const DRAFT: StageOnlyResult = { proposals: [{ text: 'A draft.', words: 2, revision: 1 }], revisions: [{}], refusals: [], stopped: false, modelCalls: 1, tokens: { promptTokens: 10, completionTokens: 5, requests: 1 } };

function setup(agent: TaskAgent) {
  const store = new TaskStore(memoryDb());
  const queue = new TaskQueue({ projectId: PROJECT, store, agentFor: () => agent, foregroundBusy: () => false, locksAvailable: () => true, newId: () => 'task_TEST000002' });
  return { queue, store };
}

const agentForTest = (plan: TaskAgent['planOnly'], stage: TaskAgent['stageOnly'], calls: string[] = []): TaskAgent => ({
  planOnly: async (intent, options) => {
    calls.push('plan');
    return plan(intent, options);
  },
  stageOnly: async (steps, options) => {
    calls.push('stage');
    return stage(steps, options);
  },
});

describe('a queued instruction plans first and stages the plan', () => {
  it('plans under the task’s cap, stages the returned steps, and records the planning spend with the drafts', async () => {
    const calls: string[] = [];
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => PLAN);
    const stageOnly = vi.fn<TaskAgent['stageOnly']>(async () => DRAFT);
    const h = setup(agentForTest(planOnly, stageOnly, calls));
    await h.queue.open();
    const queued = await h.queue.enqueueIntent(INTENT, scheduled(3));
    expect(queued.ok).toBe(true);
    await h.queue.idle();
    expect(calls).toEqual(['plan', 'stage']);
    expect(planOnly).toHaveBeenCalledWith(INTENT, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(stageOnly.mock.calls[0]?.[0]).toEqual([step]);
    const task = h.queue.snapshot()[0]!;
    expect(task).toMatchObject({
      status: 'ready', kind: 'intent', cap: 3, used: 2, promptTokens: 110, completionTokens: 25, reservedCalls: 0,
      steps: [step], items: [{ key: '0', step: 0, state: 'staged' }],
      recurringTaskId: 't_TESTTASK01',
    });
  });

  it('fails the task with the refusal when the planner returns no plan, staging nothing', async () => {
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => ({
      refusals: [{ index: 0, tool: 'agent.plan', message: 'Your reply was not valid JSON. Reply with exactly one JSON object and nothing else.' }],
      askBack: { code: 'needs_input' as const, reason: 'The turn reached its limit of 1 model calls.', options: ['send the request again'] },
      stopped: false, modelCalls: 1, tokens: { promptTokens: 40, completionTokens: 8, requests: 1 },
    }));
    const stageOnly = vi.fn<TaskAgent['stageOnly']>();
    const h = setup(agentForTest(planOnly, stageOnly));
    await h.queue.open();
    await h.queue.enqueueIntent(INTENT, scheduled(2));
    await h.queue.idle();
    expect(stageOnly).not.toHaveBeenCalled();
    const task = h.queue.snapshot()[0]!;
    expect(task).toMatchObject({
      status: 'failed', kind: 'intent', used: 1, promptTokens: 40, completionTokens: 8, reservedCalls: 0, steps: [],
      items: [{ key: 'plan', step: 0, state: 'failed', error: 'Your reply was not valid JSON. Reply with exactly one JSON object and nothing else.' }],
    });
    expect(viewOf(task, {} as ProjectState).errors).toEqual(['Your reply was not valid JSON. Reply with exactly one JSON object and nothing else.']);
  });

  it('fails with the ask-back’s reason when the reply has no refusal of its own, such as a provider error or a plain answer', async () => {
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => ({
      askBack: { code: 'needs_input' as const, reason: 'the model call failed: rate limited', options: ['send the request again'] },
      refusals: [], stopped: false, modelCalls: 0, tokens: NO_TOKENS,
    }));
    const stageOnly = vi.fn<TaskAgent['stageOnly']>();
    const h = setup(agentForTest(planOnly, stageOnly));
    await h.queue.open();
    await h.queue.enqueueIntent(INTENT, scheduled(2));
    await h.queue.idle();
    expect(stageOnly).not.toHaveBeenCalled();
    expect(h.queue.snapshot()[0]).toMatchObject({
      status: 'failed', used: 0,
      items: [{ key: 'plan', step: 0, state: 'failed', error: 'the model call failed: rate limited' }],
    });
  });

  it('refuses a planned step the queue cannot run unattended and records the planning spend', async () => {
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => ({
      plan: { steps: [{ tool: 'mcp__srv__write', params: {}, expect: 'a write' }] },
      refusals: [], stopped: false, modelCalls: 1, tokens: { promptTokens: 30, completionTokens: 6, requests: 1 },
    }));
    const stageOnly = vi.fn<TaskAgent['stageOnly']>();
    const h = setup(agentForTest(planOnly, stageOnly));
    await h.queue.open();
    await h.queue.enqueueIntent(INTENT, scheduled(2));
    await h.queue.idle();
    expect(stageOnly).not.toHaveBeenCalled();
    const task = h.queue.snapshot()[0]!;
    expect(task.status).toBe('failed');
    expect(task.used).toBe(1);
    expect(task.reservedCalls).toBe(0);
    expect(task.items[0]?.error).toContain('external tool');
  });

  it('stages nothing when the planning spend leaves fewer calls than a step needs', async () => {
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => PLAN);
    const stageOnly = vi.fn<TaskAgent['stageOnly']>();
    const h = setup(agentForTest(planOnly, stageOnly));
    await h.queue.open();
    await h.queue.enqueueIntent(INTENT, scheduled(1));
    await h.queue.idle();
    expect(stageOnly).not.toHaveBeenCalled();
    const task = h.queue.snapshot()[0]!;
    expect(task).toMatchObject({ status: 'failed', used: 1, cap: 1 });
    expect(task.items[0]?.error).toContain('would go past');
  });

  it('refuses an instruction when the browser cannot keep the run, before any call', async () => {
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => PLAN);
    const stageOnly = vi.fn<TaskAgent['stageOnly']>();
    const h = setup(agentForTest(planOnly, stageOnly));
    await h.queue.open();
    const saved = h.store.save.bind(h.store);
    vi.spyOn(h.store, 'save').mockImplementation(async () => { throw new Error('storage blocked'); });
    const queued = await h.queue.enqueueIntent(INTENT, scheduled(2));
    expect(queued).toMatchObject({ ok: false });
    expect(planOnly).not.toHaveBeenCalled();
    expect(h.queue.snapshot()).toEqual([]);
    h.store.save = saved;
  });

  /** An interrupted intent task before its plan was saved; `patch` sets what the interrupted tab left on the record. */
  async function resumeInterrupted(patch: Partial<TaskRecord>, agent: TaskAgent) {
    const caps: number[] = [];
    const store = new TaskStore(memoryDb());
    const queue = new TaskQueue({
      projectId: PROJECT, store, foregroundBusy: () => false, locksAvailable: () => true, newId: () => 'task_TEST000003',
      agentFor: (_task, _sessionId, maxModelCalls) => {
        caps.push(maxModelCalls);
        return agent;
      },
    });
    const at = Date.now();
    const interrupted: TaskRecord = {
      id: 'task_TEST000003', projectId: PROJECT, intent: INTENT, steps: [], status: 'interrupted', items: [],
      cap: 3, used: 1, promptTokens: 40, completionTokens: 8, runs: 1, createdAt: at, updatedAt: at, kind: 'intent',
      skills: 'independent', recurringTaskId: 't_TESTTASK01', recurringHash: 'a'.repeat(64), recurringPermission: 'ask',
      ...patch,
    };
    await store.save(interrupted);
    await queue.open();
    return { queue, caps, interrupted };
  }

  it('plans again with the calls left when a resume finds the task before any reservation was saved', async () => {
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => PLAN);
    const stageOnly = vi.fn<TaskAgent['stageOnly']>(async () => DRAFT);
    const { queue, caps, interrupted } = await resumeInterrupted({}, agentForTest(planOnly, stageOnly));
    await queue.resume(interrupted.id);
    await queue.idle();
    expect(caps).toEqual([2]);
    expect(planOnly).toHaveBeenCalledTimes(1);
    expect(stageOnly).toHaveBeenCalledTimes(1);
    expect(queue.snapshot()[0]).toMatchObject({
      status: 'ready', kind: 'intent', cap: 3, used: 3, reservedCalls: 0, steps: [step],
      items: [{ key: '0', step: 0, state: 'staged' }],
    });
  });

  it('stops before the planner when the reservation from an interrupted call leaves no calls available', async () => {
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => PLAN);
    const stageOnly = vi.fn<TaskAgent['stageOnly']>(async () => DRAFT);
    const { queue, caps, interrupted } = await resumeInterrupted({ reservedCalls: 2 }, agentForTest(planOnly, stageOnly));
    await queue.resume(interrupted.id);
    await queue.idle();
    expect(caps).toEqual([]);
    expect(planOnly).not.toHaveBeenCalled();
    expect(stageOnly).not.toHaveBeenCalled();
    const task = queue.snapshot()[0]!;
    expect(task).toMatchObject({ status: 'failed', kind: 'intent', cap: 3, used: 1, reservedCalls: 2, steps: [] });
    expect(task.items).toEqual([{ key: 'plan', step: 0, state: 'failed', error: "Planning needs a model call, which would go past the task's limit of 3." }]);
  });

  it('charges a partial reservation to the task when a retry does plan, so an uncertain call is never planned over', async () => {
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => PLAN);
    const stageOnly = vi.fn<TaskAgent['stageOnly']>(async () => DRAFT);
    const { queue, caps, interrupted } = await resumeInterrupted({ used: 0, promptTokens: 0, completionTokens: 0, reservedCalls: 1 }, agentForTest(planOnly, stageOnly));
    await queue.resume(interrupted.id);
    await queue.idle();
    expect(caps).toEqual([2]);
    expect(planOnly).toHaveBeenCalledTimes(1);
    expect(stageOnly).toHaveBeenCalledTimes(1);
    // 1 uncertain reserved + 1 planned + 1 staged = 3: had the reservation been wiped, used would be 2.
    expect(queue.snapshot()[0]).toMatchObject({ status: 'ready', used: 3, reservedCalls: 0, steps: [step] });
  });

  it('waits while a foreground turn is busy before starting the planner', async () => {
    let busy = true;
    const order: string[] = [];
    const entered = deferred();
    const gate = deferred();
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => PLAN);
    const stageOnly = vi.fn<TaskAgent['stageOnly']>(async () => DRAFT);
    const agent = agentForTest(planOnly, stageOnly, order);
    const store = new TaskStore(memoryDb());
    const queue = new TaskQueue({
      projectId: PROJECT, store, foregroundBusy: () => busy, locksAvailable: () => true,
      newId: () => 'task_TEST000004',
      agentFor: () => {
        order.push('agent');
        return agent;
      },
      sleep: async () => {
        order.push('wait');
        entered.resolve();
        await gate.promise;
        busy = false;
      },
    });
    await queue.open();
    await queue.enqueueIntent(INTENT, scheduled(2));
    await entered.promise;
    expect(planOnly).not.toHaveBeenCalled();
    expect(order).toEqual(['wait']);
    busy = false;
    gate.resolve();
    await queue.idle();
    expect(order).toEqual(['wait', 'agent', 'plan', 'stage']);
    expect(queue.snapshot()[0]?.status).toBe('ready');
  });

  it('bounds planning retries by the allowance read after the foreground wait, when the call limit drops meanwhile', async () => {
    let busy = true;
    let limit = 8;
    const entered = deferred();
    const gate = deferred();
    const caps: number[] = [];
    const saved: TaskRecord[] = [];
    // A planning session retries once after a malformed reply, within the call bound the queue gave it.
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => ((caps.at(-1) ?? 0) < 2
      ? { refusals: [{ index: 0, tool: 'agent.plan', message: 'Your reply was not valid JSON.' }], askBack: { code: 'needs_input' as const, reason: 'the turn made 1 model calls without finishing, so it stopped', options: ['send the request again'] }, stopped: false, modelCalls: 1, tokens: { promptTokens: 10, completionTokens: 2, requests: 1 } }
      : { plan: { steps: [step] }, refusals: [], stopped: false, modelCalls: 2, tokens: { promptTokens: 20, completionTokens: 4, requests: 2 } }));
    const stageOnly = vi.fn<TaskAgent['stageOnly']>(async () => DRAFT);
    const store = new TaskStore(memoryDb());
    const save = store.save.bind(store);
    vi.spyOn(store, 'save').mockImplementation(async (task) => {
      saved.push(structuredClone(task));
      await save(task);
    });
    const agent: TaskAgent = { planOnly, stageOnly };
    const queue = new TaskQueue({
      projectId: PROJECT, store, foregroundBusy: () => busy, locksAvailable: () => true, callCap: () => limit,
      newId: () => 'task_TEST000005',
      agentFor: (_task, _sessionId, maxModelCalls) => {
        caps.push(maxModelCalls);
        return agent;
      },
      sleep: async () => {
        entered.resolve();
        await gate.promise;
        busy = false;
      },
    });
    await queue.open();
    await queue.enqueueIntent(INTENT, scheduled(8));
    await entered.promise;
    limit = 1; // The writer lowers the app's call limit while the queue waits for the foreground turn.
    gate.resolve();
    await queue.idle();
    expect(caps).toEqual([1]);
    expect(planOnly).toHaveBeenCalledTimes(1);
    expect(stageOnly).not.toHaveBeenCalled();
    // The durable reservation was the one call the planning session was given: no retry could be sent past it.
    expect(saved.filter((task) => task.reservedCalls !== undefined).every((task) => (task.reservedCalls ?? 0) <= 1)).toBe(true);
    expect(saved.some((task) => task.reservedCalls === 1)).toBe(true);
    const task = queue.snapshot()[0]!;
    expect(task).toMatchObject({ status: 'failed', used: 1, promptTokens: 10, completionTokens: 2, cap: 8 });
    expect(task.reservedCalls ?? 0).toBe(0);
    expect(task.items[0]?.error).toBe('Your reply was not valid JSON.');
  });

  it('says automatic planning stays on when a planned coherence review cannot be staged', async () => {
    const review: PlanOnlyResult = {
      plan: { steps: [{ tool: 'coherence.review', params: { scope: { mode: 'full' } }, expect: 'A review' }] },
      refusals: [], stopped: false, modelCalls: 1, tokens: { promptTokens: 30, completionTokens: 6, requests: 1 },
    };
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => review);
    const stageOnly = vi.fn<TaskAgent['stageOnly']>();
    const h = setup(agentForTest(planOnly, stageOnly));
    await h.queue.open();
    await h.queue.enqueueIntent(INTENT, scheduled(2));
    await h.queue.idle();
    expect(stageOnly).not.toHaveBeenCalled();
    const task = h.queue.snapshot()[0]!;
    expect(task).toMatchObject({ status: 'failed', used: 1 });
    expect(task.items[0]?.error).toBe('This run could not stage the coherence review: it needs its own approved estimate each time. Automatic planning stays on for this task until you change the allowance.');
    expect(task.items[0]?.error).not.toContain('stays offered');
  });

  it('waits again when a foreground turn starts while the planning agent loads', async () => {
    let busy = false;
    const order: string[] = [];
    const entered = deferred();
    const gate = deferred();
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => PLAN);
    const stageOnly = vi.fn<TaskAgent['stageOnly']>(async () => DRAFT);
    const agent = agentForTest(planOnly, stageOnly, order);
    const store = new TaskStore(memoryDb());
    const queue = new TaskQueue({
      projectId: PROJECT, store, locksAvailable: () => true, newId: () => 'task_TEST000006',
      foregroundBusy: () => busy,
      agentFor: () => {
        order.push('agent');
        busy = true; // The writer starts a foreground turn while the agent loads.
        return agent;
      },
      sleep: async () => {
        order.push('wait');
        entered.resolve();
        await gate.promise;
        busy = false;
      },
    });
    await queue.open();
    await queue.enqueueIntent(INTENT, scheduled(2));
    await entered.promise;
    expect(planOnly).not.toHaveBeenCalled();
    expect(order).toEqual(['agent', 'wait']);
    gate.resolve();
    await queue.idle();
    expect(order).toEqual(['agent', 'wait', 'plan', 'stage']);
    expect(queue.snapshot()[0]?.status).toBe('ready');
  });

  it('rechecks the app call limit after the reservation save and sends no request when it was lowered meanwhile', async () => {
    let limit = 8;
    const entered = deferred();
    const gate = deferred();
    let held = false;
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => PLAN);
    const stageOnly = vi.fn<TaskAgent['stageOnly']>(async () => DRAFT);
    const store = new TaskStore(memoryDb());
    const save = store.save.bind(store);
    vi.spyOn(store, 'save').mockImplementation(async (task) => {
      if (task.reservedCalls !== undefined && task.status === 'running' && !held) {
        held = true;
        entered.resolve();
        await gate.promise;
      }
      await save(task);
    });
    const agent = agentForTest(planOnly, stageOnly);
    const queue = new TaskQueue({
      projectId: PROJECT, store, foregroundBusy: () => false, locksAvailable: () => true, callCap: () => limit,
      agentFor: () => agent, newId: () => 'task_TEST000007',
    });
    await queue.open();
    await queue.enqueueIntent(INTENT, scheduled(8));
    await entered.promise;
    expect(planOnly).not.toHaveBeenCalled();
    limit = 1; // The writer lowers the app's call limit while the reservation is being saved.
    gate.resolve();
    await queue.idle();
    expect(planOnly).not.toHaveBeenCalled();
    expect(stageOnly).not.toHaveBeenCalled();
    const task = queue.snapshot()[0]!;
    expect(task).toMatchObject({ status: 'failed', used: 0, cap: 8 });
    expect(task.reservedCalls ?? 0).toBe(0);
    expect(task.items[0]?.error).toBe("Planning needs a model call, which would go past the task's limit of 1.");
  });

  it('requires the recurring identity on an intent record at deserialization and refuses an unbound record before any agent', async () => {
    const at = Date.now();
    const unbound = {
      id: 'task_UNBOUND001', projectId: PROJECT, intent: INTENT, steps: [], status: 'interrupted', items: [],
      cap: 3, used: 0, promptTokens: 0, completionTokens: 0, runs: 1, createdAt: at, updatedAt: at, kind: 'intent', skills: 'independent',
    };
    expect(asTaskRecord(unbound, PROJECT)).toBeUndefined();
    expect(asTaskRecord({ ...unbound, recurringTaskId: 't_TESTTASK01', recurringHash: 'a'.repeat(64), recurringPermission: 'ask' }, PROJECT)).toMatchObject({ kind: 'intent' });
    // Even an in-memory unbound record the store would have rejected is refused before the background agent is built.
    const store = new TaskStore(memoryDb());
    vi.spyOn(store, 'list').mockResolvedValue([unbound as unknown as TaskRecord]);
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => PLAN);
    const stageOnly = vi.fn<TaskAgent['stageOnly']>(async () => DRAFT);
    const agentFor = vi.fn(() => agentForTest(planOnly, stageOnly));
    const queue = new TaskQueue({ projectId: PROJECT, store, agentFor, foregroundBusy: () => false, locksAvailable: () => true, newId: () => 'task_TEST000008' });
    await queue.open();
    await queue.resume(unbound.id);
    await queue.idle();
    expect(agentFor).not.toHaveBeenCalled();
    expect(planOnly).not.toHaveBeenCalled();
    expect(queue.snapshot()[0]).toMatchObject({
      status: 'failed', used: 0,
      items: [{ key: 'plan', step: 0, state: 'failed', error: 'This instruction has no recurring task behind it, so nothing was sent. Run its task when it is offered.' }],
    });
  });

  it('waits for a foreground turn that starts while the reservation is being saved before calling the planner', async () => {
    let busy = false;
    const order: string[] = [];
    const entered = deferred();
    const gate = deferred();
    let held = false;
    const planOnly = vi.fn<TaskAgent['planOnly']>(async () => PLAN);
    const stageOnly = vi.fn<TaskAgent['stageOnly']>(async () => DRAFT);
    const store = new TaskStore(memoryDb());
    const save = store.save.bind(store);
    vi.spyOn(store, 'save').mockImplementation(async (task) => {
      if (task.reservedCalls !== undefined && task.status === 'running' && !held) {
        held = true;
        entered.resolve();
        await gate.promise;
      }
      await save(task);
    });
    const agent = agentForTest(planOnly, stageOnly, order);
    const queue = new TaskQueue({
      projectId: PROJECT, store, foregroundBusy: () => busy, locksAvailable: () => true, newId: () => 'task_TEST000009',
      agentFor: () => {
        order.push('agent');
        return agent;
      },
      sleep: async () => {
        order.push('wait');
        busy = false;
      },
    });
    await queue.open();
    await queue.enqueueIntent(INTENT, scheduled(2));
    await entered.promise;
    expect(order).toEqual(['agent']);
    busy = true; // The writer starts a foreground turn while the reservation is being saved.
    gate.resolve();
    await queue.idle();
    expect(planOnly).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['agent', 'wait', 'plan', 'stage']);
    expect(queue.snapshot()[0]?.status).toBe('ready');
  });
});
