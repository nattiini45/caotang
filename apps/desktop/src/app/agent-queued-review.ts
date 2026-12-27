/**
 * The agent controller's background tasks (agent.ts, "Background tasks"): the offer to run a long plan in the background, the
 * queued coherence review approved from its preview, recurring tasks staged in the Inbox, and the review of a ready task as a turn.
 */
import { plural, t } from '@lingui/core/macro';
import {
  backgroundCoherenceModel,
  excludedBy,
  reviewContextOf,
  reviewCostAt,
  withheldState,
  type AgentSession,
  type ContextOverrides,
  type OfferAnswer,
  type PlanOffer,
  type PlanOfferReview,
  type PlanStep,
  type TurnReport,
} from '@caotang/harness';
import { unaskedEffort } from '@caotang/gateway';
import { computeReview, emptyCoherenceFile, emptyReviewCheckpoint, planReview, publishReview, reviewExecutionPlanOf, threadsByPayoff, type CoherenceRun, type ReviewCheckpoint, type ReviewComputed, type ReviewExecutionPlan, type ReviewPlan } from '@caotang/coherence';
import { messageOf, newId } from '@caotang/ids';
import { getRevision } from '@caotang/store';
import { textDigest } from '@caotang/bus';
import { isolate } from '@caotang/i18n';
import { bodyHash, effectiveMode, effectiveWhenDue, type AgentTask } from '@caotang/tasks';

import { loadHarnessModule, noProviderText, pinsOf, type HarnessModule } from './agent-base.js';
import { AgentRunHistory } from './agent-run-history.js';
import type { ParkedOffer } from './agent-state.js';
import { copyContext } from './context-choices.js';
import { definedFields } from './defined.js';
import type { ReviewChoice } from './coherence-review.js';
import { freezeDeep, reviewCallCap, type QueuedReviewApproval, type QueuedReviewPrepared, type QueuedReviewPreview, type QueuedReviewRoute } from './queued-review.js';
import { TaskConsents } from './task-consents.js';
import { announcementFor, viewOf, type TaskView } from './task-model.js';
import type { EnqueueResult, TaskAgent, TaskReviewRunner } from './task-queue.js';
import type { TaskRecord, TaskReviewReport } from './task-store.js';

type SessionOptions = Parameters<HarnessModule['createAgentSession']>[0];

/* lingui-set comment="Interpolated values: calls, count, error, focus, mode, readError, reason, waiting" */

function noLongerAllowed(): string {
  return t`This task is no longer allowed to start by itself. Review its allowance before running it again.`;
}

function unknownCost(): string {
  return t`This model has no price, so the estimate is unknown, not zero.`;
}

export abstract class AgentQueuedReview extends AgentRunHistory {
  /** The loop's offer. It is parked here until the panel answers it, or the turn is stopped. */
  protected askOffer(offer: PlanOffer): Promise<OfferAnswer> {
    return new Promise<OfferAnswer>((resolve) => {
      if (!this.busy || this.detached || this.stopping) {
        resolve('cancel');
        return;
      }
      this.dropOffer();
      this.preparedOffer = freezeDeep({
        steps: structuredClone(offer.steps),
        ...(offer.contextOverrides === undefined ? {} : { contextOverrides: copyContext(offer.contextOverrides) }),
      });
      this.move({ type: 'offer', offer: { view: { offer, unavailable: this.tasks.unavailable(), error: null }, resolve } });
      const calls = offer.estimatedCalls;
      this.announcement = t`This plan needs ${{ calls }} ${plural(calls, { one: 'model call', other: 'model calls' })}. Choose how it runs.`;
      this.bump();
    });
  }

  /** Cancels an offer that waits, so no answer is left parked. */
  protected dropOffer(): void {
    const held = this.offer;
    this.offerAnswer?.abort.abort();
    this.move({ type: 'offer-answered' });
    held?.resolve('cancel');
  }

