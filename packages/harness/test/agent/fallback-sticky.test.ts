/**
 * A role's fallback sticks within one turn (agent-harness §7.1, provider-gateway §6): once a turn's request under a role has moved to
 * a fallback, that role's later requests in the same turn start there — the answer it gave is not abandoned one call later, and a
 * destination that fails again leaves the rest of the route behind it. The turn is the memory's whole life: the next turn starts at
 * the role's primary again, a route the writer changed mid-turn wins over the memory, and a remembered destination is admitted on its
 * own worst case exactly as it is when the route moves there.
 */

import { describe, expect, it } from 'vitest';
import { createManualClock, type Gateway, type NewProfile } from '@caotang/gateway';

import { createBudgetMeter, type AgentEvent, type AgentSession, type BudgetMeter } from '../../src/index.js';
import { STORM } from '../fixtures.js';
import { endpointProfile, fallbackRoute, type FallbackRoute } from './gateway.js';
import { limited, textReply } from './http.js';
import { sessionFixture } from './session.js';

const usage = (promptTokens: number) => ({ promptTokens, completionTokens: 6 });

/** A planner reply that ends the turn: the route answered in words. */
const answering = (text: string, promptTokens = 30) => (): Response => textReply(JSON.stringify({ reply: text }), usage(promptTokens));

/** A planner reply that reads one document, which makes the turn ask again with what it read. */
const reading = (doc: string, promptTokens = 30) => (): Response =>
  textReply(JSON.stringify({ steps: [{ tool: 'doc.read', params: { doc }, expect: 'The document is read' }] }), usage(promptTokens));

type Route = FallbackRoute;

const routed = (primary: NewProfile, fallback: NewProfile, replies: (() => Response)[], onCall?: (index: number, route: Route) => void): Promise<Route> =>
  fallbackRoute(primary, fallback, { replies, otherwise: answering('Answered.'), ...(onCall === undefined ? {} : { onCall }) });

type MeterEvent = Extract<AgentEvent, { type: 'context-meter' }>;

async function sessionFor(
  base: Gateway,
  limits: Parameters<typeof createBudgetMeter>[0] = {},
  windows?: (profileId: string | undefined) => number | undefined,
): Promise<{ session: AgentSession; meter: BudgetMeter; meters: MeterEvent[] }> {
  const meter = createBudgetMeter(limits, { clock: createManualClock(1_000_000) });
  const meters: MeterEvent[] = [];
  // The planner answers in the JSON plan here rather than on the wire: the sticky rule is the same either way, and a scripted plan is
  // what makes a turn ask a second question.
  const gateway: Gateway = {
    ...base,
    modelCaps: (...args: Parameters<typeof base.modelCaps>) => ({ ...base.modelCaps(...args), tools: false }),
    modelLimits: (...args: Parameters<typeof base.modelLimits>) => {
      const found = base.modelLimits(...args);
      const window = windows?.(args[0]);
      return window === undefined ? found : { ...found, contextWindow: window };
    },
  };
  const emit = (event: AgentEvent): void => {
    if (event.type === 'context-meter') meters.push(event);
  };
  const { session } = await sessionFixture({ gateway, session: { emit, meter, role: 'chat', sessionId: 'fallback-sticky' } });
  return { session, meter, meters };
}

const endpoint = (name: string, host: string, price: { prompt: number; completion: number }, maxOutputTokens: number): NewProfile =>
  endpointProfile(name, host, { maxOutputTokens, pricePer1k: price });

const hostsOf = (route: Route): string[] => route.hosts();

