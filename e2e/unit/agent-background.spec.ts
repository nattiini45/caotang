import { addDocument, getRevision, type ProjectState, type RuntimeStore } from '../../packages/store/src/index.js';
import { isDraftCall, type MockScript } from '../../packages/gateway/src/mock/index.js';

import { AgentController } from '../../apps/desktop/src/app/agent.js';
import type { AppDb } from '../../apps/desktop/src/app/app-db.js';
import { sampleProjectState } from '../../apps/desktop/src/app/demo.js';
import { TaskStore } from '../../apps/desktop/src/app/task-store.js';

import { expect, memoryDb, scriptedProviders, sessionOver, sleep, test, until } from './fixtures.js';
import { planOf, plannerReply, standInDomEvents } from './agent-rig.js';

/**
 * A big plan sent to the background through the agent controller (agent-harness §2, "Background runs"): the offer before any draft is
 * made, the queue that stages it while the controller is free, the review that applies it as one turn, and what none of that may do.
 * The loop, the queue and the project are the app's own; only the provider is scripted.
 */

standInDomEvents();

const INTENT = 'Fill in the synopses of the whole act.';
const TITLES = ['The Landing', 'The Storm', 'The Friend', 'Scene 4', 'Scene 5'];


/** The sample project with two more scenes, so a synopsis plan over the act needs five model calls. */
function fiveScenes(): ProjectState {
  const state = sampleProjectState();
  for (const title of ['Scene 4', 'Scene 5']) addDocument(state, { parentId: 'manuscript', title, body: `${title} text.`, now: new Date() });
  return state;
}

/** A planner that proposes the five-document synopsis, and drafts that count themselves. */
function scripts(drafts: { count: number }): MockScript[] {
  return [
    plannerReply(INTENT, planOf({ tool: 'synopsis.fill', params: { docs: TITLES, source: 'text', max_words: 20 }, expect: 'Every scene has a synopsis' })),
    {
      match: (req) => isDraftCall(req) && req.responseFormat === 'text',
      respond: () => {
        drafts.count += 1;
        return { content: 'A background synopsis.' };
      },
    },
  ];
}

/** A controller over `state` in `store` with a task queue over `db`; closing it detaches the controller and closes the session. */
async function controllerOn(state: ProjectState, store: RuntimeStore, drafts: { count: number }, db: AppDb, locks = true) {
  const session = await sessionOver(state, store);
  const controller = new AgentController(session, await scriptedProviders(scripts(drafts)), () => ({}), () => false, {
    store: new TaskStore(db),
    locksAvailable: () => locks,
    sleep: async () => sleep(1),
  });
  const close = async (): Promise<void> => {
    controller.detach();
    await session.close();
  };
  return { session, controller, close };
}

async function open(store: RuntimeStore, options: { locks?: boolean } = {}) {
  const state = fiveScenes();
  const drafts = { count: 0 };
  const db = memoryDb();
  const opened = await controllerOn(state, store, drafts, db, options.locks !== false);
  opened.controller.attach();
  await sleep(20);
  return { ...opened, state, drafts, db };
}

const synopsisOf = (state: ProjectState, title: string): string => state.manifest.tree.find((node) => node.title === title)?.synopsis ?? '';

test('a plan of five calls is offered before any draft is made, and Run now stages it as every plan is', async ({ store, track }) => {
  const { state, controller, drafts } = track(await open(store));

  const running = controller.submit(INTENT);
  await until(() => controller.snapshot().offer !== null, 'the offer');
  expect(drafts.count).toBe(0);
  expect(controller.snapshot().offer).toMatchObject({ unavailable: null, offer: { estimatedCalls: 5, turnCap: 8 } });
  expect(controller.snapshot().announcement).toContain('5 model calls');

  await controller.answerOffer('now');
  await until(() => controller.snapshot().pending !== null, 'the card');
  expect(drafts.count).toBe(5);
  expect(controller.snapshot().offer).toBeNull();
  controller.answer({ action: 'approve' });
  const report = await running;

  expect(report?.status).toBe('applied');
  expect(synopsisOf(state, 'The Storm')).toBe('A background synopsis.');
  await controller.tasksIdle();
  expect(controller.snapshot().tasks).toEqual([]);
});

test('Cancel on the offer, and Stop while it waits, end the turn with nothing drafted', async ({ store, track }) => {
  const { state, controller, drafts } = track(await open(store));

  const first = controller.submit(INTENT);
  await until(() => controller.snapshot().offer !== null, 'the offer');
  await controller.answerOffer('cancel');
  expect((await first)?.status).toBe('cancelled');

  const second = controller.submit(INTENT);
  await until(() => controller.snapshot().offer !== null, 'the offer again');
  controller.stop();
  const report = await second;
  expect(report?.status).toBe('cancelled');
  expect(report?.stop?.by).toBe('user');
  expect(controller.snapshot().offer).toBeNull();
  expect(drafts.count).toBe(0);
  expect(synopsisOf(state, 'The Storm')).toBe('');
});

