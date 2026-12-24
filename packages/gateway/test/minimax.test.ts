/**
 * The MiniMax preset over Chat Completions, on the response shapes platform.minimax.io documents (read 2026-12-23): thinking
 * in `reasoning_content`, tool calls, usage with `prompt_tokens_details.cached_tokens`, and the saved profiles that still name
 * an older model id.
 */

import { describe, expect, it } from 'vitest';
import { modelRowFor, presetFor, resolveRoute } from '../src/index.js';
import type { ChatChunk, ChatMessage, ToolDef } from '../src/types.js';
import { collect, deltasOf, endpointHarness, sseResponse, userMessage } from './helpers.js';

const BASE = 'https://api.minimax.io/v1';
const CURRENT = ['MiniMax-M4', 'MiniMax-M4-Highspeed', 'MiniMax-M3.1-Flash'] as const;

const TOOL: ToolDef = { name: 'read_document', description: 'Read a document.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } };

const chunk = (delta: Record<string, unknown>, finish: string | null = null): unknown => ({
  id: '066a34c738d29f6687fbf54ab6c98c34',
  object: 'chat.completion.chunk',
  model: 'MiniMax-M4',
  choices: [{ index: 0, delta, finish_reason: finish }],
  usage: null,
});

const USAGE = {
  id: '066a34c738d29f6687fbf54ab6c98c34',
  object: 'chat.completion.chunk',
  choices: [],
  usage: { total_tokens: 1500, prompt_tokens: 1200, completion_tokens: 300, prompt_tokens_details: { cached_tokens: 800 } },
};

const TOOL_TURN = [
  chunk({ role: 'assistant', reasoning_content: 'The writer wants the scene. ' }),
  chunk({ reasoning_content: 'I should read it first.' }),
  chunk({ tool_calls: [{ index: 0, id: 'call_a1', type: 'function', function: { name: 'read_document', arguments: '{"id":' } }] }),
  chunk({ tool_calls: [{ index: 0, function: { arguments: '"d_1"}' } }] }, 'tool_calls'),
  USAGE,
  '[DONE]',
];

const ANSWER = [chunk({ content: 'Done.' }, 'stop'), '[DONE]'];

const profile = (model: string) => ({ preset: 'minimax', baseUrl: BASE, defaultModel: model });

const last = (chunks: readonly ChatChunk[]): ChatChunk => chunks.findLast((c) => c.finishReason !== undefined) as ChatChunk;

describe('the minimax preset', () => {
  it('starts a new profile on MiniMax-M4', () => {
    expect(presetFor('minimax')?.defaultModel).toBe('MiniMax-M4');
  });

  it.each(CURRENT)('%s thinks at low to max, cannot be turned off, and replays reasoning_content', (model) => {
    const caps = resolveRoute({ preset: 'minimax', baseUrl: BASE }, model).caps;
    expect(caps.effortLevels).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(caps).toMatchObject({ tools: true, vision: true, replayStyle: 'content-field', cache: 'automatic' });
  });

  it.each([
    ['MiniMax-M4', 0.0008, 0.0031, 0.0625, 256_000],
    ['MiniMax-M4-Highspeed', 0.0016, 0.0062, 0.0625, 256_000],
    ['MiniMax-M3.1-Flash', 0.00015, 0.0006, 0.1, 512_000],
  ])('%s carries the listed price, cache read and limits', (model, prompt, completion, read, maxOutput) => {
    const preset = presetFor('minimax');
    const row = preset === undefined ? undefined : modelRowFor(preset, model);
    expect(row).toMatchObject({ contextWindow: 1_000_000, maxOutputTokens: maxOutput, pricePer1k: { prompt, completion } });
    expect(row?.caps.cacheReadMultiplier).toBe(read);
  });

  it('keeps the rows saved profiles name', () => {
    const caps = (model: string) => resolveRoute({ preset: 'minimax', baseUrl: BASE }, model).caps;
    expect(caps('MiniMax-M3')).toMatchObject({ tools: true, effortLevels: ['off', 'high'], effortStyle: 'thinking.type' });
    expect(caps('MiniMax-M3.1-Flash-Preview')).toMatchObject({ tools: true, replayStyle: 'content-field' });
  });
});

describe('a minimax call', () => {
  it('sends the documented fields and no sampling knob', async () => {
    const h = await endpointHarness([() => sseResponse(ANSWER)], { profile: { ...profile('MiniMax-M4'), temperature: 0.4 } });
    await collect(h.gateway.complete({ ...userMessage('Hi'), thinking: 'xhigh', tools: [TOOL] }));
    const body = h.net.bodyOf(0);
    expect(h.net.calls[0]?.url).toBe(`${BASE}/chat/completions`);
    expect(body).toMatchObject({ model: 'MiniMax-M4', reasoning_effort: 'xhigh', stream: true, stream_options: { include_usage: true }, tool_choice: 'auto' });
    expect(body).toHaveProperty('max_completion_tokens');
    for (const field of ['max_tokens', 'temperature', 'top_p', 'thinking']) expect(body).not.toHaveProperty(field);
  });

  it.each(CURRENT)('%s thinks at medium when nothing asks for a level', async (model) => {
    const h = await endpointHarness([() => sseResponse(ANSWER)], { profile: profile(model) });
    await collect(h.gateway.complete(userMessage('Hi')));
    expect(h.net.bodyOf(0).reasoning_effort).toBe('medium');
  });

  it('thinks at medium when a call asks for off, which the model cannot do', async () => {
    const h = await endpointHarness([() => sseResponse(ANSWER)], { profile: profile('MiniMax-M4') });
    await collect(h.gateway.complete({ ...userMessage('Hi'), thinking: 'off' }));
    expect(h.net.bodyOf(0).reasoning_effort).toBe('medium');
  });

  it('leaves a level the writer chose, and M3 on its own default', async () => {
    const h = await endpointHarness([() => sseResponse(ANSWER), () => sseResponse(ANSWER)], { profile: profile('MiniMax-M4') });
    await collect(h.gateway.complete({ ...userMessage('Hi'), thinking: 'max' }));
    expect(h.net.bodyOf(0).reasoning_effort).toBe('max');
    await collect(h.gateway.complete({ ...userMessage('Hi'), model: 'MiniMax-M3' }));
    expect(h.net.bodyOf(1)).not.toHaveProperty('thinking');
    expect(h.net.bodyOf(1)).not.toHaveProperty('reasoning_effort');
  });

  it.each(['MiniMax-M3', 'MiniMax-M2.7'])('asks %s to keep its thinking out of the answer', async (model) => {
    const h = await endpointHarness([() => sseResponse(ANSWER)], { profile: profile(model) });
    await collect(h.gateway.complete(userMessage('Hi')));
    expect(h.net.bodyOf(0).reasoning_split).toBe(true);
  });

  it('leaves room for thinking when nobody set an output cap', async () => {
    const h = await endpointHarness([() => sseResponse(ANSWER)], { profile: profile('MiniMax-M3.1-Flash') });
    await collect(h.gateway.complete(userMessage('Hi')));
    expect(h.net.bodyOf(0).max_completion_tokens).toBe(16_384);
  });

  it('reads thinking, a tool call and cached usage, and prices the cached part apart', async () => {
    const h = await endpointHarness([() => sseResponse(TOOL_TURN)], { profile: profile('MiniMax-M4') });
    const { chunks, error } = await collect(h.gateway.complete({ ...userMessage('Read it.'), tools: [TOOL] }));
    expect(error).toBeUndefined();
    expect(deltasOf(chunks)).toBe('');
    expect(chunks.map((c) => c.reasoningDelta ?? '').join('')).toBe('The writer wants the scene. I should read it first.');
    expect(last(chunks)).toMatchObject({
      finishReason: 'tool_calls',
      toolCalls: [{ id: 'call_a1', name: 'read_document', argumentsJson: '{"id":"d_1"}' }],
      reasoning: [{ text: 'The writer wants the scene. I should read it first.' }],
    });
    const [day] = h.gateway.ledger.dayRows();
    expect(day).toMatchObject({ promptTokens: 1200, completionTokens: 300, cachedPromptTokens: 800 });
    expect(day?.costUsd).toBeCloseTo((400 * 0.8 + 800 * 0.05 + 300 * 3.1) / 1_000_000, 12);
  });

  it('sends the thinking back with the tool call on the next request', async () => {
    const h = await endpointHarness([() => sseResponse(TOOL_TURN), () => sseResponse(ANSWER)], { profile: profile('MiniMax-M4') });
    const first = last((await collect(h.gateway.complete({ ...userMessage('Read it.'), tools: [TOOL] }))).chunks);
    const assistant: ChatMessage = { role: 'assistant', content: '', toolCalls: first.toolCalls, reasoning: first.reasoning };
    await collect(h.gateway.complete({
      messages: [{ role: 'user', content: 'Read it.' }, assistant, { role: 'tool', toolCallId: 'call_a1', content: 'The lamp.' }],
      tools: [TOOL],
    }));
    expect((h.net.bodyOf(1).messages as unknown[]).slice(1)).toEqual([
      {
        role: 'assistant',
        content: null,
        reasoning_content: 'The writer wants the scene. I should read it first.',
        tool_calls: [{ id: 'call_a1', type: 'function', function: { name: 'read_document', arguments: '{"id":"d_1"}' } }],
      },
      { role: 'tool', tool_call_id: 'call_a1', content: 'The lamp.' },
    ]);
  });
});
