/** `pnpm eval:bench`: runs every golden task live per model and writes results.jsonl plus a Markdown table. */
import { expect, test } from 'vitest';

import { createGateway, createKeyStore, createMemoryVaultPort, createProfileStore, textOf } from '@caotang/gateway';

import {
  assertLocalEval,
  benchTable,
  keyFor,
  loadTasks,
  outputDirectory,
  parseModelList,
  parseModelSpec,
  rowOf,
  runLiveTask,
  writeBench,
  type BenchRow,
  type ModelSpec,
} from './live-lib.js';

async function judgeOutput(spec: ModelSpec, key: string, task: string, run: Awaited<ReturnType<typeof runLiveTask>>): Promise<{ readonly model: string; readonly scores: Readonly<Record<string, number>> } | undefined> {
  const text = run.outputs.map((output) => `## ${output.docTitle}\n${output.text}`).join('\n\n');
  if (text.trim() === '') return undefined;
  const keys = createKeyStore(createMemoryVaultPort());
  const profiles = createProfileStore({ keys });
  await profiles.create({ name: 'eval judge', kind: 'endpoint', preset: spec.preset, apiKey: key, defaultModel: spec.model, isActive: true });
  const gateway = createGateway({ profiles, keys });
  const answer = await gateway.completeOnce({
    messages: [
      { role: 'system', content: 'Score writing quality strictly. Answer only JSON of the form {"voice":4,"clarity":4}, each an integer from 1 to 5.' },
      { role: 'user', content: `Task ${task}. Score voice and clarity in this writing, apart from instruction compliance:\n\n${text}` },
    ],
    responseFormat: { jsonSchemaHint: { type: 'object' } },
    temperature: 0,
  });
  try {
    const parsed = JSON.parse(textOf(answer.content)) as Record<string, unknown>;
    const scores = Object.fromEntries(Object.entries(parsed).filter(([, value]) => typeof value === 'number').map(([name, value]) => [name, value as number]));
    return Object.keys(scores).length === 0 ? undefined : { model: `${spec.preset}:${spec.model}`, scores };
  } catch {
    return undefined;
  }
}

test('benchmark real models on the golden tasks', async () => {
  assertLocalEval('eval:bench');
  const modelsText = process.env['CAOTANG_EVAL_MODELS'] ?? '';
  if (modelsText === '') throw new Error('eval:bench needs --models <preset:model[,preset:model…]>');
  const repeat = Number(process.env['CAOTANG_EVAL_REPEAT'] ?? '1');
  if (!Number.isInteger(repeat) || repeat < 1) throw new Error('--repeat must be a positive whole number');
  const specs = parseModelList(modelsText);
  const judgeText = process.env['CAOTANG_EVAL_JUDGE'];
  const judgeSpec = judgeText === undefined ? undefined : parseModelSpec(judgeText);
  const keys = new Map<string, string>();
  for (const spec of [...specs, ...(judgeSpec === undefined ? [] : [judgeSpec])]) if (!keys.has(spec.preset)) keys.set(spec.preset, keyFor(spec.preset));
  const tasks = await loadTasks(process.env['CAOTANG_EVAL_TASK'] ?? 'all');
  const rows: BenchRow[] = [];
  const directory = outputDirectory();
  for (const spec of specs) {
    for (const task of tasks) {
      for (let round = 1; round <= repeat; round += 1) {
        const run = await runLiveTask(task, spec, keys.get(spec.preset) as string);
        const judge = judgeSpec === undefined ? undefined : await judgeOutput(judgeSpec, keys.get(judgeSpec.preset) as string, task.id, run);
        const row = rowOf(task, spec, round, run, judge);
        rows.push(row);
        writeBench(rows, directory, [...keys.values()]);
        process.stdout.write(`${spec.preset}:${spec.model} ${task.id} repeat ${round}: ${row.pass ? 'pass' : 'fail'} (${row.ms} ms)\n`);
      }
    }
  }
  const written = writeBench(rows, directory, [...keys.values()]);
  process.stdout.write(`results written to ${written.jsonl} and ${written.markdown}\n`);
  process.stdout.write(benchTable(rows));
  expect(rows.length).toBe(tasks.length * specs.length * repeat);
}, 0);
