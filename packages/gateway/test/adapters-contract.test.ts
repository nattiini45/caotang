/**
 * What every wire adapter answers alike: its paths, the auth header a profile's scheme names, and the model-listing envelope.
 * Each route's own headers, bodies and stream dialect stay in its golden file (adapters-chat, adapters-responses,
 * adapters-anthropic).
 */

import { describe, expect, it } from 'vitest';
import { anthropicMessagesAdapter } from '../src/adapters/anthropic-messages.js';
import { openaiChatAdapter } from '../src/adapters/openai-chat.js';
import { openaiResponsesAdapter } from '../src/adapters/openai-responses.js';
import type { AdapterContext, ProviderAdapter, QuirkFlags } from '../src/adapters/types.js';

const chat = { adapter: openaiChatAdapter, baseUrl: 'https://api.example/v1', model: 'model-x' };
const responses = { adapter: openaiResponsesAdapter, baseUrl: 'https://api.example/v1', model: 'gpt-5.1' };
const messages = { adapter: anthropicMessagesAdapter, baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4' };

type Route = typeof chat;

const ctx = ({ baseUrl, model }: Route, quirks: QuirkFlags = {}): AdapterContext => ({ baseUrl, model, quirks, caps: {} });

describe('every adapter: paths', () => {
  it.each([
    ['openai-chat', chat, '/chat/completions'],
    ['openai-responses', responses, '/responses'],
    ['anthropic-messages', messages, '/messages'],
  ] as const)('%s joins its completion path and /models to the base', (_id, route, path) => {
    expect(route.adapter.completePath(route.model)).toBe(path);
    expect(route.adapter.modelsPath(ctx(route))).toBe('/models');
  });
});

describe('every adapter: the auth header a scheme names', () => {
  const openAiKey = { apiKey: 'sk-live-abc' };
  const anthropicKey = { apiKey: 'sk-ant-abc' };
  it.each([
    ['openai-chat defaults to an authorization bearer header', chat, {}, openAiKey, { authorization: 'Bearer sk-live-abc' }],
    ['openai-chat sends the key under x-api-key', chat, { auth: 'x-api-key' }, openAiKey, { 'x-api-key': 'sk-live-abc' }],
    ['openai-chat sends the key under api-key', chat, { auth: 'api-key' }, openAiKey, { 'api-key': 'sk-live-abc' }],
    ['openai-chat sends no auth header when there is no key', chat, {}, {}, {}],
    ['openai-chat sends none for an empty key', chat, {}, { apiKey: '' }, {}],
    ['openai-responses defaults to an authorization bearer header', responses, {}, openAiKey, { authorization: 'Bearer sk-live-abc' }],
    ['openai-responses sends the key under x-api-key', responses, { auth: 'x-api-key' }, openAiKey, { 'x-api-key': 'sk-live-abc' }],
    ['openai-responses sends the key under api-key', responses, { auth: 'api-key' }, openAiKey, { 'api-key': 'sk-live-abc' }],
    ['openai-responses sends no auth header without a key', responses, {}, {}, {}],
    ['anthropic-messages honours the bearer quirk', messages, { auth: 'bearer' }, anthropicKey, { authorization: 'Bearer sk-ant-abc' }],
    ['anthropic-messages honours the api-key quirk', messages, { auth: 'api-key' }, anthropicKey, { 'api-key': 'sk-ant-abc' }],
  ] as const)('%s', (_label, route, quirks, secrets, expected) => {
    const headers = route.adapter.headers(ctx(route, quirks), secrets, 'complete');
    // Messages always adds its version header beside the auth one; the OpenAI routes send nothing else here.
    if (route === messages) expect(headers).toMatchObject(expected);
    else expect(headers).toEqual(expected);
  });
});

describe('every adapter: the model-listing envelope', () => {
  it.each([
    ['openai-chat', openaiChatAdapter, { data: [{ id: 'a', context_length: 8192 }] }, [{ id: 'a', contextWindow: 8192 }]],
    ['openai-chat', openaiChatAdapter, { unexpected: true }, undefined],
    ['openai-responses', openaiResponsesAdapter, { data: [{ id: 'a' }] }, [{ id: 'a' }]],
    ['openai-responses', openaiResponsesAdapter, 'nope', undefined],
    ['anthropic-messages', anthropicMessagesAdapter, { data: [{ id: 'claude-sonnet-4' }] }, [{ id: 'claude-sonnet-4' }]],
    ['anthropic-messages', anthropicMessagesAdapter, 42, undefined],
  ] as const satisfies readonly (readonly [string, ProviderAdapter, unknown, unknown])[])(
    '%s reads %j',
    (_id, adapter, listing, expected) => {
      expect(adapter.parseModels(listing)).toEqual(expected);
    },
  );
});
