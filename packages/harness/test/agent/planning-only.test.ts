/**
 * The planning-only call (agent-harness §2): planner request(s) under the session's role and call cap, returning the parsed plan, the
 * refusals or ask-back that ended it, and the ledger's calls and tokens, with no card, no command, no staged draft and no turn.
 */

import { describe, expect, it } from 'vitest';
import { textOf, type ChatRequest } from '@caotang/gateway';
import { isPlannerCall, userTextOf, type MockScript } from '@caotang/gateway/mock';

import { createBudgetMeter, type BudgetMeter } from '../../src/agent/budget.js';
import { PLANNER_SYSTEM_PREFIX, createAgentPorts, createAgentSession, createContextPort, createHarness, type AgentSession, type PendingCard } from '../../src/index.js';
import { makeState } from '../fixtures.js';
import { isNativePlanner, mockGateway } from './gateway.js';
import { answer, nativeTranscript, steps, transcript } from './scripts.js';

const INTENT = 'Synopsize the whole act.';
const PLAN = steps({ tool: 'synopsis.fill', params: { docs: ['The Storm'], source: 'text', max_words: 20 }, expect: 'A synopsis' });

async function sessionOver(
  scripts: readonly MockScript[],
  options: { readonly maxModelCalls?: number; readonly caps?: { readonly tools?: boolean }; readonly meter?: BudgetMeter } = {},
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
    ...(options.meter === undefined ? {} : { meter: options.meter }),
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
      [nativeTranscript(INTENT, { tool: 'meta.set', params: { targets: [] } }, 'Done.')],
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

  it('reports a passed deadline as the run’s limit, not as the writer’s stop', async () => {
    const meter = createBudgetMeter({ deadline: Date.now() - 1 });
    const { session, seen } = await sessionOver([transcript(INTENT, [PLAN])], { meter });
    const result = await session.planOnly(INTENT);
    meter.dispose();
    expect(result.plan).toBeUndefined();
    expect(result.stopped).toBe(false);
    expect(result.refusals).toEqual([]);
    expect(result.askBack).toMatchObject({ code: 'budget_exhausted', reason: 'the run’s deadline passed, so it stopped' });
    expect(result.modelCalls).toBe(0);
    expect(seen).toHaveLength(0);
  });

  it('answers a refused native call before the retry, so the next request is a valid tool conversation', async () => {
    const script: MockScript = {
      match: (req) => isNativePlanner(req),
      respond: (req) => (req.messages.filter((message) => message.role === 'assistant').length === 0
        ? { content: '', toolCalls: [{ id: 'call_bad', name: 'meta.set', argumentsJson: '{"targets":' }] }
        : { content: '', toolCalls: [{ id: 'call_good', name: 'meta.set', argumentsJson: JSON.stringify({ targets: [] }) }] }),
    };
    const { session, seen } = await sessionOver([script], { caps: { tools: true } });
    const result = await session.planOnly(INTENT);
    expect(result.plan?.steps).toMatchObject([{ tool: 'meta.set', params: { targets: [] } }]);
    expect(result.modelCalls).toBe(2);
    const second = seen[1]!;
    const at = second.messages.findIndex((message) => message.role === 'assistant');
    const after = second.messages.slice(at + 1);
    expect(after.map((message) => message.role)).toEqual(['tool', 'user']);
    expect(after[0]).toMatchObject({ role: 'tool', toolCallId: 'call_bad', isError: true });
    expect(textOf(after[0]?.content ?? '')).toContain('ok":false');
  });

  it('answers every native call of a refused over-bound plan before the retry', async () => {
    const tooMany = Array.from({ length: 31 }, (_, index) => ({ id: `call_many_${index}`, name: 'meta.set', argumentsJson: '{}' }));
    const script: MockScript = {
      match: (req) => isNativePlanner(req),
      respond: (req) => (req.messages.filter((message) => message.role === 'assistant').length === 0
        ? { content: 'Too many steps.', toolCalls: tooMany }
        : { content: '', toolCalls: [{ id: 'call_good', name: 'meta.set', argumentsJson: JSON.stringify({ targets: [] }) }] }),
    };
    const { session, seen } = await sessionOver([script], { caps: { tools: true } });
    const result = await session.planOnly(INTENT);
    expect(result.plan?.steps).toMatchObject([{ tool: 'meta.set', params: { targets: [] } }]);
    expect(result.modelCalls).toBe(2);
    const second = seen[1]!;
    const at = second.messages.findIndex((message) => message.role === 'assistant');
    const after = second.messages.slice(at + 1);
    expect(after.map((message) => message.role)).toEqual([...tooMany.map(() => 'tool'), 'user']);
    expect(after.slice(0, tooMany.length).map((message) => (message as { toolCallId?: string }).toolCallId)).toEqual(tooMany.map((call) => call.id));
    expect(after.slice(0, tooMany.length).every((message) => (message as { isError?: boolean }).isError === true)).toBe(true);
    expect(textOf(after[tooMany.length]?.content ?? '')).toContain('Your steps were refused');
  });

  it('returns the model’s final clarification instead of an earlier parse error', async () => {
    const { session } = await sessionOver([transcript(INTENT, ['not a plan', answer('Which chapter did you mean?')])]);
    const result = await session.planOnly(INTENT);
    expect(result.plan).toBeUndefined();
    expect(result.refusals).toEqual([]);
    expect(result.askBack).toMatchObject({ code: 'needs_input', reason: 'Which chapter did you mean?' });
    expect(result.modelCalls).toBe(2);
  });

  it('clears an earlier refusal for a native clarification and for a provider error that ends planning', async () => {
    const retry: MockScript = {
      match: (req) => isNativePlanner(req),
      respond: (req) => (req.messages.filter((message) => message.role === 'assistant').length === 0
        ? { content: '', toolCalls: [{ id: 'call_bad', name: 'meta.set', argumentsJson: '{"targets":' }] }
        : { content: 'Which scene did you mean?' }),
    };
    const native = await sessionOver([retry], { caps: { tools: true } });
    const clarified = await native.session.planOnly(INTENT);
    expect(clarified.plan).toBeUndefined();
    expect(clarified.refusals).toEqual([]);
    expect(clarified.askBack).toMatchObject({ code: 'needs_input', reason: 'Which scene did you mean?' });
    expect(clarified.modelCalls).toBe(2);

    const failing: MockScript = {
      match: (req) => isPlannerCall(req) && userTextOf(req).includes(`Request: ${INTENT}`),
      respond: (req) => (req.messages.filter((message) => message.role === 'assistant').length === 0
        ? { content: 'not a plan' }
        : { content: '', error: { kind: 'auth', status: 401 } }),
    };
    const provider = await sessionOver([failing]);
    const failed = await provider.session.planOnly(INTENT);
    expect(failed.plan).toBeUndefined();
    expect(failed.refusals).toEqual([]);
    expect(failed.askBack?.reason).toContain('the model call failed');
  });

  it('explains a cut reply that ended planning instead of a parse error, on both wires', async () => {
    const json: MockScript = {
      match: (req) => isPlannerCall(req) && userTextOf(req).includes(`Request: ${INTENT}`),
      respond: () => ({ content: '{"steps": [{"tool": "meta.set"', finishReason: 'length' }),
    };
    const onJson = await sessionOver([json], { maxModelCalls: 1 });
    const jsonResult = await onJson.session.planOnly(INTENT);
    expect(jsonResult.plan).toBeUndefined();
    expect(jsonResult.refusals).toEqual([]);
    expect(jsonResult.askBack?.reason).toContain('cut off');
    expect(jsonResult.modelCalls).toBe(1);

    const native: MockScript = {
      match: (req) => isNativePlanner(req),
      respond: () => ({ content: '', toolCalls: [{ id: 'call_cut', name: 'meta.set', argumentsJson: '{"targets":' }], finishReason: 'length' }),
    };
    const onNative = await sessionOver([native], { maxModelCalls: 1, caps: { tools: true } });
    const nativeResult = await onNative.session.planOnly(INTENT);
    expect(nativeResult.plan).toBeUndefined();
    expect(nativeResult.refusals).toEqual([]);
    expect(nativeResult.askBack?.reason).toContain('cut off');
    expect(nativeResult.modelCalls).toBe(1);
  });

  it('does not return a truncated native plan as complete: it answers the calls as not run and retries or ends on the cut ask-back', async () => {
    const cutScript: MockScript = {
      match: (req) => isNativePlanner(req),
      respond: (req) => (req.messages.filter((message) => message.role === 'assistant').length === 0
        ? { content: '', toolCalls: [{ id: 'call_cut', name: 'meta.set', argumentsJson: JSON.stringify({ targets: [], label: 'cut' }) }], finishReason: 'length' }
        : { content: '', toolCalls: [{ id: 'call_whole', name: 'meta.set', argumentsJson: JSON.stringify({ targets: [], label: 'whole' }) }] }),
    };
    // One call: the cut reply cannot be retried, so it is not returned as a plan.
    const single = await sessionOver([cutScript], { maxModelCalls: 1, caps: { tools: true } });
    const ended = await single.session.planOnly(INTENT);
    expect(ended.plan).toBeUndefined();
    expect(ended.refusals).toEqual([]);
    expect(ended.askBack?.reason).toContain('cut off');
    expect(ended.modelCalls).toBe(1);

    // Two calls: the cut reply's call is answered as not run, and the retry's whole plan is returned.
    const retry = await sessionOver([cutScript], { maxModelCalls: 2, caps: { tools: true } });
    const result = await retry.session.planOnly(INTENT);
    expect(result.plan?.steps).toMatchObject([{ tool: 'meta.set', params: { targets: [], label: 'whole' } }]);
    expect(result.modelCalls).toBe(2);
    const second = retry.seen[1]!;
    const at = second.messages.findIndex((message) => message.role === 'assistant');
    const after = second.messages.slice(at + 1);
    expect(after.map((message) => message.role)).toEqual(['tool', 'user']);
    expect(after[0]).toMatchObject({ role: 'tool', toolCallId: 'call_cut', isError: true });
    expect(textOf(after[0]?.content ?? '')).toContain('cut off');
    expect(textOf(after[1]?.content ?? '')).toContain('was cut off');
  });

  it('treats a native reply cut before any tool call as incomplete, retrying or ending on the cut ask-back', async () => {
    const script: MockScript = {
      match: (req) => isNativePlanner(req),
      respond: (req) => (req.messages.filter((message) => message.role === 'assistant').length === 0
        ? { content: '{"steps": [', finishReason: 'length' }
        : { content: '', toolCalls: [{ id: 'call_ok', name: 'meta.set', argumentsJson: JSON.stringify({ targets: [] }) }] }),
    };
    const single = await sessionOver([script], { maxModelCalls: 1, caps: { tools: true } });
    const ended = await single.session.planOnly(INTENT);
    expect(ended.plan).toBeUndefined();
    expect(ended.refusals).toEqual([]);
    expect(ended.askBack?.reason).toContain('cut off');
    expect(ended.modelCalls).toBe(1);

    const retry = await sessionOver([script], { maxModelCalls: 2, caps: { tools: true } });
    const result = await retry.session.planOnly(INTENT);
    expect(result.plan?.steps).toMatchObject([{ tool: 'meta.set', params: { targets: [] } }]);
    expect(result.modelCalls).toBe(2);
    expect(textOf(retry.seen[1]!.messages.at(-1)!.content)).toContain('cut off');
  });

  it('applies the single cut retry before validation, for malformed calls and for an over-bound plan', async () => {
    // Two consecutive cut replies whose first call's arguments are malformed and whose last call is well formed.
    const malformedCut: MockScript = {
      match: (req) => isNativePlanner(req),
      respond: (req) => {
        const n = req.messages.filter((message) => message.role === 'assistant').length;
        return {
          content: '',
          toolCalls: [
            { id: `call_bad_${n}`, name: 'meta.set', argumentsJson: '{"targets":' },
            { id: `call_ok_${n}`, name: 'meta.set', argumentsJson: JSON.stringify({ targets: [] }) },
          ],
          finishReason: 'length',
        };
      },
    };
    const malformed = await sessionOver([malformedCut], { maxModelCalls: 6, caps: { tools: true } });
    const malformedResult = await malformed.session.planOnly(INTENT);
    expect(malformed.seen).toHaveLength(2);
    expect(malformedResult.plan).toBeUndefined();
    expect(malformedResult.modelCalls).toBe(2);
    expect(malformedResult.refusals).toEqual([]);
    expect(malformedResult.askBack?.reason).toContain('cut off');
    // Every call of the cut reply is answered before the feedback, and no third request is sent.
    const second = malformed.seen[1]!;
    const at = second.messages.findIndex((message) => message.role === 'assistant');
    expect(second.messages.slice(at + 1).map((message) => message.role)).toEqual(['tool', 'tool', 'user']);

    // Two consecutive cut replies with more than 30 valid steps: the same single retry, no third request.
    const tooManyCut: MockScript = {
      match: (req) => isNativePlanner(req),
      respond: (req) => {
        const n = req.messages.filter((message) => message.role === 'assistant').length;
        return {
          content: '',
          toolCalls: Array.from({ length: 31 }, (_, index) => ({ id: `call_${n}_${index}`, name: 'meta.set', argumentsJson: '{}' })),
          finishReason: 'length',
        };
      },
    };
    const overBound = await sessionOver([tooManyCut], { maxModelCalls: 6, caps: { tools: true } });
    const overBoundResult = await overBound.session.planOnly(INTENT);
    expect(overBound.seen).toHaveLength(2);
    expect(overBoundResult.plan).toBeUndefined();
    expect(overBoundResult.modelCalls).toBe(2);
    expect(overBoundResult.refusals).toEqual([]);
    expect(overBoundResult.askBack?.reason).toContain('cut off');
    const overSecond = overBound.seen[1]!;
    const overAt = overSecond.messages.findIndex((message) => message.role === 'assistant');
    expect(overSecond.messages.slice(overAt + 1).filter((message) => message.role === 'tool')).toHaveLength(31);
  });
});
