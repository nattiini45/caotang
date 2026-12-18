import { describe, expect, it } from 'vitest';
import { ProviderError, type NewProfile } from '../src/index.js';
import { addEndpoint, flush, harness, KEY, ScriptedFetch, type HarnessOptions, type Responder } from './helpers.js';

/** A harness whose one endpoint lists its models against `responder`, and that listing's failure, once it settles. */
async function listing(responder: Responder, options: Omit<HarnessOptions, 'net'> = {}, profile: Partial<NewProfile> = {}) {
  const h = harness({ net: new ScriptedFetch().push(responder), ...options });
  const created = await addEndpoint(h, profile);
  return { h, failure: h.gateway.listModels(created.id).catch((error: unknown) => error) };
}

describe('structured probe failure metadata', () => {
  it.each([
    { error: { message: 'The key was rejected.' } },
    { error: 'The key was rejected.' },
    { message: 'The key was rejected.' },
  ])('extracts the provider’s own JSON message without translating it: %j', async (body) => {
    const error = await (await listing(() => Response.json(body, { status: 401 }))).failure;
    expect(error).toMatchObject({ kind: 'auth', providerReply: 'The key was rejected.' });
  });

  it.each([400, 401, 403, 404, 429, 500])('keeps a bounded, redacted provider reply separate on HTTP %s', async (status) => {
    const reply = () => new Response(`The provider rejected ${KEY}. ${'detail '.repeat(80)}`, { status });
    const error = await (await listing(reply, { retry: { maxRetries: 0 } })).failure;
    expect(error).toBeInstanceOf(ProviderError);
    const failure = error as ProviderError;
    expect(failure.providerReply).toContain('The provider rejected');
    expect(failure.providerReply).not.toContain(KEY);
    expect(failure.providerReply!.length).toBeLessThanOrEqual(300);
    expect(failure.reason).toBeUndefined();
  });

  it('redacts secrets after extracting a JSON error message', async () => {
    const error = await (await listing(() => Response.json({ error: { message: `Rejected ${KEY}.` } }, { status: 401 }))).failure;
    expect((error as ProviderError).providerReply).toContain('Rejected');
    expect((error as ProviderError).providerReply).not.toContain(KEY);
  });

  it('identifies a model-list connection timeout without parsing its message', async () => {
    const { h, failure } = await listing(() => new Promise<Response>(() => {}), { retry: { maxRetries: 0 }, timeouts: { connectMs: 10 } });
    await flush();
    expect(h.net.calls).toHaveLength(1);
    h.clock.advance(10);
    expect(await failure).toMatchObject({ kind: 'network', reason: 'timeout', providerReply: undefined });
  });

  it('identifies a model-list body deadline and cancels the reader', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"data":[')); },
      cancel() { cancelled = true; },
    });
    const { h, failure } = await listing(() => new Response(body), { retry: { maxRetries: 0 }, timeouts: { totalMs: 10 } });
    await flush();
    h.clock.advance(10);
    expect(await failure).toMatchObject({ kind: 'network', reason: 'timeout', providerReply: undefined });
    expect(cancelled).toBe(true);
  });

  it('marks an unreadable model route independently of an unreachable host or timeout', async () => {
    const anthropic = { preset: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', defaultModel: 'claude-sonnet-5-5' };
    const { failure } = await listing(() => { throw new TypeError('Failed to fetch'); }, { retry: { maxRetries: 0 } }, anthropic);
    expect(await failure).toMatchObject({ kind: 'network', reason: 'model-list-unreadable', providerReply: undefined });
  });
});
