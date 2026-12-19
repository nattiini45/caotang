/** context — the loop context shared by the phase modules: session state, stable services and getters. `loop.ts` builds it once and links each phase module onto it in order. */

import { summaryPrefix, type RecentTurn, type SessionSummary } from '@caotang/context';
import type { Gateway } from '@caotang/gateway';
import { newId } from '@caotang/ids';
import { createContextPort, type ContextPort } from '../context.js';
import { DEFAULT_MAX_MODEL_CALLS, type AgentEvent, type TurnReport } from '../events.js';
import { DEFAULT_PERMISSION_MODE, EMPTY_BUDGET_USE, isPermissionMode, modePolicy, type BudgetUse, type ModePolicy, type PermissionMode, type TurnBudget } from '../mode.js';
import type { Harness } from '../../runtime.js';
import { createSubagentRunner } from '../subagent.js';
import { TRACE_REVIEWS, type TraceInput } from '../trace.js';
import { stepTurnMarker, turnMarkerFields, turnMarkerTable, type TurnMarker, type TurnMarkerEvent } from '../turn-marker.js';
import type { AgentSessionOptions } from '../loop.js';
import type { CompactionPolicy, Pins, Turn } from './types.js';
import type { AwaitedApi } from './awaited.js';
import type { BudgetApi } from './budget.js';
import type { CardRunApi } from './card-run.js';
import type { CardsApi } from './cards.js';
import type { CompactionApi } from './compaction.js';
import type { ConverseApi } from './converse.js';
import type { DelegationApi } from './delegation.js';
import type { EventsApi } from './events.js';
import type { ModelCallApi } from './model-call.js';
import type { PersistenceApi } from './persistence.js';
import type { PlanRunApi } from './plan-run.js';
import type { PreviewsApi } from './previews.js';
import type { ReadsApi } from './reads.js';
import type { RoutingApi } from './routing.js';
import type { RunApi } from './run.js';
import type { StagingApi } from './staging.js';
import type { StatusCardsApi } from './status-cards.js';
import type { ToolsApi } from './tools.js';
import type { TurnApi } from './turn.js';
import type { WireApi } from './wire.js';
import type { WritesApi } from './writes.js';

export interface LoopBase {
  readonly options: AgentSessionOptions;
  readonly harness: Harness;
  readonly gateway: Gateway;
  readonly context: ContextPort;
  readonly emit: (event: AgentEvent) => void;
  readonly trace: (record: TraceInput) => void;
  readonly hasSink: () => boolean;
  readonly now: () => number;
  readonly maxRetries: number;
  readonly sessionName: string;
  readonly usageSessionId: string;
  readonly compaction: CompactionPolicy;
  readonly started: RecentTurn[];
  readonly finished: TurnReport[];
  readonly markers: Map<string, TurnMarker>;
  readonly running: Map<string, Turn>;
  readonly stepCalls: Map<string, { readonly stepId: string; readonly callId: string }[]>;
  readonly loadEvery: () => boolean;
  readonly subagents: ReturnType<typeof createSubagentRunner>;
  readonly autoLocked: () => boolean;
  readonly modeNow: () => PermissionMode;
  readonly policyOf: (turn: Turn) => ModePolicy;
  readonly recentTurns: () => RecentTurn[];
  readonly changeSummary: (turnId: string, summary: SessionSummary | undefined, reason: 'coverage' | TurnMarkerEvent['type'] | 'edit') => void;
  readonly moveMarker: (turnId: string, event: TurnMarkerEvent) => void;
  readonly configured: () => Partial<TurnBudget> | undefined;
  readonly boundNow: () => number;
  latestPins: Pins;
  maxModelCalls: number;
  sessionUse: BudgetUse;
  sessionSummary: SessionSummary | undefined;
  turnCounter: number;
}
export interface LoopContext extends LoopBase, ToolsApi, WireApi, EventsApi, PreviewsApi, BudgetApi, PersistenceApi, RoutingApi, StatusCardsApi, ModelCallApi, StagingApi, DelegationApi, CardsApi, ReadsApi, PlanRunApi, AwaitedApi, CardRunApi, WritesApi, CompactionApi, ConverseApi, TurnApi, RunApi {}

