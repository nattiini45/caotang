import { afterEach, expect, it } from 'vitest';
import { seededId } from '@caotang/ids';
import { textOf, type ChatRequest } from '@caotang/gateway';
import { isDraftCall, isPlannerCall, type MockScript } from '@caotang/gateway/mock';
import { PLANNER_SYSTEM_PREFIX } from '@caotang/harness';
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

const INTENT = 'Summarise the two scenes.';
const PLAN_REPLY = JSON.stringify({ steps: [{ tool: 'synopsis.fill', params: { docs: ['The Landing', 'The Storm'], source: 'text', max_words: 20 }, expect: 'Two synopses' }] });

async function fixture(cap = 3, previous?: { readonly state: ReturnType<typeof sampleProjectState>; readonly db: AppDb }) {
  const state = previous?.state ?? sampleProjectState();
  const requests: ChatRequest[] = [];
  const scripts: MockScript[] = [
    { match: isPlannerCall, respond: (request) => { requests.push(request); return { content: PLAN_REPLY }; } },
    { match: isDraftCall, respond: (request) => { requests.push(request); return { content: 'A quiet synopsis.' }; } },
  ];
  const { providers } = await mockProviders({ roles: true, scripts });
  const gateway = providers.gateway;
  const { session, store } = await openSession(state, { written: true });
  session.attachTasks(await openTasksHome(session.projectId, store));
  const db = previous?.db ?? memoryDb({ taskTables: true });
  setActiveAppDb(db);
  const agent = new AgentController(session, providers, () => ({}), () => false, { store: new TaskStore(db), locksAvailable: () => true }, () => ({ ...DEFAULT_AGENT_SETTINGS }));
  track(session, agent);
  await session.harnessReady();
  agent.attach();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const task: AgentTask = {
    id: seededId('t', 1), name: 'Daily instruction', enabled: true, schedule: { kind: 'daily', at: '00:00' }, whenDue: 'run',
    permission: 'ask', maxModelCalls: cap,
    body: { kind: 'intent', text: INTENT },
  };
  await session.tasksHome()!.save({ formatVersion: 1, tasks: [task] });
  const consents = await TaskConsents.open(session.projectId, db);
  const runs = await TaskRuns.open(session.projectId, db);
  const recurring = new RecurringTasks({ session, agent, consents, runs, visible: () => true, timeZone: () => 'UTC', every: () => () => undefined });
  attached.push(recurring);
  await recurring.attach();
  return { state, session, agent, db, consents, runs, recurring, requests, task, gateway };
}

it('offers an instruction until the writer allows it, then plans it under the Background role and stages the plan in the Inbox', async () => {
  const f = await fixture(3);
  expect(f.recurring.snapshot().offers).toHaveLength(1);
  expect(f.recurring.snapshot().tasks[0]).toMatchObject({ canAllow: true, selfStart: false, consent: 'none' });
  expect(f.recurring.snapshot().tasks[0]?.note ?? '').not.toContain('needs a plan');
  expect(f.requests).toHaveLength(0);
  const before = JSON.stringify(f.state.manifest);
  expect(await f.recurring.allowSelfStart(f.task.id, bodyHash(f.task))).toBeNull();
  expect(f.recurring.snapshot().tasks[0]).toMatchObject({ canAllow: true, consent: 'current' });
  await Promise.all([f.recurring.evaluate(), f.recurring.evaluate()]);
  await f.agent.tasksIdle();
  await f.recurring.evaluate();
  expect(f.requests).toHaveLength(3);
  expect(f.requests.every((request) => request.role === 'background')).toBe(true);
  // The first request is the planner's, carrying the instruction; the next two are the synopses of the planned step.
  const first = f.requests[0]!;
  expect(textOf(first.messages[0]!.content).startsWith(PLANNER_SYSTEM_PREFIX)).toBe(true);
  expect(textOf(first.messages.at(-1)!.content)).toContain(INTENT);
  expect(f.requests.slice(1).every((request) => isDraftCall(request))).toBe(true);
  expect(JSON.stringify(f.state.manifest)).toBe(before);
  expect(f.agent.snapshot().turns).toEqual([]);
  expect(f.agent.taskViews()).toMatchObject([{ status: 'ready', recurringTaskId: f.task.id, kind: 'intent', used: 3 }]);
  expect(f.runs.history(f.task.id)).toMatchObject([{ status: 'ready', requests: 3 }]);
  const reloadedRuns = await TaskRuns.open(f.session.projectId, f.db);
  expect(reloadedRuns.history(f.task.id)).toHaveLength(1);
  await f.recurring.evaluate();
  expect(f.requests).toHaveLength(3);
});

it('keeps an uncapped instruction offered, and invalidates the allowance when the instruction changes', async () => {
  const f = await fixture(3);
  expect(await f.recurring.allowSelfStart(f.task.id, bodyHash(f.task))).toBeNull();
  const original = f.recurring.snapshot().tasks[0]!.draft;
  expect(await f.recurring.save({ ...original, text: 'Summarise only the first scene.' }, f.task.id)).toBeNull();
  expect((await TaskConsents.open(f.session.projectId, f.db)).get(f.task.id)).toBeUndefined();
  expect(f.recurring.snapshot().tasks[0]).toMatchObject({ consent: 'none', canAllow: true });
  await f.recurring.evaluate();
  expect(f.requests).toHaveLength(0);
  expect(f.recurring.snapshot().offers).toHaveLength(1);
  const uncapped = await fixture(3);
  await uncapped.session.tasksHome()!.save({ formatVersion: 1, tasks: [{ ...uncapped.task, maxModelCalls: undefined }] });
  expect(await uncapped.recurring.allowSelfStart(uncapped.task.id, bodyHash({ ...uncapped.task, maxModelCalls: undefined }))).toContain('Only an eligible plan or instruction');
  expect(uncapped.recurring.snapshot().tasks[0]).toMatchObject({ canAllow: false, selfStart: false });
  expect(uncapped.recurring.snapshot().tasks[0]?.note ?? '').not.toBe('');
});
