/**
 * `@caotang/harness` — the agent tool registry (agent-harness.md §3), dispatched
 * through the command bus with the permission gate and the activity log applied.
 *
 * What this package is, and what it is not, in one paragraph: it is the tool
 * surface. It declares the frozen fourteen and the extension rows (`doc.import`, `codex.import`, the coherence
 * module's three tools, the Tier-2 gateway `tool.search`, and the storyboard and prompt-pack modules' tools),
 * validates every call against a closed-set schema, prepares each call's
 * commands through the bus's own `validate`, and runs them through `execute()`. A bare harness refuses its
 * four v0.1 port tools (`codex.read`, `scene.draft`, `synopsis.fill`, `continuity.scan`) as not wired.
 * `createAgentPorts()` supplies their implementations, and `createAgentSession()` is the loop on top: the
 * model, the cards, the verify ladder and the report. The coherence engine answers `coherence.scan` and
 * `coherence.setFindingStatus` by default, and `coherence.review` is its default async port (`callAsync`), wired once the
 * app gives a model source. External tools (`mcp.invoke`) are called through `callExternal`, which is asynchronous, and are
 * reachable only once an MCP client is given. README.md has the wire protocol and the module map.
 */

export { turnMarkerFields } from './agent/turn-marker.js';

export { TOOL_METADATA, TOOL_NAMES, capOf, metadataFor, mirroredToolNames, type ToolMetadata, type ToolName } from './metadata.js';
export { createHarness, type Harness, type HarnessOptions, type ToolListing } from './runtime.js';
export { validateMcpReadHook, type McpReadHook } from './mcp-hooks.js';
export { modelHookTransformField, MODEL_HOOK_LIMIT, MODEL_HOOK_PROMPT_MAX, MODEL_HOOK_TOOLS, type ModelHook } from './model-hooks.js';
export {
  NO_RULES,
  evaluateRules,
  globMatches,
  ruleRefusal,
  ruleWarnings,
  scopeNodes,
  withheldAnywhere,
  withheldNodes,
  type CallFacts,
  type CallTargets,
  type PermissionRule,
  type RuleEffect,
  type RuleSet,
  type RulesProvider,
  type SourcedRule,
} from './rules.js';
export { TOOL_TARGETS } from './targets.js';
export { createProductHarness } from './product.js';
export { textSearchPort } from './tools/text-search.js';
// The coherence module's two ports the agent's scan and review read through, and the gateway as the review's model.
export { DIALOGUE_CONTAINER_TYPE, containersOf, dialogueFactsOf } from './coherence-facts.js';
export { computeScanWorker, projectScanInput, type ScanWorkerInput } from './scan-worker.js';
// The Ink compiler loads on demand (dialogue ink-loader.ts); a Node host awaits this before it opens a project, so every dialogue tool and check can compile.
export { loadInkCompiler } from '@caotang/dialogue';
export { backgroundCoherenceModel, gatewayCoherenceModel, reviewContextOf, withReviewLanguages } from './coherence-review-context.js';
export { askBackFor, parsePlan, type AskBack, type AskBackCode, type Plan, type PlanPreflight, type PlanStep } from './plan.js';
// Hooks (hooks.md): the writer's checks at a tool call, and the runner the harness builds from them.
export {
  HOOK_SLOW_MS,
  countWholeWord,
  createHookRunner,
  blockOf,
  exportHookNodes,
  hookMessages,
  foldText,
  hookLabel,
  hookWarnings,
  proseOf,
  type HookInput,
  type HookRun,
  type HookSpec,
} from './hooks.js';
// Macros (extensibility.md §10): the checks that need the registry, and the expansion into a plan.
export {
  checkMacro,
  expandMacro,
  isMacroCommand,
  macroCommandName,
  macroFieldSpec,
  macroEntry,
  macroIntent,
  macroPin,
  macroRisk,
  registryMacroTools,
  type MacroRegistry,
  type MacroRisk,
} from './macro.js';
export { continuityTask, sceneTask } from './agent/scene-task.js';
export { fitToWindow, type ClearedToolResult } from './agent/window.js';
export { wordDiff, type NotesDiffSegment } from './word-diff.js';
export {
  createAgentSession,
  type AgentSession,
  type AgentSessionOptions,
  type ContextPreview,
  type RequestContextPreview,
  type OfferAnswer,
  type PlanOffer,
  type PlanOfferReview,
  type PlanOnlyResult,
  type StageOnlyResult,
  type SubmitOptions,
  type TranscriptionGenerationInput,
  type TurnOptions,
} from './agent/loop.js';
// Slash commands (agent-harness §2): the composer's line, read and resolved without a model.
export {
  BUILTIN_COMMAND_NAMES,
  expandTemplate,
  isCommandName,
  matchCommands,
  menuQuery,
  parseSlash,
  resolveSlash,
  usageOf,
  type BuiltinCommand,
  type SlashArgument,
  type SlashContext,
  type SlashResolution,
} from './commands/slash.js';
export { BUILTIN_COMMANDS } from './commands/builtins.js';
export { docResolverFor } from './commands/resolver.js';
// Permission modes (agent-harness §4): the four modes, the policy a mode is, and the budgets a turn is held to while a mode decides its cards.
export {
  ACCEPT_EDITS_TOOLS,
  DEFAULT_TURN_BUDGET,
  EMPTY_BUDGET_USE,
  ModeError,
  PERMISSION_MODES,
  budgetHit,
  isPermissionMode,
  modePolicy,
  type PermissionMode,
} from './agent/mode.js';
// Run limits (agent-harness §7.1): the meter that reserves each model call's worst case, and the time limits that abort a turn.
export {
  DEFAULT_ACTIVE_MS,
  anySignal,
  createBudgetMeter,
  runLimitWords,
  stepLimitWords,
  type BudgetMeter,
  type BudgetSpend,
  type Reservation,
  type RunLimits,
} from './agent/budget.js';
// Goal runs (agent-harness §7.2): the acceptance checks, the runner that works until they pass, and the write scope it keeps to.
export {
  checkKey,
  checkSpecProblem,
  coherenceScopeSize,
  evaluateCheck,
  evaluateChecks,
  largeScopes,
  type CheckKind,
  type CheckOptions,
  type CheckSpec,
} from './agent/checks.js';
export {
  DEFAULT_MAX_ITERATIONS,
  DEFAULT_STALL_AFTER,
  HARD_MAX_ITERATIONS,
  REGRESSION_OPTIONS,
  createGoalRunner,
  goalRules,
  iterationIntent,
  restoreGoal,
  writeScopeRules,
  type Goal,
  type GoalCheckSpec,
  type GoalOptions,
  type GoalRun,
  type GoalCheckpoint,
  type GoalStatus,
  type RegressionChoice,
  type WriteScope,
} from './agent/goal.js';
export { recoverGoalVerifierCheckpoint, type GoalVerifierPort, type GoalVerifierUnavailableCode } from './agent/goal-verification.js';
export { createGoalVerifierPort, GoalVerifierPersistenceError } from './agent/goal-verifier-call.js';
// Unattended runs (agent-harness §14): the one decider a run nobody watches may have, its job and policy types, and the morning report.
export {
  runUnattendedJobs,
  unattendedPolicyProblem,
  type MorningReport,
  type UnattendedJob,
  type UnattendedJobOutcome,
  type UnattendedPolicy,
} from './agent/unattended.js';
// Background runs (agent-harness §2): the offer's threshold, what a plan costs in model calls, and which staged steps have gone stale.
export {
  BACKGROUND_OFFER_MIN_CALLS,
  backgroundEligibility,
  estimatedModelCalls,
  estimatedStepCalls,
  proposalShapeOk,
  reviewCallBoundOk,
  staleSteps,
  type BackgroundEligibility,
  type ReviewCallBound,
  type StepRevisions,
} from './agent/background.js';
export { PRELOAD_BY_CONTEXT, preloadFor } from './agent/preload.js';
export { projectBytes, runScenario, type Scenario } from './agent/eval.js';
// Delegated agents (agent-harness §2, "Delegate"): the built-in specs, the runner, and the framing a result reaches the planner in.
export {
  DELEGATE_NOTICE,
  GENERAL,
  READER,
  SUBAGENT_SPECS,
  SUBAGENT_SYSTEM_PREFIX,
  SUMMARY_MAX_TOKENS,
  childTools,
  createSubagentRunner,
  type ParentTurnHandle,
  type SubagentSpec,
} from './agent/subagent.js';
export { BRIEF_CAP, BRIEF_TTL_MS, briefRefusal, createBriefLedger, createBriefPorts } from './tools/briefs.js';
export { createAgentPorts, draftModeRefusal, previewFor, codexReadPort } from './agent/ports.js';
// The reads an MCP resource serves, whole, and the node lookups the server's prompts share with the tools (extensibility §9).
export { codexInOrder, readBody, readCodexEntry, readNotes } from './resource-reads.js';
export { CONTAINER, DOCUMENT, descendantsOf, resolveNode } from './resolve.js';
export { CONTINUITY_MAX_DOCS } from './tools/ports.js';
// The timeline model every host reads through (one path: the tool, the SDK, the MCP resources) and the shape of `timeline.read`'s answer (timeline.md §5.1, §9.2).
export { timelineModelFor, timelineReadDataOf } from './tools/timeline-read.js';
// The plan card of `timeline.edit`: its rows and the cap on what a card lists.
export { TIMELINE_CARD_FINDINGS_MAX, TIMELINE_CARD_ROWS_MAX, type TimelineCard, type TimelineCardRow, type TimelineProposal } from './tools/timeline-edit.js';
export type { DeltaFinding as TimelineDeltaFinding } from './tools/timeline-what-if.js';
// The host side of `pictures.view`: its async ports and the transient image outbox the agent loop drains.
export { createPictureOutbox, picturePorts, type PictureOutbox } from './tools/pictures.js';
export { createSourceReadPorts } from './tools/source-reads-port.js';
export { createResearchWritePorts, type ResearchWriteHost } from './tools/research-write-port.js';
export { createSourceCitePort, createCitationStore } from './tools/source-cite-port.js';
export { createObservationTable } from './tools/source-observations.js';
export { createSourceSearchPort } from './tools/source-search-port.js';
// The complete before/after data the three comic tools put on their plan cards.
export type { ComicPreview } from './tools/comics.js';
export {
  reviewPagesOf,
  type PictureTranscriptionGeneration,
  type PictureTranscriptionGenerationPage,
  type PictureTranscriptionHost,
  type PictureTranscriptionPlan,
  type PictureTranscriptionProposal,
  type PictureTranscriptionReviewedPage,
  type PictureTranscriptionReviewPage,
  type PictureTranscriptionReviewResult,
} from './tools/transcription.js';
export {
  buildTranscriptionPrompt,
  compareTranscriptionReads,
  fallbackAttemptsOf,
  parseTranscriptionReply,
  planTranscriptionBatches,
  TRANSCRIPTION_TEMPERATURE,
  type TranscriptionDisagreement,
  type TranscriptionRequestBatch,
} from './tools/transcription-model.js';
export {
  appendLanguageLine,
  assembleProjected,
  contextOverridesOk,
  createContextPort,
  dropLinesOf,
  languageDirective,
  forecastReads,
  mergePreviews,
  withLanguages,
  type AssembledCall,
  type ContextComputeAsync,
  type ContextPort,
  type ContextRequest,
  type LanguagePolicy,
} from './agent/context.js';
export type { ProjectedContextInput } from '@caotang/context';
// What a turn read from the provider's prompt cache, and the planner calls that missed it (agent-harness §5, "Prompt cache").
export { CACHE_MISS_CAUSES, CacheWatch, stableToolOrder } from './agent/cache-watch.js';
// The Context section's preview: the prompt a scene draft would send, assembled as the loop assembles it (context-assembly §5).
export { instructionsReport, scenePromptPreview } from './agent/step-preview.js';
// The plan card renders a step's prompt preview; the app reads its shape from here, not from @caotang/context.
export { summaryPrefix, withheldState } from '@caotang/context';
export type { AgentAttachment, ContextConfig, ContextOverrides, ContextRef, ContextResourceAttachment, ManuscriptPassageAttachment, PreviewLayer, PromptPreview, RecordExcerptAttachment, SourcePassageAttachment } from '@caotang/context';
export { DEFAULT_INSTRUCTIONS_BUDGET, LAYER_IDS, REQUEST_PIN_REASON } from '@caotang/context';
export {
  MODEL_BACKED_TOOLS,
  RESOLVE_BADGE,
  advance,
  applyEdit,
  canAdvance,
  dependencyBadges,
  groupCards,
  planCardOf,
  reviewCostAt,
  reviewCostOf,
  stagedOf,
  costLineRef,
  type EditableSteps,
  type PlanCardView,
  type PlanEdit,
  type PlanStepView,
  type ReviewLimitsSource,
  type StatusCard,
  type StatusState,
  type StepCost,
} from './agent/cards.js';
// The turn's task list (agent-harness §8): derived from the events, shown in the agent header and at the top of the turn.
export {
  TASK_PHRASES,
  budgetLevelOf,
  emptyTaskList,
  firstSentence,
  headerLineOf,
  headerRefOf,
  phraseFor,
  reduceTaskList,
  type NameOf,
  type TaskItem,
  type TaskList,
  type TaskState,
} from './agent/progress.js';
export {
  CHECKPOINT_LABEL,
  DEFAULT_MAX_MODEL_CALLS,
  EXTERNAL_CHECKPOINT_NOTE,
  STEP_EXTERNAL_CHECKPOINT_NOTE,
  type AgentEvent,
  type CardRecord,
  type CompactionActivity,
  type Decision,
  type PendingCard,
  type SteeringNote,
  type TraceEntry,
  type TurnPhase,
  type TurnReport,
} from './agent/events.js';