export function createLoopContext(options: AgentSessionOptions, hooks: { readonly trace: (record: TraceInput) => void; readonly hasSink: () => boolean }): LoopBase {
  const { harness, gateway } = options;
  // The project is read at each call, so a session follows the project as the writer changes it. The model's
  // limits are read at each call too, so they follow the profile and model the session is calling (context-assembly §5).
  // The pins of the turn that started last: the default port has no turn to read them from.
  let latestPins: Pins = { profileId: options.profileId, model: options.model, thinking: options.thinking };
  const context =
    options.context ??
    createContextPort({
      state: () => harness.state,
      config: () => ({ model: gateway.modelLimits(latestPins.profileId, latestPins.model, latestPins.thinking) }),
      withheld: (tool) => harness.withheld(tool),
    });
  const emit = (event: AgentEvent): void => options.emit?.(event);
  const now = options.clock ?? Date.now;
  const trace = hooks.trace;
  const hasSink = hooks.hasSink;
  const configured = (): Partial<TurnBudget> | undefined => (typeof options.budget === 'function' ? options.budget() : options.budget);
  const boundNow = (): number => options.maxModelCalls ?? configured()?.maxModelCalls ?? DEFAULT_MAX_MODEL_CALLS;
  /** The model-call bound of the turn that started last, as `latestPins` is: read at each turn, so a change in Settings applies to the next one. */
  let maxModelCalls = boundNow();
  const maxRetries = options.maxRetries ?? 2;
  const sessionName = options.sessionId ?? newId('cmd').slice('cmd_'.length);
  const usageSessionId = options.usageSessionId ?? sessionName;
  const finished: TurnReport[] = [];
  /** Every turn this session has started, oldest first, with its intent: what L6 is built from (context-assembly §2). */
  const started: RecentTurn[] = (options.history ?? []).map((turn) => ({ ...turn }));
  let sessionSummary = options.summary === undefined ? undefined : { ...options.summary, covers: { ...options.summary.covers } };
  const compaction: CompactionPolicy = {
    auto: options.compaction?.auto ?? true,
    keepTurns: options.compaction?.keepTurns ?? 2,
    triggerTurns: options.compaction?.triggerTurns ?? 6,
    summaryTokens: options.compaction?.summaryTokens ?? 600,
    keepToolResults: options.compaction?.keepToolResults ?? 3,
  };
  if (typeof compaction.auto !== 'boolean' ||
    !Number.isSafeInteger(compaction.keepTurns) || compaction.keepTurns < 1 ||
    !Number.isSafeInteger(compaction.triggerTurns) || compaction.triggerTurns < 0 ||
    !Number.isSafeInteger(compaction.summaryTokens) || compaction.summaryTokens < 1 ||
    !Number.isSafeInteger(compaction.keepToolResults) || compaction.keepToolResults < 0) throw new RangeError('The compaction policy needs positive whole-number keepTurns and summaryTokens, non-negative whole-number triggerTurns and keepToolResults, and a boolean auto flag.');
  const markers = new Map<string, TurnMarker>(started.map((turn) => {
    const restored = turn.restoredAt === undefined ? undefined : { at: turn.restoredAt, ...(turn.restoredFromStep === undefined ? {} : { fromStep: turn.restoredFromStep }) };
    return [turn.turnId, turn.rewound === true ? { kind: 'rewound', ...(restored === undefined ? {} : { restored }) }
      : restored === undefined ? { kind: 'live' } : { kind: 'restored', ...restored }];
  }));
  const recentTurns = (): RecentTurn[] => started.map((turn) => ({ ...turn, ...turnMarkerFields(markers.get(turn.turnId) ?? { kind: 'live' }) }));
  const changeSummary = (turnId: string, summary: SessionSummary | undefined, reason: 'coverage' | TurnMarkerEvent['type'] | 'edit'): void => {
    sessionSummary = summary;
    emit({ type: 'session.summary.changed', turnId, role: options.role ?? 'chat', reason, ...(summary === undefined ? {} : { summary }) });
  };
  if (sessionSummary !== undefined && summaryPrefix(sessionSummary, recentTurns()) === undefined) changeSummary(sessionSummary.covers.to, undefined, 'coverage');
  const moveMarker = (turnId: string, event: TurnMarkerEvent): void => {
    const from = markers.get(turnId);
    if (from === undefined) return;
    const next = stepTurnMarker(from, event);
    if (next === from) return;
    const covered = sessionSummary === undefined ? undefined : summaryPrefix(sessionSummary, recentTurns());
    markers.set(turnId, next);
    if (covered?.some((turn) => turn.turnId === turnId)) changeSummary(turnId, undefined, event.type);
    trace({ kind: 'machine', at: now(), turnId: TRACE_REVIEWS, machine: turnMarkerTable.id, subjectId: turnId, from: from.kind, event: event.type, to: next.kind });
  };
  /**
   * The call id each step of a turn was dispatched under, in the order the steps ran: the step's status-card id, and the id its commands carry
   * (a plan names a step `<plan>.<index>`, a mixed plan's native run `<prefix>.s<k>.<index>`, a one-step card its own id). `restoreStep` reads
   * it, so a restore never rebuilds a call id from a card id.
   */
  const stepCalls = new Map<string, { readonly stepId: string; readonly callId: string }[]>();
  let turnCounter = started.reduce((highest, turn) => {
    const suffix = turn.turnId.startsWith(`${sessionName}.turn-`) ? Number(turn.turnId.slice(`${sessionName}.turn-`.length)) : 0;
    return Number.isSafeInteger(suffix) && suffix >= 0 ? Math.max(highest, suffix) : highest;
  }, Math.max(0, (options.nextTurn ?? 1) - 1));
  /** The turns that are running, by id: what `steer` reaches. */
  const running = new Map<string, Turn>();

  const loadEvery = (): boolean => options.loadEveryTool?.() === true;
  const subagents = createSubagentRunner({ tools: () => harness.tools(), previewPlan: (plan) => harness.previewPlan(plan), context });

  const autoLocked = (): boolean => (typeof options.lockAuto === 'function' ? options.lockAuto() : options.lockAuto === true);

  /** The mode in force now. A mode that reads as `auto` while `auto` is locked is `ask`, so a stored value cannot reach it. */
  const modeNow = (): PermissionMode => {
    const raw = typeof options.mode === 'function' ? options.mode() : options.mode;
    const mode = isPermissionMode(raw) ? raw : DEFAULT_PERMISSION_MODE;
    return mode === 'auto' && autoLocked() ? DEFAULT_PERMISSION_MODE : mode;
  };

  /** The policy of the mode in force, read at each card. The turn keeps the mode it last read for its report. */
  const policyOf = (turn: Turn): ModePolicy => {
    const policy = modePolicy(modeNow(), {
      ...(autoLocked() ? { lockAuto: true } : {}),
      // A turn that took in text from outside is tainted for the rest of the turn, and so is a session whose host says its project holds some.
      taint: () => turn.tainted || options.taint?.() === true,
      ...(options.noHuman === true ? { noHuman: true } : {}),
    });
    turn.mode = policy.mode;
    return policy;
  };

  /** What the finished turns of this session used, for the session's limits. */
  let sessionUse: BudgetUse = EMPTY_BUDGET_USE;

  return {
    options,
    harness,
    gateway,
    context,
    emit,
    trace,
    hasSink,
    now,
    maxRetries,
    sessionName,
    usageSessionId,
    compaction,
    started,
    finished,
    markers,
    running,
    stepCalls,
    loadEvery,
    subagents,
    autoLocked,
    modeNow,
    policyOf,
    recentTurns,
    changeSummary,
    moveMarker,
    configured,
    boundNow,
    get latestPins() { return latestPins; },
    set latestPins(value: Pins) { latestPins = value; },
    get maxModelCalls() { return maxModelCalls; },
    set maxModelCalls(value: number) { maxModelCalls = value; },
    get sessionUse() { return sessionUse; },
    set sessionUse(value: BudgetUse) { sessionUse = value; },
    get sessionSummary() { return sessionSummary; },
    set sessionSummary(value: SessionSummary | undefined) { sessionSummary = value; },
    get turnCounter() { return turnCounter; },
    set turnCounter(value: number) { turnCounter = value; },
  };
}
