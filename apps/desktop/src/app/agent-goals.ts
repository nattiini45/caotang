/**
 * The agent controller's durable goals (agent-harness §7.2): a goal runs iteration by iteration on one shared meter, its checkpoint
 * saved ahead of each; a run a closed tab abandoned is offered for an explicit resume, and nothing restarts one on its own. What the
 * goal action is doing is the `GoalRun` machine (agent-goal-state.ts).
 */
import { t } from '@lingui/core/macro';
import { RUN_LOG_VERSION, parseRunEvents, type BudgetMeter, type Goal, type GoalCheckpoint } from '@caotang/harness';
import { messageOf } from '@caotang/ids';
import { appendGoalCheckpoint, checkpointReadable, createGoalRun, deleteGoalRun, goalRowReadable, markGoalsInterrupted, openGoalRecovery, readAgentSessions, readGoalRun, readGoalRuns, readRun, resumeGoalRun, saveAgentSession, settleGoalRun, type GoalRunRow } from '@caotang/store';

import { goalAbort, goalRunMachine, runningGoal, type GoalRunEvent } from './agent-goal-state.js';
import { AgentQueuedReview } from './agent-queued-review.js';
import type { GoalDraft, GoalRecoveryView } from './agent-types.js';
import { goalWatchOf } from './goal-watch.js';

/** A stored goal row as the panel offers it: the words from its checkpoint, and whether this build can resume it. */
function goalRecoveryView(row: GoalRunRow): GoalRecoveryView {
  const validRow = goalRowReadable(row);
  const readable = validRow && checkpointReadable(row.checkpoint, row.goalId);
  const checkpoint = readable ? row.checkpoint as GoalCheckpoint : null;
  const result = validRow ? row.result : undefined;
  return {
    goalId: row.goalId,
    watch: checkpoint === null ? null : goalWatchOf(checkpoint),
    outcome: result?.status ?? null,
    intent: checkpoint?.goal.intent ?? '',
    status: validRow ? row.status : 'interrupted',
    nextIteration: checkpoint?.nextIteration ?? 1,
    turns: Array.isArray(row.iterationRunIds) ? row.iterationRunIds.length : 0,
    reason: result === undefined ? null : `${result.status}: ${result.reason}`,
    unreadable: !readable,
    resumable: readable && row.status === 'interrupted',
    note: null,
    createdAt: Number.isFinite(row.createdAt) ? row.createdAt : 0,
    updatedAt: Number.isFinite(row.updatedAt) ? row.updatedAt : 0,
  };
}

/* lingui-set comment="Interpolated values: calls, count, error, focus, mode, readError, reason, waiting" */

function goalStopped(): string {
  return t`The goal was stopped.`;
}

export abstract class AgentGoals extends AgentQueuedReview {
  protected get goalUnavailable(): string | null {
    return typeof (globalThis as { navigator?: { locks?: { request?: unknown } } }).navigator?.locks?.request === 'function'
      ? null
      : t`Goal runs need Web Locks to prevent two tabs from running the same goal.`;
  }

  private goalMove(event: GoalRunEvent): void {
    this.goalRun = goalRunMachine.step(this.goalRun, event);
  }

  offerGoal(draft: Omit<GoalDraft, 'id'>): void {
    this.goalDraft = structuredClone({ ...draft, id: ++this.goalDraftSeq });
    this.bump();
  }

  clearGoalDraft(id: number): void {
    if (this.goalDraft?.id !== id) return;
    this.goalDraft = null;
    this.bump();
  }

