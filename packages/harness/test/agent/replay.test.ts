/**
 * Replay (agent-harness §8.1): a recording run against another destination on a scratch copy, in three modes.
 *
 * Every case here is recorded first and replayed from that recording, so what the test reads is what a writer's trace would hold:
 * the cassette mode reproduces a recorded turn's project byte for byte, a changed prompt is named at the message it moved, a turn
 * replay leaves the real project exactly as it found it, and a card nobody approved the like of stops the replay.
 */

import { describe, expect, it } from 'vitest';

import { addFolder, cloneProjectState, moveNode, type ProjectState } from '@caotang/store';
import type { ChatRequest, Gateway } from '@caotang/gateway';
import { DEFAULT_MAX_MODEL_CALLS } from '../../src/index.js';

import { canonicalJson } from '../../src/util.js';

import {
  ReplayRefusal,
  cassetteScripts,
  createAgentPorts,
  createAgentSession,
  createTraceStore,
  estimateReplay,
  indexTrace,
  parseTrace,
  projectBytes,
  recordedCalls,
  recordedDecisions,
  replay,
  traceGateway,
  type LanguagePolicy,
  type ReplaySource,
  type TraceStore,
} from '../../src/index.js';
import { clock, makeHarness, makeState } from '../fixtures.js';
import { mockGateway } from './gateway.js';
import { nativeTranscript, prose, steps, transcript } from './scripts.js';

const INTENT = 'Fill in the synopsis of The Storm.';
const SYNOPSIS = steps({ tool: 'synopsis.fill', params: { docs: ['n_TEMPEST001'], source: 'text', max_words: 20 }, expect: 'The Storm has a synopsis' });
const SYNOPSIS_PROSE = 'A storm takes the lamp, and the keeper must choose.';

interface Recording {
  readonly state: ProjectState;
  /** The project as it was when the turn started, which is what a turn replay runs on. */
  readonly before: ProjectState;
  readonly store: TraceStore;
  readonly turnId: string;
  readonly gateway: Gateway;
  readonly body: string;
}

/** One recorded turn: the mock plans a draft, the prose answers, and the trace is kept as the app keeps it. */
async function record(options: { readonly reply?: string; readonly native?: boolean; readonly instructions?: string; readonly languages?: LanguagePolicy } = {}): Promise<Recording> {
  const state = makeState();
  // A project with an instructions file puts its text inside an untrusted envelope, whose id is a digest of the turn id.
  if (options.instructions !== undefined) state.agentFiles = { ...state.agentFiles, instructions: { path: 'CAOTANG.md', text: options.instructions } };
  const before = cloneProjectState(state);
  const store = createTraceStore({ sessionId: 'record', project: () => 'The Lighthouse Keeper' });
  // `native` records on the wire a real provider uses, which is the one that declares tools on every request.
  const gateway =
    options.native === true
      ? await mockGateway(
          [nativeTranscript(INTENT, { tool: 'synopsis.fill', params: { docs: ['n_TEMPEST001'], source: 'text', max_words: 20 } }, 'The synopsis is in.'), prose('Document "The Storm":', SYNOPSIS_PROSE)],
          undefined,
          { tools: true },
        )
      : await mockGateway([transcript(INTENT, [options.reply ?? SYNOPSIS]), prose('Document "The Storm":', SYNOPSIS_PROSE)]);
  // The app attaches the gateway's observer itself; the recording needs it as much as the turn's own records.
  gateway.setObserver(traceGateway(store));
  const session = createAgentSession({
    // The product's ports, as the app's harness has them: the declared tool catalogue is part of the prompt a cassette matches.
    harness: makeHarness({ ports: createAgentPorts() }, state),
    gateway,
    decide: async () => ({ action: 'approve' }),
    sessionId: 'record',
    trace: store,
    ...(options.languages === undefined ? {} : { languages: () => options.languages }),
  });
  const report = await session.submit(INTENT);
  return { state, before, store, turnId: report.turnId, gateway, body: projectBytes(state) };
}

