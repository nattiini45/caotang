/**
 * The replay engine — agent-harness §8.1: `replay` runs one of its three modes against a recording and always on a
 * scratch copy (`cloneProjectState` of the pre-turn snapshot), so nothing a replay writes reaches the writer's project.
 *
 * `call` sends one recorded request to the target profile and model; `turn` re-runs the recorded intent through a fresh
 * session pinned to the target, re-applying recorded card decisions where the card matches and stopping on one nobody
 * approved the like of; `cassette` runs the same turn with `replay/cassette.ts` answering through the mock provider.
 * The result compares steps, drafts and usage. `replay.ts` re-exports `replay`.
 */

import { textOf } from '@caotang/gateway';
import { LAYER_NAMES } from '@caotang/context';
import { cloneProjectState, type ProjectState } from '@caotang/store';

import { scopeNodes, type RuleSet } from '../../rules.js';
import { createHarness } from '../../runtime.js';
import { createContextPort } from '../context.js';
import type { Decision, PendingCard } from '../events.js';
import { projectBytes } from '../bytes.js';
import { createAgentSession } from '../loop.js';
import { createAgentPorts } from '../ports.js';
import { traceGateway, type TraceInput, type TraceRecord, type TraceSink } from '../trace.js';
import { cassetteGateway, cassetteScripts, recordedNative, sameTools } from './cassette.js';
import { draftDiffs, recordedUsage, stepDiffs, usageSummary } from './compare.js';
import { callAt, intentOf, languagesOf, recordedCalls, recordedDecisions, recordedReport, recordedRequest, toolCallsOf } from './recording.js';
import { ReplayRefusal, type RecordedCall, type ReplayRequest, type ReplayResult, type ReplaySource, type ReplayStop } from './types.js';

/** How many replays this process has started: a call replay's ledger id carries it, so two never share one. */
let replays = 0;

/** Runs a recording against another destination, on a scratch copy where the mode has a turn to run. */
export async function replay(request: ReplayRequest): Promise<ReplayResult> {
  const calls = recordedCalls(request.source, request.turnId);
  if (calls.length === 0) throw new ReplayRefusal('no-call', 'This recording holds no model call to replay.');
  if (request.mode === 'call') return callReplay(request, calls);
  return turnReplay(request, calls);
}

async function callReplay(request: ReplayRequest, calls: readonly RecordedCall[]): Promise<ReplayResult> {
  const target = request.target;
  if (target === undefined) throw new ReplayRefusal('no-target', 'Choose the profile to replay on first: a replay is sent to a saved profile of the writer’s.');
  const gateway = request.gateway;
  if (gateway === undefined) throw new ReplayRefusal('no-target', 'A call replay needs the gateway to send through.');
  // A call replay sends a prompt that was rendered when it was recorded, so a rule the writer added since cannot be applied to it:
  // what can be done is to refuse when the project withholds anything at all, and say which way to replay instead.
  if (request.rules !== undefined) {
    const rules = request.rules;
    const states = [request.snapshot, request.current].filter((state): state is ProjectState => state !== undefined);
    if (states.length === 0) {
      throw new ReplayRefusal('no-snapshot', 'This project has rules, and a call replay cannot check a rendered prompt against them; replay the turn instead, which is assembled again under the rules.');
    }
    // Today's rules are resolved on the project as it is now too: a scene moved under a read-deny since the recording is withheld today.
    if (states.some((state) => createHarness({ state: cloneProjectState(state), ports: createAgentPorts(), rules }).withheldAnywhere().size > 0)) {
      throw new ReplayRefusal(
        'withheld-text',
        'This project withholds some of its text from the model, and a recorded prompt cannot be filtered: replay the whole turn instead, which is assembled again under the project’s rules.',
      );
    }
    if (request.current === undefined) {
      throw new ReplayRefusal('no-snapshot', 'This project has rules, and a call replay cannot check a recorded prompt against the project as it is now; replay the turn instead, which is assembled again under the rules.');
    }
  }
  const call = callAt(calls, request.callIndex);
  // Its own ledger id for every call: the gateway's ledger accumulates rows per turn id, so two replays of one recording on one
  // gateway would otherwise report each other's tokens.
  replays += 1;
  const turnId = `${request.sessionId ?? `replay-${request.turnId}`}.call-${call.request.callIndex ?? 1}-${replays}`;
  const message = await gateway.completeOnce(recordedRequest(call, target, turnId), request.signal);
  const totals = gateway.ledger.turnTotals(turnId);
  return {
    mode: 'call',
    reply: {
      content: textOf(message.content),
      ...(message.toolCalls === undefined ? {} : { toolCalls: message.toolCalls }),
    },
    steps: [],
    // A call replay runs no tool, so no document can differ.
    drafts: [],
    usage: {
      original: recordedUsage([call]),
      replay: usageSummary({ promptTokens: totals.promptTokens, completionTokens: totals.completionTokens }, 1, totals.costUsd),
    },
  };
}

