/** The harness's public shapes: what a host passes to `createHarness`, and what it gets back (runtime.ts). */

import type { ActivityLog, CommandError, CommandRegistry, ExecutionOutcome, Result, UndoStore } from '@caotang/bus';
import type { ReviewPlan } from '@caotang/coherence';
import type { ContextOverrides } from '@caotang/context';
import type { ChatMessage } from '@caotang/gateway';
import type { ExternalToolDescriptor, ImageStager, McpClient } from '@caotang/mcp-client';
import type { SkillCatalog } from '@caotang/skills';
import type { ProjectState } from '@caotang/store';

import type { HookInput, HookRun, HookSource } from '../hooks.js';
import type { MacrosOption } from '../macro.js';
import type { McpReadHook } from '../mcp-hooks.js';
import type { ToolMetadata, ToolName } from '../metadata.js';
import type { ModelHook, ModelHookActor, ModelHookRewrite } from '../model-hooks.js';
import type { PlanOptions, PlanOutcome, PlanPreflight } from '../plan.js';
import type { ResultData } from '../results.js';
import type { RulesProvider, SourcedRule } from '../rules.js';
import type { JsonSchema } from '../schema.js';
import type { CoherenceSource } from '../tools/coherence.js';
import type { LoadedSkill, SkillsOption } from '../tools/skills.js';
import type { CitationRecord, CitationStore } from '../tools/source-cite-port.js';
import type { ObservationTable, SourceObservation } from '../tools/source-observations.js';
import type { TimelineProposal } from '../tools/timeline-edit.js';
import type { PictureTranscriptionHost, PictureTranscriptionPlan } from '../tools/transcription.js';
import type {
  AsyncToolPort,
  CallParams,
  HallNameSource,
  PortToolName,
  SessionSnapshot,
  ToolCall,
  ToolEntry,
  ToolOutcome,
  ToolPort,
  ToolValue,
  TurnContext,
} from '../types.js';

