/**
 * A completion cancelled while it waits for admission (provider-gateway §4) tells the trace observer one metadata-only
 * `queued` event: no request text, no header, no key reveal and no send.
 */

import { describe, expect, it, vi } from 'vitest';
import type { GatewayTraceEvent } from '../src/index.js';
import { addEndpoint, collect, finish, flush, harness, openSse, ScriptedFetch, sseResponse, userMessage } from './helpers.js';

const limit = (n: number) => ({ policy: () => ({ start: n, max: n }) });
const SECRET_HEADER = 'tenant-secret-value-0001';
const BODY = 'Queued prose that must never reach a trace.';

async function setup(net: ScriptedFetch) {
  const events: GatewayTraceEvent[] = [];
  const h = harness({ net, retry: { maxRetries: 0 }, concurrency: limit(1), observe: (event) => events.push(event) });
  const profile = await addEndpoint(h, { customHeaders: { 'x-tenant': SECRET_HEADER } });
  const reveal = vi.spyOn(h.keys, 'revealPayload');
  return { h, events, profile, reveal };
}

function queuedOnly(events: readonly GatewayTraceEvent[], turnId: string) {
  return events.filter((event) => event.type === 'queued' && event.turnId === turnId);
}

describe('a queued completion that never got a slot', () => {
  it('tells a metadata-only cancelled event for a caller abort during a capacity wait', async () => {
    const held = openSse();
    const { h, events, profile, reveal } = await setup(new ScriptedFetch().push(() => held.response));
    const active = h.gateway.completeOnce({ ...userMessage('active'), turnId: 'active' });
    await flush();
    const revealsBefore = reveal.mock.calls.length;
    const abort = new AbortController();
    const beforeSend = vi.fn();
    const stream = collect(h.gateway.complete({ ...userMessage(BODY), turnId: 'queued', callIndex: 2, role: 'chat' }, abort.signal, beforeSend));
    await flush();
    h.clock.advance(250);
    abort.abort();
    expect((await stream).chunks).toEqual([{ finishReason: 'error', usage: { promptTokens: 0, completionTokens: 0 } }]);
    const queued = queuedOnly(events, 'queued');
    expect(queued).toEqual([{
      type: 'queued', id: expect.any(Number), profileId: profile.id, model: expect.any(String), role: 'chat', turnId: 'queued', callIndex: 2,
      outcome: 'cancelled', waitedMs: 250, at: expect.any(Number),
    }]);
    expect(events.filter((event) => event.type !== 'queued' && 'id' in event && event.id === queued[0]?.id)).toEqual([]);
    expect(JSON.stringify(events)).not.toContain(BODY);
    expect(JSON.stringify(events)).not.toContain(SECRET_HEADER);
    expect(reveal.mock.calls.length).toBe(revealsBefore);
    expect(beforeSend).not.toHaveBeenCalled();
    expect(h.gateway.ledger.turnTotals('queued').requests).toBe(0);
    held.event(finish('stop'));
    held.close();
    await active;
    expect(h.net.calls).toHaveLength(1);
    expect(h.gateway.requestLog.entries()).toHaveLength(1);
    expect(h.clock.pending).toBe(0);
  });

  it('tells an abandoned event, distinct from a caller abort, for an iterator return during a shared pause', async () => {
    const net = new ScriptedFetch().push(() => new Response('Slow down', { status: 429, headers: { 'retry-after': '2' } }), () => sseResponse([finish('stop'), '[DONE]']));
    const { h, events, profile, reveal } = await setup(net);
    await expect(h.gateway.completeOnce(userMessage('limited'))).rejects.toMatchObject({ kind: 'rate_limit' });
    const revealsBefore = reveal.mock.calls.length;
    const iterator = h.gateway.complete({ ...userMessage(BODY), turnId: 'paused' })[Symbol.asyncIterator]();
    const pending = iterator.next();
    await flush();
    h.clock.advance(500);
    const closed = iterator.return?.();
    await flush();
    await closed;
    await pending;
    expect(queuedOnly(events, 'paused')).toEqual([{
      type: 'queued', id: expect.any(Number), profileId: profile.id, model: expect.any(String), turnId: 'paused', outcome: 'abandoned', waitedMs: 500, at: expect.any(Number),
    }]);
    expect(JSON.stringify(events)).not.toContain(BODY);
    expect(JSON.stringify(events)).not.toContain(SECRET_HEADER);
    expect(reveal.mock.calls.length).toBe(revealsBefore);
    expect(net.calls).toHaveLength(1);
    expect(h.gateway.ledger.turnTotals('paused').requests).toBe(0);
    expect(h.clock.pending).toBe(0);
  });

  it('tells a cancelled event for a caller abort during a shared pause, and a throwing observer changes nothing', async () => {
    const net = new ScriptedFetch().push(() => new Response('Slow down', { status: 429, headers: { 'retry-after': '2' } }));
    const h = harness({ net, retry: { maxRetries: 0 }, concurrency: limit(1), observe: () => { throw new Error('observer broke'); } });
    await addEndpoint(h, { customHeaders: { 'x-tenant': SECRET_HEADER } });
    await expect(h.gateway.completeOnce(userMessage('limited'))).rejects.toMatchObject({ kind: 'rate_limit' });
    const abort = new AbortController();
    const stream = collect(h.gateway.complete({ ...userMessage(BODY), turnId: 'paused-abort' }, abort.signal));
    await flush();
    abort.abort();
    expect(await stream).toEqual({ chunks: [{ finishReason: 'error', usage: { promptTokens: 0, completionTokens: 0 } }] });
    expect(net.calls).toHaveLength(1);
    expect(h.clock.pending).toBe(0);
  });

  it('tells nothing for a private payload', async () => {
    const held = openSse();
    const { h, events } = await setup(new ScriptedFetch().push(() => held.response));
    const active = h.gateway.completeOnce({ ...userMessage('active'), turnId: 'active' });
    await flush();
    const abort = new AbortController();
    const stream = collect(h.gateway.complete({ ...userMessage(BODY), turnId: 'private', role: 'background', privatePayload: true }, abort.signal));
    await flush();
    abort.abort();
    await stream;
    expect(queuedOnly(events, 'private')).toEqual([]);
    held.event(finish('stop'));
    held.close();
    await active;
  });
});

