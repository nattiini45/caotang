/**
 * The agent controller's unattended runs (agent-harness §14): jobs run one at a time while the writer is away, each as a task of kind
 * `unattended` in the Inbox, and everything they stage waits there for the morning's review. No card ever waits on the writer.
 */
import { t } from '@lingui/core/macro';
import { createBudgetMeter, metadataFor, unattendedPolicyProblem, type AgentEvent, type Decision, type GoalRun, type MorningReport, type PendingCard, type UnattendedJob, type UnattendedJobOutcome, type UnattendedPolicy } from '@caotang/harness';

import { AgentCommands } from './agent-commands.js';
import { formatCount } from '../i18n/locale.js';
import { createWakeLockRequest, startUnattendedRun, type UnattendedRunHandle } from './unattended';

/* lingui-set comment="Interpolated values: calls, count, error, focus, mode, readError, reason, waiting" */

function jobFailed(): string {
  return t`the job failed`;
}

/** The steps that wrote the project, for the morning report's `applied` count: a read step is `done` too, and is not a write. */
function appliedWrites(steps: readonly { readonly status: string; readonly tool: string }[]): number {
  return steps.filter((step) => {
    if (step.status !== 'done') return false;
    const risk = metadataFor(step.tool)?.risk;
    return risk === 'write-auto' || risk === 'write-confirm';
  }).length;
}

