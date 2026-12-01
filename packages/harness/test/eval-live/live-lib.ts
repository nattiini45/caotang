/**
 * Shared live-model eval machinery (agent-harness §9). This module is tooling, not product code: only
 * `tools/eval/vitest.eval.config.ts` collects its entry points, and those entry points refuse to run in CI.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  createGateway,
  createKeyStore,
  createMemoryVaultPort,
  createProfileStore,
  presetFor,
  type ChatChunk,
  type Gateway,
  type Usage,
  redact,
} from '@caotang/gateway';
import type { ToolCall } from '@caotang/gateway';

import {
  canonicalRequest,
  keyOfCanonical,
  serializeCassette,
  type Cassette,
  type CassetteExchange,
  type CassetteResponse,
} from '../../src/agent/cassette.js';
import { producedOutputs, type CheckVerdict } from '../../src/agent/checks.js';
import { evaluate, type Evaluation, type Scenario, type ScenarioCategory } from '../../src/agent/eval.js';
import type { GoldenCategory, GoldenTask } from '../golden-tasks/types.js';

export const TASKS_ROOT = resolve('packages/harness/test/golden-tasks');
export const RESULTS_ROOT = resolve('eval-results');

const CATEGORY: Record<GoldenCategory, ScenarioCategory> = {
  draft: 'single-op',
  continue: 'single-op',
  rewrite: 'anchor',
  synopsis: 'single-op',
  structure: 'single-op',
  metadata: 'single-op',
  continuity: 'single-op',
  codex: 'codex',
  screenplay: 'single-op',
  dialogue: 'single-op',
  storyboard: 'single-op',
  refusal: 'verify-recovery',
  economy: 'multi-step',
};

export interface ModelSpec {
  readonly preset: string;
  readonly model: string;
}

export function assertLocalEval(mode: string): void {
  if (process.env['CI'] === 'true') throw new Error(`${mode} is local-only and refuses to run when CI=true. It spends provider keys and must never be a CI gate.`);
}

export function keyFor(preset: string, env: NodeJS.ProcessEnv = process.env): string {
  const key = env[`CAOTANG_SMOKE_${preset.replaceAll('-', '_').toUpperCase()}`];
  if (key === undefined || key.trim() === '') throw new Error(`no key for preset "${preset}": set CAOTANG_SMOKE_${preset.replaceAll('-', '_').toUpperCase()}. Keys are read only from CAOTANG_SMOKE_* variables.`);
  return key;
}

export function parseModelSpec(text: string): ModelSpec {
  const separator = text.indexOf(':');
  const preset = separator === -1 ? text : text.slice(0, separator);
  const explicit = separator === -1 ? undefined : text.slice(separator + 1);
  if (preset.trim() === '') throw new Error(`a model must be written as preset:model or preset, got ${JSON.stringify(text)}`);
  const definition = presetFor(preset);
  if (definition === undefined) throw new Error(`no provider preset named "${preset}"`);
  const model = explicit !== undefined && explicit !== '' ? explicit : definition.defaultModel;
  if (model === undefined || model === '') throw new Error(`preset "${preset}" has no default model; write it as ${preset}:model`);
  return { preset, model };
}

export function modelSpecOf(presetArg: string | undefined, modelArg: string | undefined): ModelSpec {
  if (modelArg !== undefined && modelArg.includes(':')) {
    const spec = parseModelSpec(modelArg);
    if (presetArg !== undefined && presetArg !== spec.preset) throw new Error(`--preset ${presetArg} does not match the provider in --model ${modelArg}`);
    return spec;
  }
  if (presetArg === undefined || presetArg === '') {
    if (modelArg !== undefined) return parseModelSpec(modelArg);
    throw new Error('a provider is needed: pass --preset <id>, or --model <preset:model>');
  }
  const base = parseModelSpec(`${presetArg}:`);
  return { preset: base.preset, model: modelArg === undefined || modelArg === '' ? base.model : modelArg };
}

export function parseModelList(text: string): readonly ModelSpec[] {
  return text.split(',').map((part) => parseModelSpec(part.trim()));
}

export function slugOf(spec: ModelSpec): string {
  return `${spec.preset}-${spec.model}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export async function loadTasks(selector = 'all'): Promise<readonly GoldenTask[]> {
  const ids = readdirSync(TASKS_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const wanted = selector === 'all' ? ids : selector.split(',').map((id) => id.trim());
  const tasks: GoldenTask[] = [];
  for (const id of wanted) {
    if (!ids.includes(id)) throw new Error(`no golden task named "${id}". Available: ${ids.join(', ')}`);
    tasks.push(((await import(`../golden-tasks/${id}/task.ts`)) as { task: GoldenTask }).task);
  }
  return tasks;
}

export function scenarioOf(task: GoldenTask, gateway: Scenario['gateway']): Scenario {
  return {
    name: `golden task ${task.id}`,
    category: CATEGORY[task.category],
    intent: task.intent,
    project: task.project,
    gateway,
    ...(task.decisions === undefined ? {} : { decisions: task.decisions }),
    ...(task.preload === undefined ? {} : { preload: task.preload }),
    checks: task.checks,
    expect: { status: task.expect.status, ...task.budgets },
  };
}

function numbered(calls: readonly ToolCall[] | undefined): CassetteResponse['toolCalls'] {
  return calls?.map((call, index) => ({ id: `call_${index + 1}`, name: call.name, argumentsJson: call.argumentsJson }));
}

/** A gateway wrapper that keeps the exact request and terminal response of every call as cassette exchanges. */
export function cassetteCapture(base: Gateway): { readonly gateway: Gateway; readonly exchanges: CassetteExchange[] } {
  const exchanges: CassetteExchange[] = [];
  const complete = async function* (...args: Parameters<Gateway['complete']>): AsyncIterable<ChatChunk> {
    const [request] = args;
    let content = '';
    let finishReason: CassetteResponse['finishReason'];
    let toolCalls: CassetteResponse['toolCalls'];
    let failure: CassetteResponse['error'];
    let usage: Usage | undefined;
    let thrown: unknown;
    try {
      for await (const chunk of base.complete(...args)) {
        if (chunk.delta !== undefined) content += chunk.delta;
        if (chunk.finishReason !== undefined) finishReason = chunk.finishReason;
        if (chunk.toolCalls !== undefined) toolCalls = numbered(chunk.toolCalls);
        if (chunk.usage !== undefined) usage = chunk.usage;
        yield chunk;
      }
    } catch (error) {
      thrown = error;
      const err = error as { kind?: unknown; status?: unknown; detail?: unknown; message?: unknown };
      failure = {
        kind: typeof err.kind === 'string' ? err.kind : 'provider',
        ...(typeof err.status === 'number' ? { status: err.status } : {}),
        ...(typeof err.detail === 'string' ? { detail: err.detail } : {}),
        ...(typeof err.message === 'string' ? { message: err.message } : {}),
      };
      finishReason = 'error';
    }
    const canonical = canonicalRequest(request);
    exchanges.push({
      kind: 'exchange',
      key: keyOfCanonical(canonical),
      request: canonical,
      response: {
        content,
        ...(toolCalls === undefined || toolCalls.length === 0 ? {} : { toolCalls }),
        ...(finishReason === undefined ? {} : { finishReason }),
        ...(usage === undefined ? {} : { usage: { promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, ...(usage.cachedPromptTokens === undefined ? {} : { cachedPromptTokens: usage.cachedPromptTokens }), ...(usage.cacheWritePromptTokens === undefined ? {} : { cacheWritePromptTokens: usage.cacheWritePromptTokens }), ...(usage.reasoningTokens === undefined ? {} : { reasoningTokens: usage.reasoningTokens }), ...(usage.providerCostUsd === undefined ? {} : { providerCostUsd: usage.providerCostUsd }) } }),
        ...(failure === undefined ? {} : { error: failure }),
      },
    });
    if (thrown !== undefined) throw thrown;
  };
  return { gateway: { ...base, complete: complete as Gateway['complete'] }, exchanges };
}