  /**
   * The writer's answer to the offer. Run in background queues the plan first, and the turn is told only once it is queued; a plan the
   * queue refuses stays on offer with the reason, and the writer can still run it now or cancel it.
   */
  async answerOffer(choice: OfferAnswer): Promise<void> {
    const held = this.offer;
    if (held === null) return;
    if (choice === 'cancel') return this.settleOffer(held, choice);
    if (this.offerAnswer?.held === held) return;
    if (choice === 'background') {
      if (held.view.unavailable !== null) return;
      const abort = new AbortController();
      this.offerAnswer = { held, abort };
      const queued = await this.queuePlanOffer(held.view.offer, abort.signal);
      if (this.offerAnswer?.held === held) this.offerAnswer = null;
      if (this.offer !== held || abort.signal.aborted) {
        if (!queued.ok && queued.cancelled !== true) this.say(queued.reason, undefined);
        return;
      }
      if (!queued.ok) {
        this.move({ type: 'offer-error', held, error: queued.reason });
        this.bump();
        return;
      }
    }
    this.settleOffer(held, choice);
  }

  /** Lets go of the parked offer and what it prepared, and gives the loop the writer's answer. A cancel also stops a queueing in flight. */
  private settleOffer(held: ParkedOffer, choice: OfferAnswer): void {
    this.preparedOfferApproval = null;
    this.preparedOffer = null;
    if (choice === 'cancel') this.offerAnswer?.abort.abort();
    this.move({ type: 'offer-answered' });
    this.bump();
    held.resolve(choice);
  }

  /**
   * Opens a ready task for review: a turn of its own on the usual card, with the drafts the background staged. Approving applies them
   * as one undo group; cancelling leaves the task ready to open again. A turn that is running is not interrupted for it.
   */
  async reviewTask(id: string): Promise<TurnReport | null> {
    if (this.actionBusy) return this.say(t`The agent is working on another turn. Open this task when it has finished.`, null);
    const found = this.tasks.review(id);
    if (found === undefined) return this.say(t`That task is no longer ready to review.`, null);
    const { task, review } = found;
    const currentTask = this.recurringNow(task.recurringTaskId);
    const options = {
      ...(task.contextOverrides === undefined ? {} : { contextOverrides: task.contextOverrides }),
      ...(task.recurringPermission === undefined ? {} : { mode: effectiveMode(task.recurringPermission, effectiveMode(currentTask?.permission ?? task.recurringPermission), this.settingMode(), this.mode()) }),
      ...(task.recurringTaskId === undefined ? {} : { role: 'background' as const, maxModelCalls: task.cap }),
    };
    const report = await this.turnWith(task.intent, options, (agent, turn) =>
      agent.submitStaged(task.intent, { steps: review.steps }, review.proposals, review.revisions, turn),
    );
    const hasDraftToApply = review.proposals.some((proposal) => proposal !== undefined);
    const readsSucceeded = report !== null && report !== undefined && report.steps.length > 0 && report.steps.every((step) => step.status === 'done');
    if (report?.status === 'applied' || (report?.status === 'replied' && !hasDraftToApply && readsSucceeded)) await this.tasks.markApplied(id);
    return report;
  }

  /** A recurring task as tasks.json holds it now. */
  private recurringNow(id: string | undefined): AgentTask | undefined {
    return this.session.tasksHome()?.current().tasks.find((entry) => entry.id === id);
  }

  /** The background tasks as the project stands now: a draft is out of date the moment its scene changes, not at the next event. */
  taskViews(): readonly TaskView[] {
    return this.tasks.snapshot().map((task) => viewOf(task, this.session.state));
  }

  cancelTask(id: string): Promise<void> {
    return this.tasks.cancel(id);
  }

  resumeTask(id: string): Promise<void> {
    return this.tasks.resume(id);
  }

  dismissTask(id: string): Promise<void> {
    return this.tasks.dismiss(id);
  }

  /** Whether a task is being drafted or waits to be: the leave prompt warns about it. */
  tasksWorking(): boolean {
    return this.tasks.working();
  }

  /** Resolves when the queue has nothing left to run. A test waits on it. */
  tasksIdle(): Promise<void> {
    return this.tasks.idle();
  }

  protected override reviewRoute(): QueuedReviewRoute | undefined {
    const resolved = this.providers.resolveForRole?.('background');
    const profile = resolved?.profile ?? this.providers.active();
    if (profile === undefined) return undefined;
    const model = resolved?.model ?? profile.defaultModel;
    const caps = this.providers.gateway.modelCaps(profile.id, model);
    const saved = resolved?.thinking;
    // The call and its cost keep the level the role saved, even one the model does not list: the gateway settles that against the row.
    // Only the approval's label resolves it to the level the model will take, so an Off the model cannot turn off stays Off for the call.
    const shown = saved !== undefined && caps.effortLevels?.includes(saved) === true ? saved : unaskedEffort(caps);
    return {
      profileId: profile.id,
      model,
      ...(saved === undefined ? {} : { thinking: saved }),
      ...(shown === undefined ? {} : { shownThinking: shown }),
      label: `${profile.name}, ${model}`,
    };
  }

