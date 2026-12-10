import { expect, it, vi } from 'vitest';
import { RUN_LOG_VERSION } from '@caotang/harness';
import { appendRunEvents, createRun, type RunRow, type RuntimeStore } from '@caotang/store';

import { controllerFixture, setupAgentTeardown, when } from './support/agent.js';

setupAgentTeardown();

const fixture = () => controllerFixture({ background: { locks: false } });

async function seedRun(store: RuntimeStore, projectId: string, index: number, status: RunRow['status']): Promise<string> {
  const runId = `run_${index}`;
  await createRun(store, {
    schema: RUN_LOG_VERSION,
    runId,
    projectId,
    kind: 'turn',
    intent: `Intent ${index}.`,
    createdAt: index,
    updatedAt: index,
    status: 'running',
  });
  await appendRunEvents(store, runId, [
    { seq: 1, t: 'turn.start', turnId: `${runId}.turn-1`, intent: `Intent ${index}.`, v: RUN_LOG_VERSION, wire: 'plan', native: false },
    { seq: 2, t: 'turn.end', turnId: `${runId}.turn-1`, status: 'applied', summary: 'Done.' },
  ], { status, updatedAt: index + 1 });
  return runId;
}

/** Counts readonly transactions that touch the run-event store: each one is a full event-stream read. */
function eventReads(store: RuntimeStore) {
  const spy = vi.spyOn(store.db, 'transaction');
  return {
    spy,
    count: () => spy.mock.calls.filter(([names, mode]) => {
      const list = typeof names === 'string' ? [names] : [...names as Iterable<string>];
      return list.includes('runEvents') && (mode === undefined || mode === 'readonly');
    }).length,
  };
}

it('lists a large retained history without reading every event stream, and reads details on demand (#588)', async () => {
  const f = await fixture();
  // A large history: sixty settled runs at the retention boundary, each with its own event stream, plus one interrupted run.
  for (let index = 1; index <= 60; index += 1) await seedRun(f.store, f.session.projectId, index, 'finished');
  const interruptedId = await seedRun(f.store, f.session.projectId, 61, 'interrupted');

  const reads = eventReads(f.store);
  await f.controller.loadInterrupted();
  await when(f.controller, (snapshot) => snapshot.runHistoryLoad.kind === 'ready');

  const history = f.controller.snapshot().runHistory;
  expect(history).toHaveLength(61);
  // The first window is ready having read only the interrupted run's stream — never the sixty settled ones serially.
  expect(reads.count()).toBe(1);
  const interrupted = history.find((run) => run.runId === interruptedId);
  expect(interrupted?.detailPending).toBeUndefined();
  expect(history.filter((run) => run.detailPending === true)).toHaveLength(60);

  // Details arrive on demand, one stream read for the one card that asks, and never twice for the same run.
  const target = history.find((run) => run.runId === 'run_30')!;
  await f.controller.loadRunDetail(target.runId);
  expect(reads.count()).toBe(2);
  const updated = f.controller.snapshot().runHistory.find((run) => run.runId === 'run_30')!;
  expect(updated.detailPending).not.toBe(true);
  expect(typeof updated.applied).toBe('number');
  expect(updated.intent).toBe('Intent 30.');
  await f.controller.loadRunDetail(target.runId);
  expect(reads.count()).toBe(2);
});

it('decides restorable from the row itself, without reading the baseline body (#588)', async () => {
  const f = await fixture();
  const runId = `run_baseline`;
  await createRun(f.store, { schema: RUN_LOG_VERSION, runId, projectId: f.session.projectId, kind: 'turn', intent: 'Keep a restore point.', createdAt: 1, updatedAt: 1, status: 'running' });
  await f.session.captureRunBaseline(runId);
  await appendRunEvents(f.store, runId, [
    { seq: 1, t: 'turn.start', turnId: `${runId}.turn-1`, intent: 'Keep a restore point.', v: RUN_LOG_VERSION, wire: 'plan', native: false },
    { seq: 2, t: 'turn.end', turnId: `${runId}.turn-1`, status: 'applied', summary: 'Done.' },
  ], { status: 'finished', updatedAt: 2 });

  // A poisoned baseline body would fail validation if the list read it. The listing must never re-read the body:
  // the existence question is the row's own field, and validation stays at the restore boundary.
  const reads = eventReads(f.store);
  await f.controller.loadInterrupted();
  await when(f.controller, (snapshot) => snapshot.runHistoryLoad.kind === 'ready');
  const view = f.controller.snapshot().runHistory.find((run) => run.runId === runId);
  expect(view?.restorable).toBe(true);
  expect(reads.count()).toBe(0);
});