describe('a fallback sticks within one turn (provider-gateway §6)', () => {
  it('starts the turn’s later requests at the fallback that answered, without trying the primary again', async () => {
    // One turn, three requests: the primary is rate-limited, the fallback's reply is cut off at its cap, so the turn asks again. That
    // third request must start at the fallback — the provider that just answered it — rather than going back to the failing primary.
    const route = await routed(endpoint('Primary', 'a.example', { prompt: 0.01, completion: 0.01 }, 4_096), endpoint('Second', 'b.example', { prompt: 0.01, completion: 0.01 }, 2_048), [limited, reading(STORM), answering('Answered by the fallback.')]);
    const { session } = await sessionFor(route.gateway);

    const report = await session.submit('Say hello.');
    expect(report.status).toBe('replied');
    expect(hostsOf(route)).toEqual(['a.example', 'b.example', 'b.example']);
  });

  it('starts the next turn at the role’s primary again', async () => {
    // The memory is the turn's, so the turn after it resolves the route from the top: a primary that answers again is used again.
    const route = await routed(endpoint('Primary', 'a.example', { prompt: 0.01, completion: 0.01 }, 4_096), endpoint('Second', 'b.example', { prompt: 0.01, completion: 0.01 }, 2_048), [limited, answering('Answered by the fallback.'), answering('Answered by the primary.')]);
    const { session } = await sessionFor(route.gateway);

    expect((await session.submit('Say hello.')).status).toBe('replied');
    expect((await session.submit('Say hello again.')).status).toBe('replied');
    expect(hostsOf(route)).toEqual(['a.example', 'b.example', 'a.example']);
  });

  it('follows the route the writer has now when the remembered destination is gone from it', async () => {
    // The writer empties the role's fallback list while the turn runs: the remembered destination is no longer part of the route, so
    // the turn's next request starts at the role's primary, and nothing is sent to the profile it dropped.
    const route = await routed(
      endpoint('Primary', 'a.example', { prompt: 0.01, completion: 0.01 }, 4_096),
      endpoint('Second', 'b.example', { prompt: 0.01, completion: 0.01 }, 2_048),
      [limited, reading(STORM), answering('Answered by the primary.')],
      (index, state) => { if (index === 1) state.setRoute({ profileId: state.primary.id, model: state.primary.defaultModel }); },
    );
    const { session } = await sessionFor(route.gateway);

    const report = await session.submit('Say hello.');
    expect(report.status).toBe('replied');
    expect(hostsOf(route)).toEqual(['a.example', 'b.example', 'a.example']);
  });

  it('fits and meters a request that starts at the remembered fallback to that fallback’s window', async () => {
    // The fallback is a small local model. The turn's second question is a request the fallback will be sent, so it is fitted to the
    // fallback's window and the panel's meter describes that window — not the primary's, which the request never reaches again.
    const route = await routed(endpoint('Primary', 'a.example', { prompt: 0.01, completion: 0.01 }, 4_096), endpoint('Second', 'b.example', { prompt: 0.01, completion: 0.01 }, 2_048), [limited, reading(STORM), answering('Answered by the fallback.')]);
    const { session, meters } = await sessionFor(route.gateway, {}, (profileId) => (profileId === route.fallback.id ? 16_000 : 200_000));

    const report = await session.submit('Say hello.');
    expect(report.status).toBe('replied');
    expect(meters.map((event) => event.meter.windowTokens)).toEqual([200_000, 16_000]);
  });

  it('refuses a request that cannot fit the remembered fallback’s window, naming that window', async () => {
    // The fallback's window is too small for the turn's next question. It is never sent there: the turn stops on the window the
    // request would actually have arrived with, which is the fallback's — read from the primary's, the fit would have passed it.
    const route = await routed(endpoint('Primary', 'a.example', { prompt: 0.01, completion: 0.01 }, 4_096), endpoint('Second', 'b.example', { prompt: 0.01, completion: 0.01 }, 2_048), [limited, reading(STORM), answering('never sent')]);
    const { session } = await sessionFor(route.gateway, {}, (profileId) => (profileId === route.fallback.id ? 8_000 : 200_000));

    const report = await session.submit('Say hello.');
    expect(report.status).toBe('failed');
    expect(report.askBack?.reason).toContain('8000');
    expect(hostsOf(route)).toEqual(['a.example', 'b.example']);
  });

  it('admits a request that starts at the remembered fallback on that fallback’s own worst case', async () => {
    // The fallback is far more expensive per token than the primary. Once the turn's spend is nearly at its limit, the fallback's own
    // worst case passes the limit and the request is refused before it is sent; sized against the primary instead, it would have been
    // sent, so the refusal is the proof the opening reservation followed the memory.
    const route = await routed(endpoint('Primary', 'a.example', { prompt: 0.0001, completion: 0.0001 }, 4_096), endpoint('Second', 'b.example', { prompt: 0.05, completion: 0.05 }, 2_048), [limited, reading(STORM, 4_000), answering('never sent')]);
    const { session } = await sessionFor(route.gateway, { maxCostUsd: 0.4 });

    const report = await session.submit('Say hello.');
    expect(report.status).toBe('failed');
    expect(report.budgetStop).toMatchObject({ dimension: 'cost' });
    // The fallback answered once, and the refused request never reached it.
    expect(hostsOf(route)).toEqual(['a.example', 'b.example']);
  });
});
