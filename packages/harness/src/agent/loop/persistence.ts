/** persistence — run-log writing and skill access logging: what a turn records so it can be resumed. Linked onto the loop context by `loop.ts`. */

import { type CommandError } from '@caotang/bus';
import { costOf } from '@caotang/gateway';
import { newId } from '@caotang/ids';
import { type RunStatus } from '@caotang/store';
import { refusal } from '../../errors.js';
import { type PlanStep } from '../../plan.js';
import { canonicalJson } from '../../util.js';
import { type EditableSteps } from '../cards.js';
import { type BudgetSpend } from '../budget.js';
import { type TurnReport } from '../events.js';
import { createRunWriter, newRunRecord, statusOfTurn, outcomeOfTurn, structureDigest, RUN_LOG_VERSION, type Revisions, type RunReplay, type RunWriter, type PendingStep } from '../run-log.js';
import type { SubmitOptions, Turn, Decided } from './types.js';
import { ranAt } from './wording.js';
import type { LoopContext } from './context.js';

/** How a turn is logged: a new run, the run a resume continues, or not at all. */
export type LogPlan =
  | { readonly mode: 'new'; readonly wire: 'planner' | 'plan'; readonly compaction?: RunReplay['compaction'] }
  | { readonly mode: 'resume'; readonly runId: string; readonly replay: RunReplay; readonly rerun?: PendingStep }
  | { readonly mode: 'none' };

export interface PersistenceApi {
  revisionsNow(): Record<string, number>;
  changedSince(before: Revisions): Record<string, number>;
  spendOf(turn: Turn, pendingChapters?: number): BudgetSpend;
  loggable(spend: BudgetSpend): BudgetSpend;
  syncSkills(turn: Turn): Promise<boolean>;
  beginSkillAccess(turn: Turn, tool: string, readExchange?: boolean): Promise<void>;
  finishSkillLoad(turn: Turn, tool: string): Promise<void>;
  syncRun(turn: Turn, reserved: number, status?: RunStatus, pendingChapters?: number): Promise<void>;
  logCard(turn: Turn, kind: 'plan' | 'confirm', editable: EditableSteps, status: RunStatus): Promise<void>;
  logDecision(turn: Turn, decided: Decided): Promise<void>;
  logIntent(turn: Turn, callId: string, index: number, step: PlanStep): Promise<CommandError | undefined>;
  liveStepRefusal(turn: Turn, step: PlanStep): CommandError | undefined;
  logApplied(turn: Turn, callId: string, index: number, tool: string, summary: string | undefined, before: Revisions | undefined, capturedAfter?: Revisions): Promise<void>;
  logFailed(turn: Turn, callId: string, index: number, tool: string, error: string): Promise<void>;
  openRun(turn: Turn, intent: string, plan: LogPlan, submitOptions: SubmitOptions): Promise<RunWriter | undefined>;
  closeRun(turn: Turn, report: TurnReport): Promise<void>;
}