  private reviewFingerprint(scopeDocIds: readonly string[], categories: readonly string[], maxFindings: number, route: QueuedReviewRoute, contextOverrides?: ContextOverrides, legacy = false): string {
    const harness = this.session.harness;
    const withheld = harness.withheld('coherence.review');
    const view = withheldState(this.session.state, withheld);
    const context = reviewContextOf(view, contextOverrides);
    const tree = this.session.state.manifest.tree;
    // §5.5 (D13): the thread declarations each scoped payoff's Stage 1 prompt will list, with the same exclusions the
    // review runs with, so a note added or changed after approval requires a new preview before any provider call.
    const threads = categories.includes('timeline-plot')
      ? (() => {
          const byPayoff = threadsByPayoff(this.session.state, this.session.coherenceFile() ?? emptyCoherenceFile(), excludedBy(withheld));
          return scopeDocIds.map((id) => byPayoff.get(id) ?? []);
        })()
      : undefined;
    const effective = scopeDocIds.map((id) => {
      const node = tree.find((candidate) => candidate.id === id);
      return {
        doc: [id, getRevision(this.session.state, id), node?.title ?? '', node?.status === 'archived'],
        codex: (context.codex?.(id) ?? []).map((block) => [block.key, block.text]),
        story: (context.storySoFar?.(id) ?? []).map((block) => [block.key, block.text]),
      };
    });
    const endpoint = this.providers.get(route.profileId)?.baseUrl ?? null;
    const languages = this.languagePolicy();
    return textDigest(JSON.stringify({
      effective,
      // Omitted while no scoped payoff has declarations, so approvals made before declarations were bound stay valid.
      ...(threads?.some((list) => list.length > 0) ? { threads } : {}),
      categories: [...categories].sort(),
      maxFindings,
      route: legacy
        ? [route.profileId, route.model, route.thinking ?? null, endpoint]
        : [route.profileId, route.model, route.thinking ?? null, route.shownThinking ?? null, endpoint],
      readPolicy: harness.readPolicy() ?? null,
      withheld: [...withheld].sort(),
      language: [languages.ui, languages.project],
    }));
  }

  private reviewExclusions(plan: ReviewExecutionPlan, withheld: ReadonlySet<string>): readonly string[] {
    const tree = this.session.state.manifest.tree;
    const lines: string[] = [];
    for (const id of withheld) {
      const node = tree.find((candidate) => candidate.id === id);
      if (node !== undefined) lines.push(t`Withheld by a read rule: ${{ title: isolate(node.title) }}`);
    }
    for (const doc of plan.documents) {
      for (const key of [...doc.codexDropped, ...doc.storyDropped]) lines.push(t`Left out of ${{ title: isolate(doc.title) }} to fit the budget: ${{ key: isolate(key) }}`);
    }
    return [...new Set(lines)];
  }

  private reviewApprovalFor(plan: ReviewPlan, route: QueuedReviewRoute, contextOverrides?: ContextOverrides): QueuedReviewApproval {
    return freezeDeep({
      plan: structuredClone(reviewExecutionPlanOf(plan)),
      route: structuredClone(route),
      callBound: { extractCalls: plan.estimate.extractCalls, verifyCallsAtMost: plan.estimate.verifyCallsAtMost },
      scopeDocIds: [...plan.scopeDocIds],
      categories: [...plan.categories],
      maxFindings: plan.maxFindings,
      fingerprint: this.reviewFingerprint(plan.scopeDocIds, plan.categories, plan.maxFindings, route, contextOverrides),
      ...(contextOverrides === undefined ? {} : { contextOverrides: copyContext(contextOverrides) }),
    });
  }

