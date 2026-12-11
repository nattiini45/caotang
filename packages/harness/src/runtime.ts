/**
 * `createHarness` — the runtime that every tool call and every plan goes through.
 *
 * ## The order a call runs in
 *
 * ```
 * identity (turnId, callId, source)  →  replay cache  →  name  →  params (closed set)
 *   →  refine  →  not-wired (ports)  →  prepare (bus validate, whole batch)
 *   →  tool gate (write-confirm needs a plan or a confirm; an external write-auto
 *      call needs the project's opt-in)  →  dispatch each command  →  finish
 * ```
 *
 * Validation comes before the gate, and the gate before any dispatch, which is the
 * bus's own order (command-bus §3). A refusal before the first dispatch leaves zero
 * partial effects.
 *
 * ## Two gates, and why there are two
 *
 * The bus gates every *command* (command-bus §4). A tool is a batch of commands,
 * and one tool's risk is not always its commands' risk: `binder.restructure` is
 * write-confirm, but its ops are `binder.create` and `binder.move`, which the bus
 * rates write-auto. So the tool's own risk is checked here, once, before any of its
 * commands run, and the bus's gate still runs on each command as well. The two
 * cannot disagree in the permissive direction, because the bus cannot be talked
 * out of a refusal it makes.
 *
 * ## Approvals come from the app, never from the wire
 *
 * `TurnContext.permission` (`approvedPlan`, `confirmed`) is what a plan card or a
 * confirm dialog reports. A call that says `source: 'mcp'` is gated as though it
 * carried none of them, and `executePlan` refuses an external caller outright. The
 * app is the only holder of an approval, and an external host is not the app.
 *
 * ## External callers
 *
 * An external host is handed `harness.external`, not the harness. It binds every call
 * to `source: 'mcp'`, takes no approval from its caller, and has no plan runner, no
 * undo store and no log. A write-auto tool runs for it only where the project has
 * opted in (`externalWrites`, extensibility §9). A write-confirm tool never runs for
 * it in this build, because no approval reaches an external caller. An external
 * turn's id is prefixed, so it cannot share a turn's cache, idempotency record or
 * undo group with a native turn.
 *
 * ## The source tag
 *
 * `ActivityEntry.source` is reserved for the external caller (command-bus §8), and
 * the bus stamps `'native'` on every row it writes. A call from the MCP surface
 * therefore has its rows restamped on the way into the log: the bus is given a
 * log that tags each appended entry with the caller's source. The bus is not
 * changed. The restamp is one line, and it is listed as a cross-scope request so
 * the bus can take the source itself later.
 */

import {
  createActivityLog,
  createIdempotencyCache,
  createUndoStore,
  createViewState,
  err,
  execute,
  executeAsync,
  ok,
  type AgentRisk,
  type BusContext,
  type Command,
  type CommandError,
  type CommandName,
  type CommandProvenance,
  type ExecutionOutcome,
  type Result,
  type UndoStore,
  type ViewState,
} from '@caotang/bus';
import { dialogueTableTool } from '@caotang/dialogue';
import { createLoadedTools, loadedAddendum, type IndexedTools, type McpCallOptions } from '@caotang/mcp-client';
import { newId } from '@caotang/ids';
import type { ProjectState } from '@caotang/store';

