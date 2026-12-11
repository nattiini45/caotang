import { afterEach, expect, it } from 'vitest';
import { i18n } from '@lingui/core';
import { seededId } from '@caotang/ids';
import type { ChatRequest } from '@caotang/gateway';
import { bodyHash, type AgentTask } from '@caotang/tasks';
import { AgentController } from '../src/app/agent.js';
import { setActiveAppDb, type AppDb } from '../src/app/app-db.js';
import { sampleProjectState } from '../src/app/demo.js';
import { RecurringTasks } from '../src/app/recurring-tasks.js';
import { DEFAULT_AGENT_SETTINGS } from '../src/app/settings.js';
import { TaskConsents } from '../src/app/task-consents.js';
import { TaskRuns } from '../src/app/task-runs.js';
import { TaskStore } from '../src/app/task-store.js';
import { openTasksHome } from '../src/app/tasks-io.js';
import { messages as germanMessages } from '../src/i18n/locales/de/messages.po';
import { deferred } from './support/async.js';
import { mockProviders, setupAgentTeardown, track } from './support/agent.js';
import { setupEnglish } from './support/i18n.js';
import { memoryDb, openSession } from './support/session.js';

setupAgentTeardown();
setupEnglish();
const attached: RecurringTasks[] = [];
// Registered after the agent teardown, so it runs first: the scheduler lets go before its controller does.
afterEach(() => {
  for (const recurring of attached.splice(0)) recurring.detach();
  setActiveAppDb(null);
});