  private reviewBoundaryProblem(approval: QueuedReviewApproval): string | null {
    if (this.mode() === 'plan-only') return t`Plan only mode does not run reviews. Switch to Ask, then queue the review again.`;
    const status = this.session.coherenceStatus();
    if (!status.attached) return t`No findings file is open for this project, so the review cannot publish.`;
    if (!status.writable) return t`The findings file is read-only, so the review cannot publish to it.`;
    const route = this.reviewRoute();
    if (route === undefined) return noProviderText();
    const sameRoute = route.profileId === approval.route.profileId && route.model === approval.route.model
      && (route.thinking ?? null) === (approval.route.thinking ?? null)
      && (route.shownThinking ?? null) === (approval.route.shownThinking ?? null);
    // An approval saved before shownThinking joined the route carries a four-element fingerprint and no shownThinking. Its original
    // thinking level is both what it requested and what it displayed, so a resume needs both current values to match it.
    const legacyThinking = approval.route.thinking ?? null;
    const legacyRoute = route.profileId === approval.route.profileId && route.model === approval.route.model
      && (route.thinking ?? null) === legacyThinking && (route.shownThinking ?? null) === legacyThinking;
    if (!sameRoute && !legacyRoute) {
      return t`The Background route changed since this review was approved. Approve the queue preview again.`;
    }
    const withheld = this.session.harness.withheld('coherence.review');
    if (approval.scopeDocIds.some((id) => withheld.has(id))) {
      return t`A read rule now keeps a document this review approved. Approve the queue preview again.`;
    }
    const denied = this.session.harness.ruleCheck('coherence.review', { scope: { mode: 'doc', docIds: [...approval.scopeDocIds] }, categories: [...approval.categories], maxFindings: approval.maxFindings }).denied;
    if (denied !== undefined) {
      return t`A rule now refuses this review: ${{ reason: denied.message }} Approve the queue preview again.`;
    }
    const matches = (sameRoute && this.reviewFingerprint(approval.scopeDocIds, approval.categories, approval.maxFindings, approval.route, approval.contextOverrides) === approval.fingerprint)
      || (legacyRoute && this.reviewFingerprint(approval.scopeDocIds, approval.categories, approval.maxFindings, approval.route, approval.contextOverrides, true) === approval.fingerprint);
    if (!matches) {
      return t`The review's documents or read rules changed since it was approved. Approve the queue preview again.`;
    }
    return null;
  }

  async prepareQueuedReview(choice: ReviewChoice): Promise<QueuedReviewPrepared> {
    if (this.mode() === 'plan-only') return { ok: false, reason: t`Plan only mode does not run reviews. Switch to Ask, then queue the review.` };
    const status = this.session.coherenceStatus();
    if (!status.attached) return { ok: false, reason: t`No findings file is open for this project.` };
    if (!status.writable) return { ok: false, reason: t`The findings file is read-only, so a review cannot publish to it.` };
    const route = this.reviewRoute();
    if (route === undefined) return { ok: false, reason: noProviderText() };
    await this.harnessLoop();
    const denial = this.session.harness.ruleCheck('coherence.review', { scope: choice.scope, ...(choice.categories === undefined ? {} : { categories: choice.categories }), maxFindings: choice.maxFindings }).denied;
    if (denial !== undefined) return { ok: false, reason: t`A rule refuses this review: ${{ reason: denial.message }}` };
    const withheld = this.session.harness.withheld('coherence.review');
    const excluded = excludedBy(withheld);
    const file = this.session.coherenceFile() ?? emptyCoherenceFile();
    let plan: ReviewPlan;
    try {
      plan = planReview(this.session.state, file, {
        scope: choice.scope,
        ...(choice.categories === undefined ? {} : { categories: choice.categories }),
        maxFindings: choice.maxFindings,
        ...(excluded === undefined ? {} : { isExcluded: excluded }),
      }, reviewContextOf(withheldState(this.session.state, withheld)));
    } catch (error) {
      return { ok: false, reason: messageOf(error) };
    }
    if (plan.scopeDocIds.length === 0) return { ok: false, reason: t`No readable documents are in this review's scope. Widen the scope, or check the read rules.` };
    const approval = this.reviewApprovalFor(plan, route);
    const id = newId('cmd');
    this.preparedReview = { id, approval };
    return { ok: true, preview: { id, ...this.reviewPreviewOf(plan, approval, withheld), callBound: structuredClone(approval.callBound) } };
  }

