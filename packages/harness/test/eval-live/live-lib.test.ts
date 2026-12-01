import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { ChatChunk, Gateway } from '@caotang/gateway';
import { canonicalRequest, keyOfCanonical, scriptedGateway, serializeCassette, type CassetteExchange } from '../../src/agent/cassette.js';
import { assertLocalEval, benchRowProblem, benchTable, cassetteCapture, keyFor, loadTasks, runLiveTask, scenarioOf, median, modelSpecOf, parseModelSpec, slugOf, writeBench, type BenchRow } from './live-lib.js';

describe('the local eval tooling', () => {
  it('reads keys only from the CAOTANG_SMOKE variable of the preset', () => {
    expect(keyFor('anthropic', { CAOTANG_SMOKE_ANTHROPIC: 'key' })).toBe('key');
    expect(() => keyFor('openai', { CAOTANG_SMOKE_ANTHROPIC: 'key' })).toThrow('CAOTANG_SMOKE_OPENAI');
  });

  it('refuses record and benchmark runs in CI', () => {
    const before = process.env['CI'];
    process.env['CI'] = 'true';
    try {
      expect(() => assertLocalEval('eval:record')).toThrow('refuses to run when CI=true');
    } finally {
      if (before === undefined) delete process.env['CI'];
      else process.env['CI'] = before;
    }
  });

  it('parses explicit and default model specs and makes safe file slugs', () => {
    const explicit = parseModelSpec('anthropic:claude-sonnet-4.5');
    expect(explicit).toEqual({ preset: 'anthropic', model: 'claude-sonnet-4.5' });
    expect(slugOf(explicit)).toBe('anthropic-claude-sonnet-4-5');
    expect(parseModelSpec('anthropic').preset).toBe('anthropic');
    expect(parseModelSpec('anthropic:claude:beta')).toEqual({ preset: 'anthropic', model: 'claude:beta' });
    expect(modelSpecOf('anthropic', 'claude-test')).toEqual({ preset: 'anthropic', model: 'claude-test' });
    expect(modelSpecOf(undefined, 'anthropic:claude-test')).toEqual({ preset: 'anthropic', model: 'claude-test' });
    expect(() => modelSpecOf('openai', 'anthropic:claude-test')).toThrow('does not match');
    expect(() => parseModelSpec('not-a-provider:x')).toThrow('no provider preset');
  });

  it('writes schema-shaped bench rows and a table with pass, pass@k, cost, latency and judge columns', () => {
    const row: BenchRow = {
      task: 'draft-empty-scene', preset: 'anthropic', model: 'claude', repeat: 1, pass: true,
      checks: [{ id: 'check', pass: true, detail: 'ok' }], wellFormed: true, malformedReplies: 0,
      modelCalls: 2, promptTokens: 10, completionTokens: 20, costUsd: 0.01, ms: 100,
      judge: { model: 'openai:judge', scores: { voice: 4 } },
    };
    const table = benchTable([row, { ...row, task: 'other', repeat: 2, pass: false, costUsd: undefined, ms: 300 }]);
    expect(table).toContain('pass@k');
    expect(table).toContain('anthropic:claude');
    expect(table).toContain('voice 4');
    const directory = mkdtempSync(join(tmpdir(), 'caotang-eval-'));
    try {
      const written = writeBench([row], directory);
      expect(benchRowProblem({ ...row, malformedReplies: -1 })).toContain('malformedReplies');
      expect(() => writeBench([{ ...row, repeat: 0 }], directory)).toThrow('not schema-valid');
      expect(JSON.parse(readFileSync(written.jsonl, 'utf8').trim())).toMatchObject({ task: row.task, pass: true });
      expect(readFileSync(written.markdown, 'utf8')).toContain('median cost');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('captures a terminal response, normalises tool-call ids, and rethrows a provider failure after recording it', async () => {
    const request = { messages: [{ role: 'user' as const, content: 'write' }] };
    const good: Gateway = {
      async *complete(): AsyncIterable<ChatChunk> {
        yield { delta: 'done' };
        yield { finishReason: 'tool_calls', toolCalls: [{ id: 'toolu_real', name: 'scene.apply', argumentsJson: '{}' }], usage: { promptTokens: 3, completionTokens: 2, reasoningTokens: 1 } };
      },
    } as unknown as Gateway;
    const captured = cassetteCapture(good);
    for await (const chunk of captured.gateway.complete(request)) void chunk;
    expect(captured.exchanges[0]?.response).toMatchObject({ content: 'done', finishReason: 'tool_calls', usage: { promptTokens: 3, completionTokens: 2, reasoningTokens: 1 } });
    expect(captured.exchanges[0]?.response.toolCalls?.[0]?.id).toBe('call_1');

    const key = 'sk-test-secret-key';
    const bad: Gateway = {
      async *complete(): AsyncIterable<ChatChunk> {
        if (Math.random() < 0) yield {};
        throw Object.assign(new Error(`provider echoed ${key}`), { kind: 'provider', status: 400 });
      },
    } as unknown as Gateway;
    const failed = cassetteCapture(bad);
    await expect(async () => {
      for await (const chunk of failed.gateway.complete(request)) void chunk;
    }).rejects.toThrow(key);
    expect(failed.exchanges[0]?.response.error?.kind).toBe('provider');

    const late: Gateway = {
      async *complete(): AsyncIterable<ChatChunk> {
        yield { finishReason: 'stop' };
        throw Object.assign(new Error(`late ${key}`), { kind: 'provider' });
      },
    } as unknown as Gateway;
    const lateFailure = cassetteCapture(late);
    await expect(async () => { for await (const chunk of lateFailure.gateway.complete(request)) void chunk; }).rejects.toThrow(key);
    expect(lateFailure.exchanges[0]?.response.finishReason).toBe('error');
  });

  it('runs a golden task through the live-run path with no network, captures every exchange, and passes its checks', async () => {
    const [task] = await loadTasks('draft-empty-scene');
    if (task === undefined) throw new Error('draft-empty-scene did not load');
    const capture: { exchanges?: readonly CassetteExchange[] } = {};
    const run = await runLiveTask(task, { preset: 'anthropic', model: 'claude-test' }, 'sk-test-secret-key', async () => scriptedGateway(task.script()), capture);
    expect(capture.exchanges).toBe(run.exchanges);
    expect(run.evaluation.failures).toEqual([]);
    expect(run.exchanges.length).toBeGreaterThan(0);
    expect(run.outputs.length).toBeGreaterThan(0);
    const live = scenarioOf(task, async () => scriptedGateway(task.script()));
    expect(live.expect).toMatchObject({ status: task.expect.status });
    expect(live.expect.cards).toBeUndefined();
    expect(live.expect.trace).toBeUndefined();
    expect(live.expect.requests).toBeUndefined();
  });

  it('never writes a seeded key into a cassette error body or benchmark results', () => {
    const key = 'sk-test-secret-key';
    const exchange: CassetteExchange = {
      kind: 'exchange', key: '0'.repeat(64),
      request: { messages: [{ role: 'user', content: 'write' }] },
      response: { content: '', finishReason: 'error', error: { kind: 'provider', message: `echoed ${key}` } },
    };
    const cassette = serializeCassette({
      header: { kind: 'header', format: 'caotang.trace/1', task: 'task', preset: 'anthropic', model: 'model', recordedAt: 'today', promptManifest: '0'.repeat(64) },
      exchanges: [{ ...exchange, key: keyOfCanonical(canonicalRequest({ messages: [{ role: 'user', content: 'write' }] })) }],
    }, [key]);
    expect(cassette).not.toContain(key);

    const row: BenchRow = {
      task: 'draft-empty-scene', preset: 'anthropic', model: 'claude', repeat: 1, pass: false,
      checks: [{ id: 'check', pass: false, detail: `provider echoed ${key}` }], wellFormed: false, malformedReplies: 1,
      modelCalls: 1, promptTokens: 1, completionTokens: 1, ms: 1,
    };
    const directory = mkdtempSync(join(tmpdir(), 'caotang-eval-secret-'));
    try {
      const written = writeBench([row], directory, [key]);
      expect(readFileSync(written.jsonl, 'utf8')).not.toContain(key);
      expect(readFileSync(written.markdown, 'utf8')).not.toContain(key);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('computes medians over odd and even counts', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1])).toBe(2.5);
  });
});