  /**
   * Reads this project's goal records. An idle call marks any goal a closed tab or a crash left `running` as `interrupted`, which
   * is what makes recovery explicit: the record waits for the writer, and nothing starts a turn on its own. A store that cannot be
   * written leaves the rows as they are; the offer below still reads them.
   */
  override async loadGoals(): Promise<void> {
    const seq = ++this.goalLoadSeq;
    const store = this.session.runtimeStore();
    let markFailed = false;
    if (this.goalUnavailable === null && this.goalRun.kind === 'idle') {
      try {
        await markGoalsInterrupted(store, this.session.projectId, this.clock());
      } catch {
        markFailed = true;
        // A read-only or stale store: the records are still read below, and no goal is resumed from one this build could not mark.
      }
    }
    let rows: readonly GoalRunRow[];
    try {
      rows = await readGoalRuns(store, this.session.projectId);
    } catch {
      if (seq !== this.goalLoadSeq) return;
      if (this.goals.length === 0) return;
      this.goals = [];
      this.bump();
      return;
    }
    let owners: ReadonlySet<string> | null = null;
    try {
      owners = new Set((await readAgentSessions(store, this.session.projectId)).map((row) => row.sessionId));
    } catch {
      owners = null;
    }
    const goals: GoalRecoveryView[] = [];
    for (const row of rows) {
      let view = goalRecoveryView(row);
      if (view.status === 'running' && markFailed) view = { ...view, note: t`The goal’s interruption could not be saved. Reopen the project to try again, or discard the goal record.` };
      if (view.resumable && owners === null) view = { ...view, resumable: false, note: t`The goal’s conversation could not be checked. Reopen the project to try again, or discard the goal record.` };
      else if (view.resumable && !owners?.has(row.sessionId)) view = { ...view, resumable: false, note: t`That goal’s conversation is no longer saved. Discard the goal record.` };
      if (view.resumable) for (const runId of row.iterationRunIds) {
        try {
          const summary = await this.goalIterationSummary(runId, row.checkpoint as GoalCheckpoint);
          if (summary.reservedCalls > 0) view = { ...view, note: t`A model call’s usage was not recorded. Any token, cost or active-time limits are treated as spent.` };
        } catch (error) {
          view = { ...view, resumable: false, note: messageOf(error) };
          break;
        }
      }
      goals.push(view);
    }
    if (seq !== this.goalLoadSeq) return;
    this.goals = goals.sort((a, b) => b.updatedAt - a.updatedAt);
    this.bump();
  }

  private async goalIterationSummary(runId: string, checkpoint: GoalCheckpoint) {
    const run = await readRun(this.session.runtimeStore(), runId);
    const summary = await this.summarizeLogged(runId);
    if (run?.projectId !== this.session.projectId || run.schema !== RUN_LOG_VERSION || run.cannotResume === true || summary === undefined || !summary.resumable) {
      throw new Error(summary?.note ?? 'The goal iteration log cannot be safely resumed.');
    }
    const parsed = parseRunEvents(await this.runLog.events(runId));
    if (!parsed.ok) throw new Error(parsed.detail);
    const ended = parsed.events.findLast((event) => event.t === 'turn.end');
    if (ended !== undefined && !checkpoint.iterations.some((iteration) => iteration.turnId === ended.turnId)) {
      throw new Error('A completed iteration has no saved goal checkpoint. Discard the goal record rather than repeating its work.');
    }
    if (parsed.events.some((event) => event.t === 'step.applied' && event.tool.startsWith('mcp__') && !checkpoint.iterations.some((iteration) => iteration.turnId === event.turnId))) {
      throw new Error(t`The goal iteration already completed an MCP action. Discard the goal record rather than repeating it.`);
    }
    return summary;
  }