  /** What the writer is shown of a review before approving it: the plan, its route and cost, and what it leaves out. */
  private reviewPreviewOf(plan: ReviewPlan, approval: QueuedReviewApproval, withheld: ReadonlySet<string>) {
    const route = approval.route;
    const cost = reviewCostAt(plan, this.providers.gateway, route.profileId, route.model, route.thinking);
    return {
      plan: structuredClone(plan),
      route: structuredClone(route),
      cost,
      costUnknownReason: cost === undefined ? unknownCost() : null,
      scopeTitles: approval.plan.documents.map((doc) => doc.title),
      exclusions: this.reviewExclusions(approval.plan, withheld),
    };
  }

  async queuePreparedReview(preview: QueuedReviewPreview, signal?: AbortSignal): Promise<EnqueueResult> {
    const held = this.preparedReview;
    if (held === null || held.id !== preview.id) return { ok: false, reason: t`That review preview is no longer held. Approve the queue preview again.` };
    this.preparedReview = null;
    if (signal?.aborted === true) return { ok: false, reason: t`Cancelled before it started.`, cancelled: true };
    const problem = this.reviewBoundaryProblem(held.approval);
    if (problem !== null) return { ok: false, reason: problem };
    const { approval } = held;
    const step: PlanStep = {
      tool: 'coherence.review',
      params: { scope: { mode: 'doc', docIds: [...approval.scopeDocIds] }, categories: [...approval.categories], maxFindings: approval.maxFindings },
      expect: t`A coherence review`,
    };
    const scope = approval.plan.documents.map((doc) => isolate(doc.title)).join(', ');
    return this.tasks.enqueue(t`Coherence review: ${{ scope }}`, [step], approval.contextOverrides, approval, signal);
  }

  discardQueuedReview(preview: QueuedReviewPreview): void {
    if (this.preparedReview?.id === preview.id) this.preparedReview = null;
  }

  async queuePlanOffer(offer: PlanOffer, signal?: AbortSignal): Promise<EnqueueResult> {
    const reviews = offer.reviews ?? [];
    if (reviews.length > 1) return { ok: false, reason: t`Queue one coherence review at a time. Split this plan into one review per task.` };
    const canonical = this.preparedOffer;
    const review = reviews[0];
    if (review === undefined) {
      if (canonical === null) return { ok: false, reason: offerGone() };
      this.preparedOffer = null;
      return this.tasks.enqueue(this.intentForNextTurn ?? '', canonical.steps, canonical.contextOverrides, undefined, signal);
    }
    const approval = this.preparedOfferApproval;
    if (canonical === null || approval === null || approval.fingerprint !== review.fingerprint) return { ok: false, reason: offerGone() };
    this.preparedOfferApproval = null;
    this.preparedOffer = null;
    const problem = this.reviewBoundaryProblem(approval);
    if (problem !== null) return { ok: false, reason: problem };
    return this.tasks.enqueue(this.intentForNextTurn ?? '', canonical.steps, canonical.contextOverrides, approval, signal);
  }

  async acknowledgeReviewTask(id: string): Promise<void> {
    await this.tasks.acknowledge(id);
  }

  /**
   * Plans a consented recurring instruction and stages what the planner returns in the background queue (agent-harness §2, §12): the
   * task's call cap covers the planner and the staging after it, and the record names the recurring task so its run can be recorded
   * when staging settles. Nothing applies; the drafts wait in the Inbox.
   */
  async queueRecurringIntent(task: AgentTask, signal?: AbortSignal): Promise<EnqueueResult> {
    if (task.body.kind !== 'intent') return { ok: false, reason: t`Only an instruction can be planned for the Inbox.` };
    const consent = (await TaskConsents.open(this.session.projectId)).get(task.id);
    const current = this.recurringNow(task.id);
    if (current === undefined || !current.enabled || bodyHash(current) !== bodyHash(task) || effectiveWhenDue(current, consent) !== 'run') {
      return { ok: false, reason: noLongerAllowed() };
    }
    return this.tasks.enqueueIntent(task.body.text, { taskId: task.id, cap: task.maxModelCalls ?? 1, hash: bodyHash(task), permission: task.permission }, signal);
  }