async function turnReplay(request: ReplayRequest, calls: readonly RecordedCall[]): Promise<ReplayResult> {
  const snapshot = request.snapshot;
  if (snapshot === undefined) {
    throw new ReplayRefusal(
      'no-snapshot',
      'A turn replay runs on the project as it was when the turn started, and this recording was made without one. Replay one of its model calls instead.',
    );
  }
  const intent = intentOf(request.source, request.turnId);
  if (intent === undefined) throw new ReplayRefusal('no-intent', 'This recording does not hold the turn’s instruction, so the turn cannot be re-run.');
  const target = request.target;
  if (request.mode === 'turn' && target === undefined) {
    throw new ReplayRefusal('no-target', 'Choose the profile to replay on first: a replay is sent to a saved profile of the writer’s.');
  }
  if (request.mode === 'cassette' && (earlierTurns(request.source, request.turnId) || carriedConversation(calls))) {
    throw new ReplayRefusal(
      'mid-session',
      'This turn is not the first of its session, and a cassette replay starts a fresh session: the recording’s earlier conversation is not rebuilt, so its first request could not match. Replay the session’s first turn as a cassette, or replay this turn against a provider.',
    );
  }
  const gateway =
    request.mode === 'cassette' ? await cassetteGateway(cassetteScripts(request.source, request.turnId), recordedNative(calls)) : request.gateway;
  if (gateway === undefined) throw new ReplayRefusal('no-target', 'A turn replay needs the gateway to send through.');
  // A cassette answers from the mock's own profile store, so pinning the caller's target there would name a profile it does not hold:
  // the mode's destination is the recording itself, and the target is not used (§8.1).
  const pinned = request.mode === 'cassette' ? undefined : target;

  const scratch = cloneProjectState(snapshot);
  const harness = createHarness({
    state: scratch,
    ports: createAgentPorts(),
    ...(request.clock === undefined ? {} : { clock: request.clock }),
    ...(request.rules === undefined ? {} : { rules: request.current === undefined ? request.rules : pinnedRules(request.rules, request.current) }),
  });
  const decisions = recordedDecisions(request.source, request.turnId);
  const collected: TraceInput[] = [];
  const sink: TraceSink = { write: (record) => { collected.push(record); } };
  // A cassette's gateway is the replay's own, so its calls join the replay's trace: that is how a miss is found. A turn replay
  // leaves the caller's observer alone, since the app's own trace store is behind it.
  if (request.mode === 'cassette') gateway.setObserver?.(traceGateway(sink));
  let taken = 0;
  let stop: ReplayStop | undefined;
  const decide = async (pending: PendingCard): Promise<Decision> => {
    const recorded = decisions[taken];
    taken += 1;
    if (recorded !== undefined && sameTools(recorded.tools, pending)) {
      return recorded.decision === 'cancelled' ? { action: 'cancel' } : { action: 'approve' };
    }
    if (request.decide !== undefined) return request.decide(pending, recorded);
    stop ??= {
      reason: 'decision-mismatch',
      detail:
        recorded === undefined
          ? 'The replay asked for a card the recording does not have, so nobody has approved the like of it.'
          : `The replay proposed ${pending.card.steps.map((step) => step.tool).join(', ') || 'no steps'} where the recording had ${recorded.tools.join(', ') || 'no steps'}.`,
    };
    return { action: 'cancel' };
  };

  // The turn's own language line, as recorded: the app pins one on every turn, and the system message a cassette matches carries it.
  const languages = languagesOf(request.source, request.turnId);
  replays += 1;
  const session = createAgentSession({
    harness,
    gateway,
    // The project's read-deny withholds its nodes from this assembly too, as the app's port does.
    context: createContextPort({ state: scratch, config: {}, withheld: (tool) => harness.withheld(tool) }),
    decide,
    ...(pinned === undefined ? {} : { profileId: pinned.profileId, ...(pinned.model === undefined ? {} : { model: pinned.model }), ...(pinned.thinking === undefined ? {} : { thinking: pinned.thinking }) }),
    // Its own name, so a replay's ledger rows never fold into the original turn's, nor into an earlier replay's (§8.1).
    sessionId: `${request.sessionId ?? `replay-${request.turnId}`}-${replays}`,
    ...(languages === undefined ? {} : { languages: () => languages }),
    ...(request.maxModelCalls === undefined ? {} : { maxModelCalls: request.maxModelCalls }),
    ...(request.clock === undefined ? {} : { clock: request.clock }),
    trace: sink,
  });
  const report = await session.submit(intent, request.signal === undefined ? {} : { signal: request.signal });

  const replayed = toolCallsOf(collected);
  const external = replayed.find((call) => call.tool.startsWith('mcp__'));
  if (external !== undefined) {
    stop ??= {
      reason: 'external-tool',
      detail: `${external.tool} is an external tool: a replay never re-runs one, because its side effects are not Caotang’s to repeat or undo.`,
    };
  }
  const miss = firstProtocolError(collected);
  if (miss !== undefined) stop ??= { reason: 'cassette-miss', detail: miss };

  return {
    mode: request.mode,
    report,
    steps: stepDiffs(toolCallsOf(request.source.records(request.turnId)), replayed),
    usage: {
      original: recordedUsage(calls, recordedReport(request.source, request.turnId)),
      replay: usageSummary(
        { promptTokens: report.tokens.promptTokens, completionTokens: report.tokens.completionTokens },
        report.modelCalls,
        report.costUsd,
      ),
    },
    drafts: draftDiffs(snapshot, scratch),
    projectBytes: projectBytes(scratch),
    ...(stop === undefined ? {} : { stoppedAt: stop }),
  };
}

