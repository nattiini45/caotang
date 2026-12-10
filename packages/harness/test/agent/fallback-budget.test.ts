/**
 * A route's fallbacks and the turn's budget (agent-harness §7.1, provider-gateway §6): a bounded call must not spend against only
 * the primary's reservation. Before a fallback's request opens, the attempt that just ended is counted as spend and the next
 * destination's own worst case — its output cap and its price — takes the call's place; a destination whose worst case passes a cap
 * is refused there, before anything is sent to it.
 */

import { describe, expect, it } from 'vitest';
import { createManualClock, type Gateway, type NewProfile } from '@caotang/gateway';

import { createBudgetMeter } from '../../src/index.js';
import { endpointProfile, fallbackRoute, type FallbackRoute } from './gateway.js';
import { limited, textReply } from './http.js';
import { sessionFixture } from './session.js';

const answer = (): Response => textReply('Answered by the fallback.', { promptTokens: 30, completionTokens: 6 });

const routed = (primary: NewProfile, fallback: NewProfile, replies: (() => Response)[]): Promise<FallbackRoute> =>
  fallbackRoute(primary, fallback, { replies, otherwise: answer });

async function sessionFor(gateway: Gateway, limits: Parameters<typeof createBudgetMeter>[0]) {
  const meter = createBudgetMeter(limits, { clock: createManualClock(1_000_000) });
  const { session } = await sessionFixture({ gateway, session: { meter, role: 'chat', sessionId: 'fallback-budget' } });
  return { session, meter };
}

const endpoint = (name: string, host: string, price: { prompt: number; completion: number }, maxOutputTokens: number): NewProfile =>
  endpointProfile(name, host, { maxOutputTokens, pricePer1k: price });

describe('a fallback is admitted on its own worst case (provider-gateway §6)', () => {
  it('reserves and sends the fallback at its own, tighter cap, with the primary’s attempt counted as spend', async () => {
    // The fallback's row sends a much smaller cap than the primary's, so its reservation is the smaller of the two.
    const route = await routed(endpoint('Primary', 'a.example', { prompt: 0.01, completion: 0.01 }, 16_384), endpoint('Second', 'b.example', { prompt: 0.01, completion: 0.01 }, 2_048), [limited, answer]);
    const { session, meter } = await sessionFor(route.gateway, {});

    const report = await session.submit('Say hello.');
    expect(report.status).toBe('replied');
    // The move happened, and the fallback's own cap went out on the wire rather than the primary's.
    expect(route.calls.map((call) => call.host)).toEqual(['a.example', 'b.example']);
    expect(route.calls[1]?.body['max_tokens']).toBe(2_048);
    // Both attempts are spend: the fallback answered with 30 prompt tokens, so anything past that is the prompt the primary was
    // sent before the route moved. One model call, and one admission per destination.
    expect(meter.spend().modelCalls).toBe(1);
    expect(meter.spend().promptTokens).toBeGreaterThan(1_000);
  });

  it('refuses the fallback before it is sent when its own price would pass the turn’s cost limit', async () => {
    // The primary is cheap enough for the limit; the fallback costs a hundred times more per token.
    const route = await routed(endpoint('Primary', 'a.example', { prompt: 0.001, completion: 0.001 }, 4_096), endpoint('Second', 'b.example', { prompt: 1, completion: 1 }, 4_096), [limited, answer]);
    const { session } = await sessionFor(route.gateway, { maxCostUsd: 0.5 });

    const report = await session.submit('Say hello.');
    expect(report.status).toBe('failed');
    expect(report.budgetStop).toMatchObject({ dimension: 'cost' });
    // The fallback was never sent to: the refusal landed at the route's admission, not at its send.
    expect(route.calls.map((call) => call.host)).toEqual(['a.example']);
    expect(report.modelCalls).toBe(1);
  });
});