// The run log (agent-harness §5.1): events written ahead of the work, the resume check, and an in-memory port.
export {
  NOT_LOGGED_NOTICE,
  RUN_LOG_VERSION,
  createMemoryRunLog,
  createRunWriter,
  newRunRecord,
  parseRunEvents,
  planResume,
  structureDigest,
  summarizeRun,
  type MemoryRunLog,
  type RunEvent,
  type RunEventDraft,
  type RunLogPort,
  type RunRecord,
} from './agent/run-log.js';

// The agent trace (agent-harness §5.2): the `caotang.trace/1` records, the in-tab store, the gateway's observer and the reader.
export {
  REQUIRED_FIELDS,
  TRACE_MAX_BYTES,
  TRACE_MAX_TURNS,
  TRACE_RECORD_CAP,
  TRACE_REVIEWS,
  createTraceStore,
  omitRecord,
  parseTrace,
  traceGateway,
  type MachineTraceRecord,
  type Text as TraceText,
  type TraceExportOptions,
  type TraceInput,
  type TraceKind,
  type TraceMessage,
  type TraceRecord,
  type TraceSink,
  type TraceStore,
  type TraceTurn,
} from './agent/trace.js';

// Replay (agent-harness §8.1): a recorded call, a recorded turn, or a recorded turn answered by its cassette, on a scratch copy.
export {
  ReplayRefusal,
  cassetteScripts,
  estimateReplay,
  indexTrace,
  recordedCalls,
  recordedDecisions,
  replay,
  type DraftDiff,
  type ReplayEstimate,
  type ReplayMode,
  type ReplayResult,
  type ReplaySource,
  type ReplayStop,
  type ReplayTarget,
  type StepDiff,
  type UsageSummary,
} from './agent/replay.js';
export {
  DRAFT_SYSTEM_PREFIX,
  COMPACTION_SYSTEM_PREFIX,
  COMPACTION_SECTIONS,
  PLANNER_SYSTEM_PREFIX,
  REPLY_SCHEMA_HINT,
  parseReply,
  plannerSystem,
  plannerSystemNative,
  plannerToolDefs,
  plannerTools,
  refusalSentence,
  MORE_TOOLS_LINE,
} from './agent/protocol.js';
export { importScanSentence, scanImport, turnNonce, UNTRUSTED_RULE } from './agent/untrusted.js';
export { parseDeriveReply } from './agent/storyboard-model.js';
export { QUOTE_MIN_WORDS, quotedProjectText, wordsOfText } from './agent/egress-check.js';
export { complete, TurnStopped, type Finding, type ModelCall } from './agent/drafting.js';
export { synopsisInstruction } from './agent/synopsis.js';
export { param, toJsonSchema, type JsonSchema, type ParamSpec } from './schema.js';
export { checkParams } from './validate.js';
export { annotationsFor, IDEMPOTENCY_KEY_META, mcpExposure, type ExposureInput } from './mcp.js';
export { type AsyncToolPort, type CallParams, type ToolOutcome, type ToolPort, type ToolValue, type TurnContext } from './types.js';
export { estimateTokens, fitsCap } from './tokens.js';
export { refusal } from './errors.js';
export { countIn, excludedBy } from './tools/coherence.js';
// The writer's codex import from the app (codex.md §7.1): the pure plan of rows into one `codex.importBatch`, never an agent tool.
export { planCodexImportBatch, type CodexImportRow } from './codex-import-batch.js';
export { parsedSkillsOf, skillLabel, skillStatesOf } from './tools/skills.js';
