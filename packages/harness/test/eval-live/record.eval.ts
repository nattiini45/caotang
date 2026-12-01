/** `pnpm eval:record`: records one or all golden tasks against one real model, locally only. */
import { expect, test } from 'vitest';

import { assertLocalEval, keyFor, loadTasks, modelSpecOf, runLiveTask, writeCassette, type LiveCapture } from './live-lib.js';

test('record golden task cassettes from a real model', async () => {
  assertLocalEval('eval:record');
  const selector = process.env['CAOTANG_EVAL_TASK'] ?? '';
  if (selector === '') throw new Error('eval:record needs --task <id|all>');
  const spec = modelSpecOf(process.env['CAOTANG_EVAL_PRESET'], process.env['CAOTANG_EVAL_MODEL']);
  const key = keyFor(spec.preset);
  const tasks = await loadTasks(selector);
  for (const task of tasks) {
    const capture: LiveCapture = {};
    let run: Awaited<ReturnType<typeof runLiveTask>> | undefined;
    let failure: unknown;
    try {
      run = await runLiveTask(task, spec, key, undefined, capture);
    } catch (error) {
      failure = error;
    }
    if ((capture.exchanges?.length ?? 0) > 0) {
      const path = writeCassette(task, spec, capture.exchanges ?? [], key);
      process.stdout.write(`${task.id}: cassette written to ${path}${run === undefined ? ' before the run failed' : ''}\n`);
    }
    if (failure !== undefined) throw failure;
    if (run === undefined) throw new Error(`${task.id} did not run`);
    process.stdout.write(`${task.id}: ${run.evaluation.failures.length === 0 ? 'passes' : 'does not pass'}\n`);
    for (const problem of run.evaluation.failures) process.stdout.write(`  ${problem}\n`);
    expect(run.exchanges.length, `${task.id} made no model request`).toBeGreaterThan(0);
  }
}, 0);