  /**
   * Stages a consented recurring task's plan in the background queue (agent-harness §12): the task's call cap is the queue's cap, and the
   * record names the recurring task so its run can be recorded when staging settles. Nothing applies; the drafts wait in the Inbox.
   */
  async queueRecurringPlan(task: AgentTask, signal?: AbortSignal): Promise<EnqueueResult> {
    if (task.body.kind !== 'plan') return { ok: false, reason: t`Only a plan can stage its results in the Inbox.` };
    const consent = (await TaskConsents.open(this.session.projectId)).get(task.id);
    const current = this.recurringNow(task.id);
    if (current === undefined || !current.enabled || bodyHash(current) !== bodyHash(task) || effectiveWhenDue(current, consent) !== 'run') {
      return { ok: false, reason: noLongerAllowed() };
    }
    return this.tasks.enqueue(task.name, task.body.steps, undefined, undefined, signal, { taskId: task.id, cap: task.maxModelCalls ?? 1, hash: bodyHash(task), permission: task.permission });
  }

  protected reviewOfferFor(step: PlanStep, plan: ReviewPlan): PlanOfferReview | undefined {
    if (this.mode() === 'plan-only' || plan.scopeDocIds.length === 0) return undefined;
    const status = this.session.coherenceStatus();
    if (!status.attached || !status.writable) return undefined;
    const route = this.reviewRoute();
    if (route === undefined) return undefined;
    const approval = this.reviewApprovalFor(plan, route, step.contextOverrides);
    this.preparedOfferApproval = approval;
    return freezeDeep({
      stepIndex: 0,
      ...this.reviewPreviewOf(plan, approval, this.session.harness.withheld('coherence.review')),
      callBound: approval.callBound,
      scopeDocIds: approval.scopeDocIds,
      categories: approval.categories,
      maxFindings: approval.maxFindings,
      fingerprint: approval.fingerprint,
      ...(step.contextOverrides === undefined ? {} : { contextOverrides: copyContext(step.contextOverrides) }),
    });
  }

  private reviewReportOf(run: CoherenceRun, plan: ReviewExecutionPlan, approval: QueuedReviewApproval, usage: TaskReviewReport['usage']): TaskReviewReport {
    return {
      runId: run.id,
      outcome: run.status === 'partial' ? 'partial' : 'complete',
      findingsCount: run.findingsUpserted.length,
      scopeTitles: plan.documents.map((doc) => doc.title),
      routeLabel: approval.route.label,
      usage,
    };
  }

