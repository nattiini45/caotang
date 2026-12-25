/**
 * The agent controller's state and the helpers every layer of it shares (agent.ts describes the controller and lists the layers).
 * Every field lives here, so the controller's state reads in one place; a call from a lower layer to a higher one is declared
 * abstract below.
 */
import { t } from '@lingui/core/macro';
import type { GhostPreview } from '@caotang/editor/tiptap';
import type { ProfileView, TaskRole, ThinkingLevel } from '@caotang/gateway';
import { confidentialityPolicyOf } from '@caotang/bus';
import {
  DEFAULT_ACTIVE_MS,
  type AgentSession,
  type ContextComputeAsync,
  type ContextConfig,
  type ContextOverrides,
  type LanguagePolicy,
  type MorningReport,
  type PermissionMode,
  type PlanStep,
  type RunLimits,
  type RunLogPort,
  type RunRecord,
  type TraceInput,
  type TraceSink,
  type TurnOptions,
  type TurnReport,
} from '@caotang/harness';
import { messageOf, newId } from '@caotang/ids';
import { createRunLogPort, nodeById, recordGoalIteration, type AgentSessionRow } from '@caotang/store';

import type { AgentSnapshot, BackgroundOptions, GoalDraft, GoalRecoveryView, ReviewHold, SubmitOptions } from './agent-types.js';
import type { GhostView, TurnRecord } from './agent-model.js';
import { initialAgentState, controllerTurn, stepAgentState, agentControllerTable, type AgentStateEvent, type ParkedOffer } from './agent-state.js';
import { runningGoal, type GoalRun } from './agent-goal-state.js';
import type { SessionSelection } from './agent-session-state.js';
import type { SessionTurnPresentation } from './agent-session-model.js';
import { DEFAULT_AGENT_SETTINGS, type AgentSettings } from './settings.js';
import type { ProviderService } from './providers.js';
import type { ProjectSession } from './session.js';
import { TaskQueue, type TaskAgent, type TaskReviewRunner } from './task-queue.js';
import { TaskStore, type TaskRecord } from './task-store.js';
import type { QueuedReviewApproval, QueuedReviewRoute } from './queued-review.js';
import type { CommandNote } from './slash-model.js';
import type { SaveChannelState } from './save-channel.js';
import { definedFields } from './defined.js';
import type { UnattendedRunHandle } from './unattended';
import { uiLocale } from '../i18n/format-locale.js';
import type * as LazyHarness from './lazy-harness.js';

/** The agent loop's factories and the session's harness, a separate download that the first turn or task asks for (lazy-harness.ts). */
export type HarnessModule = typeof LazyHarness;

/** The download is one request for the page: a later turn reuses it, and one that failed is asked for again. */
let harnessModule: Promise<HarnessModule> | null = null;
export function loadHarnessModule(): Promise<HarnessModule> {
  harnessModule ??= import('./lazy-harness.js').catch((error: unknown) => {
    harnessModule = null;
    throw error;
  });
  return harnessModule;
}