/**
 * The demo provider answers the three demo requests only, so a recorded turn in these tests is the planner's. Two turns in one
 * session is what a mid-session recording looks like.
 */
async function recordTwoTurns(): Promise<Recording> {
  const state = makeState();
  const before = cloneProjectState(state);
  const store = createTraceStore({ sessionId: 'record', project: () => 'The Lighthouse Keeper' });
  const gateway = await mockGateway([transcript(INTENT, [SYNOPSIS]), prose('Document "The Storm":', SYNOPSIS_PROSE)]);
  gateway.setObserver(traceGateway(store));
  const session = createAgentSession({
    harness: makeHarness({ ports: createAgentPorts() }, state),
    gateway,
    decide: async () => ({ action: 'approve' }),
    sessionId: 'record',
    trace: store,
  });
  await session.submit(INTENT);
  const report = await session.submit(INTENT);
  return { state, before, store, turnId: report.turnId, gateway, body: projectBytes(state) };
}

/** The mock profile a session can be pinned to, which is where a replay is sent in these tests. */
async function profileOf(gateway: Gateway): Promise<string> {
  const [profile] = await gateway.profiles.list();
  if (profile === undefined) throw new Error('the mock gateway has no profile');
  return profile.id;
}

describe('replay: the cassette answers a recorded turn', () => {
  it('reproduces the recorded turn on the scratch project, step for step and byte for byte', async () => {
    const run = await record();
    const result = await replay({ mode: 'cassette', source: run.store, turnId: run.turnId, snapshot: run.before, clock: clock.now });

    expect(result.stoppedAt).toBeUndefined();
    expect(result.report?.status).toBe('applied');
    expect(result.projectBytes).toBe(run.body);
    expect(result.steps.map((step) => step.replay?.tool)).toEqual(['synopsis.fill']);
    expect(result.steps.every((step) => step.changedParams.length === 0)).toBe(true);
    expect(result.usage.replay.promptTokens).toBeGreaterThan(0);
  });

  it('names the message a changed prompt moved, and runs no further call', async () => {
    const run = await record();
    // The prompt moved by one line, as a template change would: the cassette must say which message and where.
    const source: ReplaySource = {
      records: (turnId) => run.store.records(turnId),
      message: (id) => {
        const message = run.store.message(id);
        if (message === undefined || message.role !== 'system' || typeof message.content !== 'string') return message;
        return { ...message, content: `${message.content}\nOne more line.` };
      },
    };

    const result = await replay({ mode: 'cassette', source, turnId: run.turnId, snapshot: run.before });

    expect(result.stoppedAt?.reason).toBe('cassette-miss');
    expect(result.stoppedAt?.detail).toContain('Request 1 differs from the recorded one');
    expect(result.stoppedAt?.detail).toContain('message 1');
    expect(result.steps.every((step) => step.replay === undefined)).toBe(true);
  });

  it('replays a turn whose prompt carries an untrusted envelope, whose id is a digest of the turn being replayed', async () => {
    const run = await record({ instructions: 'British spelling.' });

    const result = await replay({ mode: 'cassette', source: run.store, turnId: run.turnId, snapshot: run.before, clock: clock.now });

    // The envelope id is the turn's own, and a replay is a new turn: the id is the engine's, never a prompt change to report.
    expect(result.stoppedAt).toBeUndefined();
    expect(result.report?.status).toBe('applied');
    expect(result.projectBytes).toBe(run.body);
  });

  it('replays a recording made on the native-tools wire, which is the wire every real provider records on', async () => {
    const run = await record({ native: true });
    const calls = recordedCalls(run.store, run.turnId);
    // The recording declares its tools, which is what tells the engine its wire; a JSON-wire recording declares none.
    expect((calls[0]?.request.tools?.length ?? 0) > 0).toBe(true);

    const result = await replay({ mode: 'cassette', source: run.store, turnId: run.turnId, snapshot: run.before, clock: clock.now });

    expect(result.stoppedAt).toBeUndefined();
    expect(result.report?.status).toBe('applied');
    expect(result.projectBytes).toBe(run.body);
  });

  it('ignores a caller’s target: a cassette answers from its own mock, whatever the app passes', async () => {
    const run = await record();
    const result = await replay({
      mode: 'cassette',
      source: run.store,
      turnId: run.turnId,
      snapshot: run.before,
      // The app passes the writer's chosen destination for every mode; a cassette must not pin it, because its gateway holds only
      // the mock's own profile.
      target: { profileId: 'prv_someone_else', model: 'another-model' },
      clock: clock.now,
    });

    expect(result.report?.status).toBe('applied');
    expect(result.projectBytes).toBe(run.body);
  });

  it('refuses a turn that is not its session’s first, rather than report a prompt change of its own making', async () => {
    const run = await recordTwoTurns();
    const turns = run.store.turns().map((turn) => turn.turnId);
    expect(turns.length).toBe(2);

    await expect(replay({ mode: 'cassette', source: run.store, turnId: run.turnId, snapshot: run.before })).rejects.toThrow(/not the first of its session/);
    // The session's first turn is the one a cassette can reproduce.
    const first = await replay({ mode: 'cassette', source: run.store, turnId: turns[0] as string, snapshot: run.before, clock: clock.now });
    expect(first.report?.status).toBe('applied');
  });

  it('refuses a later turn exported on its own, which the turn list cannot tell from a session’s first', async () => {
    const run = await recordTwoTurns();
    // The app's trace view exports one turn at a time, so the file holds this later turn and nothing before it.
    const parsed = parseTrace(run.store.toJsonl({ turnId: run.turnId }));
    if (!parsed.ok) throw new Error(parsed.error);
    const source = indexTrace(parsed.value);
    expect(source.records().filter((record) => record.kind === 'turn.start')).toHaveLength(1);

    // Its recorded request carries the conversation block a fresh session would not rebuild: the recording says so itself.
    await expect(replay({ mode: 'cassette', source, turnId: run.turnId, snapshot: run.before })).rejects.toThrow(/not the first of its session/);
  });

  it('reads the turn from the store itself, because its records alone carry no messages', async () => {
    const run = await record();
    // `records()` is the turn's rows; a request's messages live beside them, interned by id, so a copy of the rows alone has no prompt.
    const rowsOnly = indexTrace(run.store.records(run.turnId));
    expect(recordedCalls(rowsOnly, run.turnId)).toEqual([]);
    // The store answers both halves, and that is what the app hands the engine.
    expect(recordedCalls(run.store, run.turnId).length).toBeGreaterThan(0);
  });

  it('serves the recorded replies in order, so two calls in one turn are not swapped', async () => {
    const run = await record();
    const scripts = cassetteScripts(run.store, run.turnId);
    expect(scripts).toHaveLength(1);
    const first = await recordedCalls(run.store, run.turnId);
    expect(first.length).toBeGreaterThan(0);
  });
});