export interface HarnessOptions {
  /** The project. Reads and validates against it; the bus applies commands to it. */
  readonly state: ProjectState;
  /** The command registry. Defaults to the store's, which carries every project apply that exists. */
  readonly registry?: CommandRegistry;
  /** The clock for command `createdAt`, which is display only (command-bus §2). */
  readonly clock?: () => number;
  /** Injected implementations for the four port tools. A tool without one is refused as not wired. */
  readonly ports?: Readonly<Partial<Record<PortToolName, ToolPort>>>;
  /** Registry rows a host adds beyond the first-load table, with their schemas already joined. The MCP server uses this for host-only rows. */
  readonly additionalEntries?: ReadonlyMap<ToolName, ToolEntry>;
  /**
   * The only tools this harness has, for a host whose surface is narrower than a project's (the home session). Absent, every row is kept.
   * `agent.plan` must be named when plans are part of the surface. Host-only rows are filtered by the same names their `additionalEntries` use.
   */
  readonly onlyTools?: readonly ToolName[];
  /** Today's session progress, for `project.overview`. Absent when the app does not supply it. */
  readonly session?: () => SessionSnapshot | undefined;
  /** The bus's post-commit notification (command-bus §3, step 7). */
  readonly notify?: (outcome: ExecutionOutcome) => void;
  /**
   * The per-project opt-in for external writes (extensibility §9: "allow external agents
   * to modify my project"). Off by default: an external caller may read, and a write-auto
   * tool it calls is refused. It never lets an external caller run a write-confirm tool,
   * which needs an approval only the app can give.
   */
  readonly externalWrites?: boolean;
  /**
   * The project's hall, named from the definition the host holds (halls.md §7.4). The harness never fetches a definition: the app already loads
   * one for the shells, and an embedding host resolves it from wherever it keeps them. Absent, a hall is named by its id, and a hall-less project
   * is unaffected.
   */
  readonly hallName?: HallNameSource;
  /**
   * The app's MCP client, when it has one (extensibility §3). With it, `tool.search` searches its servers, and an
   * external tool the turn has loaded is callable through `callExternal`, which runs `mcp.invoke`. Without it,
   * `tool.search` answers that no servers are connected, and no external call can be made.
   */
  readonly mcp?: {
    readonly client: McpClient;
    /**
     * Where an external answer's image blocks are staged for `pictures.import` (pictures.md §8.3). The app passes one over the project's
     * staging area and releases it when the project closes. Without it an image block is checked and dropped, never shown to the model.
     */
    readonly images?: ImageStager;
  };
  /**
   * The asset ids present under `assets/` at the time of a call, for `shots.annotate`'s image check (storyboard.md
   * §4). Absent, none are, so an image cannot be assigned: the app supplies the set from its asset store.
   */
  readonly presentAssets?: () => ReadonlySet<string>;
  /**
   * What the app tells the coherence tools: the checks the writer has on, and the dialogue facts of the open project
   * (coherence.md §5.1, Settings › Coherence). Read at each call. Absent, every check runs and no dialogue facts are read.
   */
  readonly coherence?: CoherenceSource;
  /**
   * The async implementations of tools such as `coherence.review` and the picture ports. A port here is run by `callAsync`:
   * a read directly, a write after its plan or confirmation is approved. Absent, the tool is refused as not wired.
   */
  readonly asyncPorts?: Readonly<Partial<Record<PortToolName, AsyncToolPort>>>;
  /** The vision check and per-page review host of `pictures.transcribe`; its async port is wired from this host. */
  readonly transcription?: PictureTranscriptionHost;
  /**
   * The project's skills (extensibility.md §10): the app's lookup of the review the writer holds for a skill. With it, the model is told
   * of each skill that is on, reviewed and open to it (`skillCatalog`) and `skill.load` is wired. Without it, as in the outward MCP
   * server, `skill.load` is refused as not wired and no skill is mentioned.
   */
  readonly skills?: SkillsOption;
  /**
   * The per-turn source observation table and citation records (sources-and-evidence.md §5.1), shared with the host-wired
   * source ports so a citation rests on exactly what the reads returned. Absent, the harness keeps its own — wired hosts pass one
   * instance to both the ports and here, or the turn-end drop and the resume rebuild would miss the ports' rows.
   */
  readonly sourceObservations?: ObservationTable;
  readonly sourceCitations?: CitationStore;
  /**
   * What the app tells the harness about macros: which review it holds for one, if any. The harness reads everything else from the
   * project. Absent, no macro is ever offered or callable — the same failing-closed as a skill with no review source.
   */
  readonly macros?: MacrosOption;
  /**
   * The undo store and the activity log of a host that makes them before the harness exists (the desktop loads the harness after
   * the project is open). Both are given or neither is: the host's undo store replays through its own bus, so the harness registers
   * its calls in it and does not build a second history.
   */
  readonly history?: { readonly undo: UndoStore; readonly log: ActivityLog };
  /**
   * The agent rules (agent-harness §4), read at each call so a change applies to the next one. A deny refuses a call, an ask needs the
   * writer's confirmation, and a read-deny withholds its scope from prompts and read tools. Absent, there are no rules. A provider that
   * throws is read as rules that could not be read, and every call that changes the project is refused.
   */
  readonly rules?: RulesProvider;
  /**
   * The writer's hooks (hooks.md), read at each call so a change applies to the next one. A hook runs after the gate has answered and
   * before the command is dispatched, and again at the plan's preflight; it can block a step, warn, or add a note for the model, and it
   * never approves a call. Absent, there are none.
   */
  readonly hooks?: HookSource;
  readonly mcpHooks?: () => readonly McpReadHook[];
  readonly modelHooks?: () => readonly ModelHook[];
}

/** What the rules say about one step, before it is drafted or carded. */
export interface RuleCheck {
  /** The refusal when a deny rule covers the step. */
  readonly denied?: CommandError;
  /** The ask rule that forces the writer's confirmation of the step. */
  readonly ask?: SourcedRule;
  readonly allow?: SourcedRule;
}

/** A metadata row, plus what the caller needs to decide whether to call the tool. */
export interface ToolListing extends ToolMetadata {
  /** False for `agent.plan`, which is submitted as a plan and not called. */
  readonly callable: boolean;
  /** False for a port tool whose implementation has not been injected. */
  readonly wired: boolean;
  /** True for an async-only port, so it runs through `callAsync` (a read directly, a write after its approval). */
  readonly async: boolean;
  readonly schema: JsonSchema;
  /** The JSON Schema of the row's `ToolValue.data` (results.ts). Absent for `agent.plan`, which has no result to declare. */
  readonly resultSchema?: JsonSchema;
}