export async function liveGateway(spec: ModelSpec, apiKey: string): Promise<Gateway> {
  const keys = createKeyStore(createMemoryVaultPort());
  const profiles = createProfileStore({ keys });
  await profiles.create({ name: `eval ${spec.preset}`, kind: 'endpoint', preset: spec.preset, apiKey, defaultModel: spec.model, isActive: true });
  return createGateway({ profiles, keys });
}

export interface LiveCapture {
  exchanges?: readonly CassetteExchange[];
}

export interface LiveRun {
  readonly evaluation: Evaluation;
  readonly exchanges: readonly CassetteExchange[];
  readonly verdicts: readonly CheckVerdict[];
  readonly outputs: readonly { readonly docTitle: string; readonly text: string }[];
  readonly ms: number;
}

export async function runLiveTask(task: GoldenTask, spec: ModelSpec, apiKey: string, gatewayFor: (spec: ModelSpec, apiKey: string) => Promise<Gateway> = liveGateway, capture?: LiveCapture): Promise<LiveRun> {
  const started = Date.now();
  let captured: ReturnType<typeof cassetteCapture> | undefined;
  const evaluation = await evaluate(scenarioOf(task, async () => {
    captured = cassetteCapture(await gatewayFor(spec, apiKey));
    if (capture !== undefined) capture.exchanges = captured.exchanges;
    return captured.gateway;
  }));
  if (captured === undefined) throw new Error('the live gateway was not built');
  return { evaluation, exchanges: captured.exchanges, verdicts: evaluation.run.verdicts ?? [], outputs: producedOutputs(task.project(), evaluation.run.state, evaluation.run.report), ms: Date.now() - started };
}