export abstract class AgentUnattended extends AgentCommands {
  /**
   * Starts an unattended run (agent-harness §14): the jobs run one at a time, each as a task of kind `unattended` in the
   * writer's Inbox, everything they stage lands there keyed so a resume never duplicates, and the morning report is the
   * run's answer. The reason a run may not start, in words, or the handle when it may.
   */
  async startUnattended(
    jobs: readonly UnattendedJob[],
    policy: UnattendedPolicy,
  ): Promise<{ readonly ok: true; readonly handle: UnattendedRunHandle } | { readonly ok: false; readonly reason: string }> {
    const problem = unattendedPolicyProblem(policy);
    if (problem !== undefined) return { ok: false, reason: problem };
    const meter = createBudgetMeter(policy.limits);
    const wakeLock = typeof navigator === 'undefined' ? undefined : createWakeLockRequest(navigator as Pick<Navigator, 'wakeLock'>);
    const runJob = async (job: UnattendedJob, decide: (pending: PendingCard) => Promise<Decision>, signal?: AbortSignal): Promise<UnattendedJobOutcome> => {
      const queued = await this.tasks.enqueueUnattended(
        job.kind === 'intent' ? job.intent : job.goal.intent,
        Math.max(1, Math.floor((policy.limits.maxTokens ?? 100_000) / 10_000)),
      );
      if (!queued.ok) return { ok: false, reason: queued.reason };
      const task = queued.task;
      const advance = (event: Parameters<typeof this.tasks.advanceUnattended>[1]): Promise<unknown> => this.tasks.advanceUnattended(task.id, event);
      const stagedKeys = new Set<string>();
      const persistStaged: Promise<void>[] = [];
      let stagedPersistError: string | null = null;
      let stepBase = 0;
      const emit = (event: AgentEvent): void => {
        if (event.type !== 'staged') return;
        // Each staged step becomes one reviewable item, keyed by its turn and step so a resume never duplicates it.
        // Its step index is into the task's growing step list, not the event's: two cards of one turn must not collide.
        const items = event.steps.map((entry, index) => ({
          key: `${event.turnId}/${stepBase + index}`,
          step: stepBase + index,
          state: 'staged' as const,
          proposal: entry.proposal,
        }));
        stepBase += event.steps.length;
        for (const item of items) stagedKeys.add(item.key);
        // The job is not done until its staged items are durable: a reload before then must not lose what the report claims was staged.
        // The steps go with them, so the review of the ready task rebuilds the plan the live card would have shown.
        const steps = event.steps.map((entry) => entry.step);
        persistStaged.push(Promise.all([
          this.tasks.addStagedItems(task.id, items),
          this.tasks.addUnattendedSteps(task.id, steps),
        ]).then(() => undefined).catch((error: unknown) => {
          stagedPersistError = error instanceof Error ? error.message : t`the staged items could not be saved`;
        }));
      };
      let agent: Awaited<ReturnType<typeof this.backgroundSession>>;
      try {
        // `stageEveryWrite`: every write card is the staging decider's to answer, whatever the mode or an allow rule in Settings says.
        agent = await this.backgroundSession(`${this.sessionId}.unattended.${task.id}`, { decide, emit, meter: () => meter, maxModelCalls: Math.max(1, this.agentSettings().budget.maxModelCalls ?? 8), stageEveryWrite: true });
      } catch (error) {
        // A rejected initialization must not strand the persisted task in queued: it is terminal before the reason returns.
        await advance('fail');
        return { ok: false, reason: error instanceof Error ? error.message : jobFailed() };
      }
      if (typeof agent === 'string') {
        await advance('fail');
        return { ok: false, reason: agent };
      }
      await advance('pump');
      await advance('agent-ready');
      /** What a finished job leaves behind: its staged items durable first, then the task's state for the Inbox. */
      const settleStaged = async (): Promise<string | null> => {
        await Promise.all(persistStaged);
        if (stagedPersistError !== null) {
          await advance('fail');
          return stagedPersistError;
        }
        if (stagedKeys.size > 0) await advance('ready');
        return null;
      };
      try {
        if (job.kind === 'goal') {
          // A goal job runs through the goal runner with the same staging decider, the run's meter and its Stop signal.
          // Each iteration is an ordinary turn whose session stages every write (`stageEveryWrite`), so no mode or allow rule
          // approves a card without the decider. The runner has already set the staging stop rule (unattendedGoal), so an
          // iteration that brought no check closer ends the goal instead of staging it again. The goal's own limits must be
          // the run's limits: admission refuses a goal the shared meter does not carry. The closing coherence scan stays
          // read-only: an unattended run applies nothing before the morning review. The dialog's `goal:` line names the whole
          // manuscript as the goal's scope, so it carries the consent the composer asks for (`approvedLargeScope`) over the
          // document guard; scope that is over the guard is a large scope the line already consented to.
          const loop = await this.harnessLoop();
          const runGoal: GoalRun = await loop.createGoalRunner().start(job.goal, {
            session: agent,
            state: this.session.state,
            meter,
            ...(signal === undefined ? {} : { signal }),
            withheld: () => this.session.harness.withheldAnywhere(),
            checks: this.session.goalChecks(),
            recordScan: false,
            approvedLargeScope: true,
          });
          const persistError = await settleStaged();
          if (persistError !== null) return { ok: false, reason: persistError };
          // Counts are computed after the staged items are durable and before branching on how the goal ended: a failed or
          // cancelled goal still leaves its staged items (and any opted-in applied writes) for the morning report.
          const staged = stagedKeys.size;
          const applied = runGoal.iterations.reduce((count, iteration) => count + appliedWrites(iteration.report.steps), 0);
          if (runGoal.status === 'cancelled') {
            await advance('cancel');
            await advance('settle');
            return { ok: false, reason: runGoal.reason, staged, applied };
          }
          if (runGoal.status !== 'passed' && runGoal.status !== 'stalled') {
            await advance('fail');
            // Only a model call the gateway reported as a provider error counts toward the run's pause: a local failure does not.
            const providerFailure = runGoal.iterations.some((iteration) => iteration.report.providerFailure === true);
            return { ok: false, reason: runGoal.reason, staged, applied, ...(providerFailure ? { providerFailure: true } : {}) };
          }
          if (staged === 0) await advance('complete');
          return { ok: true, report: runGoal, staged, applied };
        }
        const report = await agent.submit(job.intent, signal === undefined ? {} : { signal });
        const persistError = await settleStaged();
        if (persistError !== null) return { ok: false, reason: persistError };
        const staged = report.staged?.length ?? stagedKeys.size;
        const applied = appliedWrites(report.steps);
        if (report.status === 'cancelled') {
          await advance('cancel');
          await advance('settle');
          return { ok: false, reason: report.summary, staged, applied };
        }
        if (report.status === 'failed') {
          await advance('fail');
          return { ok: false, reason: report.summary, staged, applied, ...(report.providerFailure === true ? { providerFailure: true } : {}) };
        }
        if (stagedKeys.size === 0) await advance('complete');
        return { ok: true, report, staged, applied };
      } catch (error) {
        await Promise.all(persistStaged);
        await advance('fail');
        // An exception outside the turn's own report is a local failure, not a provider one: it never counts toward the pause,
        // and the staged items already saved stay counted for the morning report.
        const kept = stagedPersistError === null && stagedKeys.size > 0 ? { staged: stagedKeys.size } : {};
        return { ok: false, reason: error instanceof Error ? error.message : jobFailed(), ...kept };
      } finally {
        if (this.unattendedRun !== null) {
          this.unattendedRun.done += 1;
          this.bump();
        }
      }
    };
    const handle = startUnattendedRun(jobs, policy, { meter, runJob, ...(wakeLock === undefined ? {} : { wakeLock }) });
    const tracked = { handle, total: jobs.length, done: 0, report: null as MorningReport | null };
    this.unattendedRun = tracked;
    this.bump();
    void handle.report.then((report) => {
      tracked.report = report;
      this.bump();
      if (document.hidden) this.notifyUnattendedDone(report);
    });
    return { ok: true, handle };
  }

  /** What the panel shows of the live or just-finished unattended run; null before the first run of this visit. */
  unattendedState(): { readonly running: boolean; readonly done: number; readonly total: number; readonly report: MorningReport | null } | null {
    if (this.unattendedRun === null) return null;
    return { running: this.unattendedRun.report === null, done: this.unattendedRun.done, total: this.unattendedRun.total, report: this.unattendedRun.report };
  }

  /** The writer stops the live unattended run: the active job's turn is cut and the queue behind it never starts. */
  stopUnattended(): void {
    this.unattendedRun?.handle.stop();
  }

  /** The run ended out of sight: a notification, only when the writer already allows them. Never a prompt out of the blue. */
  private notifyUnattendedDone(report: MorningReport): void {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const done = report.jobs.filter((job) => job.status === 'done').length;
    const title = t`Overnight run finished`;
    const body = t`${{ done: formatCount(done) }} of ${{ total: formatCount(report.jobs.length) }} jobs finished. What they wrote waits in the Review Inbox.`;
    new Notification(title, { body });
  }
}
