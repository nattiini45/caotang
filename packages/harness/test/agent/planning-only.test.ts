/**
 * The planning-only call (agent-harness §2): planner request(s) under the session's role and call cap, returning the parsed plan, the
 * refusals or ask-back that ended it, and the ledger's calls and tokens, with no card, no command, no staged draft and no turn.
 */

import { describe, expect, it } from 'vitest';
import type { ChatRequest } from '@caotang/gateway';
import type { MockScript } from '@caotang/gateway/mock';

import { PLANNER_SYSTEM_PREFIX, createAgentPorts, createAgentSession, createContextPort, createHarness, type AgentSession, type PendingCard } from '../../src/index.js';
import { makeState } from '../fixtures.js';
import { mockGateway } from './gateway.js';
import { answer, nativeTranscript, steps, transcript } from './scripts.js';

const INTENT = 'Synopsize the whole act.';
const PLAN = steps({ tool: 'synopsis.fill', params: { docs: ['The Storm'], source: 'text', max_words: 20 }, expect: 'A synopsis' });

async function sessionOver(
  scripts: readonly MockScript[],
  options: { readonly maxModelCalls?: number; readonly caps?: { readonly tools?: boolean } } = {},
) {
  const state = makeState();
  const seen: ChatRequest[] = [];
  const harness = createHarness({ state, ports: createAgentPorts() });
  const gateway = await mockGateway(scripts, undefined, { seen, ...(options.caps === undefined ? {} : options.caps) });
  const cards: PendingCard[] = [];
  const session: AgentSession = createAgentSession({
    harness,
    gateway,
    context: createContextPort({ state: harness.state }),
    decide: async (pending) => {
      cards.push(pending);
      return { action: 'cancel' };
    },
    role: 'background',
    sessionId: 'task_x',
    maxModelCalls: options.maxModelCalls ?? 12,
  });
  return { state, session, harness, gateway, cards, seen };
}

describe('planning with no staging (planOnly)', () => {
  it('returns the parsed plan and the ledger spend with no card, no command, no staged draft and no recorded turn', async () => {
    const { state, session, harness, gateway, cards, seen } = await sessionOver([transcript(INTENT, [PLAN])]);
    const before = JSON.stringify(state.manifest.tree);
    const logged = harness.log.entries().length;

    const result = await session.planOnly(INTENT);

    expect(result.plan?.steps).toMatchObject([{ tool: 'synopsis.fill', params: { docs: ['The Storm'], source: 'text', max_words: 20 }, expect: 'A synopsis' }]);
    expect(result.askBack).toBeUndefined();
    expect(result.refusals).toEqual([]);
    expect(result.stopped).toBe(false);
    expect(result.modelCalls).toBe(1);
    expect(result.tokens.requests).toBe(1);
    expect(cards).toHaveLength(0);
    expect(JSON.stringify(state.manifest.tree)).toBe(before);
    expect(harness.log.entries()).toHaveLength(logged);
    expect(session.reports()).toHaveLength(0);
    // The planner ran under the Background role, and no draft was asked for.
    expect(seen).toHaveLength(1);
    expect(seen[0]?.role).toBe('background');
    expect(seen[0]?.messages[0]?.role === 'system' && String(seen[0].messages[0].content).startsWith(PLANNER_SYSTEM_PREFIX)).toBe(true);
    expect(gateway.ledger.turnTotals('task_x.turn-1').requests).toBe(1);
    expect(result.tokens.promptTokens).toBe(gateway.ledger.turnTotals('task_x.turn-1').promptTokens);
    // No conversation memory of its own: a second call is not shown the first.
    await session.planOnly(INTENT);
    expect(seen[1]?.messages.filter((message) => message.role === 'assistant')).toHaveLength(0);
  });

  it('sends a reply that does not parse back to the model while calls remain and returns the parsed plan', async () => {
    const { session, cards } = await sessionOver([transcript(INTENT, ['not a plan', PLAN])]);
    const result = await session.planOnly(INTENT);
    expect(result.plan?.steps[0]?.tool).toBe('synopsis.fill');
    expect(result.modelCalls).toBe(2);
    expect(result.tokens.requests).toBe(2);
    expect(result.refusals).toEqual([]);
    expect(cards).toHaveLength(0);
  });

  it('returns the refusal and ask-back when the call cap stops a reply that does not parse', async () => {
    const { session, seen } = await sessionOver([transcript(INTENT, ['not a plan', PLAN])], { maxModelCalls: 1 });
    const result = await session.planOnly(INTENT);
    expect(result.plan).toBeUndefined();
    expect(result.refusals).toMatchObject([{ index: 0, tool: 'agent.plan', message: expect.stringContaining('not valid JSON') }]);
    expect(result.askBack?.code).toBe('needs_input');
    expect(result.askBack?.reason).toContain('made 1 model calls without finishing');
    expect(result.modelCalls).toBe(1);
    expect(seen).toHaveLength(1);
  });

  it('returns a plain answer as an ask-back in the model’s words, writing nothing', async () => {
    const { session, state, cards } = await sessionOver([transcript(INTENT, [answer('Nothing to do here.')])]);
    const before = JSON.stringify(state.manifest.tree);
    const result = await session.planOnly(INTENT);
    expect(result.plan).toBeUndefined();
    expect(result.askBack).toMatchObject({ code: 'needs_input', reason: 'Nothing to do here.' });
    expect(result.refusals).toEqual([]);
    expect(result.modelCalls).toBe(1);
    expect(cards).toHaveLength(0);
    expect(JSON.stringify(state.manifest.tree)).toBe(before);
  });

  it('reads a native reply’s tool calls as the plan', async () => {
    const { session } = await sessionOver(
      [nativeTranscript(INTENT, { tool: 'meta.set', params: { targets: [] }, expect: 'x' }, 'Done.')],
      { caps: { tools: true } },
    );
    const result = await session.planOnly(INTENT);
    expect(result.plan?.steps).toMatchObject([{ tool: 'meta.set', params: { targets: [] } }]);
    expect(result.modelCalls).toBe(1);
  });

  it('ends at the writer’s stop without a plan and counts what the ledger counted', async () => {
    const abort = new AbortController();
    abort.abort();
    const { session, seen } = await sessionOver([transcript(INTENT, [PLAN])]);
    const result = await session.planOnly(INTENT, { signal: abort.signal });
    expect(result.stopped).toBe(true);
    expect(result.plan).toBeUndefined();
    expect(result.modelCalls).toBe(0);
    expect(seen).toHaveLength(0);
  });
});