export function cassetteFor(task: GoldenTask, spec: ModelSpec, exchanges: readonly CassetteExchange[]): Cassette {
  const manifest = createHash('sha256').update(readFileSync(resolve('packages/harness/test/golden/prompt-manifest.json'), 'utf8'), 'utf8').digest('hex');
  return {
    header: {
      kind: 'header',
      format: 'caotang.trace/1',
      task: task.id,
      preset: spec.preset,
      model: spec.model,
      recordedAt: new Date().toISOString(),
      promptManifest: manifest,
    },
    exchanges,
  };
}

export function writeCassette(task: GoldenTask, spec: ModelSpec, exchanges: readonly CassetteExchange[], apiKey: string): string {
  const directory = resolve(TASKS_ROOT, task.id, 'cassettes');
  mkdirSync(directory, { recursive: true });
  const path = resolve(directory, `${slugOf(spec)}.jsonl`);
  writeFileSync(path, serializeCassette(cassetteFor(task, spec, exchanges), [apiKey]));
  return path;
}

export interface BenchRow {
  readonly task: string;
  readonly preset: string;
  readonly model: string;
  readonly repeat: number;
  readonly pass: boolean;
  readonly checks: readonly { readonly id: string; readonly pass: boolean; readonly detail: string }[];
  readonly wellFormed: boolean;
  readonly malformedReplies: number;
  readonly modelCalls: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly costUsd?: number;
  readonly ms: number;
  readonly judge?: { readonly model: string; readonly scores: Readonly<Record<string, number>> };
}

export function rowOf(task: GoldenTask, spec: ModelSpec, repeat: number, run: LiveRun, judge?: BenchRow['judge']): BenchRow {
  const { report } = run.evaluation.run;
  const failures = run.evaluation.failures.length;
  return {
    task: task.id,
    preset: spec.preset,
    model: spec.model,
    repeat,
    pass: failures === 0,
    checks: run.verdicts.map((verdict) => ({ id: verdict.id, pass: verdict.pass, detail: verdict.detail })),
    wellFormed: report.malformedReplies === undefined || report.malformedReplies === 0,
    malformedReplies: report.malformedReplies ?? 0,
    modelCalls: report.modelCalls,
    promptTokens: report.tokens.promptTokens,
    completionTokens: report.tokens.completionTokens,
    ...(report.costUsd === undefined ? {} : { costUsd: report.costUsd }),
    ms: run.ms,
    ...(judge === undefined ? {} : { judge }),
  };
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] as number) : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

