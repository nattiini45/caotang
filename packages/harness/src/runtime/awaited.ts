/**
 * The calls that may wait: an async port (`callAsync`, coherence.md §5.3), and a call the writer's MCP read hooks or model hooks watch
 * (hooks.md). The gate, the replay cache and the port's settling are the ones a synchronous call gets. Each await is followed by a fresh
 * admission: a call changed, refused or stopped while its hooks ran is not the call they checked, and the original tool does not run.
 */

import { createIdempotencyCache, err, type BusContext, type CommandError, type CommandRegistry, type HookNote, type Result } from '@caotang/bus';
import { redact, type ChatMessage } from '@caotang/gateway';
import type { McpClient } from '@caotang/mcp-client';
import type { ProjectState } from '@caotang/store';

import type { CallCache } from '../cache.js';
import { refusal } from '../errors.js';
import { STAGED_PROSE, blockOf, hookLabel, proseOf, type HookRun } from '../hooks.js';
import { invokeMcpReadHook, type McpReadHook } from '../mcp-hooks.js';
import type { ToolName } from '../metadata.js';
import { MODEL_HOOK_LIMIT, MODEL_HOOK_REWRITE_PENDING, MODEL_HOOK_TOOLS, invokeModelHook, modelHookMessages, modelHookTransformField, sameModelHook, type ModelHook, type ModelHookActor } from '../model-hooks.js';
import { withheldAnywhere } from '../rules.js';
import { skillToolRefusal, type SkillLoads } from '../tools/skills.js';
import type { AsyncToolPort, CallParams, PortToolName, ToolCall, ToolEntry, ToolOutcome, TurnContext } from '../types.js';
import { checkParams } from '../validate.js';
import { canonicalJson, isRecord } from '../util.js';
import { fingerprintOf, hookBlocked, identityRefusal, replayMismatch, scopeTurn, type Prepared } from './gate.js';
import { noteOf, notesOf, withNotes, type HookBridge } from './hook-bridge.js';
import type { Ran } from './outcomes.js';
import type { PortRunner } from './port-runner.js';
import type { RulesView } from './rules-view.js';
import type { ActorCallBoundary } from './types.js';

const MCP_HOOK_LIMIT = 20;

export interface AwaitedDeps {
  readonly state: ProjectState;
  readonly registry: CommandRegistry;
  readonly clock: () => number;
  readonly mcpClient: McpClient | undefined;
  readonly mcpHooks: (() => readonly McpReadHook[]) | undefined;
  readonly modelHooks: (() => readonly ModelHook[]) | undefined;
  readonly entries: ReadonlyMap<ToolName, ToolEntry>;
  readonly asyncPorts: Readonly<Partial<Record<PortToolName, AsyncToolPort>>>;
  readonly rules: RulesView;
  readonly hooks: HookBridge;
  readonly skillLoads: SkillLoads;
  readonly ports: PortRunner;
  readonly callCache: CallCache<ToolOutcome>;
  readonly busFor: () => BusContext<ProjectState>;
  readonly syncLoadedTurn: (turnId: string) => void;
  readonly replayOf: (call: ToolCall, turnId: string, fingerprint: string) => ToolOutcome | undefined;
  readonly admitCall: (call: ToolCall, turn: TurnContext, awaited: boolean) => Result<Prepared, CommandError>;
  readonly prepareCall: (name: string, raw: unknown) => Result<Prepared, CommandError>;
  readonly runPreparedSync: (call: ToolCall, turn: TurnContext, prepared: Prepared) => Ran;
  readonly callTool: (call: ToolCall, turn: TurnContext) => ToolOutcome;
}