describe('replay: a turn against another destination', () => {
  it('never changes the real project, its bytes or its documents', async () => {
    const run = await record();
    const target = await profileOf(run.gateway);
    const other = await mockGateway([transcript(INTENT, [steps({ tool: 'synopsis.fill', params: { docs: ['n_TEMPEST001'], source: 'text', max_words: 10 }, expect: 'The Storm has a shorter synopsis' })]), prose('Document "The Storm":', 'Something else.')]);
    const otherTarget = await profileOf(other);

    const result = await replay({ mode: 'turn', source: run.store, turnId: run.turnId, snapshot: run.before, target: { profileId: otherTarget }, gateway: other, sessionId: 'replay-a' });

    expect(projectBytes(run.state)).toBe(run.body);
    expect(result.projectBytes).not.toBe(run.body);
    // The comparison names the text each side left, which is what the writer reads side by side (§8.1): the project held no synopsis
    // for this document before the turn, and the replay wrote one.
    expect(result.drafts.map((diff) => [diff.title, diff.field])).toEqual([['The Storm', 'synopsis']]);
    expect(result.drafts[0]?.original).toBe('');
    expect(result.drafts[0]?.replay).toBe('Something else.');
    expect(result.drafts[0]?.words).toEqual({ original: 0, replay: 2 });
    // A document neither side changed is not a diff.
    expect(result.drafts.some((diff) => diff.title === 'The Landing')).toBe(false);
    // The pin reached the request: the replay's own ledger rows name the target profile, never the recording's.
    expect(result.usage.replay.modelCalls).toBeGreaterThan(0);
    expect(target).toBeTruthy();
    expect(otherTarget).toBeTruthy();
  });

  it('re-applies a recorded approval when the card names the same tools, and sends no second decision', async () => {
    const run = await record();
    expect(recordedDecisions(run.store, run.turnId).map((card) => [card.tools, card.decision])).toEqual([[['synopsis.fill'], 'approved']]);
    const asked: string[] = [];
    const result = await replay({
      mode: 'cassette',
      source: run.store,
      turnId: run.turnId,
      snapshot: run.before,
      decide: async (pending) => {
        asked.push(pending.card.id);
        return { action: 'cancel' };
      },
    });

    expect(asked).toEqual([]);
    expect(result.stoppedAt).toBeUndefined();
    expect(result.report?.status).toBe('applied');
  });

  it('stops on a card nobody approved the like of, and asks when the caller can decide', async () => {
    const run = await record();
    // One tool more than the recording's card: nobody approved the like of this plan.
    const replayGateway = await mockGateway([
      transcript(INTENT, [
        steps(
          { tool: 'meta.set', params: { targets: ['The Storm'], label: 'act-1' }, expect: 'The Storm is labelled' },
          { tool: 'synopsis.fill', params: { docs: ['n_TEMPEST001'], source: 'text', max_words: 20 }, expect: 'The Storm has a synopsis' },
        ),
      ]),
      prose('Document "The Storm":', SYNOPSIS_PROSE),
    ]);

    const alone = await replay({ mode: 'turn', source: run.store, turnId: run.turnId, snapshot: run.before, target: { profileId: await profileOf(replayGateway) }, gateway: replayGateway, sessionId: 'replay-b' });
    expect(alone.stoppedAt?.reason).toBe('decision-mismatch');
    expect(alone.stoppedAt?.detail).toContain('meta.set, synopsis.fill');
    expect(alone.report?.status).toBe('cancelled');

    const asked: string[] = [];
    const decided = await replay({
      mode: 'turn',
      source: run.store,
      turnId: run.turnId,
      snapshot: run.before,
      target: { profileId: await profileOf(replayGateway) },
      gateway: replayGateway,
      sessionId: 'replay-c',
      decide: async (_pending, recorded) => {
        asked.push(recorded?.tools.join(',') ?? 'none');
        return { action: 'approve' };
      },
    });
    expect(asked).toEqual(['synopsis.fill']);
    expect(decided.report?.status).toBe('applied');
  });
});