  protected override async reviewRunnerFor(task: TaskRecord, sessionId: string): Promise<TaskReviewRunner | string> {
    const approval = task.review;
    if (approval === undefined) return t`This task has no review approval.`;
    const profile = this.providers.get(approval.route.profileId);
    if (profile === undefined) return t`The review's provider is no longer available. Add it again in Settings › Providers.`;
    const [, harness] = await Promise.all([loadHarnessModule(), this.session.harnessReady()]);
    const gateway = this.providers.gateway;
    const turnId = `${task.id}.review`;
    const languages = this.languagePolicy();
    return async (current, host) => {
      const plan = approval.plan;
      const existingRun = current.reviewRunId === undefined ? undefined : this.session.coherenceFile()?.runs.find((run) => run.id === current.reviewRunId);
      if (existingRun !== undefined) {
        await this.session.saved();
        const usage = checkpointUsage(current.reviewCheckpoint);
        const report = this.reviewReportOf(existingRun, plan, approval, { modelCalls: usage.calls, promptTokens: existingRun.tokens?.promptTokens ?? 0, completionTokens: existingRun.tokens?.completionTokens ?? 0, source: usage.source });
        return { status: report.outcome, report };
      }
      const total = reviewCallCap(approval.callBound);
      const revalidate = (): void => {
        const problem = this.reviewBoundaryProblem(approval);
        if (problem !== null) throw new Error(problem);
      };
      revalidate();
      const withheld = harness.withheld('coherence.review');
      const excluded = excludedBy(withheld);
      const model = backgroundCoherenceModel(gateway, profile, { turnId, sessionId, model: approval.route.model, ...(approval.route.thinking === undefined ? {} : { thinking: approval.route.thinking }), languages }, () => { revalidate(); host.fence(); });
      const resume = current.reviewCheckpoint;
      const baseline = gateway.ledger.turnTotals(turnId);
      const prior = resume === undefined ? { calls: 0, source: 'reported' as const, known: true } : checkpointUsage(resume);
      const accounting = (): { modelCalls: number; source: 'reported' | 'estimated' | 'unknown' } => {
        if (!prior.known) return { modelCalls: 0, source: 'unknown' };
        const totals = gateway.ledger.turnTotals(turnId);
        const modelCalls = prior.calls + Math.max(0, totals.requests - baseline.requests);
        if (modelCalls === 0) return { modelCalls: 0, source: 'unknown' };
        const newEstimated = Math.max(0, totals.estimatedRequests - baseline.estimatedRequests);
        const source = prior.source === 'unknown' ? 'unknown' : prior.source === 'estimated' || newEstimated > 0 ? 'estimated' : 'reported';
        return { modelCalls, source };
      };
      let lastCheckpoint: ReviewCheckpoint | undefined;
      const persistAccounting = async (checkpoint: ReviewCheckpoint): Promise<void> => {
        if (!prior.known) {
          await host.checkpoint(checkpoint);
          return;
        }
        const usage = accounting();
        await host.checkpoint({ ...checkpoint, modelCalls: usage.modelCalls, usageSource: usage.source });
      };
      await host.phase('extracting', (resume?.extractedDocIds.length ?? 0) + (resume?.verifiedBatches ?? 0), total);
      let computed: ReviewComputed;
      try {
        computed = await computeReview(this.session.state, this.session.coherenceFile() ?? emptyCoherenceFile(), plan, {
          model,
          approved: true,
          context: reviewContextOf(withheldState(this.session.state, withheld), approval.contextOverrides),
          signal: host.signal,
          ...definedFields({ isExcluded: excluded, resumeFrom: resume }),
          beforeCall: async () => { revalidate(); await host.reserve(); },
          yieldToHost: async () => {
            await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
            if (host.signal.aborted) throw new Error(t`The review was cancelled.`);
          },
          onCheckpoint: async (checkpoint) => {
            lastCheckpoint = checkpoint;
            await persistAccounting(checkpoint);
            const done = checkpoint.extractedDocIds.length + checkpoint.verifiedBatches;
            await host.phase(checkpoint.extractedDocIds.length < plan.scopeDocIds.length ? 'extracting' : 'verifying', done, total);
          },
        });
      } finally {
        await persistAccounting(lastCheckpoint ?? resume ?? emptyReviewCheckpoint()).catch(() => undefined);
      }
      if (host.signal.aborted) return { status: 'cancelled' };
      await host.phase('publishing', total, total);
      revalidate();
      const currentFile = this.session.coherenceFile();
      if (currentFile === undefined) return { status: 'failed', error: t`No findings file is open for this project, so the review cannot publish.` };
      if (host.signal.aborted) return { status: 'cancelled' };
      const result = publishReview(currentFile, computed, { now: new Date(this.clock()), ...(current.reviewRunId === undefined ? {} : { runId: current.reviewRunId }) });
      if (host.signal.aborted) return { status: 'cancelled' };
      this.session.applyCoherenceFile(result.file);
      await this.session.saved();
      const usage = accounting();
      const report = this.reviewReportOf(result.run, plan, approval, { modelCalls: usage.modelCalls, promptTokens: computed.promptTokens, completionTokens: computed.completionTokens, source: usage.source });
      return { status: result.status, report };
    };
  }

  /** The configured routes a writer may explicitly choose for a transcription's second read. */
  transcriptionRoutes(): readonly { profileId: string; model?: string; label: string; vision: boolean }[] {
    return this.providers.list().map((profile) => ({
      profileId: profile.id,
      model: profile.defaultModel,
      label: `${profile.name}, ${profile.defaultModel}`,
      vision: this.providers.gateway.modelCaps(profile.id, profile.defaultModel).vision === true,
    }));
  }

