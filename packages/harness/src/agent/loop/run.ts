/** run — a turn lifecycle: continuing hooks, running a turn, and resuming a logged run. Linked onto the loop context by `loop.ts`. */

import { type AssembledPrompt } from '@caotang/context';
import { ProviderError, redact } from '@caotang/gateway';
import { refusal } from '../../errors.js';
import { askBackFor, parsePlan, type AskBack } from '../../plan.js';
import { blockOf, hookLabel, type HookRun } from '../../hooks.js';
import { isMacroCommand } from '../../macro.js';
import { addUse } from '../mode.js';
import { canAdvance, MODEL_BACKED_TOOLS as MODEL_BACKED } from '../cards.js';
import { runLimitWords } from '../budget.js';
import { CHECKPOINT_LABEL, EXTERNAL_CHECKPOINT_NOTE, RESUMED_CHECKPOINT_NOTE, type TurnReport } from '../events.js';
import { GenerationStopped } from '../drafting.js';
import { readsOutsideText, spotlight } from '../untrusted.js';
import { observationsFromMessages } from '../../tools/source-observations.js';
import { invokeModelHook, modelHookMessages, sameModelHook } from '../../model-hooks.js';
import { proposalShapeOk, staleSteps } from '../background.js';
import { planResume, structureDigest, type RunReplay } from '../run-log.js';
import type { TurnOptions, SubmitOptions, Turn, Settled } from './types.js';
import { messageOf, clipOutcome, RESUME_INTENT, INTERRUPTED_CALL, INTERRUPTED_REPLY, CONTINUATION_MESSAGE, CONTINUATION_LIMIT, isHookContinuation } from './wording.js';
import { checkStop, BudgetExceeded, askBackOf, stoppedBy, resumeAskBack } from './stop.js';
import { toolStep } from './tools.js';
import type { LogPlan } from './persistence.js';
import type { LoopContext } from './context.js';
export interface RunApi {
  continueTurn(turn: Turn, initial: Settled): Promise<Settled>;
  runTurn(intent: string, turnOptions: SubmitOptions, first: (turn: Turn) => Promise<Settled>, logPlan?: LogPlan): Promise<TurnReport>;
  resumedTurn(turn: Turn, replay: RunReplay): Promise<Settled>;
  resumeRun(runId: string, resumeOptions: TurnOptions): Promise<TurnReport>;
}