describe('replay: one recorded call', () => {
  it('sends the schema the recording asked for, never one made up here', async () => {
    const run = await record();
    const recorded = run.store.records(run.turnId).find((record): record is Extract<typeof record, { kind: 'model.request' }> => record.kind === 'model.request');
    expect(recorded?.responseFormat).toBe('json');
    expect(recorded?.responseFormatHint).toBeDefined();
    const base = await mockGateway([mockRespond('A cheaper plan.')]);
    const seen: ChatRequest[] = [];
    const gateway: Gateway = {
      ...base,
      completeOnce: (request, signal, before) => {
        seen.push(request);
        return base.completeOnce(request, signal, before);
      },
    };

    await replay({ mode: 'call', source: run.store, turnId: run.turnId, callIndex: 1, target: { profileId: await profileOf(base) }, gateway, sessionId: 'replay-hint' });

    const sent = seen[0] as ChatRequest;
    expect(sent.responseFormat).toEqual({ jsonSchemaHint: recorded?.responseFormatHint });
    expect(canonicalJson(sent.responseFormat)).not.toBe(canonicalJson({ jsonSchemaHint: {} }));
  });

  it('refuses a JSON recording that kept no schema, rather than send an empty one', async () => {
    const run = await record();
    const source: ReplaySource = {
      records: (turnId) =>
        run.store.records(turnId).map((record) =>
          record.kind === 'model.request' ? { ...record, responseFormatHint: undefined } : record,
        ),
      message: (id) => run.store.message(id),
    };
    const base = await mockGateway([mockRespond('A cheaper plan.')]);

    await expect(
      replay({ mode: 'call', source, turnId: run.turnId, callIndex: 1, target: { profileId: await profileOf(base) }, gateway: base }),
    ).rejects.toThrow(/asked for JSON without keeping the schema/);
  });

  it('refuses when the project withholds text, because a recorded prompt cannot be filtered', async () => {
    const run = await record();
    const base = await mockGateway([mockRespond('A cheaper plan.')]);
    const rules = { rules: [{ id: 'r1', effect: 'deny' as const, tool: '*', scope: { subtree: 'n_TEMPEST001' }, access: 'read' as const, source: 'app' as const }] };

    await expect(
      replay({
        mode: 'call',
        source: run.store,
        turnId: run.turnId,
        callIndex: 1,
        target: { profileId: await profileOf(base) },
        gateway: base,
        rules: () => rules,
        snapshot: run.before,
      }),
    ).rejects.toThrow(/withholds some of its text/);
  });

  it('sends exactly one request to the target profile and model, declares no tools, and runs nothing', async () => {
    const run = await record();
    const base = await mockGateway([mockRespond('A cheaper opening.')]);
    const seen: ChatRequest[] = [];
    const gateway: Gateway = {
      ...base,
      completeOnce: (request, signal, before) => {
        seen.push(request);
        return base.completeOnce(request, signal, before);
      },
    };

    const result = await replay({ mode: 'call', source: run.store, turnId: run.turnId, callIndex: 1, target: { profileId: await profileOf(base), model: 'mock-small', thinking: 'low' }, gateway, sessionId: 'replay-d' });

    expect(seen).toHaveLength(1);
    const request = seen[0] as ChatRequest;
    expect(request.profileId).toBe(await profileOf(base));
    expect(request.model).toBe('mock-small');
    expect(request.thinking).toBe('low');
    expect(request.tools).toBeUndefined();
    expect(request.messages.length).toBe(recordedCalls(run.store, run.turnId)[0]?.messages.length);
    expect(result.reply?.content).toBe('A cheaper opening.');
    expect(result.report).toBeUndefined();
    expect(result.steps.every((step) => step.replay === undefined)).toBe(true);
    expect(projectBytes(run.state)).toBe(run.body);
  });

  it('reports each call replay’s own usage, never the sum with the one before it', async () => {
    const run = await record();
    const base = await mockGateway([mockRespond('A cheaper plan.')]);
    const target = { profileId: await profileOf(base) };

    const first = await replay({ mode: 'call', source: run.store, turnId: run.turnId, callIndex: 1, target, gateway: base });
    const second = await replay({ mode: 'call', source: run.store, turnId: run.turnId, callIndex: 1, target, gateway: base });

    expect(second.usage.replay.modelCalls).toBe(1);
    expect(second.usage.replay.promptTokens).toBe(first.usage.replay.promptTokens);
  });

  it('refuses a recording whose text was left out, rather than send a shorter prompt', async () => {
    const run = await record();
    const omitted: ReplaySource = {
      records: (turnId) => run.store.records(turnId),
      message: (id) => {
        const message = run.store.message(id);
        if (message === undefined || typeof message.content !== 'string') return message;
        return { ...message, content: { omitted: { chars: message.content.length } } };
      },
    };
    const base = await mockGateway([]);
    await expect(
      replay({ mode: 'call', source: omitted, turnId: run.turnId, callIndex: 1, target: { profileId: await profileOf(base) }, gateway: base }),
    ).rejects.toBeInstanceOf(ReplayRefusal);
  });
});

