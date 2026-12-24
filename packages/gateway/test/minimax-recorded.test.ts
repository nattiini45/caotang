/**
 * Streams recorded from MiniMax-M3.1-Flash through the app (2026-12-23), with ids and timestamps replaced, replayed through the
 * gateway: no key and no network. The writing in them belongs to an invented sample project.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ChatChunk, ChatMessage, ToolDef } from '../src/types.js';
import { collect, deltasOf, endpointHarness, userMessage } from './helpers.js';

const recorded = (name: string): string => readFileSync(new URL(`./fixtures/minimax/${name}`, import.meta.url), 'utf8');

const PROFILE = { preset: 'minimax', baseUrl: 'https://api.minimax.io/v1', defaultModel: 'MiniMax-M3.1-Flash' };

const tool = (name: string): ToolDef => ({ name, description: name, parameters: { type: 'object' } });
const TOOLS = [tool('synopsis.fill'), tool('notes.append')];

const replay = (name: string) => () => new Response(recorded(name), { headers: { 'content-type': 'text/event-stream' } });

const last = (chunks: readonly ChatChunk[]): ChatChunk => chunks.findLast((c) => c.finishReason !== undefined) as ChatChunk;

describe('recorded MiniMax streams', () => {
  it('reads two tool calls and the thinking before them, and sends the thinking back', async () => {
    const h = await endpointHarness([replay('flash-tool-turn.sse'), replay('flash-answer.sse')], { profile: PROFILE });
    const turn = await collect(h.gateway.complete({ ...userMessage('Plan both changes.'), tools: TOOLS }));
    expect(turn.error).toBeUndefined();
    const reply = last(turn.chunks);
    expect(reply.finishReason).toBe('tool_calls');
    expect(reply.toolCalls?.map((call) => call.name)).toEqual(['synopsis.fill', 'notes.append']);
    for (const call of reply.toolCalls ?? []) expect(() => JSON.parse(call.argumentsJson)).not.toThrow();
    const thinking = turn.chunks.map((c) => c.reasoningDelta ?? '').join('');
    expect(thinking).toContain('synopsis.fill');
    expect(deltasOf(turn.chunks)).not.toContain('<think');

    const assistant: ChatMessage = { role: 'assistant', content: deltasOf(turn.chunks), toolCalls: reply.toolCalls, reasoning: reply.reasoning };
    const results = (reply.toolCalls ?? []).map((call): ChatMessage => ({ role: 'tool', toolCallId: call.id, content: '{"ok":true}' }));
    await collect(h.gateway.complete({ messages: [{ role: 'user', content: 'Plan both changes.' }, assistant, ...results], tools: TOOLS }));
    expect((h.net.bodyOf(1).messages as Record<string, unknown>[])[1]).toMatchObject({ role: 'assistant', reasoning_content: thinking });
  });

  it('books the usage MiniMax reported, the cached part at the cache price', async () => {
    const h = await endpointHarness([replay('flash-answer.sse')], { profile: PROFILE });
    const { chunks } = await collect(h.gateway.complete(userMessage('Fasse die Szene zusammen.')));
    expect(deltasOf(chunks)).toContain('Mira');
    const [day] = h.gateway.ledger.dayRows();
    expect(day).toMatchObject({ promptTokens: 10_435, completionTokens: 100, cachedPromptTokens: 10_240, estimatedRequests: 0 });
    expect(day?.costUsd).toBeCloseTo((195 * 0.15 + 10_240 * 0.015 + 100 * 0.6) / 1_000_000, 12);
  });

  it('reads a refused key as an authorisation failure', async () => {
    const h = await endpointHarness([() => new Response(recorded('wrong-key-401.json'), { status: 401, headers: { 'content-type': 'application/json' } })], { profile: PROFILE });
    const { error } = await collect(h.gateway.complete(userMessage('Hi')));
    expect(error).toMatchObject({ kind: 'auth', status: 401 });
  });
});