  /**
   * A planner session for background work on the Background role's profile: a staged task's, or an unattended job's. `own` is what
   * differs between them: how a card is decided, the call cap, and any gateway, events or meter of its own.
   */
  protected async backgroundSession(sessionId: string, own: Pick<SessionOptions, 'decide' | 'maxModelCalls'> & Partial<SessionOptions>): Promise<AgentSession | string> {
    const resolved = this.providers.resolveForRole?.('background');
    const profile = resolved?.profile ?? this.providers.active();
    if (profile === undefined) return noProviderText();
    this.session.setPictureVision(() => this.providers.gateway.modelCaps(profile.id, resolved?.model).vision === true);
    const [loop, harness] = await Promise.all([loadHarnessModule(), this.session.harnessReady()]);
    return loop.createAgentSession({
      harness,
      gateway: this.providers.gateway,
      pictureOutbox: this.session.pictureOutbox,
      transcribe: (input) => this.session.transcribePictures(input),
      transcriptionRoute: (profileId, model) => this.transcriptionRoute(profileId, model),
      context: loop.createContextPort({ state: this.session.state, config: this.contextConfigFor(() => pinsOf(resolved) ?? { profileId: profile.id }), withheld: (tool) => harness.withheld(tool), computeAsync: this.contextCompute() }),
      languages: () => this.languagePolicy(),
      role: 'background',
      sessionId,
      usageSessionId: this.sessionId,
      clock: this.clock,
      trace: this.traceSink,
      loadEveryTool: this.loadEveryTool,
      profileId: profile.id,
      ...definedFields({ model: resolved?.model, thinking: resolved?.thinking }),
      ...own,
    });
  }

  /** The session a task is staged with: the Background role's profile, the task's id as its name, and no way to decide a card. */
  protected override async agentForTask(sessionId: string, maxModelCalls: number, task?: TaskRecord): Promise<TaskAgent | string> {
    const consent = task?.recurringTaskId === undefined ? undefined : (await TaskConsents.open(this.session.projectId)).get(task.recurringTaskId);
    const fence = (): void => {
      if (task?.recurringTaskId === undefined) return;
      const current = this.recurringNow(task.recurringTaskId);
      const planned = task.kind === 'intent';
      // A plan record is bound to the task's steps; an instruction record is bound to the task's instruction text, so a mismatched
      // record can never spend the writer's allowance on a different instruction.
      const bodyBound = current !== undefined && (planned
        ? current.body.kind === 'intent' && current.body.text === task.intent
        : current.body.kind === 'plan' && bodyHash({ ...current, body: { kind: 'plan', steps: task.steps } }) === task.recurringHash);
      if (current === undefined || !current.enabled || !bodyBound || bodyHash(current) !== task.recurringHash
        || current.permission !== task.recurringPermission || (current.maxModelCalls ?? 1) !== task.cap
        || effectiveWhenDue(current, consent) !== 'run') {
        throw new Error(noLongerAllowed());
      }
    };
    fence();
    return this.backgroundSession(sessionId, {
      gateway: {
        ...this.providers.gateway,
        complete: (request, signal, beforeSend) => this.providers.gateway.complete(request, signal, () => { fence(); beforeSend?.(); }),
        completeOnce: (request, signal, beforeSend) => this.providers.gateway.completeOnce(request, signal, () => { fence(); beforeSend?.(); }),
      },
      // Staging shows no card. A card that did arrive would be cancelled, so nothing here waits on a writer who is not looking.
      decide: async () => ({ action: 'cancel' }),
      maxModelCalls: Math.min(maxModelCalls, this.agentSettings().budget.maxModelCalls ?? 8),
    });
  }

  /** The queue changed: the panel redraws, and a task that reached a state the writer should hear about is announced. */
  protected override onTasksChanged(): void {
    for (const task of this.tasks.snapshot()) {
      if (this.taskStatus.get(task.id) === task.status) continue;
      const known = this.taskStatus.has(task.id);
      this.taskStatus.set(task.id, task.status);
      // The statuses a project opens with are not news; a change after that is.
      if (known || task.status === 'ready') this.announcement = announcementFor(task) || this.announcement;
    }
    this.bump();
  }
}

/** The model calls a review checkpoint recorded, and whether it recorded them. */
function checkpointUsage(checkpoint: ReviewCheckpoint | undefined): { calls: number; source: 'reported' | 'estimated' | 'unknown'; known: boolean } {
  return checkpoint !== undefined && typeof checkpoint.modelCalls === 'number' && checkpoint.usageSource !== undefined
    ? { calls: checkpoint.modelCalls, source: checkpoint.usageSource, known: true }
    : { calls: 0, source: 'unknown', known: false };
}

function offerGone(): string {
  return t`That plan offer is no longer held. Ask for the plan again.`;
}