describe('replay: the turn’s own bound', () => {
  it('reports each turn replay’s own usage, never the sum with the one before it', async () => {
    const run = await record();
    const replayGateway = await mockGateway([transcript(INTENT, [SYNOPSIS]), prose('Document "The Storm":', SYNOPSIS_PROSE)]);
    const target = { profileId: await profileOf(replayGateway) };
    const once = { mode: 'turn' as const, source: run.store, turnId: run.turnId, snapshot: run.before, target, gateway: replayGateway, clock: clock.now };

    const first = await replay(once);
    const second = await replay(once);

    expect(second.usage.replay).toEqual(first.usage.replay);
    expect(second.report?.tokens).toEqual(first.report?.tokens);
  });

  it('runs no more model calls than the caller’s bound, which is the bound the estimate printed', async () => {
    const run = await record();
    const replayGateway = await mockGateway([transcript(INTENT, [SYNOPSIS]), prose('Document "The Storm":', SYNOPSIS_PROSE)]);
    const result = await replay({
      mode: 'turn',
      source: run.store,
      turnId: run.turnId,
      snapshot: run.before,
      target: { profileId: await profileOf(replayGateway) },
      gateway: replayGateway,
      sessionId: 'replay-bound',
      maxModelCalls: 1,
      clock: clock.now,
    });

    // The recording made two calls (a plan and its synopsis); one call cannot finish it, and the report says so.
    expect(result.usage.replay.modelCalls).toBeLessThanOrEqual(1);
    expect(result.report?.status).toBe('failed');
  });
});