async function fixture(cap = 2, settingCap?: number, previous?: { readonly state: ReturnType<typeof sampleProjectState>; readonly db: AppDb }) {
  const state = previous?.state ?? sampleProjectState();
  const requests: ChatRequest[] = [];
  const { providers } = await mockProviders({ roles: true, scripts: [{ match: () => true, respond: (request) => { requests.push(request); return { content: 'A quiet synopsis.' }; } }] });
  const gateway = providers.gateway;
  const { session, store } = await openSession(state, { written: true });
  session.attachTasks(await openTasksHome(session.projectId, store));
  const db = previous?.db ?? memoryDb({ taskTables: true });
  setActiveAppDb(db);
  const agent = new AgentController(session, providers, () => ({}), () => false, { store: new TaskStore(db), locksAvailable: () => true }, () => ({ ...DEFAULT_AGENT_SETTINGS, budget: settingCap === undefined ? {} : { maxModelCalls: settingCap } }));
  track(session, agent);
  await session.harnessReady();
  agent.attach();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const task: AgentTask = {
    id: seededId('t', 1), name: 'Daily synopses', enabled: true, schedule: { kind: 'daily', at: '00:00' }, whenDue: 'run',
    permission: 'ask', maxModelCalls: cap,
    body: { kind: 'plan', steps: [{ tool: 'synopsis.fill', params: { docs: ['The Landing', 'The Storm'], source: 'text', max_words: 20 }, expect: 'Two synopses' }] },
  };
  await session.tasksHome()!.save({ formatVersion: 1, tasks: [task] });
  const consents = await TaskConsents.open(session.projectId, db);
  const runs = await TaskRuns.open(session.projectId, db);
  const recurring = new RecurringTasks({ session, agent, consents, runs, visible: () => true, timeZone: () => 'UTC', every: () => () => undefined });
  attached.push(recurring);
  await recurring.attach();
  return { state, session, agent, db, consents, runs, recurring, requests, task, gateway };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

it('requires a separate exact-task allowance, stages without changing the project or holding the panel, and reconciles one run', async () => {
  const f = await fixture();
  expect(f.recurring.snapshot().offers).toHaveLength(1);
  expect(f.requests).toHaveLength(0);
  const before = JSON.stringify(f.state.manifest);
  expect(await f.recurring.allowSelfStart(f.task.id, bodyHash(f.task))).toBeNull();
  await Promise.all([f.recurring.evaluate(), f.recurring.evaluate()]);
  await f.agent.tasksIdle();
  await f.recurring.evaluate();
  expect(f.requests).toHaveLength(2);
  expect(f.requests.every((request) => request.role === 'background')).toBe(true);
  expect(JSON.stringify(f.state.manifest)).toBe(before);
  expect(f.agent.snapshot().turns).toEqual([]);
  expect(f.agent.taskViews()).toMatchObject([{ status: 'ready', recurringTaskId: f.task.id }]);
  expect(f.runs.history(f.task.id)).toMatchObject([{ status: 'ready', requests: 2 }]);
  const reloadedRuns = await TaskRuns.open(f.session.projectId, f.db);
  expect(reloadedRuns.history(f.task.id)).toHaveLength(1);
  await f.recurring.evaluate();
  expect(f.requests).toHaveLength(2);
});

it('invalidates a saved edit even when the writer later reverts it, and refuses a stale allowance dialog', async () => {
  const f = await fixture();
  await f.recurring.allowSelfStart(f.task.id, bodyHash(f.task));
  const original = f.recurring.snapshot().tasks[0]!.draft;
  expect(await f.recurring.save({ ...original, maxModelCalls: '3' }, f.task.id)).toBeNull();
  expect(await f.recurring.allowSelfStart(f.task.id, bodyHash(f.task))).toContain('changed');
  expect(await f.recurring.save(original, f.task.id)).toBeNull();
  expect((await TaskConsents.open(f.session.projectId, f.db)).get(f.task.id)).toBeUndefined();
  await f.recurring.evaluate();
  expect(f.requests).toHaveLength(0);
  expect(f.recurring.snapshot().offers).toHaveLength(1);
});

it('holds the shared staging cap to the lower app limit', async () => {
  const f = await fixture(5, 1);
  await f.recurring.allowSelfStart(f.task.id, bodyHash(f.task));
  await f.recurring.evaluate();
  await f.agent.tasksIdle();
  await f.recurring.evaluate();
  expect(f.requests).toHaveLength(1);
  expect(f.runs.history(f.task.id)[0]?.requests).toBe(1);
  expect(f.agent.taskViews()[0]?.errors.join(' ')).toContain('limit of 1');
});

it('starts no paid work when queue persistence fails', async () => {
  const f = await fixture();
  await f.recurring.allowSelfStart(f.task.id, bodyHash(f.task));
  f.db.put = async () => { throw Error('storage blocked'); };
  await f.recurring.evaluate();
  await f.agent.tasksIdle();
  expect(f.requests).toHaveLength(0);
  expect(f.agent.taskViews()).toEqual([]);
  expect(f.runs.history(f.task.id)).toEqual([]);
  expect(f.recurring.snapshot().offers).toHaveLength(1);
});

it('takes a revoked allowance back durably before the next scheduler tick', async () => {
  const f = await fixture();
  await f.recurring.allowSelfStart(f.task.id, bodyHash(f.task));
  expect(await f.recurring.revokeSelfStart(f.task.id)).toBeNull();
  expect((await TaskConsents.open(f.session.projectId, f.db)).get(f.task.id)).toBeUndefined();
  await f.recurring.evaluate();
  expect(f.requests).toHaveLength(0);
  expect(f.recurring.snapshot().offers).toHaveLength(1);
});

const cancelBy: Record<'revoke' | 'disable' | 'edit' | 'remove', (f: Fixture) => Promise<string | null>> = {
  revoke: (f) => f.recurring.revokeSelfStart(f.task.id),
  disable: (f) => f.recurring.setEnabled(f.task.id, false),
  edit: (f) => f.recurring.save({ ...f.recurring.snapshot().tasks[0]!.draft, maxModelCalls: '6' }, f.task.id),
  remove: (f) => f.recurring.remove(f.task.id),
};

it.each(Object.keys(cancelBy) as (keyof typeof cancelBy)[])('%s cancels recovered automatic work durably instead of leaving it resumable', async (action) => {
  const first = await fixture(5);
  await first.recurring.allowSelfStart(first.task.id, bodyHash(first.task));
  await first.recurring.evaluate();
  await first.agent.tasksIdle();
  await first.recurring.evaluate();
  first.recurring.detach();
  first.agent.detach();
  await first.agent.tasksIdle();
  const store = new TaskStore(first.db);
  const stored = (await store.list(first.session.projectId))[0]!;
  await store.save({ ...stored, status: 'interrupted', createdAt: Date.now() - 86_400_000, items: stored.items.map((item) => ({ ...item, state: 'pending' as const })) });
  const recovered = await fixture(5, undefined, first);
  expect(recovered.agent.taskViews()[0]).toMatchObject({ status: 'interrupted', canResume: true });
  expect(recovered.recurring.snapshot().offers).toHaveLength(0);
  expect(await cancelBy[action](recovered)).toBeNull();
  expect(recovered.agent.taskViews()[0]).toMatchObject({ status: 'cancelled', canResume: false });
  expect((await store.list(first.session.projectId))[0]?.status).toBe('cancelled');
  await recovered.agent.resumeTask(stored.id);
  await recovered.agent.tasksIdle();
  await recovered.recurring.evaluate();
  expect(recovered.requests).toHaveLength(0);
  expect(recovered.recurring.snapshot().offers).toHaveLength(action === 'revoke' || action === 'edit' ? 1 : 0);
});

it('holds Inbox review to the current task permission even under Auto mode', async () => {
  const f = await fixture();
  await f.recurring.allowSelfStart(f.task.id, bodyHash(f.task));
  await f.recurring.evaluate();
  await f.agent.tasksIdle();
  const queued = f.agent.taskViews()[0]!;
  expect(queued.status).toBe('ready');
  await f.session.tasksHome()!.save({ formatVersion: 1, tasks: [{ ...f.task, permission: 'read-only' }] });
  const before = JSON.stringify(f.state.manifest);
  f.agent.setMode('auto');
  const reviewed = await f.agent.reviewTask(queued.id);
  expect(reviewed?.status).toBe('failed');
  expect(JSON.stringify(f.state.manifest)).toBe(before);
  expect(f.agent.snapshot().turns.at(-1)?.mode).toBe('plan-only');
  expect(f.agent.snapshot().pending).toBeNull();
  expect(f.agent.taskViews()[0]?.status).toBe('ready');
  expect(f.requests).toHaveLength(2);
});

it('fences a request waiting for gateway admission when the task is disabled', async () => {
  const f = await fixture();
  const original = f.gateway.complete.bind(f.gateway);
  const gate = deferred();
  let waiting = false;
  f.gateway.complete = async function* (request, signal, beforeSend) {
    waiting = true;
    await gate.promise;
    yield* original(request, signal, beforeSend);
  };
  await f.recurring.allowSelfStart(f.task.id, bodyHash(f.task));
  await f.recurring.evaluate();
  await expect.poll(() => waiting).toBe(true);
  expect(await f.recurring.setEnabled(f.task.id, false)).toBeNull();
  gate.resolve();
  await f.agent.tasksIdle();
  expect(f.requests).toHaveLength(0);
  expect(f.agent.taskViews()[0]?.status).toBe('cancelled');
});

it('refuses a paid call when its durable allowance reservation fails', async () => {
  const f = await fixture();
  await f.recurring.allowSelfStart(f.task.id, bodyHash(f.task));
  const put = f.db.put.bind(f.db);
  f.db.put = async (key, value) => {
    if ((value as { reservedCalls?: number }).reservedCalls) throw Error('reservation blocked');
    await put(key, value);
  };
  await f.recurring.evaluate();
  await f.agent.tasksIdle();
  expect(f.requests).toHaveLength(0);
  expect(f.agent.taskViews()[0]?.errors.join(' ')).toContain('no model request was sent');
});

it('does not grant a task edited while its allowance write was pending', async () => {
  const f = await fixture();
  const db = f.db.taskConsents!;
  const put = db.put.bind(db);
  const gate = deferred();
  db.put = async (row) => { await gate.promise; await put(row); };
  const granting = f.recurring.allowSelfStart(f.task.id, bodyHash(f.task));
  const changed = { ...f.task, maxModelCalls: 3 };
  await f.session.tasksHome()!.save({ formatVersion: 1, tasks: [changed] });
  gate.resolve();
  expect(await granting).toContain('changed');
  expect((await TaskConsents.open(f.session.projectId, f.db)).get(f.task.id)).toBeUndefined();
  await f.recurring.evaluate();
  expect(f.requests).toHaveLength(0);
});

it('lets Skip cancel an automatic admission while its queue save is pending', async () => {
  const f = await fixture();
  await f.recurring.allowSelfStart(f.task.id, bodyHash(f.task));
  const put = f.db.put.bind(f.db);
  const gate = deferred();
  let saving = false;
  f.db.put = async (key, value) => { saving = true; await gate.promise; await put(key, value); };
  const evaluation = f.recurring.evaluate();
  await expect.poll(() => saving).toBe(true);
  await f.recurring.skip(f.task.id);
  gate.resolve();
  await evaluation;
  await f.agent.tasksIdle();
  expect(f.requests).toHaveLength(0);
  expect(f.recurring.snapshot().offers).toHaveLength(0);
  expect(f.runs.history(f.task.id)).toMatchObject([{ status: 'skipped' }]);
});

it('does not admit automatic work while disabling the task is still being saved', async () => {
  const f = await fixture();
  await f.recurring.allowSelfStart(f.task.id, bodyHash(f.task));
  const home = f.session.tasksHome()!;
  const save = home.save.bind(home);
  const gate = deferred();
  let saving = false;
  home.save = async (file) => { saving = true; await gate.promise; return save(file); };
  const disabling = f.recurring.setEnabled(f.task.id, false);
  await expect.poll(() => saving).toBe(true);
  await f.recurring.evaluate();
  expect(f.requests).toHaveLength(0);
  expect(f.agent.taskViews()).toHaveLength(0);
  gate.resolve();
  expect(await disabling).toBeNull();
});

it('says the schedule and the plan summary through the interface catalogue', async () => {
  i18n.load('de', germanMessages);
  i18n.activate('de');
  try {
    const f = await fixture();
    const row = f.recurring.snapshot().tasks[0]!;
    expect(row.schedule).toBe('Jeden Tag ab 00:00');
    expect(row.doing).toBe('Einen Plan mit 1 Schritt ausführen');
  } finally {
    i18n.activate('en');
  }
});