export function createPersistence(ctx: LoopContext): PersistenceApi {
  const { automaticRuleValid, gateway, guardRecoveredSpend, harness, now, options, riskOf, spentSteps } = ctx;

  /* ------------------------------------------------------------------ *
   * The run log (agent-harness §5.1)
   * ------------------------------------------------------------------ */

  /** The revision of every document the project holds now. */
  const revisionsNow = (): Record<string, number> => {
    const revisions: Record<string, number> = {};
    for (const [id, record] of harness.state.documents) revisions[id] = record.revision;
    return revisions;
  };

  /** The documents whose revision is not what `before` says, with the revision they hold now: what a step changed. */
  const changedSince = (before: Revisions): Record<string, number> => {
    const changed: Record<string, number> = {};
    for (const [id, revision] of Object.entries(revisionsNow())) if (before[id] !== revision) changed[id] = revision;
    return changed;
  };

  /** What the turn has spent, from its meter when it has one and from the gateway's ledger otherwise. */
  const spendOf = (turn: Turn, pendingChapters = 0): BudgetSpend => {
    const restored = turn.restoredChapterSpend;
    const reservedChapterCalls = pendingChapters + (restored?.reservedChapterCalls ?? 0);
    const chapterSpend = {
      ...(turn.chapterCalls === 0 ? {} : { chapterCalls: turn.chapterCalls }),
      ...(reservedChapterCalls === 0 ? {} : { reservedChapterCalls }),
    };
    if (turn.meter !== undefined) {
      const spend = turn.meter.spend();
      return loggable({ ...spend, ...chapterSpend, modelCalls: Math.max(spend.modelCalls + pendingChapters, turn.chapterCalls) });
    }
    const totals = gateway.ledger.turnTotals(turn.id);
    const price = options.price?.();
    const cost = turn.chapterCalls === 0 ? undefined : price === undefined ? totals.costUsd : costOf(totals, price);
    return loggable({
      ...chapterSpend,
      modelCalls: turn.modelCalls + turn.chapterCalls,
      promptTokens: totals.promptTokens + (restored?.promptTokens ?? 0),
      completionTokens: totals.completionTokens + (restored?.completionTokens ?? 0),
      ...(cost === undefined && restored?.costUsd === undefined ? {} : { costUsd: (cost ?? 0) + (restored?.costUsd ?? 0) }),
      estimatedTokens: 0, steps: spentSteps(turn), activeMs: 0,
    });
  };

  /**
   * The spend as the log keeps it: every figure finite and not below zero, and the call and step counts whole, whatever a clock or a
   * provider reported, so the log reads back.
   */
  const loggable = (spend: BudgetSpend): BudgetSpend => {
    const amount = (value: number): number => (Number.isFinite(value) && value >= 0 ? value : 0);
    const whole = (value: number): number => Math.floor(amount(value));
    return {
      modelCalls: whole(spend.modelCalls),
      ...(spend.chapterCalls === undefined ? {} : { chapterCalls: whole(spend.chapterCalls) }),
      ...(spend.reservedChapterCalls === undefined ? {} : { reservedChapterCalls: whole(spend.reservedChapterCalls) }),
      promptTokens: amount(spend.promptTokens),
      completionTokens: amount(spend.completionTokens),
      estimatedTokens: amount(spend.estimatedTokens),
      ...(spend.costUsd === undefined ? {} : { costUsd: amount(spend.costUsd) }),
      steps: whole(spend.steps),
      activeMs: amount(spend.activeMs),
    };
  };

  async function syncSkills(turn: Turn): Promise<boolean> {
    const run = turn.run;
    if (run === undefined || turn.skills.kind === 'reading') return true;
    const skills = harness.loadedSkills(turn.id);
    const snapshot = canonicalJson(skills);
    if (turn.skills.kind !== 'committed' || snapshot !== turn.skills.snapshot) {
      const saved = await run.append({ t: 'skills.loaded', turnId: turn.id, skills });
      if (saved) turn.skills = { kind: 'committed', snapshot };
      return saved;
    }
    return true;
  }

  async function beginSkillAccess(turn: Turn, tool: string, readExchange = false): Promise<void> {
    if ((tool !== 'skill.load' && !(readExchange && tool === 'skill.read')) || turn.run === undefined) return;
    if (!(await turn.run.append({ t: 'skills.loading', turnId: turn.id }))) throw new Error('The skill load could not be recorded, so it was not run. Check the project storage and send the request again.');
    turn.skills = { kind: readExchange ? 'reading' : 'unlogged' };
  }

  async function finishSkillLoad(turn: Turn, tool: string): Promise<void> {
    if (tool === 'skill.load' && !(await syncSkills(turn))) throw new Error('The skill snapshot could not be saved, so the load was not reported as successful. Check the project storage and send the request again.');
  }

  /**
   * Writes loaded skills, the messages added since the last write, then the spend. `reserved` is the model calls about to be started and not settled:
   * a crash loses them, and a resume counts them as spent so the run's limits stay honest.
   */
  async function syncRun(turn: Turn, reserved: number, status?: RunStatus, pendingChapters = 0): Promise<void> {
    if (reserved > 0 || pendingChapters > 0) guardRecoveredSpend(turn);
    const run = turn.run;
    if (run === undefined) return;
    await syncSkills(turn);
    if (turn.messages.length > turn.logged) {
      const appended = turn.messages.slice(turn.logged);
      turn.logged = turn.messages.length;
      await run.append({ t: 'messages', turnId: turn.id, appended });
    }
    await run.append({ t: 'spend', turnId: turn.id, spend: spendOf(turn, pendingChapters), reservedCalls: reserved }, status === undefined ? undefined : { status });
  }

  /** The card the writer is about to be shown (or the mode approved), with its drafts and what they were drafted against. */
  async function logCard(turn: Turn, kind: 'plan' | 'confirm', editable: EditableSteps, status: RunStatus): Promise<void> {
    const run = turn.run;
    if (run === undefined) return;
    await syncRun(turn, 0);
    await run.append(
      {
        t: 'card.pending',
        turnId: turn.id,
        kind,
        steps: editable.steps,
        proposals: editable.proposals.map((proposal) => (proposal === undefined ? null : proposal)),
        revisions: editable.steps.map((step) => turn.reads.get(step) ?? null),
        done: editable.steps.flatMap((_, index) => (ranAt(editable, index) ? [index] : [])),
        ...(editable.hookRewrites === undefined ? {} : { hookRewrites: editable.origins.map((origin) => editable.hookRewrites?.[origin] ?? null) }),
      },
      { status },
    );
  }

  async function logDecision(turn: Turn, decided: Decided): Promise<void> {
    await turn.run?.append({ t: 'card.decided', turnId: turn.id, decision: decided.settled === 'approved' && decided.auto === true ? 'auto' : decided.settled }, { status: 'running' });
  }

  /** Written before a step runs. Awaited, so the record exists before the step can change anything. */
  async function logIntent(turn: Turn, callId: string, index: number, step: PlanStep): Promise<CommandError | undefined> {
    const tool = step.tool;
    if (turn.run !== undefined && !turn.run.broken && riskOf(tool) !== 'read') {
      try {
        await options.runLog?.beforeWrite?.(turn.run.runId);
      } catch (error) {
        return refusal('revision-conflict', `The run’s restore point could not be saved, so this step was not run: ${error instanceof Error ? error.message : String(error)}`, { correctiveHint: 'save the project, then try the request again' });
      }
    }
    await turn.run?.append({ t: 'step.intent', turnId: turn.id, callId, index, tool, expect: revisionsNow(), structure: structureDigest(harness.state.manifest) });
    return liveStepRefusal(turn, step);
  }

  function liveStepRefusal(turn: Turn, step: PlanStep): CommandError | undefined {
    try { ctx.guardRunLog(turn); } catch (error) {
      return refusal('revision-conflict', error instanceof Error ? error.message : 'The required run log could not be saved.', { correctiveHint: 'check project storage, then send the request again' });
    }
    const approved = turn.automaticRules.get(step);
    if (approved !== undefined && (turn.run === undefined || turn.run.broken || !automaticRuleValid(turn, step, approved))) {
      return refusal('permission-denied', 'The automatic approval is no longer valid, so nothing further was run.', { correctiveHint: 'review the current rules and mode, then send the request again' });
    }
    return undefined;
  }

  /**
   * Written after a step applied and the project's save has landed. `before` is the revisions just before the step ran, so `after` names
   * only the documents the step changed, taken before the save is awaited: the writer's own typing during the wait is not the step's.
   */
  async function logApplied(turn: Turn, callId: string, index: number, tool: string, summary: string | undefined, before: Revisions | undefined, capturedAfter?: Revisions): Promise<void> {
    const run = turn.run;
    if (run === undefined) return;
    await syncSkills(turn);
    const after = capturedAfter ?? (before === undefined ? {} : changedSince(before));
    try {
      await options.runLog?.flush?.();
    } catch (error) {
      run.fail(error);
      return;
    }
    await run.append({ t: 'step.applied', turnId: turn.id, callId, index, tool, ...(summary === undefined ? {} : { summary }), after });
  }

  async function logFailed(turn: Turn, callId: string, index: number, tool: string, error: string): Promise<void> {
    await turn.run?.append({ t: 'step.failed', turnId: turn.id, callId, index, tool, error });
  }


  /** Starts the turn's run in the log, or continues the one a resume names. A log that cannot be written is a turn that cannot be resumed, and no more. */
  async function openRun(turn: Turn, intent: string, plan: LogPlan, submitOptions: SubmitOptions): Promise<RunWriter | undefined> {
    const log = options.runLog;
    if (log === undefined || plan.mode === 'none') return undefined;
    const runId = plan.mode === 'resume' ? plan.runId : (log.newRunId?.() ?? `run_${newId('cmd').slice('cmd_'.length)}`);
    const compactionRequest = plan.mode === 'resume' ? plan.replay.compaction : plan.compaction;
    const writer = createRunWriter({ port: log.port, runId, nextSeq: plan.mode === 'resume' ? plan.replay.nextSeq : 0, clock: now, ...(log.onNotice === undefined ? {} : { onNotice: log.onNotice }) });
    if (plan.mode === 'new') {
      try {
        await log.port.create(
          newRunRecord(runId, {
            projectId: log.projectId,
            intent,
            now: now(),
            ...(turn.pins.profileId === undefined ? {} : { profileId: turn.pins.profileId }),
            ...(turn.pins.model === undefined ? {} : { model: turn.pins.model }),
          }),
        );
      } catch (error) {
        writer.fail(error);
        return writer;
      }
    }
    await writer.append(
      {
        t: 'turn.start',
        v: RUN_LOG_VERSION,
        turnId: turn.id,
        intent,
        wire: plan.mode === 'new' ? plan.wire : plan.replay.wire,
        native: plan.mode === 'new' ? ctx.nativeTools(turn) !== undefined : plan.replay.native,
        ...(plan.mode === 'resume' ? { resumedFrom: plan.replay.turnId } : {}),
        ...(turn.command === undefined ? {} : { command: turn.command }),
        ...(turn.contextOverrides === undefined ? {} : { contextOverrides: turn.contextOverrides }),
        ...(turn.hiddenFromPlanner ? { hiddenFromPlanner: true } : {}),
        ...(submitOptions.outsidePrompt === undefined ? {} : { outsidePrompt: submitOptions.outsidePrompt }),
        ...(submitOptions.attachments === undefined || submitOptions.attachments.length === 0 ? {} : { attachments: submitOptions.attachments }),
        ...(compactionRequest === undefined ? {} : { compaction: compactionRequest }),
        // A restored card builds no new prompt, so the conversation behind it keeps the filter it was built with.
        withheld: plan.mode === 'resume' && plan.replay.card !== undefined ? plan.replay.withheld : [...harness.withheldAnywhere()].sort(),
      },
      { status: 'running' },
    );
    // The step the earlier run ended inside never finished and runs again under a call id of this turn's, so the old record is closed.
    if (plan.mode === 'resume' && plan.rerun !== undefined) {
      await writer.append({ t: 'step.failed', turnId: turn.id, callId: plan.rerun.callId, index: plan.rerun.index, tool: plan.rerun.tool, error: 'the run was interrupted before this step was recorded as applied' });
    }
    return writer;
  }

  /** Ends the run's log with the turn: what it wrote last, its spend, and how it ended. */
  async function closeRun(turn: Turn, report: TurnReport): Promise<void> {
    if (turn.run === undefined) return;
    await syncRun(turn, 0);
    await turn.run.append({ t: 'turn.end', turnId: turn.id, status: report.status, summary: report.summary, ...(report.external === true ? { external: true } : {}), ...(report.readPolicy === undefined ? {} : { readPolicy: report.readPolicy }), ...(report.compactions === undefined ? {} : { compactions: report.compactions }) }, { status: statusOfTurn(report.status), outcome: outcomeOfTurn(report) });
  }

  return { revisionsNow, changedSince, spendOf, loggable, syncSkills, beginSkillAccess, finishSkillLoad, syncRun, logCard, logDecision, logIntent, liveStepRefusal, logApplied, logFailed, openRun, closeRun };
}