export interface AwaitedCalls {
  hasMcpHook(tool: string): boolean;
  modelHooks(): readonly ModelHook[];
  modelHookInput(hook: ModelHook, params: CallParams, proposal?: unknown, affected?: readonly string[]): readonly ChatMessage[] | undefined;
  /** A call the writer's hooks watch is awaited; any other runs synchronously. */
  callWithHooks(call: ToolCall, turn: TurnContext, boundary?: ActorCallBoundary, actor?: ModelHookActor): ToolOutcome | Promise<ToolOutcome>;
  callAsync(call: ToolCall, turn: TurnContext, boundary?: ActorCallBoundary, actor?: ModelHookActor): Promise<ToolOutcome>;
  /** Whether a hooked call is in flight under this turn and id. */
  inFlight(turnId: string, callId: string): boolean;
  forget(turnId: string): void;
}

/** Only the app's own agent turn runs the writer's MCP and model hooks: not an external caller, and not a delegated agent. */
const actorTurn = (turn: TurnContext): boolean => turn.source !== 'mcp' && turn.agentPath === undefined;

export function createAwaitedCalls(deps: AwaitedDeps): AwaitedCalls {
  const { state, clock, mcpClient, entries, rules, hooks, skillLoads, callCache } = deps;
  const mcpHookIdempotency = createIdempotencyCache();
  const mcpHookCalls = new Map<string, Map<string, { fingerprint: string; result: Promise<ToolOutcome> }>>();

  const mcpHooksNow = (): readonly McpReadHook[] => (deps.mcpHooks?.() ?? []).slice(0, MCP_HOOK_LIMIT);
  const mcpHooksFor = (tool: string): readonly McpReadHook[] => mcpHooksNow().filter((hook) => hook.enabled && hook.tool === tool);

  const modelHooks = (): readonly ModelHook[] => (deps.modelHooks?.() ?? []).slice(0, MODEL_HOOK_LIMIT).filter((hook) => hook.enabled
    && (hook.event === 'turn.end' ? hook.tool === '' : MODEL_HOOK_TOOLS.some((tool) => tool === hook.tool)));

  const modelHookInput: AwaitedCalls['modelHookInput'] = (hook, params, proposal, affected = []) => {
    const entry = entries.get(hook.tool as ToolName);
    if (entry === undefined || entry.kind === 'protocol' || !MODEL_HOOK_TOOLS.some((tool) => tool === hook.tool)) return undefined;
    const parsed = checkParams(hook.tool, entry.params, params);
    if (!parsed.ok) return undefined;
    const set = rules.current();
    if (set.unreadable === true) return undefined;
    const hidden = withheldAnywhere(set, state);
    if (hidden.size > 0) {
      const targets = rules.targetsOf(entry.meta, parsed.value);
      if (targets === undefined || [...targets.reads, ...targets.writes, ...affected].some((id) => hidden.has(id))) return undefined;
    }
    try {
      const staged = Object.hasOwn(STAGED_PROSE, hook.tool) ? STAGED_PROSE[hook.tool] : undefined;
      if (staged !== undefined && (!isRecord(proposal) || !Object.hasOwn(proposal, staged.key))) return undefined;
      const prose = proseOf(hook.tool, parsed.value, staged === undefined || !isRecord(proposal) ? undefined : { [staged.key]: proposal[staged.key] });
      return modelHookMessages(hook.prompt, hook.tool, prose, hook.event === 'tool.before' && hook.canTransform === true && modelHookTransformField(hook.tool) !== undefined ? 'transform' : undefined);
    } catch {
      return undefined;
    }
  };

  async function callAwaited(call: ToolCall, given: TurnContext, asyncPort: boolean, selectedHooks: readonly McpReadHook[], boundary?: ActorCallBoundary, actor?: ModelHookActor): Promise<ToolOutcome> {
    const identity = identityRefusal(call, given);
    if (identity !== undefined) return err(identity);
    const restricted = skillToolRefusal(skillLoads, given.turnId, call.name);
    if (restricted !== undefined) return err(restricted);
    const turn = scopeTurn(given);
    if (turn.source !== 'mcp') deps.syncLoadedTurn(turn.turnId);
    // The fingerprint is taken again after each await: a call changed while its hooks ran is not the call they checked.
    const fingerprint = fingerprintOf(call);
    const replay = deps.replayOf(call, turn.turnId, fingerprint);
    if (replay !== undefined) return replay;
    const pending = mcpHookCalls.get(turn.turnId)?.get(call.callId);
    if (pending !== undefined) {
      return pending.fingerprint === fingerprint && turn.agentPath === undefined
        ? pending.result
        : err(replayMismatch(call, turn.turnId));
    }
    const admit = (): Result<Prepared, CommandError> => {
      const refused = boundary?.check();
      if (refused !== undefined) return err(refused);
      return deps.admitCall(call, turn, asyncPort);
    };
    /** The call unchanged since it was first admitted, and admitted again now. */
    const readmit = (): Result<Prepared, CommandError> => (fingerprint === fingerprintOf(call) ? admit() : err(replayMismatch(call, turn.turnId)));
    const admitted = admit();
    if (!admitted.ok) return err(admitted.error);
    const ruledOut = (params: CallParams): boolean => rules.refusalFor(admitted.value.entry.meta, params, turn) !== undefined;
    const selected = selectedHooks.map((hook) => ({ ...hook }));
    const model = actorTurn(turn) ? (actor?.hooks ?? []).slice(0, MODEL_HOOK_LIMIT).filter((hook) => hook.enabled && hook.tool === call.name) : [];
    const check = (prep: Prepared, record = true) => hooks.before({ ...call, params: prep.params }, prep.entry.meta, turn.turnId, 'run', record);
    const runOriginal = async (prep: Prepared, notes: readonly HookNote[]) => {
      const { entry, params } = prep;
      const port = asyncPort && entry.kind === 'port' ? deps.asyncPorts[entry.port] : undefined;
      boundary?.beforeApply?.();
      const ran = port !== undefined && entry.kind === 'port'
        ? await deps.ports.runAsync(call, given, entry, params, port)
        : deps.runPreparedSync(call, turn, prep);
      const outcome = hooks.after({ ...call, params: asyncPort ? params : call.params as CallParams }, turn.turnId, withNotes(ran.outcome, notes));
      const saved = boundary?.afterApply(outcome);
      const afterAllowed = saved === undefined || await saved;
      return { ...ran, outcome, afterAllowed };
    };
    if (selected.length === 0 && model.length === 0) {
      const hooked = check(admitted.value);
      if (hooked.error !== undefined) return err(hooked.error);
      const { outcome, applied } = await runOriginal(admitted.value, notesOf(hooked.runs));
      if (applied) callCache.record(turn.turnId, call.callId, fingerprint, outcome);
      return outcome;
    }
    if ([...selected, ...model].some((hook) => hook.event === 'tool.before')) {
      const hooked = check(admitted.value, false);
      if (hooked.error !== undefined) return err(hooked.error);
    }

    const calls = mcpHookCalls.get(turn.turnId) ?? new Map();
    mcpHookCalls.set(turn.turnId, calls);
    const active = () => mcpHookCalls.get(turn.turnId) === calls && turn.signal?.aborted !== true;
    const beforeNotes: HookNote[] = [];
    let attempted = false;
    let applied = false;
    /** A hook's run is kept; a block refuses the call, and anything else it said becomes a note on the result. */
    const settleRun = (run: HookRun, params: CallParams): CommandError | undefined => {
      hooks.record(turn.turnId, [run], params);
      const blocked = blockOf([run]);
      if (blocked !== undefined) return hookBlocked(blocked, call.name, attempted);
      beforeNotes.push(...noteOf(run));
      return undefined;
    };
    const runMcpHooks = async (event: McpReadHook['event'], params: CallParams): Promise<CommandError | undefined> => {
      const seen = new Set<string>();
      for (const hook of selected) {
        if (!active()) break;
        if (hook.event !== event || seen.has(hook.id)) continue;
        seen.add(hook.id);
        if (event === 'tool.before') {
          const fresh = readmit();
          if (!fresh.ok) return fresh.error;
        } else if (ruledOut(params)) break;
        const current = () => mcpHooksNow().some((candidate) =>
          candidate.enabled && candidate.id === hook.id && candidate.event === event && candidate.tool === call.name
          && candidate.serverKey === hook.serverKey && candidate.toolName === hook.toolName && candidate.pin === hook.pin
          && candidate.failClosed === hook.failClosed);
        if (!current()) continue;
        const allowed = () => {
          if (!active() || !current() || (event === 'tool.before' && !readmit().ok)) return false;
          if (ruledOut(params)) return false;
          const destination = mcpClient?.describe(hook.serverKey, hook.toolName)?.qualifiedName;
          if (destination === undefined || skillToolRefusal(skillLoads, turn.turnId, destination) !== undefined) return false;
          const verdict = rules.externalVerdict(destination, false);
          return verdict.effect !== 'deny' && verdict.effect !== 'ask';
        };
        const start = clock();
        const report = await invokeMcpReadHook(mcpClient, hook, { ...deps.busFor(), idempotency: mcpHookIdempotency }, deps.registry, turn.turnId, call.callId, start, allowed, turn.signal);
        attempted ||= report.attempted;
        if (!active() || report.reason === undefined || !current()) continue;
        const blocked = settleRun({
          hookId: hook.id,
          name: hookLabel(hook.name),
          event,
          tool: call.name,
          callId: call.callId,
          ms: Math.max(0, clock() - start),
          decision: { action: event === 'tool.before' && hook.failClosed ? 'block' : 'warn', reason: report.reason },
          failed: report.reason,
        }, params);
        if (blocked !== undefined) return blocked;
      }
      return undefined;
    };
    const runModelHooks = async (event: ModelHook['event'], params: CallParams, affected?: readonly string[]): Promise<CommandError | undefined> => {
      const seen = new Set<string>();
      for (const hook of model) {
        if (!active()) break;
        if (hook.event !== event || seen.has(hook.id)) continue;
        seen.add(hook.id);
        const current = () => modelHooks().some((candidate) => sameModelHook(candidate, hook));
        if (!current()) continue;
        if (event === 'tool.before') {
          const fresh = readmit();
          if (!fresh.ok) return fresh.error;
          params = fresh.value.params;
          const checked = check(fresh.value, false);
          if (checked.error !== undefined) return checked.error;
        } else if (ruledOut(params)) break;
        const messages = modelHookInput(hook, params, call.proposal, affected);
        const allowed = () => active() && current() && fingerprint === fingerprintOf(call)
          && (event !== 'tool.before' || admit().ok)
          && !ruledOut(params)
          && canonicalJson(messages ?? null) === canonicalJson(modelHookInput(hook, params, call.proposal, affected) ?? null);
        const start = clock();
        const field = event === 'tool.before' && hook.canTransform === true ? modelHookTransformField(call.name) : undefined;
        const report = await invokeModelHook(actor, messages, allowed, turn.signal, field === undefined ? undefined : 'transform');
        attempted ||= report.attempted;
        if (!active() || !current() || report.decision === 'allow') continue;
        if (report.decision === 'transform' && field !== undefined) {
          if (!allowed()) return refusal('permission-denied', 'The call changed while the hook was checking it. Nothing was written.', { target: call.name });
          const before = params[field];
          if (before === report.replacement) continue;
          const name = hookLabel(redact(hook.name));
          const replacement = deps.prepareCall(call.name, { ...params, [field]: report.replacement });
          const problem = replacement.ok ? rules.refusalFor(replacement.value.entry.meta, replacement.value.params, turn) : replacement.error;
          if (!replacement.ok || problem !== undefined || typeof before !== 'string' || redact(before) !== before || boundary?.rewrite === undefined) {
            return refusal(problem?.code ?? 'permission-denied', `Hook “${name}” could not rewrite ${call.name}: ${problem?.message ?? 'the original text cannot be shown safely on a fresh approval card.'}`, {
              target: call.name,
              correctiveHint: problem?.correctiveHint ?? 'review the hook and send the request again',
              details: { askBackCode: 'hook_blocked', hookId: hook.id, hookName: name },
            });
          }
          boundary.rewrite({ hookId: hook.id, name, field, before, params: replacement.value.params });
          hooks.record(turn.turnId, [{
            hookId: hook.id, name, event, tool: call.name, callId: call.callId, ms: Math.max(0, clock() - start),
            decision: { action: 'warn', reason: 'The model hook proposed replacement text. A fresh approval is required.' },
          }], params);
          return refusal('permission-denied', MODEL_HOOK_REWRITE_PENDING, { target: call.name });
        }
        const block = event === 'tool.before' && (report.decision === 'block' || (report.reason !== undefined && hook.failClosed));
        const reason = report.reason ?? (report.decision === 'block' ? 'The model hook did not pass this check.' : 'The model hook flagged this check for review.');
        const blocked = settleRun({
          hookId: hook.id,
          name: hookLabel(redact(hook.name)),
          event,
          tool: call.name,
          callId: call.callId,
          ms: Math.max(0, clock() - start),
          decision: { action: block ? 'block' : 'warn', reason },
          ...(report.reason === undefined ? {} : { failed: report.reason }),
        }, params);
        if (blocked !== undefined) return blocked;
      }
      return undefined;
    };
    const result = Promise.resolve().then(async () => {
      const blocked = await runMcpHooks('tool.before', admitted.value.params) ?? await runModelHooks('tool.before', admitted.value.params);
      if (!active()) {
        return err(refusal('permission-denied', `The tool call stopped while waiting for its ${model.length === 0 ? 'MCP' : 'execution'} hooks. The original tool did not run.`, { target: call.name }));
      }
      const fresh = readmit();
      if (!fresh.ok) return err(fresh.error);
      if (blocked !== undefined) return err(blocked);
      const checked = check(fresh.value);
      if (checked.error !== undefined) return err(checked.error);
      const ran = await runOriginal(fresh.value, [...notesOf(checked.runs), ...beforeNotes]);
      applied = ran.applied;
      if (ran.outcome.ok && ran.afterAllowed) {
        await runMcpHooks('tool.after', fresh.value.params);
        await runModelHooks('tool.after', fresh.value.params, ran.outcome.value.affected.map((node) => node.nodeId));
      }
      return ran.outcome;
    }).then((outcome) => {
      if (mcpHookCalls.get(turn.turnId) === calls && (attempted || applied)) {
        callCache.record(turn.turnId, call.callId, fingerprint, outcome);
      }
      return outcome;
    }).finally(() => {
      calls.delete(call.callId);
      if (calls.size === 0 && mcpHookCalls.get(turn.turnId) === calls) mcpHookCalls.delete(turn.turnId);
    });
    calls.set(call.callId, { fingerprint, result });
    return result;
  }

  const inFlight = (turnId: string, callId: string): boolean => mcpHookCalls.get(turnId)?.has(callId) === true;
  const hooksOf = (call: ToolCall, turn: TurnContext): readonly McpReadHook[] => (actorTurn(turn) ? mcpHooksFor(call.name) : []);

  return {
    hasMcpHook: (tool) => mcpHooksFor(tool).length > 0,
    modelHooks,
    modelHookInput,
    callWithHooks: (call, turn, boundary, actor) => {
      const selected = hooksOf(call, turn);
      return selected.length === 0 && !(actorTurn(turn) && actor?.hooks.some((hook) => hook.tool === call.name)) && !inFlight(turn.turnId, call.callId)
        ? deps.callTool(call, turn)
        : callAwaited(call, turn, false, selected, boundary, actor);
    },
    callAsync: (call, turn, boundary, actor) => callAwaited(call, turn, true, hooksOf(call, turn), boundary, actor),
    inFlight,
    forget: (turnId) => {
      mcpHookIdempotency.endTurn(turnId);
      mcpHookCalls.delete(turnId);
    },
  };
}