/**
 * What an external caller is handed (extensibility §9). It can call a tool, list the tools it may
 * call, and end its own turn. It has no `executePlan` (a plan runs only after the user approves its
 * card in Caotang), no `undo` (it would reverse the user's own work), and no `log`.
 */
export interface ExternalHarness {
  /** The tools an external caller may call in this build: the reads, and the write-auto tools once the project has opted in. */
  tools(): readonly ToolListing[];
  /** Runs one call as an external caller. The source is fixed to `mcp`, and no approval can be passed in. */
  call(call: ToolCall, turn: { readonly turnId: string }): ToolOutcome;
  /** Clears one external turn's caches, as `endTurn` clears a native turn's. */
  endTurn(turnId: string): void;
}

/** What the agent loop adds around one hooked call: a last check before it runs, the rewrite a model hook proposes, and the save after it. */
export interface ActorCallBoundary {
  readonly check: () => CommandError | undefined;
  readonly rewrite?: (replacement: ModelHookRewrite) => void;
  readonly beforeApply?: () => void;
  readonly afterApply: (outcome: ToolOutcome) => void | Promise<boolean>;
}

export interface Harness {
  readonly state: ProjectState;
  withRules(additional: RulesProvider): Harness;
  readonly registry: CommandRegistry;
  /** The undo store every call's effects are registered in. Undo replays through the bus. */
  readonly undo: UndoStore;
  readonly log: ActivityLog;
  /** The surface an external caller is given. See `ExternalHarness`. */
  readonly external: ExternalHarness;
  /** Every tool in the frozen surface and the extension, in table order. */
  tools(): readonly ToolListing[];
  /** Runs one tool call under a turn. A call that names a tool by a literal gets that row's result type (results.ts). */
  call<N extends string>(call: ToolCall & { readonly name: N }, turn: TurnContext): Result<ToolValue<ResultData<N>>, CommandError>;
  hasMcpHook(tool: string): boolean;
  callWithMcpHooks(call: ToolCall, turn: TurnContext, boundary?: ActorCallBoundary): ToolOutcome | Promise<ToolOutcome>;
  modelHooks(): readonly ModelHook[];
  modelHookInput(hook: ModelHook, params: CallParams, proposal?: unknown): readonly ChatMessage[] | undefined;
  callWithHooks(call: ToolCall, turn: TurnContext, boundary?: ActorCallBoundary, actor?: ModelHookActor): ToolOutcome | Promise<ToolOutcome>;
  /** Checks a plan with no effect. Malformed plans come back as a refusal. */
  previewPlan(plan: unknown, options?: PlanOptions): Result<PlanPreflight, CommandError>;
  /**
   * Runs an approved plan as one turn. The caller ends the turn with `endTurn`. `options.from`
   * resumes a plan at a step (the verify ladder retries the step that failed, and nothing before
   * it), and `options.proposals` carries what the agent loop staged for each step.
   */
  executePlan(plan: unknown, turn: TurnContext & { readonly callId: string }, options?: PlanOptions): Result<PlanOutcome, CommandError>;
  /** Clears every per-turn cache and the turn's undo grouping (command-bus §5, §6). */
  endTurn(turnId: string): void;
  /**
   * Runs one call to an external tool the turn has loaded (extensibility §5, §6): `mcp.invoke` validates it against
   * the pinned server tool, gates it by the tool's effective risk, awaits the server and audits the call. The name is
   * the tool's qualified name, from `tool.search`. Only a native turn may call one, and an external host may not.
   */
  callExternal(call: ToolCall, turn: TurnContext): Promise<ToolOutcome>;
  /**
   * Runs one call to an async port (`asyncPorts`), such as `coherence.review` or `pictures.view`. A read needs no approval;
   * a write needs the plan's approval or a one-step confirmation. An external caller may run a read but never an async write.
   */
  callAsync(call: ToolCall, turn: TurnContext, boundary?: ActorCallBoundary, actor?: ModelHookActor): Promise<ToolOutcome>;
  /**
   * The plan of a `coherence.review` step, staged before its card is shown (coherence.md §7 tool 16). Pure: no model is called,
   * so the card shows the documents, the cost estimate and the first prompt before the writer approves.
   */
  reviewPlan(params: CallParams, contextOverrides?: ContextOverrides): Result<ReviewPlan, CommandError>;
  /** The no-model plan of a `pictures.transcribe` step, staged before its card (pictures.md §8.4). */
  transcriptionPlan(params: CallParams): Result<PictureTranscriptionPlan, CommandError>;
  /**
   * A `timeline.edit` step staged before its card (timeline.md §5.1): its ops with the values the project holds now, which the approval holds the
   * batch to. Pure, and no model is asked. A step whose ops the bus refuses is refused here.
   */
  timelineStage(params: CallParams): Result<TimelineProposal, CommandError>;
  /** The one-line addendum for the planner's context that names the external tools loaded this turn, or undefined when none are (context-assembly §2). */
  loadedAddendum(): string | undefined;
  /** The full descriptors of the external tools loaded this turn, for the turn's tool surface (extensibility §5). */
  loadedExternalTools(): readonly ExternalToolDescriptor[];
  /** The deferred native rows loaded this turn, by `tool.search` or a preload, in registry order: callable and wired ones only. */
  loadedNativeTools(): readonly ToolListing[];
  /**
   * The extension skills not offered because a project skill — or an earlier extension — has the same name (extensions.md §5):
   * the clash report the spec says is never silent. Read after `skillCatalog`, which is where the merge happens.
   */
  skillClashes(): readonly { readonly name: string; readonly extension: string }[];
  /**
   * The model's list of skills (context-assembly §2, the second planner addendum): one line per skill that is on, reviewed and open to
   * the model, within its budget, and the names the budget left out. Undefined when there is nothing to say, which is every project
   * with no skills and every harness built without `skills`.
   */
  skillCatalog(): SkillCatalog | undefined;
  /** The skills `skill.load` has loaded under this turn, in the order they were loaded. Forgotten by `endTurn`. */
  loadedSkills(turnId: string): readonly LoadedSkill[];
  loadWriterSkill(selection: { readonly name: string; readonly pin: string; readonly body: string }, turn: TurnContext): ToolOutcome;
  restoreSkills(turnId: string, skills: readonly LoadedSkill[]): Result<void, CommandError>;
  /**
   * Rebuilds a resumed turn's source observation table (sources-and-evidence.md §5.1) from the conversation the
   * run log replays — the reads and searches it holds are the same rows the live turn recorded, so nothing is
   * persisted beyond the log the turn already writes.
   */
  restoreObservations(turnId: string, observations: readonly SourceObservation[]): void;
  /**
   * The citations `source.cite` recorded under this turn, in the order they were cited (sources-and-evidence.md §5.1).
   * Read when the turn's report is assembled — the report carries them so the panel renders its chips from records,
   * never from prose — and the store forgets them with `endTurn`, the report being their lasting home.
   */
  citationsOf(turnId: string): readonly CitationRecord[];
  /**
   * Loads deferred native rows for a turn without a search: a UI action that starts a turn about one of them, or the context table
   * (agent-harness §3). A row that is not deferred is already declared, and a name that is not a row is ignored.
   */
  preload(turnId: string, names: readonly string[]): void;
  /**
   * The rules' answer for a step with these params. A step that does not prepare is not judged here, since its own refusal comes first.
   * `external` names a loaded external tool, whose nodes are unknown: `writes` is whether its effective risk is a write.
   */
  ruleCheck(tool: string, params: unknown, external?: { readonly writes: boolean }, turnId?: string): RuleCheck;
  /** The binder nodes a read-deny keeps from what `tool` reads: prompts, read tools and scans leave them out. */
  withheld(tool: string): ReadonlySet<string>;
  /** The binder nodes a read-deny keeps from any tool: what a prompt built now would leave out, whichever tool it was for. */
  withheldAnywhere(): ReadonlySet<string>;
  readPolicy(): string | undefined;
  /**
   * The hook runs that spoke (a warning, a block, a note) on this turn's calls since the last time this was asked, oldest first. A run
   * that only allowed is not kept. The agent loop reads them into the turn's report and trace (hooks.md §7).
   */
  takeHookRuns(turnId: string): readonly HookRun[];
  lifecycleHooks(input: HookInput & { readonly turnId: string }): readonly HookRun[];
}