import { createCallCache } from './cache.js';
import { ruleRefusal } from './rules.js';
import { portPreflights } from './agent/ports.js';
import { createHookRunner } from './hooks.js';
import { isMacroName, metadataFor, type ToolMetadata, type ToolName, type ToolRisk } from './metadata.js';
import { coherenceAsyncPorts, coherencePorts, stageReviewPlan } from './tools/coherence.js';
import { NO_SERVERS, toolSearchPort } from './tools/search.js';
import { sessionHistoryPort } from './tools/session-history.js';
import { textSearchPort } from './tools/text-search.js';
import { createSkillLoads, skillToolRefusal } from './tools/skills.js';
import { createObservationTable } from './tools/source-observations.js';
import { createCitationStore } from './tools/source-cite-port.js';
import { expandMacro } from './macro.js';
import { storyboardPorts } from './tools/storyboard.js';
import { stageTimelineEdit } from './tools/timeline-edit.js';
import { stageTranscriptionPlan, transcriptionPort } from './tools/transcription.js';
import { parsePlan, planReplayRefusal, preflight, runPlan, type PlanHost, type PlanOptions, type PlanOutcome } from './plan.js';
import { hooksAreTheWriters, invalidParams, isHookCommand, notFound, notWired } from './errors.js';
import { withoutWithheld } from './resolve.js';
import { buildEntries } from './tools/table.js';
import { checkParams } from './validate.js';
import type { AsyncToolPort, CallParams, CommandDone, MacroEntry, PortToolName, ToolCall, ToolEntry, ToolOutcome, ToolPort, TurnContext } from './types.js';
import { canonicalJson } from './util.js';
import { createAwaitedCalls } from './runtime/awaited.js';
import { createExternalCall } from './runtime/external.js';
import {
  asyncOnly,
  externalAsyncWrite,
  externalPlanRefusal,
  externalTurnId,
  fingerprintOf,
  grantedBy,
  identityRefusal,
  notAsyncTool,
  replayMismatch,
  scopeTurn,
  toolGrant,
  type Prepared,
} from './runtime/gate.js';
import { createHookBridge, notesOf, withNotes } from './runtime/hook-bridge.js';
import { createToolList, offerable } from './runtime/listing.js';
import { createMacroView } from './runtime/macros.js';
import { commandRefused, settleMacro, unapplied, withinCap, type Ran } from './runtime/outcomes.js';
import { createPortRunner } from './runtime/port-runner.js';
import { createRulesView } from './runtime/rules-view.js';
import { createSkillRoster } from './runtime/skills.js';
import type { ExternalHarness, Harness, HarnessOptions } from './runtime/types.js';
import { completeRegistry, mcpInvokeInjection, mcpReadResourceInjection, taggedLog } from './runtime/wiring.js';

export type { ExternalHarness, Harness, HarnessOptions, RuleCheck, ToolListing } from './runtime/types.js';

