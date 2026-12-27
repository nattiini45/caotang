import { afterEach, expect, it } from 'vitest';
import { seededId } from '@caotang/ids';
import type { ChatRequest } from '@caotang/gateway';
import { isDraftCall, isPlannerCall, type MockScript } from '@caotang/gateway/mock';
import { bodyHash, type AgentTask } from '@caotang/tasks';
import { AgentController } from '../src/app/agent.js';
import { setActiveAppDb } from '../src/app/app-db.js';
import { sampleProjectState } from '../src/app/demo.js';
import { DEFAULT_AGENT_SETTINGS } from '../src/app/settings.js';
import { TaskConsents } from '../src/app/task-consents.js';
import { TaskStore, type TaskRecord } from '../src/app/task-store.js';
import { openTasksHome } from '../src/app/tasks-io.js';
import { mockProviders, setupAgentTeardown, track } from './support/agent.js';
import { setupEnglish } from './support/i18n.js';
import { memoryDb, openSession } from './support/session.js';

setupAgentTeardown();
setupEnglish();
afterEach(() => setActiveAppDb(null));

const INTENT = 'Summarise the two scenes.';
const OTHER = 'Rewrite every scene in the project.';
const PLAN_REPLY = JSON.stringify({ steps: [{ tool: 'synopsis.fill', params: { docs: ['The Landing', 'The Storm'], source: 'text', max_words: 20 }, expect: 'Two synopses' }] });

it('refuses a resumed instruction whose recorded text differs from the consented task, with no provider request', async () => {
  const state = sampleProjectState();
  const requests: ChatRequest[] = [];
  const scripts: MockScript[] = [
    { match: isPlannerCall, respond: (request) => { requests.push(request); return { content: PLAN_REPLY }; } },
    { match: isDraftCall, respond: (request) => { requests.push(request); return { content: 'A quiet synopsis.' }; } },
  ];
  const { providers } = await mockProviders({ roles: true, scripts });
  const { session, store } = await openSession(state, { written: true });
  session.attachTasks(await openTasksHome(session.projectId, store));
  const db = memoryDb({ taskTables: true });
  setActiveAppDb(db);
  const task: AgentTask = {
    id: seededId('t', 1), name: 'Daily instruction', enabled: true, schedule: { kind: 'daily', at: '00:00' }, whenDue: 'run',
    permission: 'ask', maxModelCalls: 3, body: { kind: 'intent', text: INTENT },
  };
  await session.tasksHome()!.save({ formatVersion: 1, tasks: [task] });
  const consents = await TaskConsents.open(session.projectId, db);
  expect(await consents.grant(task.id, bodyHash(task), new Date().toISOString())).toBeNull();
  // A queue record with the consented task's hash and cap, but a different instruction text.
  const at = Date.now();
  const tampered: TaskRecord = {
    id: 'task_MISMATCH01', projectId: session.projectId, intent: OTHER, steps: [], status: 'interrupted', items: [],
    cap: 3, used: 0, promptTokens: 0, completionTokens: 0, runs: 1, createdAt: at, updatedAt: at, kind: 'intent',
    skills: 'independent', recurringTaskId: task.id, recurringHash: bodyHash(task), recurringPermission: 'ask',
  };
  await new TaskStore(db).save(tampered);
  const agent = new AgentController(session, providers, () => ({}), () => false, { store: new TaskStore(db), locksAvailable: () => true }, () => ({ ...DEFAULT_AGENT_SETTINGS }));
  track(session, agent);
  await session.harnessReady();
  agent.attach();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(agent.taskViews().find((entry) => entry.id === tampered.id)).toMatchObject({ status: 'interrupted' });
  await agent.resumeTask(tampered.id);
  await agent.tasksIdle();
  expect(requests).toHaveLength(0);
  const view = agent.taskViews().find((entry) => entry.id === tampered.id);
  expect(view?.status).toBe('failed');
  expect(view?.errors.join(' ')).toContain('no longer allowed to start by itself');
});

it('drops a recovered intent record whose recurring identity was removed, with no provider request', async () => {
  const state = sampleProjectState();
  const requests: ChatRequest[] = [];
  const scripts: MockScript[] = [
    { match: isPlannerCall, respond: (request) => { requests.push(request); return { content: PLAN_REPLY }; } },
    { match: isDraftCall, respond: (request) => { requests.push(request); return { content: 'A quiet synopsis.' }; } },
  ];
  const { providers } = await mockProviders({ roles: true, scripts });
  const { session, store } = await openSession(state, { written: true });
  session.attachTasks(await openTasksHome(session.projectId, store));
  const db = memoryDb({ taskTables: true });
  setActiveAppDb(db);
  // A recovered instruction record with all its recurring fields removed: no task, hash or permission behind it.
  const at = Date.now();
  const unbound: TaskRecord = {
    id: 'task_UNBOUND001', projectId: session.projectId, intent: OTHER, steps: [], status: 'interrupted', items: [],
    cap: 3, used: 0, promptTokens: 0, completionTokens: 0, runs: 1, createdAt: at, updatedAt: at, kind: 'intent', skills: 'independent',
  };
  await new TaskStore(db).save(unbound);
  const agent = new AgentController(session, providers, () => ({}), () => false, { store: new TaskStore(db), locksAvailable: () => true }, () => ({ ...DEFAULT_AGENT_SETTINGS }));
  track(session, agent);
  await session.harnessReady();
  agent.attach();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(agent.taskViews().find((entry) => entry.id === unbound.id)).toBeUndefined();
  await agent.resumeTask(unbound.id);
  await agent.tasksIdle();
  expect(requests).toHaveLength(0);
});
