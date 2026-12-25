/**
 * Confidentiality mode — provider-gateway.md §10. A local-only lock refuses a cloud profile before any socket opens,
 * and the pseudonym map replaces party names on a cloud request and restores them in the reply, while the trace and
 * request log see only pseudonyms.
 */

import { describe, expect, it } from 'vitest';
import {
  EgressDeniedError,
  createRestoreStream,
  isLocalProvider,
  pseudonymiseRequest,
  pseudonymiseText,
  restoreText,
  type ConfidentialityPolicy,
  type ChatChunk,
  type ProfileView,
} from '../src/index.js';
import { addEndpoint, collect, delta, finish, harness, ScriptedFetch, sseResponse, userMessage } from './helpers.js';

const PAIRS = [
  { from: 'Acme GmbH', to: 'Party A' },
  { from: 'Acme', to: 'Party B' },
];

const localProfile = (preset: string, baseUrl: string): ProfileView => ({
  id: 'prv_local', name: 'Local', kind: 'endpoint', preset, baseUrl, defaultModel: 'm', isActive: false, hasKey: false,
});

describe('isLocalProvider', () => {
  it('accepts the three local server presets on loopback and the mock, and refuses every cloud profile', () => {
    expect(isLocalProvider(localProfile('ollama', 'http://127.0.0.1:11434/v1'))).toBe(true);
    expect(isLocalProvider(localProfile('lmstudio', 'http://127.0.0.1:1234/v1'))).toBe(true);
    expect(isLocalProvider(localProfile('llamacpp', 'http://[::1]:8080/v1'))).toBe(true);
    expect(isLocalProvider({ ...localProfile('ollama', 'http://127.0.0.1:11434/v1'), kind: 'mock' })).toBe(true);
    // A local preset must point at this computer; a cloud preset is never local, even at a loopback address.
    expect(isLocalProvider(localProfile('ollama', 'https://api.example/v1'))).toBe(false);
    expect(isLocalProvider(localProfile('anthropic', 'http://127.0.0.1:11434/v1'))).toBe(false);
    expect(isLocalProvider({ ...localProfile('generic', 'https://api.example/v1'), preset: 'generic' })).toBe(false);
  });
});

describe('the pseudonym map', () => {
  it('replaces names before a call and restores them after, longest name first, in one pass', () => {
    expect(pseudonymiseText('Acme GmbH and Acme agree.', PAIRS)).toBe('Party A and Party B agree.');
    expect(restoreText('Party A and Party B agree.', PAIRS)).toBe('Acme GmbH and Acme agree.');
    // A name that is a piece of a pseudonym or the reverse is never rewritten twice.
    expect(pseudonymiseText('Party A means nothing here.', PAIRS)).toBe('Party A means nothing here.');
  });

  it('pseudonymises message text, parts, tool-call arguments and reasoning text, and leaves other fields alone', () => {
    const req = {
      ...userMessage('Acme GmbH signed'),
      model: 'model-x',
      messages: [
        { role: 'user' as const, content: 'Acme GmbH signed', parts: [{ text: 'Acme GmbH signed', cacheBoundary: true }] },
        { role: 'assistant' as const, content: '', toolCalls: [{ id: 'c1', name: 'note', argumentsJson: '{"party":"Acme"}' }] },
        { role: 'assistant' as const, content: 'thinking', reasoning: [{ text: 'Acme is late', raw: { signature: 'Acme raw untouched' } }] },
      ],
    };
    const out = pseudonymiseRequest(req, PAIRS);
    expect(out.model).toBe('model-x');
    expect(out.messages[0]?.content).toBe('Party A signed');
    expect(out.messages[0]?.parts?.[0]?.text).toBe('Party A signed');
    expect(out.messages[1]?.toolCalls?.[0]?.argumentsJson).toBe('{"party":"Party B"}');
    expect(out.messages[2]?.reasoning?.[0]?.text).toBe('Party B is late');
    expect(out.messages[2]?.reasoning?.[0]?.raw).toEqual({ signature: 'Acme raw untouched' });
  });

  it('restores a pseudonym split across streaming chunks, and flushes a held tail at the terminal chunk', () => {
    const stream = createRestoreStream(PAIRS);
    const chunks: ChatChunk[] = [
      { delta: 'Counsel for Party ' },
      { delta: 'A writes. Party' },
      { delta: ' B replies.' },
      { finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1 } },
    ];
    const out = chunks.flatMap((chunk) => [stream.step(chunk)]);
    expect(out.map((chunk) => chunk.delta ?? '').join('')).toBe('Counsel for Acme GmbH writes. Acme replies.');
    expect(out.at(-1)?.finishReason).toBe('stop');
    expect(stream.end()).toBeUndefined();
  });

  it('restores tool-call arguments and reasoning text on the terminal chunk', () => {
    const stream = createRestoreStream(PAIRS);
    const out = stream.step({
      finishReason: 'tool_calls',
      toolCalls: [{ id: 'c1', name: 'note', argumentsJson: '{"party":"Party A"}' }],
      reasoning: [{ text: 'Party B objects' }],
    });
    expect(out.toolCalls?.[0]?.argumentsJson).toBe('{"party":"Acme GmbH"}');
    expect(out.reasoning?.[0]?.text).toBe('Acme objects');
  });
});