  /**
   * Runs a goal from its first iteration, recording the checkpoint ahead of each one. It refuses while another turn or goal runs: a
   * goal run owns the panel until it settles, because it is the thing that decides what the next turn is for.
   */
  async startGoal(goal: Goal, options: { readonly approvedLargeScope?: boolean } = {}): Promise<void> {
    if (this.goalUnavailable !== null) return this.say(this.goalUnavailable, undefined);
    if (this.busy) return this.say(t`The agent is working on another turn. Start the goal when it has finished.`, undefined);
    const abort = new AbortController();
    this.goalMove({ type: 'prepare', action: 'start', goalId: goal.id, abort });
    this.message = null;
    this.bump();
    try {
      if (!(await this.loadSessions()) || this.conversation === null) return;
      if (abort.signal.aborted) return;
      await saveAgentSession(this.session.runtimeStore(), this.conversation);
      if (abort.signal.aborted) return;
      await createGoalRun(this.session.runtimeStore(), {
        goalId: goal.id, projectId: this.session.projectId, sessionId: this.sessionId,
        checkpoint: { goal, approvedLargeScope: options.approvedLargeScope === true, iterations: [], results: [], nextIteration: 1, spend: { modelCalls: 0, promptTokens: 0, completionTokens: 0, estimatedTokens: 0, steps: 0, activeMs: 0 } }, at: this.clock(),
      });
      await this.loadGoals();
      await this.runGoal(goal, { signal: abort.signal, approvedLargeScope: options.approvedLargeScope === true });
    } catch (error) {
      this.say(t`The goal could not be saved, so it was not started: ${{ reason: messageOf(error) }}`, undefined);
    } finally {
      await this.releaseGoalAction();
    }
  }

  /** The writer's explicit resume of an interrupted goal: the same goal, spending what it already spent. */
  async resumeGoal(goalId: string): Promise<void> {
    if (this.goalUnavailable !== null) return this.say(this.goalUnavailable, undefined);
    if (this.goalRun.kind !== 'idle') return;
    if (this.busy) return this.say(t`The agent is working on another turn. Resume the goal when it has finished.`, undefined);
    const abort = new AbortController();
    this.goalMove({ type: 'prepare', action: 'resume', goalId, abort });
    this.message = null;
    this.bump();
    try {
      const recovery = await openGoalRecovery(this.session.runtimeStore(), goalId);
      if (abort.signal.aborted) return;
      if (recovery.kind !== 'offer' || recovery.row.status !== 'interrupted') {
        this.message = t`That goal can no longer be resumed.`;
        return;
      }
      const checkpoint = structuredClone(recovery.row.checkpoint as GoalCheckpoint);
      await this.sessionWrites;
      if (abort.signal.aborted) return;
      if (this.sessionSave.failure !== null) {
        this.message = this.sessionSave.failure;
        return;
      }
      const conversation = (await readAgentSessions(this.session.runtimeStore(), this.session.projectId)).find((row) => row.sessionId === recovery.row.sessionId);
      if (abort.signal.aborted) return;
      if (conversation === undefined) {
        this.message = t`That goal can no longer be resumed.`;
        return;
      }
      if (this.sessionId !== recovery.row.sessionId) {
        await saveAgentSession(this.session.runtimeStore(), { ...conversation, active: true });
        if (abort.signal.aborted) return;
        await this.readConversations();
        if (abort.signal.aborted) return;
        await this.showConversation(conversation);
        if (abort.signal.aborted) return;
      }
      const spend = { ...checkpoint.spend };
      let uncertainUsage = false;
      for (const runId of recovery.row.iterationRunIds) {
        const summary = await this.goalIterationSummary(runId, checkpoint);
        if (abort.signal.aborted) return;
        const logged = summary.restoredSpend;
        uncertainUsage ||= summary.reservedCalls > 0;
        for (const key of ['modelCalls', 'promptTokens', 'completionTokens', 'estimatedTokens', 'steps', 'activeMs'] as const) spend[key] = Math.max(spend[key], logged[key]);
        if (logged.costUsd !== undefined) spend.costUsd = Math.max(spend.costUsd ?? 0, logged.costUsd);
      }
      if (uncertainUsage) {
        const limits = checkpoint.goal.limits;
        if (limits.maxTokens !== undefined) spend.promptTokens = Math.max(spend.promptTokens, limits.maxTokens - spend.completionTokens);
        if (limits.maxCostUsd !== undefined) spend.costUsd = Math.max(spend.costUsd ?? 0, limits.maxCostUsd);
        if (limits.maxActiveMs !== undefined) spend.activeMs = Math.max(spend.activeMs, limits.maxActiveMs);
      }
      await resumeGoalRun(this.session.runtimeStore(), goalId, this.clock());
      await this.runGoal(checkpoint.goal, { checkpoint: { ...checkpoint, spend }, uncertainUsage, signal: abort.signal });
    } catch (error) {
      this.message = t`The goal could not be resumed: ${{ reason: messageOf(error) }}`;
    } finally {
      await this.releaseGoalAction();
    }
  }