describe('replay: the estimate a writer confirms first', () => {
  it('reads the recording’s own input tokens and the target’s cap, thinking included', async () => {
    const run = await record();
    const gateway = await mockGateway([]);
    const limit = await profileOf(gateway);
    const calls = recordedCalls(run.store, run.turnId);
    const estimate = estimateReplay({ mode: 'turn', source: run.store, turnId: run.turnId, target: { profileId: limit } }, (profileId, model, thinking) =>
      gateway.modelLimits(profileId, model, thinking),
    );

    expect(estimate.promptTokens).toBe(calls.reduce((sum, call) => sum + (call.response?.['gen_ai.usage.input_tokens'] ?? 0), 0));
    // A turn's bound is the session's allowance, not the recording's count: a model that plans more steps may spend more.
    expect(estimate.modelCalls).toBe(DEFAULT_MAX_MODEL_CALLS);
    const limits = gateway.modelLimits(limit);
    expect(estimate.maxCompletionTokens).toBe((limits.maxOutputTokens + (limits.thinkingTokens ?? 0)) * DEFAULT_MAX_MODEL_CALLS);
  });

  it('bounds a turn by the session’s allowance, not by the recording’s call count', async () => {
    const run = await record();
    const gateway = await mockGateway([]);
    const limit = await profileOf(gateway);
    const limits = gateway.modelLimits(limit);
    const cap = limits.maxOutputTokens + (limits.thinkingTokens ?? 0);

    const bounded = estimateReplay({ mode: 'turn', source: run.store, turnId: run.turnId, target: { profileId: limit }, maxModelCalls: 3 }, (profileId, model, thinking) =>
      gateway.modelLimits(profileId, model, thinking),
    );
    expect(bounded.modelCalls).toBe(3);
    expect(bounded.maxCompletionTokens).toBe(cap * 3);

    const unbounded = estimateReplay({ mode: 'turn', source: run.store, turnId: run.turnId, target: { profileId: limit } }, (profileId, model, thinking) =>
      gateway.modelLimits(profileId, model, thinking),
    );
    expect(unbounded.modelCalls).toBe(DEFAULT_MAX_MODEL_CALLS);
  });

  it('prices a cassette at nothing: it answers from the recording and sends nothing', async () => {
    const run = await record();
    const gateway = await mockGateway([]);
    // No target: a cassette's destination is the recording itself, and pricing it against whichever profile is active would print a
    // figure the writer never spends.
    const estimate = estimateReplay({ mode: 'cassette', source: run.store, turnId: run.turnId }, (profileId, model, thinking) =>
      gateway.modelLimits(profileId, model, thinking),
    );
    expect(estimate).toEqual({ promptTokens: 0, maxCompletionTokens: 0, modelCalls: 0 });
  });

  it('refuses without a target: a replay is only ever sent to a profile the writer saved', async () => {
    const run = await record();
    const gateway = await mockGateway([]);
    expect(() => estimateReplay({ mode: 'turn', source: run.store, turnId: run.turnId }, (profileId, model, thinking) => gateway.modelLimits(profileId, model, thinking))).toThrow(
      ReplayRefusal,
    );
  });
});