describe('the gateway under confidentiality mode', () => {
  const addLocal = (h: ReturnType<typeof harness>, preset: string) =>
    h.profiles.create({ name: 'Local ' + preset, kind: 'endpoint', preset, defaultModel: 'llama3.2' });

  it('refuses a cloud call under localOnly before the key is revealed or any request is sent', async () => {
    const h = harness({ net: new ScriptedFetch().push(() => sseResponse([finish('stop'), '[DONE]'])) });
    const cloud = await addEndpoint(h, { name: 'Cloud' });
    const policy: ConfidentialityPolicy = { localOnly: true, pseudonyms: [] };
    h.gateway.setConfidentiality(() => policy);

    const { error } = await collect(h.gateway.complete({ ...userMessage('secret'), profileId: cloud.id }));
    expect(error).toBeInstanceOf(EgressDeniedError);
    expect((error as Error).message).toContain('Confidentiality mode is on');
    expect(h.net.calls).toHaveLength(0);
    await expect(h.gateway.listModels(cloud.id)).rejects.toBeInstanceOf(EgressDeniedError);
    expect(h.net.calls).toHaveLength(0);
  });

  it('lets a local server call go through under localOnly', async () => {
    const h = harness({ net: new ScriptedFetch().push(() => sseResponse([delta('hi'), finish('stop'), '[DONE]'])) });
    await addEndpoint(h, { name: 'Cloud' });
    const local = await addLocal(h, 'ollama');
    h.gateway.setConfidentiality(() => ({ localOnly: true, pseudonyms: [] }));

    const { chunks, error } = await collect(h.gateway.complete({ ...userMessage('x'), profileId: local.id }));
    expect(error).toBeUndefined();
    expect(chunks.map((c) => c.delta ?? '').join('')).toBe('hi');
    expect(h.net.calls[0]?.url).toBe('http://127.0.0.1:11434/v1/chat/completions');
  });

  it('pseudonymises a cloud request and restores the reply, while the trace and request log see pseudonyms only', async () => {
    const events: unknown[] = [];
    const h = harness({
      net: new ScriptedFetch().push(() => sseResponse([delta('Counsel for Party '), delta('A writes.'), finish('stop'), '[DONE]'])),
      observe: (event) => events.push(event),
    });
    const cloud = await addEndpoint(h, { name: 'Cloud' });
    h.gateway.setConfidentiality(() => ({ localOnly: false, pseudonyms: PAIRS }));

    const { chunks, error } = await collect(h.gateway.complete({ ...userMessage('Acme GmbH signed. Acme pays.'), profileId: cloud.id }));
    expect(error).toBeUndefined();
    expect(chunks.map((c) => c.delta ?? '').join('')).toBe('Counsel for Acme GmbH writes.');
    const body = JSON.stringify(h.net.bodyOf(0));
    expect(body).toContain('Party A signed. Party B pays.');
    expect(body).not.toContain('Acme');
    // The provider never receives the real names, and the log holds neither the names nor the map.
    expect(JSON.stringify(h.gateway.requestLog.entries())).not.toContain('Acme');
    expect(JSON.stringify(h.gateway.requestLog.entries())).not.toContain('Party A');
    // The trace sits inside the boundary: pseudonymised request and the provider's own reply.
    const trace = JSON.stringify(events);
    expect(trace).toContain('Party A');
    expect(trace).not.toContain('Acme');
  });

  it('leaves a local call untouched under a pseudonym map, since no cloud sees it', async () => {
    const h = harness({ net: new ScriptedFetch().push(() => sseResponse([delta('Party A'), finish('stop'), '[DONE]'])) });
    await addEndpoint(h, { name: 'Cloud' });
    const local = await addLocal(h, 'lmstudio');
    h.gateway.setConfidentiality(() => ({ localOnly: false, pseudonyms: PAIRS }));

    const { chunks } = await collect(h.gateway.complete({ ...userMessage('Acme GmbH signs'), profileId: local.id }));
    expect(JSON.stringify(h.net.bodyOf(0))).toContain('Acme GmbH signs');
    expect(chunks.map((c) => c.delta ?? '').join('')).toBe('Party A');
  });
});