test('Run in background frees the controller at once, drafts without touching the project, and the review applies it as one undo group', async ({ store, track }) => {
  const { state, session, controller, drafts, db } = track(await open(store));
  const logged = session.log.entries().length;
  const revisions = state.manifest.tree.map((node) => getRevision(state, node.id));
  const tree = JSON.stringify(state.manifest.tree);

  const running = controller.submit(INTENT);
  await until(() => controller.snapshot().offer !== null, 'the offer');
  await controller.answerOffer('background');
  const queued = await running;

  expect(queued?.status).toBe('replied');
  expect(queued?.text).toBe('Queued in the background: 5 model calls. Results appear in Tasks when ready.');
  expect(controller.snapshot().busy).toBe(false);
  expect(controller.snapshot().tasks).toHaveLength(1);
  expect(db).toBeDefined();

  await controller.tasksIdle();
  const ready = controller.snapshot().tasks[0];
  expect(ready).toMatchObject({ status: 'ready', done: 5, total: 5, used: 5, cap: 5, outdated: 0 });
  expect(ready?.statusText).toBe('Ready to review: 5 of 5 drafted');
  expect(drafts.count).toBe(5);
  // The queue only stages: no command ran, no revision moved, nothing in the tree changed.
  expect(session.log.entries().length).toBe(logged);
  expect(state.manifest.tree.map((node) => getRevision(state, node.id))).toEqual(revisions);
  expect(JSON.stringify(state.manifest.tree)).toBe(tree);
  expect(controller.snapshot().announcement).toContain('ready to review');

  const review = controller.reviewTask(ready?.id ?? '');
  await until(() => controller.snapshot().pending !== null, 'the review card');
  const card = controller.snapshot().pending?.card;
  expect(card?.steps[0]).toMatchObject({ tool: 'synopsis.fill', stale: false });
  expect(card?.approvable).toBe(true);
  controller.answer({ action: 'approve' });
  const report = await review;

  expect(report?.status).toBe('applied');
  // The held drafts were applied: no new model call was made for them.
  expect(drafts.count).toBe(5);
  for (const title of TITLES) expect(synopsisOf(state, title)).toBe('A background synopsis.');
  expect(controller.snapshot().tasks[0]?.status).toBe('applied');
  const checkpoint = controller.snapshot().turns.at(-1)?.checkpoint;
  expect(checkpoint).not.toBeNull();
  expect((await controller.restore(report?.turnId ?? '')).ok).toBe(true);
  expect(synopsisOf(state, 'The Storm')).toBe('');
});

test('a scene changed since it was drafted is out of date in the row and in the review, and cannot be approved', async ({ store, track }) => {
  const { state, session, controller } = track(await open(store));
  const running = controller.submit(INTENT);
  await until(() => controller.snapshot().offer !== null, 'the offer');
  await controller.answerOffer('background');
  await running;
  await controller.tasksIdle();

  const storm = state.manifest.tree.find((node) => node.title === 'The Storm');
  session.dispatch('doc.write', { docId: storm?.id ?? '', body: 'A new storm.', expectedRevision: getRevision(state, storm?.id ?? '') });
  expect(controller.taskViews()[0]).toMatchObject({ status: 'ready', outdated: 1 });
  expect(controller.taskViews()[0]?.statusText).toBe('Ready to review: 5 of 5 drafted, 1 out of date');

  const review = controller.reviewTask(controller.snapshot().tasks[0]?.id ?? '');
  await until(() => controller.snapshot().pending !== null, 'the review card');
  expect(controller.snapshot().pending?.card.steps[0]?.stale).toBe(true);
  expect(controller.snapshot().approvable).toBe(false);
  controller.answer({ action: 'cancel' });
  expect((await review)?.status).toBe('cancelled');
  expect(controller.snapshot().tasks[0]?.status).toBe('ready');
  expect(synopsisOf(state, 'The Landing')).toBe('Elena returns to the island.');
});

test('Review while a turn runs says so and starts nothing', async ({ store, track }) => {
  const { controller } = track(await open(store));
  const running = controller.submit(INTENT);
  await until(() => controller.snapshot().offer !== null, 'the offer');
  await controller.answerOffer('background');
  await running;
  await controller.tasksIdle();

  const holding = controller.submit(INTENT);
  await until(() => controller.snapshot().offer !== null, 'the next offer');
  expect(await controller.reviewTask(controller.snapshot().tasks[0]?.id ?? '')).toBeNull();
  expect(controller.snapshot().message).toBe('The agent is working on another turn. Open this task when it has finished.');
  await controller.answerOffer('cancel');
  await holding;
});

test('where the browser cannot guarantee one runner the offer says so and has no background button to press', async ({ store, track }) => {
  const { controller, drafts } = track(await open(store, { locks: false }));
  const running = controller.submit(INTENT);
  await until(() => controller.snapshot().offer !== null, 'the offer');
  const offer = controller.snapshot().offer;
  expect(offer?.unavailable).toContain('can only run now');

  await controller.answerOffer('background');
  expect(controller.snapshot().offer).not.toBeNull();
  expect(controller.snapshot().tasks).toEqual([]);
  expect(drafts.count).toBe(0);
  await controller.answerOffer('cancel');
  await running;
});

test('a task is read back when the project is opened again, ready to review with what it drafted', async ({ store, track }) => {
  const state = fiveScenes();
  const drafts = { count: 0 };
  const db = memoryDb();
  const make = () => controllerOn(state, store, drafts, db);

  const first = await make();
  first.controller.attach();
  await sleep(20);
  const running = first.controller.submit(INTENT);
  await until(() => first.controller.snapshot().offer !== null, 'the offer');
  await first.controller.answerOffer('background');
  await running;
  await first.controller.tasksIdle();
  await first.close();

  const second = track(await make());
  second.controller.attach();
  await until(() => second.controller.snapshot().tasks.length === 1, 'the task to be read back');
  expect(second.controller.snapshot().tasks[0]).toMatchObject({ status: 'ready', done: 5, used: 5 });
  const review = second.controller.reviewTask(second.controller.snapshot().tasks[0]?.id ?? '');
  await until(() => second.controller.snapshot().pending !== null, 'the review card');
  second.controller.answer({ action: 'approve' });
  expect((await review)?.status).toBe('applied');
  expect(drafts.count).toBe(5);
});