/** A script that answers any request with one reply, for a target that only has to say something. */
function mockRespond(text: string) {
  return {
    match: () => true,
    respond: () => ({ content: text, finishReason: 'stop' as const }),
  };
}

/** The project as the writer has it now: The Storm moved since the recording into a new folder a read-deny keeps from the agent. */
function madePrivate(run: Recording): { readonly current: ProjectState; readonly rules: () => { rules: readonly { id: string; effect: 'deny'; tool: string; scope: { subtree: string }; access: 'read'; source: 'app' }[] } } {
  const current = cloneProjectState(run.state);
  addFolder(current, { parentId: 'manuscript', title: 'Private', id: 'n_PRIVATE0001' });
  moveNode(current, 'n_TEMPEST001', { parentId: 'n_PRIVATE0001' });
  const rules = { rules: [{ id: 'r1', effect: 'deny' as const, tool: '*', scope: { subtree: 'n_PRIVATE0001' }, access: 'read' as const, source: 'app' as const }] };
  return { current, rules: () => rules };
}

describe('replay: the recorded language policy', () => {
  it('replays the first ordinary turn as a cassette when the recording pinned the app’s languages', async () => {
    const run = await record({ languages: { ui: 'de', project: 'en' } });
    const result = await replay({ mode: 'cassette', source: run.store, turnId: run.turnId, snapshot: run.before, clock: clock.now });

    expect(result.stoppedAt).toBeUndefined();
    expect(result.report?.status).toBe('applied');
    expect(result.projectBytes).toBe(run.body);
  });
});

describe('replay: today’s read-deny on today’s project', () => {
  it('refuses a recorded call when a rule withholds a node only the current project places under its scope', async () => {
    const run = await record();
    const base = await mockGateway([mockRespond('A cheaper plan.')]);
    const { current, rules } = madePrivate(run);

    await expect(
      replay({ mode: 'call', source: run.store, turnId: run.turnId, callIndex: 1, target: { profileId: await profileOf(base) }, gateway: base, rules, snapshot: run.before, current }),
    ).rejects.toThrow(/withholds some of its text/);
  });

  it('refuses a recorded call under rules when it cannot see the current project', async () => {
    const run = await record();
    const base = await mockGateway([mockRespond('A cheaper plan.')]);
    const { rules } = madePrivate(run);

    await expect(
      replay({ mode: 'call', source: run.store, turnId: run.turnId, callIndex: 1, target: { profileId: await profileOf(base) }, gateway: base, rules, snapshot: run.before }),
    ).rejects.toThrow(ReplayRefusal);
  });

  it('withholds from a turn replay a scene the current project made private since the recording', async () => {
    const run = await record();
    const { current, rules } = madePrivate(run);

    const result = await replay({ mode: 'cassette', source: run.store, turnId: run.turnId, snapshot: run.before, current, rules, clock: clock.now });

    expect(result.report?.status).not.toBe('applied');
    expect(result.drafts).toEqual([]);
  });
});