  /** Throws a goal's record away. Its turns and what they wrote stay in the project; only the recovery offer goes. */
  async discardGoal(goalId: string): Promise<void> {
    if (this.goalRun.kind !== 'idle') return;
    this.goalMove({ type: 'discard' });
    this.bump();
    try {
      await deleteGoalRun(this.session.runtimeStore(), goalId);
    } finally {
      await this.releaseGoalAction();
    }
  }

  private async releaseGoalAction(): Promise<void> {
    if (goalAbort(this.goalRun)?.signal.aborted === true) this.announcement = goalStopped();
    this.goalMove({ type: 'release' });
    await this.loadGoals();
    this.drainLater();
  }

  /**
   * The run itself: one shared meter, the checkpoint saved ahead of every iteration, and one settled record at the end. A checkpoint
   * that cannot be saved ends the run before that iteration: the meter is never spent on work whose record was lost.
   */
  private async runGoal(goal: Goal, options: { readonly checkpoint?: GoalCheckpoint; readonly uncertainUsage?: boolean; readonly signal: AbortSignal; readonly approvedLargeScope?: boolean }): Promise<void> {
    const store = this.session.runtimeStore();
    const signal = options.signal;
    let meter: BudgetMeter | null = null;
    try {
      signal.throwIfAborted();
      const loop = await this.harnessLoop();
      signal.throwIfAborted();
      const recovered = options.checkpoint === undefined ? undefined : loop.recoverGoalVerifierCheckpoint(options.checkpoint);
      const checkpoint = recovered?.checkpoint;
      const uncertainUsage = options.uncertainUsage === true || recovered?.uncertainUsage === true;
      if (checkpoint !== undefined && (uncertainUsage || checkpoint !== options.checkpoint)) {
        await appendGoalCheckpoint(store, goal.id, { checkpoint, at: this.clock() });
        signal.throwIfAborted();
      }
      meter = loop.createBudgetMeter(goal.limits, checkpoint === undefined ? {} : { restored: checkpoint.spend });
      if (checkpoint !== undefined && goal.limits.maxModelCalls !== undefined && checkpoint.spend.modelCalls >= goal.limits.maxModelCalls) {
        meter.stop({ dimension: 'model-calls', limit: goal.limits.maxModelCalls, spent: checkpoint.spend.modelCalls });
      }
      if (checkpoint !== undefined && uncertainUsage) {
        const spend = checkpoint.spend;
        if (goal.limits.maxTokens !== undefined) meter.stop({ dimension: 'tokens', limit: goal.limits.maxTokens, spent: spend.promptTokens + spend.completionTokens });
        else if (goal.limits.maxCostUsd !== undefined) meter.stop({ dimension: 'cost', limit: goal.limits.maxCostUsd, spent: spend.costUsd ?? 0 });
        else if (goal.limits.maxActiveMs !== undefined) meter.stop({ dimension: 'active-time', limit: goal.limits.maxActiveMs, spent: spend.activeMs });
      }
      this.goalMove({ type: 'run', meter, scope: goal.writeScope ?? { mode: 'full' } });
      const agent = this.sessionFor('chat', loop);
      this.message = null;
      this.bump();
      const owner = this.sessionId;
      const state = this.session.state;
      const runMeter = meter;
      const ownershipFence = (): void => {
        if (this.detached || runningGoal(this.goalRun)?.goalId !== goal.id || this.sessionId !== owner || this.session.state !== state) throw new Error('The goal no longer owns this project and conversation.');
        if (this.sessionSave.failure !== null) throw new loop.GoalVerifierPersistenceError('iteration');
      };
      const run = await loop.createGoalRunner().start(goal, {
        session: {
          ...agent,
          submit: async (intent, submitOptions) => {
            const report = await this.turnWith(intent, {}, (session, turn) => session.submit(intent, { ...turn, ...submitOptions, signal: turn.signal === undefined ? signal : AbortSignal.any([turn.signal, signal]) }), true);
            if (report === null) throw new Error(this.message ?? 'The goal iteration could not start.');
            return report;
          },
        },
        state,
        meter,
        signal,
        verifier: async (input, save, fence) => {
          const savedIteration = async (phase: 'prepared' | 'reserved'): Promise<number> => {
            const row = await readGoalRun(store, goal.id);
            if (row === undefined || !goalRowReadable(row) || !checkpointReadable(row.checkpoint, goal.id) || row.status !== 'running' || row.sessionId !== owner || row.projectId !== this.session.projectId) throw new loop.GoalVerifierPersistenceError('iteration');
            const saved = row.checkpoint as GoalCheckpoint;
            const pending = saved.pendingVerification;
            const iteration = saved.iterations.find(record => record.n === pending?.iteration);
            const runId = iteration === undefined ? undefined : this.runForTurn.get(iteration.turnId);
            if (pending === undefined || pending.phase !== phase || JSON.stringify(saved.goal) !== JSON.stringify(goal) || JSON.stringify(pending.input) !== JSON.stringify(input) || runId === undefined || !row.iterationRunIds.includes(runId)) throw new loop.GoalVerifierPersistenceError('iteration');
            try {
              const summary = await this.goalIterationSummary(runId, saved);
              if (summary.reservedCalls !== 0) throw new Error('The actor usage was not saved.');
            } catch {
              throw new loop.GoalVerifierPersistenceError('iteration');
            }
            return pending.iteration;
          };
          let iteration: number;
          try {
            iteration = await savedIteration('prepared');
          } catch (error) {
            if (signal.aborted) return { kind: 'cancelled' };
            throw error;
          }
          const port = loop.createGoalVerifierPort({
            gateway: this.providers.gateway,
            context: loop.createContextPort({ state, withheld: tool => this.session.harness.withheld(tool) }),
            meter: runMeter, signal,
            route: () => this.reviewRoute(),
            sessionId: owner, turnId: `${owner}.goal-${goal.id}.verify-${iteration}`,
            languages: () => this.languagePolicy(),
            fence: ownershipFence,
          });
          return port(input, async admission => {
            await save(admission);
            if (admission.phase === 'reserved') await savedIteration('reserved');
          }, fence);
        },
        checks: this.session.goalChecks(),
        ...(options.approvedLargeScope === undefined ? {} : { approvedLargeScope: options.approvedLargeScope }),
        ...(checkpoint === undefined ? {} : { checkpoint }),
        withheld: () => this.session.harness.withheldAnywhere(),
        recordCoherence: (file) => this.session.applyCoherenceFile(file),
        saveCheckpoint: async (checkpoint) => {
          await appendGoalCheckpoint(store, goal.id, { checkpoint, at: this.clock() });
          await this.loadGoals();
        },
        saveIteration: async (checkpoint, record) => {
          const runId = this.runForTurn.get(record.report.turnId);
          if (runId === undefined) throw new Error('The goal iteration has no durable run log.');
          await appendGoalCheckpoint(store, goal.id, { checkpoint, runId, at: this.clock() });
          await this.loadGoals();
        },
      });
      await settleGoalRun(store, goal.id, { status: run.status, reason: run.reason, at: this.clock() });
      this.announcement = run.reason;
    } catch (error) {
      const reason = signal.aborted ? goalStopped() : messageOf(error);
      this.message = signal.aborted ? reason : t`The goal stopped unexpectedly: ${{ error: reason }}`;
      if (signal.aborted) this.announcement = reason;
      await settleGoalRun(store, goal.id, { status: signal.aborted ? 'cancelled' : 'failed', reason, at: this.clock() }).catch(() => undefined);
    } finally {
      this.goalMove({ type: 'ran' });
      meter?.dispose();
      await this.loadGoals();
    }
  }
}