export function createHarness(options: HarnessOptions): Harness {
  const { state } = options;
  const clock = options.clock ?? (() => Date.now());
  // The external tools a turn has loaded (extensibility §5). One turn at a time; the set is cleared as the turn ends.
  const loaded = createLoadedTools();
  const mcpClient = options.mcp?.client;
  const index = (): IndexedTools => mcpClient?.indexedTools() ?? NO_SERVERS;
  // The MCP client's half of `mcp.invoke` exists only when there is a client. The storyboard module's half of the shot
  // commands is always wanted, since the planner they serve is always here (see completeRegistry).
  let externalCall: McpCallOptions | undefined;
  const mcpInvoke = mcpClient === undefined ? undefined : mcpInvokeInjection(mcpClient, loaded, () => externalCall, options.mcp?.images);
  const mcpReadResource = mcpClient === undefined ? undefined : mcpReadResourceInjection(mcpClient);
  const registry = completeRegistry(options.registry, clock, mcpInvoke, mcpReadResource);
  // The skills each turn has loaded, kept for that turn only (tools/skills.ts).
  const skillLoads = createSkillLoads();
  const sourceObservations = options.sourceObservations ?? createObservationTable();
  const sourceCitations = options.sourceCitations ?? createCitationStore();
  const skills = createSkillRoster(state, options.skills, () => index().tools.map((tool) => tool.qualifiedName));
  const macros = createMacroView(state, options.macros);
  /** Loads native rows into a turn's set, starting that turn's set first when another turn holds it. */
  const loadNative = (turnId: string, names: readonly string[]): void => {
    syncLoadedTurn(turnId);
    loaded.load(names.map((name) => ({ source: 'native', name })));
  };
  // The coherence engine answers its two synchronous tools by default (tools/coherence.ts), and its review, which awaits a
  // model, is the default async port (`asyncPorts`). A caller's port of the same name replaces the default, so the app can
  // supply its own. `tool.search` is a read, so it is wired whether or not a server is connected (tools/search.ts).
  // `shots.annotate` is wired only where the registry carries the shot commands, because its plan is a list of them. The
  // model-backed kinds (`shots.derive`, `prompt.draft`, `prompt.variant`) have no default: an app with a provider supplies
  // them through `options.ports`.
  const ports: Readonly<Partial<Record<PortToolName, ToolPort>>> = {
    ...coherencePorts(clock, options.coherence),
    'tool.search': toolSearchPort(index, () => list.searchable(loaded.nativeNames()), loaded),
    'session.history': sessionHistoryPort,
    ...(options.asyncPorts?.['text.search'] === undefined ? { 'text.search': textSearchPort } : {}),
    ...skills.ports(skillLoads, loadNative),
    ...(registry['shot.setMeta'].apply === undefined ? {} : storyboardPorts(options.presentAssets ?? (() => new Set<string>()))),
    // The dialogue table is a read of the container's Ink, so it needs no provider and is wired by default
    // (dialogue-narrative.md §7, row 23). `dialogue.draft` is the agent ports' (`createAgentPorts`): it writes the loop's staged Ink.
    'dialogue.table': (params, context) => dialogueTableTool(params, { state: context.state }),
    ...(options.ports ?? {}),
  };
  const asyncPorts: Readonly<Partial<Record<PortToolName, AsyncToolPort>>> = {
    ...coherenceAsyncPorts(clock, options.coherence),
    ...(options.transcription === undefined ? {} : { 'pictures.transcribe': transcriptionPort(options.transcription) }),
    ...(options.asyncPorts ?? {}),
  };
  const notify = options.notify ?? (() => {});
  const externalWrites = options.externalWrites === true;

  const entries = new Map<ToolName, ToolEntry>(buildEntries());
  for (const [name, entry] of options.additionalEntries ?? []) entries.set(name, entry);
  if (options.onlyTools !== undefined) {
    const keep = new Set<string>(options.onlyTools);
    for (const name of [...entries.keys()]) if (!keep.has(name)) entries.delete(name);
  }
  const metadataOf = (tool: string): ToolMetadata | undefined => entries.get(tool as ToolName)?.meta ?? metadataFor(tool);
  const list = createToolList({ entries, ports, asyncPorts, restricted: options.onlyTools !== undefined, macroRows: macros.rows });

  // The agent rules (agent-harness §4), read at each call.
  const rules = createRulesView(state, options.rules, metadataOf);
  const { withheldFor, refusalFor: ruleRefusalFor } = rules;
  const view: ViewState = createViewState();
  const log = options.history?.log ?? createActivityLog();
  const idempotency = createIdempotencyCache();
  // The writer's hooks (hooks.md). Read at each call, like the rules; a hook only ever refuses, warns or notes, and it runs after the gate.
  const hooks = createHookBridge({
    hooks: options.hooks === undefined ? undefined : createHookRunner(options.hooks, { state, metadata: metadataOf, withheld: (tool) => tool === '' ? rules.withheldAnywhere() : withheldFor(tool) }),
    state,
    targetsOf: rules.targetsOf,
    entryMeta: (tool) => entries.get(tool as ToolName)?.meta,
  });

  const busFor = (turn?: TurnContext, inherit?: AgentRisk): BusContext<ProjectState> => {
    const source = turn?.source ?? 'native';
    // A primitive a port dispatches carries the port's grant (command-bus §4). The turn's own
    // approvals are kept, because the gate reads them for anything the grant does not cover.
    const permission = inherit === undefined ? grantedBy(turn) : { ...(grantedBy(turn) ?? {}), inheritedGrant: inherit };
    return {
      state,
      view,
      read: () => state,
      ...(permission === undefined ? {} : { permission }),
      undo,
      log: source === 'native' ? log : taggedLog(log, source),
      idempotency,
      notify,
    };
  };

  // Undo replays an inverse through the bus. The replay is not part of any turn,
  // so it takes no permission and is logged as the native record it is.
  const undo: UndoStore =
    options.history?.undo ??
    createUndoStore({
      dispatch: (command) => execute(command, busFor(), registry),
    });

  const callCache = createCallCache<ToolOutcome>();
  const planCache = createCallCache<PlanOutcome>();

  function commandOf(name: CommandName, params: CallParams, turn: TurnContext, callId: string, provenance?: CommandProvenance): Command {
    return {
      id: newId('cmd'),
      name,
      params,
      issuedBy: 'agent',
      turnId: turn.turnId,
      callId,
      createdAt: clock(),
      // The tool's own provenance, when it prepared one (codex.import). Never a caller's param.
      ...(provenance === undefined ? {} : { provenance }),
    };
  }

  function dispatch(name: CommandName, params: CallParams, turn: TurnContext, callId: string, inherit?: AgentRisk, provenance?: CommandProvenance): Result<ExecutionOutcome, CommandError> {
    return execute(commandOf(name, params, turn, callId, provenance), busFor(turn, inherit), registry);
  }

  const portRunner = createPortRunner({
    state,
    log,
    clock,
    readPolicy: rules.readPolicy,
    withheldFor,
    dispatch,
    // For a command whose apply awaits the host (`asyncApply`). The turn's own approvals ride on it; no grant is inherited.
    dispatchAsync: (name, params, turn, callId) => executeAsync(commandOf(name, params, turn, callId), busFor(turn), registry),
  });

  /**
   * The one place a tool call is checked, shared by a call and by a plan's
   * preflight, so the two cannot disagree about what a tool accepts.
   */
  function prepareCall(name: string, raw: unknown, writes: boolean = true, proposal?: unknown): Result<Prepared, CommandError> {
    let entry = entries.get(name as ToolName);
    if (entry === undefined) {
      const macro = macros.entryOf(name);
      if (!macro.ok) return err(macro.error);
      entry = macro.value;
    }
    if (entry === undefined && isHookCommand(name)) return err(hooksAreTheWriters(name));
    if (entry === undefined) {
      return err(
        notFound(`"${name}" is not a tool in this build`, `valid tools: ${[...entries.values()].filter((item) => item.kind !== 'protocol').map((item) => item.meta.name).join(', ')}`, 'name'),
      );
    }
    if (entry.kind === 'protocol') {
      return err(
        invalidParams(
          'agent.plan is a plan, not a tool call: submit the plan through executePlan, where the approved card runs as one undoable turn',
          'build the steps as a plan and submit it',
          'name',
        ),
      );
    }
    const params = checkParams(name, entry.params, raw);
    if (!params.ok) return err(params.error);
    if (entry.refine !== undefined) {
      const refused = entry.refine(params.value);
      if (refused !== undefined) return err(refused);
    }
    if (entry.kind === 'port') {
      if (list.wiring(entry.port) === undefined) return err(notWired(name));
      return ok({ entry, params: params.value });
    }
    // A macro has no `prepare` of its own: expansion re-checks every step against its tool at run time (`expandMacro`).
    if (entry.kind === 'macro') return ok({ entry, params: params.value });
    const withheld = withheldFor(name);
    const prepared = entry.prepare(params.value, {
      state,
      registry,
      clock,
      ...(options.session === undefined ? {} : { session: options.session }),
      writes,
      ...(proposal === undefined || proposal === null ? {} : { proposal }),
      withheld,
      ...(options.hallName === undefined ? {} : { hallName: options.hallName }),
    });
    // A reference that matches several nodes lists them; the ones a read rule withholds are not named (the plan's preflight comes through here too).
    if (!prepared.ok) return err(withoutWithheld(prepared.error, withheld));
    return ok({ entry, params: params.value, prepared: prepared.value });
  }

  /**
   * The one admission of a call, before any hook or dispatch: the turn's skill restriction, the params, the rules, the gate, whether
   * the tool is wired the way it was called, and the port's own state check. `call` runs a synchronous tool and `callAsync` an async
   * port (`awaited`), so the two differ only in which kind of tool they accept.
   */
  function admitCall(call: ToolCall, turn: TurnContext, awaited: boolean): Result<Prepared, CommandError> {
    const restricted = skillToolRefusal(skillLoads, turn.turnId, call.name);
    if (restricted !== undefined) return err(restricted);
    // An external caller may write only where the project has opened external writes, and its tools are described to it so (extensibility §9).
    const prep = awaited ? prepareCall(call.name, call.params) : prepareCall(call.name, call.params, turn.source === 'mcp' ? externalWrites : true, call.proposal);
    if (!prep.ok) return prep;
    const { entry, params } = prep.value;
    if (awaited && entry.kind !== 'port') return err(notAsyncTool(call.name));
    if (awaited && turn.source === 'mcp' && entry.meta.risk !== 'read') return err(externalAsyncWrite(call.name));
    const refused = ruleRefusalFor(entry.meta, params, turn) ?? toolGrant(entry.meta, turn, externalWrites) ?? wiringRefusal(call.name, prep.value, awaited);
    if (refused !== undefined) return err(refused);
    // The gate has answered, so a state refusal is named only to a caller that may run the tool.
    const held = portStateRefusal(prep.value, call.proposal);
    return held === undefined ? prep : err(held);
  }

  /** Why a tool that passed the gate cannot run the way it was called: no port of that kind, or no commands prepared. */
  function wiringRefusal(name: string, { entry, prepared }: Prepared, awaited: boolean): CommandError | undefined {
    if (entry.kind === 'macro') return undefined;
    if (entry.kind !== 'port') return prepared === undefined ? notWired(name) : undefined;
    if (awaited) return asyncPorts[entry.port] === undefined ? notWired(name) : undefined;
    const wired = list.wiring(entry.port);
    return wired === 'sync' ? undefined : wired === 'async' ? asyncOnly(name) : notWired(name);
  }

  /**
   * A port's state check on the params a call would run with, and the proposal staged for it (agent/ports.ts `portPreflights`): the
   * mode rule of a draft, which depends on the document it lands in, and a derive's proposal, which is planned against the scene as it
   * stands. It runs in a call after the gate, and in a plan's preflight, so the two refuse alike.
   */
  function portStateRefusal(prepared: Prepared, proposal?: unknown): CommandError | undefined {
    if (prepared.entry.kind !== 'port') return undefined;
    return portPreflights[prepared.entry.port]?.(prepared.params, state, proposal);
  }

  /**
   * A macro call: the macro expands, and the plan runs through the same `runPlan` a submitted plan does, so the steps are
   * preflighted, ruled, hooked, grouped and logged exactly as if the plan had been submitted directly (extensibility.md §10).
   * The macro's own gate already answered for the whole (its risk is the steps' maximum): the steps run with the plan's
   * approval, as `runPlan` gives them.
   */
  function runMacroCall(call: ToolCall, turn: TurnContext, entry: MacroEntry, params: CallParams): Ran {
    const expanded = expandMacro(entry.macro, params);
    if (!expanded.ok) return unapplied(expanded.error);
    const outcome = runPlan(
      expanded.value,
      { turnId: turn.turnId, callId: `${call.callId}:plan`, ...(turn.source === undefined ? {} : { source: turn.source }) },
      host,
      { ...(turn.signal === undefined ? {} : { signal: turn.signal }) },
    );
    return settleMacro(call.name, entry, outcome);
  }

  function runPreparedSync(call: ToolCall, turn: TurnContext, { entry, params, prepared }: Prepared): Ran {
    if (entry.kind === 'port') {
      const port = ports[entry.port];
      return port === undefined ? unapplied(notWired(call.name)) : portRunner.run(call, turn, entry, params, port);
    }
    if (entry.kind === 'macro') return runMacroCall(call, turn, entry, params);
    if (prepared === undefined) return unapplied(notWired(call.name));
    if (prepared.commands.length === 0) {
      return { outcome: withinCap(entry.meta, prepared.finish([])), applied: false };
    }

    const done: CommandDone[] = [];
    for (const [index, command] of prepared.commands.entries()) {
      const params = typeof command.params === 'function' ? command.params(done) : command.params;
      const result = dispatch(command.name, params, turn, `${call.callId}:${index}`, command.inherit, command.provenance);
      if (!result.ok) return commandRefused(result.error, call.name, done, prepared.commands.length);
      done.push({ name: command.name, outcome: result.value });
    }
    return { outcome: prepared.finish(done), applied: true };
  }

  /**
   * The loaded external tools belong to one turn at a time (extensibility §5, the per-turn lifecycle). A call under a
   * turn other than the one loaded starts that turn with nothing loaded, so a previous turn's loads cannot be called.
   */
  function syncLoadedTurn(turnId: string): void {
    if (loaded.turnId !== turnId) loaded.beginTurn(turnId);
  }

  /** The recorded answer of a call already run under this id, the refusal of a different call reusing the id, or undefined when none ran. */
  function replayOf(call: ToolCall, turnId: string, fingerprint: string): ToolOutcome | undefined {
    const replay = callCache.lookup(turnId, call.callId);
    if (replay === undefined) return undefined;
    return replay.fingerprint === fingerprint ? replay.outcome : err(replayMismatch(call, turnId));
  }

  /**
   * A call from an external caller may search (`tool.search` is a read on the outward surface), and a search loads
   * into the turn's set. The loaded set is one, shared by the native turn, so an external caller's call must not
   * leave its loads, or drop the native turn's: the set is put back as it was when the call returns.
   */
  function callTool(call: ToolCall, given: TurnContext): ToolOutcome {
    if (given.source !== 'mcp') return callScoped(call, given);
    // The entries, not the names: a restored load keeps the hash it was shown under, so a call still binds to it.
    const before = { turnId: loaded.turnId, entries: loaded.entries() };
    try {
      return callScoped(call, given);
    } finally {
      if (before.turnId === undefined) loaded.endTurn();
      else {
        loaded.beginTurn(before.turnId);
        loaded.load(before.entries);
      }
    }
  }

  function callScoped(call: ToolCall, given: TurnContext): ToolOutcome {
    // The caller's own turn id is checked first, so an empty one is refused rather than prefixed into a valid id.
    const identity = identityRefusal(call, given);
    if (identity !== undefined) return err(identity);
    const turn = scopeTurn(given);
    syncLoadedTurn(turn.turnId);

    // The replay answer comes before any re-check, for the reason cache.ts gives.
    const fingerprint = fingerprintOf(call);
    const replay = replayOf(call, turn.turnId, fingerprint);
    if (replay !== undefined) return replay;
    if (awaited.inFlight(turn.turnId, call.callId)) return err(replayMismatch(call, turn.turnId));
    const prep = admitCall(call, turn, false);
    if (!prep.ok) return err(prep.error);
    const hooked = hooks.before({ ...call, params: prep.value.params }, prep.value.entry.meta, turn.turnId, 'run');
    if (hooked.error !== undefined) return err(hooked.error);
    const ran = runPreparedSync(call, turn, prep.value);
    const outcome = hooks.after({ ...call, params: call.params as CallParams }, turn.turnId, withNotes(ran.outcome, notesOf(hooked.runs)));
    if (ran.applied) callCache.record(turn.turnId, call.callId, fingerprint, outcome);
    return outcome;
  }

  const host: PlanHost = {
    // A trusted macro is a tool the plan may name, exactly as the call path derives it; an unreviewed one is as unknown as a name that is no tool.
    known: (tool) => entries.has(tool as ToolName) || macros.trusted(tool),
    check: (tool, params, proposal, turnId) => {
      const restricted = turnId === undefined ? undefined : skillToolRefusal(skillLoads, turnId, tool);
      if (restricted !== undefined) return err(restricted);
      const prep = prepareCall(tool, params, true, proposal);
      if (!prep.ok) return err(prep.error);
      // A deny shows on the plan card as a refused step, before anything is drafted or approved. An ask is the card itself.
      const refused = rules.denial(prep.value.entry.meta, prep.value.params, tool) ?? portStateRefusal(prep.value, proposal);
      if (refused !== undefined) return err(refused);
      // Last, after the rules and the port's own check: a hook narrows a step the gate would let through, and never widens one.
      const hooked = hooks.before({ name: tool, params: prep.value.params, ...(proposal === undefined ? {} : { proposal }) }, prep.value.entry.meta, turnId, 'preflight');
      if (hooked.error !== undefined) return err(hooked.error);
      const spoke = hooked.runs.filter((run) => run.decision.action !== 'allow');
      return ok({
        ...(prep.value.prepared === undefined ? {} : { preview: prep.value.prepared.preview }),
        ...(spoke.length === 0 ? {} : { hooks: spoke }),
      });
    },
    run: (call, turn) => callTool(call, turn),
  };

  function executePlan(
    input: unknown,
    turn: TurnContext & { readonly callId: string },
    options: PlanOptions = {},
  ): Result<PlanOutcome, CommandError> {
    const identity = identityRefusal(turn, turn);
    if (identity !== undefined) return err(identity);
    if (turn.source === 'mcp') return err(externalPlanRefusal(turn));
    const parsed = parsePlan(input);
    if (!parsed.ok) return err(parsed.error);
    const plan = parsed.value;

    // What runs is the plan, the step it resumes from, and the drafts staged for it: a replay must match all three.
    const fingerprint = canonicalJson({ plan, from: options.from ?? 0, proposals: options.proposals ?? [] });
    // A run that stops before the plan's end is one step of a logged plan: each step has a call id of its own, and the bus dedupes it.
    const replay = options.until === undefined ? planCache.lookup(turn.turnId, turn.callId) : undefined;
    if (replay !== undefined) {
      return replay.fingerprint === fingerprint
        ? ok(replay.outcome)
        : err(planReplayRefusal(turn.callId, turn.turnId));
    }

    const outcome = runPlan(plan, turn, host, options);
    const reached = outcome.status === 'applied' || ((outcome.status === 'failed' || outcome.status === 'stopped') && outcome.completed.length > 0);
    if (reached && options.until === undefined) planCache.record(turn.turnId, turn.callId, fingerprint, outcome);
    return ok(outcome);
  }

  /** Clears every per-turn cache and the turn's undo grouping (command-bus §5, §6). */
  function clearTurn(turnId: string): void {
    callCache.endTurn(turnId);
    planCache.endTurn(turnId);
    idempotency.endTurn(turnId);
    undo.endTurn(turnId);
    skillLoads.forget(turnId);
    sourceObservations.forget(turnId);
    sourceCitations.forget(turnId);
    hooks.forget(turnId);
    awaited.forget(turnId);
    if (loaded.turnId === turnId) loaded.endTurn();
  }

  const callExternal = createExternalCall({
    state,
    registry,
    mcpClient,
    loaded,
    log,
    rules,
    hooks,
    skillLoads,
    callCache,
    replayOf,
    syncLoadedTurn,
    busFor,
    commandOf,
    setInFlight: (call) => {
      externalCall = call;
    },
  });

  const awaited = createAwaitedCalls({
    state,
    registry,
    clock,
    mcpClient,
    mcpHooks: options.mcpHooks,
    modelHooks: options.modelHooks,
    entries,
    asyncPorts,
    rules,
    hooks,
    skillLoads,
    ports: portRunner,
    callCache,
    busFor,
    syncLoadedTurn,
    replayOf,
    admitCall,
    prepareCall,
    runPreparedSync,
    callTool,
  });

  /** An external caller may call a read, and a write-auto tool once the project has opted in. */
  const externalMayCall = (risk: ToolRisk): boolean => risk === 'read' || (risk === 'write-auto' && externalWrites);

  const external: ExternalHarness = {
    tools: () => list.list().filter((tool) => tool.name !== 'session.history' && !isMacroName(tool.name) && tool.callable && externalMayCall(tool.risk)),
    // An external caller cannot stage a proposal: only the agent loop may, so it is dropped here, before any port sees it.
    call: (call, turn) => callTool({ name: call.name, callId: call.callId, params: call.params }, { turnId: turn.turnId, source: 'mcp' }),
    endTurn: (turnId) => clearTurn(externalTurnId(turnId)),
  };

  return {
    state,
    registry,
    undo,
    log,
    external,
    tools: list.list,
    call: ((call, turn) => callTool(call, turn)) as Harness['call'],
    hasMcpHook: awaited.hasMcpHook,
    callWithMcpHooks: awaited.callWithHooks,
    modelHooks: awaited.modelHooks,
    modelHookInput: awaited.modelHookInput,
    callWithHooks: awaited.callWithHooks,
    previewPlan: (input, options = {}) => {
      const parsed = parsePlan(input);
      if (!parsed.ok) return err(parsed.error);
      return ok(preflight(parsed.value, host, options));
    },
    executePlan,
    endTurn: clearTurn,
    callExternal,
    callAsync: awaited.callAsync,
    reviewPlan: (params, contextOverrides) => stageReviewPlan(params, state, clock, options.coherence ?? {}, withheldFor('coherence.review'), contextOverrides),
    transcriptionPlan: (params) =>
      options.transcription === undefined
        ? err(notWired('pictures.transcribe'))
        : stageTranscriptionPlan(params, state, options.transcription),
    timelineStage: (params) => stageTimelineEdit(params, { state, registry, clock }),
    loadedAddendum: () => loadedAddendum(loaded.names()),
    skillCatalog: skills.catalog,
    skillClashes: skills.clashes,
    loadedSkills: (turnId) => skillLoads.of(turnId),
    loadWriterSkill: (selection, turn) => skills.withWriter(selection, () => callTool({ name: 'skill.load', params: { name: selection.name }, callId: 'writer-skill' }, turn)),
    restoreObservations: (turnId, rows) => {
      sourceObservations.record(turnId, rows);
    },
    citationsOf: (turnId) => sourceCitations.of(turnId),
    restoreSkills: (turnId, snapshots) => skills.restore(turnId, snapshots, skillLoads, loadNative),
    loadedNativeTools: () => {
      const names = new Set(loaded.nativeNames());
      return list.list().filter((tool) => names.has(tool.name) && offerable(tool));
    },
    preload: (turnId, names) => {
      const deferred = new Set(list.list().filter((tool) => tool.load === 'deferred' && tool.externalOnly !== true).map((tool) => tool.name as string));
      loadNative(turnId, names.filter((name) => deferred.has(name) && name !== 'skill.read'));
    },
    loadedExternalTools: () => index().tools.filter((tool) => loaded.isLoaded(tool.qualifiedName)),
    withheld: withheldFor,
    readPolicy: rules.readPolicy,
    withRules: (additional) => createHarness({
      ...options,
      history: { undo, log },
      rules: () => {
        const base = rules.current();
        const extra = additional();
        return { rules: [...base.rules, ...extra.rules], ...((base.unreadable === true || extra.unreadable === true) ? { unreadable: true } : {}) };
      },
    }),
    lifecycleHooks: hooks.lifecycle,
    takeHookRuns: hooks.take,
    withheldAnywhere: rules.withheldAnywhere,
    ruleCheck: (tool, params, loadedExternal, turnId) => {
      const restricted = turnId === undefined ? undefined : skillToolRefusal(skillLoads, turnId, tool);
      if (restricted !== undefined) return { denied: restricted };
      const set = rules.current();
      if (set.rules.length === 0 && set.unreadable !== true) return {};
      if (loadedExternal !== undefined) {
        const verdict = rules.externalVerdict(tool, loadedExternal.writes);
        return verdict.effect === 'deny' ? { denied: ruleRefusal(verdict, tool, state) } : {};
      }
      const prep = prepareCall(tool, params);
      if (!prep.ok) return {};
      const { verdict, targets } = rules.verdictFor(prep.value.entry.meta, prep.value.params);
      if (verdict.effect === 'deny') return { denied: ruleRefusal(verdict, tool, state, targets?.opOf?.[verdict.target]) };
      return verdict.effect === 'ask' ? { ask: verdict.rule } : verdict.effect === 'allow' ? { allow: verdict.rule } : {};
    },
  };
}