/** Whether the recording holds a turn before this one, which a cassette replay cannot reproduce without its conversation. */
/**
 * Whether the recording's own requests carry the conversation block (L6). A turn exported on its own holds one `turn.start`, so the turn
 * list cannot say whether it was the first of its session; the block says it, and a cassette cannot rebuild what it held.
 */
function carriedConversation(calls: readonly RecordedCall[]): boolean {
  const heading = `# ${LAYER_NAMES.L6}`;
  return calls.some((call) => call.messages.some((message) => message.role === 'user' && textOf(message.content).includes(heading)));
}

function earlierTurns(source: ReplaySource, turnId: string): boolean {
  const turns = source.records().filter((record): record is Extract<TraceRecord, { kind: 'turn.start' }> => record.kind === 'turn.start');
  const at = turns.findIndex((turn) => turn.turnId === turnId);
  return at > 0;
}

/**
 * Today's rules, each deny also pinned to the nodes its scope covers in the current project: the scratch copy holds the older tree, where
 * a folder made private since may not exist or may not yet hold the scene, and a replay withholds what the writer withholds now.
 */
function pinnedRules(rules: () => RuleSet, current: ProjectState): () => RuleSet {
  return () => {
    const set = rules();
    const pinned = set.rules.flatMap((rule) =>
      rule.effect !== 'deny' || rule.scope === undefined ? [] : [...(scopeNodes(rule.scope, current.manifest.tree) ?? [])].map((id) => ({ ...rule, scope: { subtree: id } })),
    );
    return { ...set, rules: [...set.rules, ...pinned] };
  };
}

/** The cassette miss, when the replay's own trace says a request differed from the recording. */
function firstProtocolError(collected: readonly TraceInput[]): string | undefined {
  for (const record of collected) {
    if (record.kind !== 'model.response' || record.error?.kind !== 'protocol') continue;
    if (typeof record.error.message !== 'string') continue;
    return record.error.message;
  }
  return undefined;
}