export function benchTable(rows: readonly BenchRow[]): string {
  const groups = new Map<string, BenchRow[]>();
  for (const row of rows) {
    const key = `${row.preset}:${row.model}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const lines = ['| model | pass rate | pass@k | well-formed rate | median cost | median latency | judge |', '|---|---:|---:|---:|---:|---:|---|'];
  for (const [model, group] of [...groups.entries()].sort()) {
    const passes = group.filter((row) => row.pass).length;
    const byTask = new Map<string, BenchRow[]>();
    for (const row of group) byTask.set(row.task, [...(byTask.get(row.task) ?? []), row]);
    const passAtK = [...byTask.values()].filter((tries) => tries.some((row) => row.pass)).length / Math.max(1, byTask.size);
    const well = group.filter((row) => row.wellFormed).length;
    const costs = group.flatMap((row) => (row.costUsd === undefined ? [] : [row.costUsd]));
    const scoreRows = group.flatMap((row) => (row.judge === undefined ? [] : [row.judge.scores]));
    const names = [...new Set(scoreRows.flatMap((scores) => Object.keys(scores)))].sort();
    const judge = names.length === 0 ? '—' : names.map((name) => `${name} ${(scoreRows.reduce((sum, scores) => sum + (scores[name] ?? 0), 0) / scoreRows.filter((scores) => scores[name] !== undefined).length).toFixed(1)}`).join(', ');
    lines.push(`| ${model} | ${((passes / group.length) * 100).toFixed(0)}% (${passes}/${group.length}) | ${(passAtK * 100).toFixed(0)}% | ${((well / group.length) * 100).toFixed(0)}% (${well}/${group.length}) | ${costs.length === 0 ? '—' : `$${median(costs).toFixed(4)}`} | ${Math.round(median(group.map((row) => row.ms)))} ms | ${judge} |`);
  }
  return `${lines.join('\n')}\n`;
}

export function benchRowProblem(row: BenchRow): string | undefined {
  if (row.task === '' || row.preset === '' || row.model === '') return 'task, preset and model must be non-empty';
  if (!Number.isInteger(row.repeat) || row.repeat < 1) return 'repeat must be a positive whole number';
  if (!Array.isArray(row.checks) || row.checks.some((check) => typeof check.id !== 'string' || typeof check.pass !== 'boolean' || typeof check.detail !== 'string')) return 'checks must hold id, pass and detail';
  for (const field of ['malformedReplies', 'modelCalls', 'promptTokens', 'completionTokens'] as const) if (!Number.isInteger(row[field]) || row[field] < 0) return `${field} must be a non-negative whole number`;
  if (!Number.isFinite(row.ms) || row.ms < 0) return 'ms must be a non-negative number';
  if (row.costUsd !== undefined && (!Number.isFinite(row.costUsd) || row.costUsd < 0)) return 'costUsd must be a non-negative number';
  if (row.judge !== undefined && Object.values(row.judge.scores).some((score) => !Number.isFinite(score))) return 'judge scores must be numbers';
  return undefined;
}

export function writeBench(rows: readonly BenchRow[], directory: string, secrets: readonly string[] = []): { readonly jsonl: string; readonly markdown: string } {
  for (const row of rows) {
    const problem = benchRowProblem(row);
    if (problem !== undefined) throw new Error(`benchmark row ${row.task}/${row.preset}:${row.model}/${row.repeat} is not schema-valid: ${problem}`);
  }
  mkdirSync(directory, { recursive: true });
  const jsonl = resolve(directory, 'results.jsonl');
  const markdown = resolve(directory, 'results.md');
  writeFileSync(jsonl, redact(`${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, secrets));
  writeFileSync(markdown, redact(benchTable(rows), secrets));
  return { jsonl, markdown };
}

export function outputDirectory(now = new Date()): string {
  return resolve(RESULTS_ROOT, now.toISOString().replace(/[:.]/g, '-'));
}