export function createRun(ctx: LoopContext): RunApi {
  const { callsLeft, closeRun, compactConversation, converse, emit, finished, flushHooks, flushWire, gateway, harness, hookRoute, markers, modelHookActor, moveCard, nativeToolsFor, newTurn, now, openRun, options, phase, plannedTurn, plannerAssembly, policyOf, pushRow, recentTurns, reportOf, runWrites, running, spentSteps, started, syncSteps, taint, takeBase, trace, writesOf } = ctx;

  async function continueTurn(turn: Turn, initial: Settled): Promise<Settled> {
    const hooks = turn.modelHooks.filter((hook) => hook.event === 'turn.end' && hook.tool === '');
    if (hooks.length === 0) return initial;
    const actor = modelHookActor(turn);
    const completeHook = actor?.complete;
    let settled = initial;
    for (let continued = turn.messages.filter(isHookContinuation).length; continued <= CONTINUATION_LIMIT; continued += 1) {
      if ((settled.status !== 'applied' && settled.status !== 'replied') || settled.queuedInBackground === true) return settled;
      checkStop(turn);
      const atLimit = continued === CONTINUATION_LIMIT;
      let accepted = false;
      for (const hook of hooks) {
        const startedAt = now();
        const name = hookLabel(redact(hook.name)) || 'Background model hook';
        const record = (decision: HookRun['decision'], failed?: string): void => flushHooks(turn, {
          hookId: hook.id, name, event: 'turn.end', tool: '', decision, ms: Math.max(0, now() - startedAt),
          ...(failed === undefined ? {} : { failed }),
        });
        const meterLeft = (turn.meter?.limits.maxModelCalls ?? Infinity) - (turn.meter?.spend().modelCalls ?? 0);
        if (Math.min(callsLeft(turn), meterLeft) < (atLimit ? 1 : 2)) {
          if (!atLimit) record({ action: 'warn', reason: 'The turn-end hook was skipped because there are not enough model calls left for the hook and the planner.' });
          return settled;
        }
        const stillAllowed = (): boolean => turn.run?.broken !== true
          && harness.readPolicy() === turn.requestReadPolicy
          && harness.modelHooks().some((current) => sameModelHook(current, hook));
        let limit: BudgetExceeded | undefined;
        const checkedActor = actor === undefined || completeHook === undefined ? actor : {
          ...actor,
          complete: async (...args: Parameters<typeof completeHook>) => {
            try {
              return await completeHook(...args);
            } catch (error) {
              if (error instanceof BudgetExceeded) limit = error;
              throw error;
            }
          },
        };
        const input = modelHookMessages(hook.prompt, '', settled.status, 'continue');
        const result = await invokeModelHook(checkedActor, input, stillAllowed, turn.signal, 'continue');
        if (turn.signal?.aborted === true) {
          record({ action: 'warn', reason: 'The turn-end hook stopped before it could continue the turn.' });
          checkStop(turn);
        }
        if (limit !== undefined) {
          record({ action: 'warn', reason: 'The turn-end hook was skipped because it exceeded a run limit.' });
          return { ...settled, ...(limit.budgetStop === undefined ? {} : { budgetStop: limit.budgetStop }) };
        }
        if (!stillAllowed() || hookRoute(turn.pins.profileId)?.identity !== turn.modelHookRoute?.identity) {
          record({ action: 'warn', reason: 'The turn-end hook was skipped because its configuration or permissions changed.' });
          continue;
        }
        if (result.decision === 'allow') continue;
        if (result.decision !== 'continue') {
          if (result.decision === 'warn') record({ action: 'warn', reason: 'The turn-end hook reported a concern.' });
          else if (!result.attempted) record({ action: 'warn', reason: 'The turn-end hook could not run.' });
          else record({ action: 'warn', reason: 'The turn-end hook did not return a usable decision.' }, 'The Background check failed.');
          continue;
        }
        if (atLimit) {
          record({ action: 'warn', reason: 'The turn-end hook requested another pass, but it was ignored because this turn already continued twice.' });
          return settled;
        }
        if (turn.native) flushWire(turn);
        const completed = settled.status === 'applied' ? 'The preceding plan already applied. Do not repeat its completed steps.\n' : '';
        turn.messages.push({ role: 'user', content: `${CONTINUATION_MESSAGE}\n${completed}${spotlight(redact(result.reason), { kind: 'hook', name }, turn.nonce)}` });
        taint(turn, [{ serverName: '', label: `Hook “${name}”` }]);
        record({ action: 'context', text: 'The turn-end hook requested another pass.' });
        accepted = true;
        const writesBefore = spentSteps(turn);
        let followUp: Settled;
        try {
          followUp = await converse(turn);
        } catch (error) {
          if (!(error instanceof BudgetExceeded || error instanceof GenerationStopped || error instanceof ProviderError)) throw error;
          followUp = stoppedBy(error);
        }
        if (followUp.status === 'failed' && spentSteps(turn) === writesBefore) {
          record({ action: 'warn', reason: 'The follow-up did not finish. The previous result was kept.' });
          return { ...settled, ...(followUp.budgetStop === undefined ? {} : { budgetStop: followUp.budgetStop }) };
        }
        settled = followUp;
        break;
      }
      if (!accepted) return settled;
    }
    return settled;
  }

  async function runTurn(
    intent: string,
    turnOptions: SubmitOptions,
    first: (turn: Turn) => Promise<Settled>,
    logPlan: LogPlan = { mode: 'new', wire: 'planner' },
  ): Promise<TurnReport> {
    // The turns before this one are what L6 may show; this turn's intent is recorded for the ones after it.
    const turn = newTurn(turnOptions, recentTurns());
    if (logPlan.mode === 'resume') {
      const spend = logPlan.replay.spend;
      turn.chapterCalls = spend?.chapterCalls ?? 0;
      if (spend !== undefined && turn.chapterCalls > 0) turn.restoredChapterSpend = spend;
      turn.modelCalls = (spend?.modelCalls ?? 0) - turn.chapterCalls + logPlan.replay.reservedCalls;
    }
    const restored = logPlan.mode === 'resume' ? harness.restoreSkills(turn.id, logPlan.replay.skills ?? []) : undefined;
    if (logPlan.mode === 'resume') {
      // The citation observations of §5.1 rebuild from the replayed conversation itself: the read and search
      // results it carries are the rows the live turn recorded, so the table survives the reload with nothing
      // persisted beyond the log the turn already wrote.
      harness.restoreObservations(turn.id, observationsFromMessages(logPlan.replay.messages));
    }
    turn.run = restored?.ok === false ? undefined : await openRun(turn, intent, logPlan, turnOptions);
    const slot = started.push({ turnId: turn.id, intent, ...(turnOptions.hiddenFromPlanner === true ? { hidden: true } : {}) }) - 1;
    markers.set(turn.id, { kind: 'live' });
    running.set(turn.id, turn);
    trace({ kind: 'turn.start', at: now(), turnId: turn.id, intent, ...(turn.languages === undefined ? {} : { languages: turn.languages }) });
    if (policyOf(turn).decides) takeBase(turn);
    phase(turn, 'started');
    if (logPlan.mode === 'resume' && logPlan.replay.messages.some(isHookContinuation)) {
      taint(turn, [{ serverName: '', label: 'Earlier turn-end hook' }]);
    }

    let settled: Settled;
    try {
      if (restored?.ok === false) {
        settled = { status: 'failed', askBack: askBackFor(restored.error) };
      } else {
        const writerSkill = turnOptions.writerSkill ?? (logPlan.mode === 'resume' ? logPlan.replay.skills?.find((skill) => skill.origin === 'writer') : undefined);
        const submitted = harness.lifecycleHooks({ event: 'turn.submit', turnId: turn.id, tool: '', params: {}, text: turnOptions.outsidePrompt?.text ?? writerSkill?.body ?? intent, affected: harness.state.manifest.tree.filter((node) => node.type === 'document').map((node) => node.id) });
        flushHooks(turn);
        const blocked = blockOf(submitted);
        settled = blocked === undefined ? await first(turn) : { status: 'failed', askBack: askBackOf({ code: 'hook_blocked', reason: `Hook “${blocked.name}”: ${blocked.decision.reason}`, options: ['change the request so the hook passes', 'change the hook in Settings › Hooks'] }) };
        if ((logPlan.mode === 'new' && logPlan.wire === 'planner' || logPlan.mode === 'resume' && logPlan.replay.wire === 'planner')
          && options.role !== 'background' && options.noHuman !== true
          && !turn.hiddenFromPlanner && turn.converses) {
          settled = await continueTurn(turn, settled);
        }
      }
    } catch (error) {
      settled = stoppedBy(error);
    }
    running.delete(turn.id);
    // A turn the writer stopped says so, and in the phase the stop took effect in. A card still waiting is cancelled with it.
    // A turn the meter's time limit aborted is not the writer's stop: it failed on a limit, and says which (agent-harness §7.1).
    const limitStop = turn.meter?.stopped();
    if (settled.status === 'cancelled' && turn.signal?.aborted === true) {
      if (turnOptions.signal?.aborted !== true && limitStop !== undefined) {
        settled = { status: 'failed', askBack: askBackOf({ ...runLimitWords(limitStop), code: 'budget_exhausted' }), budgetStop: limitStop };
      } else {
        settled = { ...settled, stop: { by: 'user', during: turn.phase } };
      }
      for (const card of [...turn.statusCards]) if (canAdvance(card.status, 'cancelled')) moveCard(turn, card.id, 'cancelled');
    }
    // A call a limit cut short that its tool absorbs (a review reports what it had, with a note) leaves the turn's status as the tool reported it.
    if (limitStop !== undefined && settled.budgetStop === undefined && turnOptions.signal?.aborted !== true) settled = { ...settled, budgetStop: limitStop };
    syncSteps(turn);

    harness.lifecycleHooks({ event: 'turn.end', turnId: turn.id, tool: '', params: {}, affected: harness.state.manifest.tree.filter((node) => node.type === 'document').map((node) => node.id) });
    flushHooks(turn);

    // An unflushed view (a cancelled or failed turn) must not retain its bytes after the turn is over.
    options.pictureOutbox?.take(turn.id);
    const totals = gateway.ledger.turnTotals(turn.id);
    const report: TurnReport = {
      ...reportOf(turn, settled, { promptTokens: totals.promptTokens, completionTokens: totals.completionTokens, requests: totals.requests }),
      ...(turn.tainted ? { external: true } : {}),
      ...(turn.readPolicy === undefined || turn.readPolicy !== harness.readPolicy() ? {} : { readPolicy: turn.readPolicy }),
      usage: gateway.ledger.turnRowsOf(turn.id),
      ...(totals.costUsd === undefined ? {} : { costUsd: totals.costUsd }),
    };
    finished.push(report);
    ctx.sessionUse = addUse(ctx.sessionUse, report.budgetUse);
    await closeRun(turn, report);
    harness.endTurn(turn.id);
    // What L6 reads for this turn once its activity rows are gone, or when it wrote none: a reply's own answer is its outcome.
    started[slot] = {
      ...started[slot],
      turnId: turn.id,
      intent,
      outcome: clipOutcome(report.summary),
      ...(report.external === true ? { external: true } : {}),
      ...(report.readPolicy === undefined ? {} : { readPolicy: report.readPolicy }),
      ...(report.undoGroupId === undefined ? {} : { undoGroupId: report.undoGroupId }),
    };
    // A turn that called an external tool carries the scope note on its checkpoint: the undo can reverse Caotang's changes only.
    const mixed = turn.trace.some((row) => row.tool.startsWith('mcp__'));
    if (report.undoGroupId !== undefined) {
      emit({
        type: 'checkpoint',
        turnId: turn.id,
        undoGroupId: report.undoGroupId,
        label: CHECKPOINT_LABEL,
        ...(mixed ? { note: EXTERNAL_CHECKPOINT_NOTE } : turn.carried > 0 ? { note: RESUMED_CHECKPOINT_NOTE } : {}),
        mode: report.mode,
      });
    }
    if (settled.status === 'failed' || settled.status === 'cancelled') phase(turn, settled.status);
    emit({ type: 'report', turnId: turn.id, report });
    if (settled.status === 'replied' || settled.status === 'applied') phase(turn, 'done');
    trace({ kind: 'turn.end', at: now(), turnId: turn.id, report });
    return report;
  }

  /**
   * The turn a log describes, rebuilt (`resume`). A card the run was showing is shown again with its applied steps done and its drafts marked
   * out of date where their documents moved, and it ends the turn when it is decided: the conversation behind a restored card is not
   * continued, because its tool results were never written down. A run between cards asks the model again from the logged conversation, after
   * a note that the last reply was never acted on.
   */
  async function resumedTurn(turn: Turn, replay: RunReplay): Promise<Settled> {
    turn.restored = true;
    turn.carried = replay.applied.length;
    if (replay.compaction !== undefined) {
      await compactConversation(turn, 'manual', replay.compaction.focus);
      return ctx.sessionSummary === undefined
        ? { status: 'failed', askBack: { code: 'needs_input', reason: 'There are no older turns to compact.', options: ['Continue the conversation'] } }
        : { status: 'replied', text: ctx.sessionSummary.text };
    }
    if (replay.wire === 'planner' && replay.card === undefined && replay.messages.length === 0 && replay.applied.length === 0) {
      const writer = replay.skills?.find((skill) => skill.origin === 'writer');
      return plannedTurn(turn, replay.intent, [], {
        ...(writer === undefined ? {} : { writerSkill: { name: writer.name, pin: writer.pin, body: writer.body } }),
        ...(replay.outsidePrompt === undefined ? {} : { outsidePrompt: replay.outsidePrompt }),
        ...(replay.attachments === undefined ? {} : { attachments: replay.attachments }),
      });
    }
    turn.readPolicy = undefined;
    turn.messages.push(...replay.messages);
    // The log holds the conversation as the model read it, envelopes included: a turn that read outside text before the reload is still tainted.
    if (replay.messages.some((message) => typeof message.content === 'string' && readsOutsideText(message.content))) taint(turn, [{ serverName: '', label: 'outside text' }]);
    turn.logged = turn.messages.length;
    turn.native = replay.native;
    if (replay.wire === 'planner') {
      const { planner } = plannerAssembly(turn.native, replay.intent, turn.priorTurns, turn.nonce, turn.languages, turn.contextOverrides);
      turn.plannerPrompt = { ...planner.prompt, messages: [], parts: [], layers: planner.prompt.layers.map((layer) => ({ ...layer, included: false, tokens: 0, kept: [], drops: [], notes: [] })), estimate: { promptTokens: 0, byLayer: Object.fromEntries(planner.prompt.layers.map((layer) => [layer.id, 0])) as AssembledPrompt['estimate']['byLayer'] } };
    }
    const card = replay.card;
    for (const applied of replay.applied) {
      const step = card?.completed.includes(applied.index) === true ? card.steps[applied.index] : undefined;
      turn.steps.push({ index: applied.index, tool: applied.tool, expect: step?.expect ?? '', status: 'done', ...(applied.summary === undefined ? {} : { summary: applied.summary }) });
      pushRow(turn, { tool: applied.tool, callId: applied.callId, outcome: 'ok', params: step?.params ?? {} });
    }

    if (card !== undefined) {
      if (card.decision === 'cancelled' || card.decision === 'refused') return { status: 'cancelled' };
      const parsed = parsePlan({ steps: card.steps.map(toolStep) });
      if (!parsed.ok) return { status: 'failed', askBack: askBackFor(parsed.error) };
      const plan = { steps: parsed.value.steps.map((step, index) => ({ ...step, ...(card.steps[index]?.contextOverrides === undefined ? {} : { contextOverrides: card.steps[index]?.contextOverrides }) })) };
      const done = card.completed;
      if (plan.steps.every((_, index) => done.includes(index))) {
        const writes = writesOf(turn);
        return { status: 'applied', summary: writes.length > 0 ? writes.join('; ') : 'nothing changed' };
      }
      // A step already applied is not stale: its document moved because it ran.
      const stale = staleSteps(harness.state, plan.steps, card.proposals, card.revisions).map((flag, index) => flag && !done.includes(index));
      const proposals = plan.steps.map((step, index) => (MODEL_BACKED.has(step.tool) && proposalShapeOk(step.tool, card.proposals[index]) ? card.proposals[index] : undefined));
      for (const [index, step] of plan.steps.entries()) {
        const read = card.revisions[index];
        if (read !== undefined) turn.reads.set(step, read);
      }
      const outdated = stale.filter(Boolean).length;
      const notice =
        outdated === 0
          ? undefined
          : `${outdated} of ${plan.steps.length} ${plan.steps.length === 1 ? 'step is' : 'steps are'} out of date: the text changed after ${outdated === 1 ? 'its draft was' : 'their drafts were'} made. Retry ${outdated === 1 ? 'it' : 'them'} against the current text, or drop ${outdated === 1 ? 'it' : 'them'}.`;
      const written = await runWrites(turn, plan, { proposals, refusals: [], stale, ...(notice === undefined ? {} : { notice }) }, { kind: card.kind, completed: done, hookRewrites: card.hookRewrites });
      if (written === 'continue') {
        return { status: 'failed', askBack: askBackFor(refusal('invalid-params', 'the plan was refused before anything ran', { correctiveHint: 'correct the step and send it again' })) };
      }
      return written;
    }

    turn.converses = true;
    const last = turn.messages.at(-1);
    if (last?.role === 'assistant') {
      for (const call of last.toolCalls ?? []) {
        turn.messages.push({ role: 'tool', toolCallId: call.id, content: JSON.stringify({ ok: false, error: INTERRUPTED_CALL }), isError: true });
      }
      turn.messages.push({ role: 'user', content: INTERRUPTED_REPLY });
    }
    return converse(turn);
  }

  async function resumeRun(runId: string, resumeOptions: TurnOptions): Promise<TurnReport> {
    /** A resume that cannot start: reported as a failed turn that names why, with the run left as it was for the writer to discard or try again. */
    const refuse = (intent: string, askBack: AskBack): Promise<TurnReport> =>
      runTurn(intent, resumeOptions, () => Promise.resolve<Settled>({ status: 'failed', askBack }), { mode: 'none' });
    const log = options.runLog;
    if (log === undefined) return refuse(RESUME_INTENT, { code: 'needs_input', reason: 'this session keeps no run log, so there is nothing to resume', options: ['send the request again'] });
    let rows: readonly unknown[];
    try {
      const record = (await log.port.open(log.projectId)).find((run) => run.runId === runId);
      if (record?.cannotResume === true) return refuse(record.intent, { code: 'needs_input', reason: 'this run was not logged completely, so it cannot be resumed', options: ['discard the log and send the request again'] });
      if (record === undefined) return refuse(RESUME_INTENT, { code: 'needs_input', reason: 'there is no open run with this id in this project', options: ['send the request again'] });
      rows = await log.port.events(runId);
    } catch (error) {
      return refuse(RESUME_INTENT, { code: 'needs_input', reason: `the run log could not be read: ${messageOf(error)}`, options: ['try again', 'discard the log and send the request again'] });
    }
    const nameOf = (id: string): string => harness.state.manifest.tree.find((node) => node.id === id)?.title ?? id;
    const verdict = planResume(rows, (id) => harness.state.documents.get(id)?.revision, { nameOf, structure: () => structureDigest(harness.state.manifest) });
    const intent = verdict.replay?.intent ?? RESUME_INTENT;
    if (!verdict.ok) return refuse(intent, resumeAskBack(verdict.reason, verdict.detail));
    const { replay } = verdict;
    if (replay.skills === undefined) return refuse(intent, resumeAskBack('schema', 'the log has no loaded-skill snapshot, so its tool restrictions cannot be restored'));
    if (replay.ended !== undefined) return refuse(intent, { code: 'needs_input', reason: 'this run already finished, so there is nothing to resume', options: ['discard the log'] });
    // A conversation is continued on the wire it began on; a restored card makes no further model call, so it can be shown on any provider.
    const wireNow = nativeToolsFor({ profileId: resumeOptions.profileId ?? options.profileId, model: resumeOptions.model ?? options.model, thinking: undefined }) !== undefined;
    if (replay.card === undefined && wireNow !== replay.native) {
      return refuse(intent, {
        code: 'needs_input',
        reason: 'the provider and model now selected do not speak the way the run began, so its conversation cannot be continued on them',
        options: ['switch back to the provider the run used, then resume', 'discard the log and send the request again'],
      });
    }
    // The logged conversation holds what the rules then allowed the agent to read. A rule since added over more than that is held to now, which
    // the logged text cannot be: the run is not continued rather than sent to the provider again. Naming no title, since the part is withheld.
    if (replay.card === undefined) {
      const before = new Set(replay.withheld);
      if ([...harness.withheldAnywhere()].some((id) => !before.has(id))) {
        return refuse(intent, {
          code: 'needs_input',
          reason: 'a rule now keeps part of the project from the agent that it could read when the run began, and the run’s conversation still holds what it read',
          options: ['discard the log and send the request again', 'remove the rule, then resume'],
        });
      }
    }
    // A resumed macro run stays the writer's: after a reload only the logged command says which turn it was.
    const resumed: SubmitOptions = { ...resumeOptions, contextOverrides: replay.contextOverrides, ...(replay.command === undefined ? {} : { command: replay.command }), ...(replay.hiddenFromPlanner === true || isMacroCommand(replay.command) || replay.compaction !== undefined ? { hiddenFromPlanner: true } : {}), ...(replay.outsidePrompt === undefined ? {} : { outsidePrompt: replay.outsidePrompt }), ...(replay.attachments === undefined ? {} : { attachments: replay.attachments }) };
    return runTurn(intent, resumed, (turn) => resumedTurn(turn, replay), { mode: 'resume', runId, replay, ...(verdict.rerun === undefined ? {} : { rerun: verdict.rerun }) });
  }

  return { continueTurn, runTurn, resumedTurn, resumeRun };
}
