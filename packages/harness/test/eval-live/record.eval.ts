/** `pnpm eval:record`: records one or all golden tasks against one real model, locally only. */
import { expect, test } from 'vitest';

import { assertLocalEval, keyFor, loadTasks, modelSpecOf, runLiveTask, writeCassette } from './live-lib.js';

test('record golden task cassettes from a real model', async () => {
  assertLocalEval('eval:record');
  const selector = process.env['CAOTANG_EVAL_TASK'] ?? '';
  if (selector === '') throw new Error('eval:record needs --task <id|all>');
  const spec = modelSpecOf(process.env['CAOTANG_EVAL_PRESET'], process.env['CAOTANG_EVAL_MODEL']);
  const key = keyFor(spec.preset);
  const tasks = await loadTasks(selector);
  for (const task of tasks) {
    const run = await runLiveTask(task, spec, key);
    const path = writeCassette(task, spec, run.exchanges, key);
    process.stdout.write(`${task.id}: ${run.evaluation.failures.length === 0 ? 'passes' : 'does not pass'}; cassette written to ${path}\n`);
    for (const failure of run.evaluation.failures) process.stdout.write(`  ${failure}\n`);
    expect(run.exchanges.length, `${task.id} made no model request`).toBeGreaterThan(0);
  }
}, 0);