/** How L6 words the time of a restore: the writer's own clock, as `HH:MM`. */
function localClockTime(epochMs: number): string {
  const at = new Date(epochMs);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

/** The profile, model and thinking level whose limits a session's prompts are assembled with (context-assembly §5). */
export interface LimitPins {
  readonly profileId: string;
  readonly model?: string;
  readonly thinking?: ThinkingLevel;
}

/** The pins of a role's resolution, or undefined when no profile exists. */
export function pinsOf(resolved: { readonly profile: ProfileView; readonly model: string; readonly thinking?: ThinkingLevel } | undefined): (LimitPins & { readonly model: string }) | undefined {
  if (resolved === undefined) return undefined;
  return { profileId: resolved.profile.id, model: resolved.model, ...(resolved.thinking === undefined ? {} : { thinking: resolved.thinking }) };
}

/* lingui-set comment="Interpolated values: calls, count, error, focus, mode, readError, reason, waiting" */

// Said without a pointer to the first-run card, which the writer can dismiss for good (settings firstRun), so it may not be on screen.
export function noProviderText(): string {
  return t`No provider is active. Add one in Settings > Providers to use the agent.`;
}

export abstract class AgentControllerBase {
  protected turns: TurnRecord[] = [];
  protected state = initialAgentState();
  protected startupTrace: { at: number; from: AgentSnapshot['phase']; event: AgentStateEvent['type']; to: AgentSnapshot['phase'] }[] = [];
  protected endTrace: Extract<TraceInput, { kind: 'turn.end' }> | null = null;
  /** The turn whose `turn.start` reached the trace last; the controller's rows for any other turn wait for theirs (#1032). */
  protected tracedTurnId: string | null = null;
  protected turnsStarted = 0;
  protected queueSeq = 0;
  protected announcement = '';
  protected readonly runLog: RunLogPort;
  protected runCopyWork: Promise<void> = Promise.resolve();
  protected runCopyFailure: string | null = null;
  /**
   * The agent session one open panel keeps across turns (context-assembly §2, L6), one for each task role a turn has run under: the
   * loop's `started` RecentTurn array lives in its closure, so the next turn's prompt carries the prior turns as L6. It is created on
   * the first turn of its role and never rebuilt; the profile, model and thinking level are the turn's own (`TurnOptions`), so a
   * provider switch keeps the conversation. Per-turn state is cleared by `harness.endTurn` on every settlement.
   */
  protected sessions = new Map<TaskRole, AgentSession>();
  protected readonly conversationAgents = new Map<string, Map<TaskRole, AgentSession>>();
  protected selection: SessionSelection = { kind: 'unloaded' };
  protected selectionRequest = 0;
  protected sessionLoading: Promise<boolean> | null = null;
  protected sessionWrites: Promise<void> = Promise.resolve();
  protected drainingQueue = false;
  protected turnSettled: Promise<void> = Promise.resolve();
  protected sessionSave: SaveChannelState = { kind: 'idle', failure: null };
  protected conversations: AgentSessionRow[] = [];
  protected conversation: AgentSessionRow | null = null;
  protected readonly presentations = new Map<string, SessionTurnPresentation>();
  protected readonly sessionRunRows = new Map<string, RunRecord>();
  /** The durable goals this project holds, as recovery offers them. */
  protected goals: readonly GoalRecoveryView[] = [];
  protected goalRun: GoalRun = { kind: 'idle' };
  protected goalDraft: GoalDraft | null = null;
  protected goalDraftSeq = 0;
  protected goalLoadSeq = 0;
  protected readonly runForTurn = new Map<string, string>();
  protected readonly roleForTurn = new Map<string, TaskRole>();
  protected readonly liveTurnIds = new Set<string>();
  protected readonly hiddenTurnIds = new Set<string>();
  protected summaryNotice: string | null = null;
  /**
   * The profile, model and thinking level the running turn of each role resolved to, so its session's prompts carry that model's
   * limits (context-assembly §5). A role with no turn running reads what it would resolve to now.
   */
  protected readonly limitPins = new Map<TaskRole, LimitPins>();
  /** Names the current conversation's new turns; a switch selects its stored identity. */
  protected sessionId = newId('cmd').slice('cmd_'.length);
  protected letGoOfUsage: () => void = () => undefined;
  protected usageCache: { revision: number; value: AgentSnapshot['sessionUsage'] } | null = null;
  /** The mode the writer picked for this panel over the setting's default. Not saved: a reload starts from the setting again. */
  protected modeOverride: { readonly mode: PermissionMode } | null = null;
  protected readonly heldRun = new Set<string>();
  /** The drafts of the card the loop is showing. Each is a value of its own, so a draft shown for an earlier card is never this one. */
  protected ghosts: GhostView[] = [];
  /** The drafts that have been on screen in their scene while their card is shown. */
  protected readonly previewed = new Set<GhostView>();
  /** Keys `${cardRevision}:${stepIndex}` of drafts whose diff the review view showed at the card's current revision (issue #75). */
  protected readonly reviewedInDialog = new Set<string>();
  /** The documents whose editor is on screen now. A draft is on screen only in one of these. */
  protected readonly visibleDocs = new Set<string>();
  protected readonly editors = new Map<string, GhostPreview>();
  /** The text a scene's draft has streamed so far, by document, while the model writes it (agent-harness §8). */
  protected readonly streams = new Map<string, string>();
  protected message: string | null = null;
  /** The steps whose approved drafts have not reached the editor of their document yet, by document, in the order they land (editor-engine §15). */
  protected readonly armed = new Map<string, string[]>();
  /** The turn each approved step belongs to, by step id. */
  protected readonly appliedIn = new Map<string, string | null>();
  /** What the open editors in review mode hold marked, by document (ReviewSide.tsx). */
  protected readonly reviewing = new Map<string, ReviewHold>();
  /** What the last slash command said under the Intent box. View state: never saved, never sent to a model. */
  protected commandNote: CommandNote | null = null;
  protected commandGeneration = 0;
  protected readonly listeners = new Set<() => void>();
  protected snapshotValue: AgentSnapshot;
  /** Lets go of the sweep's root for the drafts this controller holds (`attach` registers it). */
  protected letGoOfRetention: () => void = () => undefined;
  /** Whether the writer was told that the interrupted runs could not be checked: once, until a check works again. */
  protected runLogUnreadableTold = false;
  /** The number of the latest check of the interrupted runs, so a check that finishes after a newer one has started is dropped. */
  protected loadSeq = 0;
  protected runHistoryLoad: AgentSnapshot['runHistoryLoad'] = { kind: 'loading' };
  protected readonly runDetailReads = new Map<string, Promise<void>>();
  protected readonly tasks: TaskQueue;
  protected preparedReview: { readonly id: string; readonly approval: QueuedReviewApproval } | null = null;
  protected preparedOfferApproval: QueuedReviewApproval | null = null;
  /** The parked offer's own steps and choices, owned by the controller: what is queued is what was offered, never a caller's copy. */
  protected preparedOffer: { readonly steps: readonly PlanStep[]; readonly contextOverrides?: ContextOverrides } | null = null;
  protected offerAnswer: { readonly held: ParkedOffer; readonly abort: AbortController } | null = null;
  /** The status each task had when the panel last heard of it, so only a change is announced. */
  protected readonly taskStatus = new Map<string, TaskRecord['status']>();
  /** Opening and closing the queue run one after the other, so a panel that attaches twice reads the tasks once at a time. */
  protected queueWork: Promise<void> = Promise.resolve();
  /** The live unattended run, if one is: its handle, how many jobs have ended, and the report when it finishes. */
  protected unattendedRun: { readonly handle: UnattendedRunHandle; readonly total: number; done: number; report: MorningReport | null } | null = null;
  /** The sink and the clock the providers lend a session (agent-harness §5.2). A bare stand-in for the providers lends neither. */
  protected readonly traceSink = (): TraceSink | undefined => (this.providers as Partial<ProviderService>).trace?.sink();
  protected readonly clock = (): number => (this.providers as Partial<ProviderService>).now?.() ?? Date.now();

  constructor(
    protected readonly session: ProjectSession,
    protected readonly providers: ProviderService,
    /** The assembler's budgets, read at each turn so a change in Settings applies to the next one (context-assembly §3). */
    protected readonly contextConfig: () => ContextConfig = () => ({}),
    /** Whether every tool is declared on every request, read at each request so Settings › Agent applies to the next one (agent-harness §3). */
    protected readonly loadEveryTool: () => boolean = () => false,
    background: BackgroundOptions = {},
    /** The Agent settings, read at each card and turn so a change in Settings applies to the next one (agent-harness §4). */
    protected readonly agentSettings: () => AgentSettings = () => DEFAULT_AGENT_SETTINGS,
    protected readonly sessionLimits: () => { readonly days: number; readonly count: number } = () => ({ days: 30, count: 50 }),
  ) {
    this.tasks = new TaskQueue({
      projectId: session.projectId,
      store: background.store ?? new TaskStore(),
      agentFor: (task, sessionId, maxModelCalls) => this.agentForTask(sessionId, maxModelCalls, task),
      reviewFor: (task, sessionId) => this.reviewRunnerFor(task, sessionId),
      foregroundBusy: () => this.busy,
      callCap: (task) => task.recurringTaskId === undefined ? task.cap : Math.min(task.cap, this.agentSettings().budget.maxModelCalls ?? 8),
      ...definedFields({ locksAvailable: background.locksAvailable, sleep: background.sleep }),
    });
    const port = createRunLogPort(session.runtimeStore());
    this.runLog = { ...port, append: async (runId, events, patch) => {
      await port.append(runId, events, patch);
      for (const event of events) if (event.t === 'turn.start') {
        this.runForTurn.set(event.turnId, runId);
        const goal = runningGoal(this.goalRun);
        if (goal !== null) await recordGoalIteration(session.runtimeStore(), goal.goalId, runId, this.clock());
        if (event.hiddenFromPlanner === true) this.hiddenTurnIds.add(event.turnId);
      }
      this.runCopyWork = this.runCopyWork.then(() => this.copyRunLogs(runId)).catch((error: unknown) => {
        this.runCopyFailure = t`The folder copy could not be written: ${{ reason: messageOf(error) }}. The browser’s run log is safe. Check folder access, then retry.`;
        this.bump();
      });
    } };
    this.tasks.subscribe(() => this.onTasksChanged());
    this.snapshotValue = this.buildSnapshot();
    // Confidentiality mode (provider-gateway §10): the gateway reads the open project's hooks before every provider call,
    // so a hook the writer adds, edits or disables applies to the next call without another wiring step.
    const gateway = this.providers.gateway as Partial<ProviderService['gateway']>;
    gateway.setConfidentiality?.(() => confidentialityPolicyOf(this.session.state.manifest.agent?.hooks));
  }

  /* Implemented by the layers above. */
  protected abstract buildSnapshot(): AgentSnapshot;
  protected abstract copyRunLogs(runId?: string): Promise<void>;
  protected abstract onTasksChanged(): void;
  protected abstract agentForTask(sessionId: string, maxModelCalls: number, task?: TaskRecord): Promise<TaskAgent | string>;
  protected abstract reviewRunnerFor(task: TaskRecord, sessionId: string): Promise<TaskReviewRunner | string>;
  protected abstract runNext(): Promise<void>;
  protected abstract sessionFor(role: TaskRole, loop: HarnessModule): AgentSession;
  abstract loadInterrupted(): Promise<void>;
  abstract loadGoals(): Promise<void>;
  protected abstract turnWith(
    intent: string,
    options: SubmitOptions,
    start: (agent: AgentSession, turn: TurnOptions, loop: HarnessModule) => Promise<TurnReport>,
    goalIteration?: boolean,
  ): Promise<TurnReport | null>;
  protected abstract reviewRoute(): QueuedReviewRoute | undefined;

  protected get turn() { return controllerTurn(this.state); }
  protected get actionBusy() { return (this.selection.kind === 'loading' && this.sessionLoading === null) || this.turn !== null || this.state.interrupted.some((run) => run.pending !== null && run.pending !== undefined); }
  protected get busy() { return this.selection.kind === 'loading' || this.actionBusy || this.goalRun.kind !== 'idle'; }
  protected get detached() { return this.state.kind === 'detached'; }
  protected get stopping() { return this.state.kind === 'stopping' || (this.state.kind === 'detached' && this.state.from === 'stopping'); }
  protected get pending() { return this.state.kind === 'parked-on-card' ? this.state.decision.pending : null; }
  protected get resolveDecision() { return this.state.kind === 'parked-on-card' ? this.state.decision.resolve : null; }
  protected get approving() { return this.state.kind === 'approving' ? this.state.approval : null; }
  protected get offer() { return this.state.kind === 'parked-on-offer' ? this.state.offer : null; }
  protected get turnAbort() { return this.turn?.owner ?? null; }
  protected get meter() { return this.turn?.meter ?? null; }
  protected get runningAgent() { return this.turn?.agent ?? null; }
  protected get runningTurnId() { return this.turn?.turnId ?? null; }
  protected get runMode() { return this.turn?.mode ?? null; }
  protected get runCalls() { return this.turn?.calls ?? null; }
  protected get intentForNextTurn() { return this.turn?.intent ?? null; }
  protected get commandForNextTurn() { return this.turn?.command ?? null; }
  protected get providerForNextTurn() { return this.turn?.provider ?? null; }
  protected get queue() { return this.state.queue.messages; }
  protected get queuePaused() { return this.state.queue.paused; }
  protected get pendingNotes() { return this.state.notes.pending; }
  protected get earlyNotes() { return this.state.notes.early; }
  protected get interrupted() { return this.state.interrupted.filter((run) => (run.status === undefined || run.status === 'interrupted') && run.cannotResume !== true); }

  protected move(event: AgentStateEvent): void {
    const previous = this.state;
    this.state = stepAgentState(previous, event);
    if (this.state === previous) return;
    const row = { at: this.clock(), from: previous.kind, event: event.type, to: this.state.kind };
    const turnId = this.runningTurnId ?? controllerTurn(previous)?.turnId ?? null;
    if (turnId === null) {
      this.startupTrace = this.busy ? [...this.startupTrace, row] : [];
      return;
    }
    // A turn that began while traces were off keeps no rows: dropping them is not holding the tail of an unrecorded turn (#1032).
    if (turnId !== this.tracedTurnId) return;
    for (const pending of [...this.startupTrace, row]) this.writeTrace({ kind: 'machine', turnId, machine: agentControllerTable.id, ...pending });
    this.startupTrace = [];
  }

  protected writeTrace(record: TraceInput): void {
    try {
      this.traceSink()?.write(record);
    } catch {
      return;
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The current snapshot. It changes identity only when something the panel shows has changed. */
  snapshot = (): AgentSnapshot => this.snapshotValue;

  /** Tells the subscribers the provider or another input changed, so the snapshot is read again. */
  refresh(): void {
    this.bump();
  }

  protected bump(): void {
    this.snapshotValue = this.buildSnapshot();
    for (const listener of this.listeners) listener();
  }

  /** Says why an action did not go through, in the panel's message line, and answers `result`. */
  protected say<T>(text: string, result: T): T {
    this.message = text;
    this.bump();
    return result;
  }

  /** Starts the next queued message on a microtask, when the queue holds one and may run. */
  protected drainLater(): void {
    if (this.queue.length > 0 && !this.queuePaused && !this.detached) queueMicrotask(() => void this.runNext());
  }

  /**
   * The run limits a turn is held to, from Settings › Agent (agent-harness §7.1): the limits the writer set on tokens, cost and steps,
   * and the time a turn may work (ten minutes unless the writer chose another). A limit left empty is not a run limit.
   */
  protected runLimits(): RunLimits {
    const budget = this.agentSettings().budget;
    return {
      ...definedFields({ maxTokens: budget.maxTokens, maxCostUsd: budget.maxCostUsd, maxSteps: budget.maxSteps }),
      maxActiveMs: budget.maxActiveMinutes === undefined ? DEFAULT_ACTIVE_MS : budget.maxActiveMinutes * 60_000,
    };
  }

  /** The permission mode in force. During a recurring-task turn this is the task's own effective mode (`runMode`); otherwise the writer's pick for this panel, or the setting's default. A locked `auto` reads as Ask. */
  mode(): PermissionMode {
    if (this.runMode !== null) return this.runMode;
    const settings = this.agentSettings();
    const mode = this.modeOverride?.mode ?? settings.defaultMode;
    return mode === 'auto' && settings.lockAuto ? 'ask' : mode;
  }

  /** The mode the app setting names, a locked `auto` read as Ask: the most a run that is not the writer's own pick may be given. */
  settingMode(): PermissionMode {
    const settings = this.agentSettings();
    return settings.defaultMode === 'auto' && settings.lockAuto ? 'ask' : settings.defaultMode;
  }

  /** The first selected node that still exists, or undefined: a deleted node may linger in view state. */
  protected activeNode() {
    for (const id of this.session.view.selection) {
      const node = nodeById(this.session.state, id);
      if (node !== undefined) return node;
    }
    return undefined;
  }

  /** The interface and project languages, read once at the start of each turn (i18n §6.1). */
  protected languagePolicy(): LanguagePolicy {
    return { ui: uiLocale(), project: this.session.state.manifest.project.language ?? 'en' };
  }

  /** Resolves one route without silently substituting another profile or the primary model. */
  protected transcriptionRoute(profileId: string | undefined, model: string | undefined) {
    const id = profileId ?? this.providers.active()?.id;
    if (id === undefined) return undefined;
    const profile = this.providers.get(id);
    if (profile === undefined) return undefined;
    const concrete = model ?? profile.defaultModel;
    return {
      profileId: id,
      model: concrete,
      label: `${profile.name}, ${concrete}`,
      vision: this.providers.gateway.modelCaps(id, concrete).vision === true,
    };
  }

  /**
   * The assembler's config for a session (context-assembly §3, §5): the writer's budgets from Settings, read at each call, and the
   * limits of the model `pins` names, so a step's preview carries the window and the cost the plan card shows. A config that names
   * its own limits (a test's) keeps them.
   */
  protected contextConfigFor(pins: () => LimitPins | undefined): () => ContextConfig {
    return () => {
      const pinned = pins();
      const gateway = (this.providers as Partial<ProviderService>).gateway;
      const model: ContextConfig['model'] = pinned === undefined || gateway === undefined ? undefined : gateway.modelLimits(pinned.profileId, pinned.model, pinned.thinking);
      return { formatTime: localClockTime, ...(model === undefined ? {} : { model }), ...this.contextConfig() };
    };
  }

  /** The agent loop's download and the session's harness, both loaded (lazy-harness.ts). Every turn and task waits here first. */
  protected async harnessLoop(): Promise<HarnessModule> {
    const [loop] = await Promise.all([loadHarnessModule(), this.session.harnessReady()]);
    return loop;
  }

  protected contextCompute(): ContextComputeAsync | undefined {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return undefined;
    return (input, role, languages, signal) => this.session.harnessWorker().assemble(input, role, languages, signal);
  }

  protected nextSessionTurn(role: TaskRole): number {
    const name = role === 'chat' ? this.sessionId : `${this.sessionId}.${role}`;
    const prefix = `${name}.turn-`;
    const ids = [...this.runForTurn.keys(), ...this.providers.gateway.ledger.turnRows().map((row) => row.turnId)];
    const seed = this.conversation?.nextTurn?.[role] ?? 1;
    return ids.reduce((next, id) => {
      const number = id.startsWith(prefix) ? Number(id.slice(prefix.length)) : 0;
      return Number.isSafeInteger(number) && number >= 0 ? Math.max(next, number + 1) : next;
    }, Number.isSafeInteger(seed) && seed > 0 ? seed : 1);
  }
}
