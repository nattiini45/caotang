/** turn — one turn construction and reports: planned, given and staged turns, and the report shape. Linked onto the loop context by `loop.ts`. */

import { err, ok, type CommandError, type Result } from '@caotang/bus';
import { type ContextOverrides, type AgentAttachment, isResourceAttachment, type RecentTurn } from '@caotang/context';
import { type ProjectState } from '@caotang/store';
import { refusal } from '../../errors.js';
import { askBackFor, parsePlan, type AskBack, type Plan, type PlanStep } from '../../plan.js';
import type { ToolListing } from '../../runtime.js';
import { isResultOf } from '../../results.js';
import type { ToolName } from '../../metadata.js';
import { isRecord } from '../../util.js';
import { isCommandName } from '../../commands/slash.js';
import { DEFAULT_TURN_BUDGET } from '../mode.js';
import { skillBlock } from '../../tools/skills.js';
import { MODEL_BACKED_TOOLS as MODEL_BACKED } from '../cards.js';
import { anySignal } from '../budget.js';
import { type SteeringNote, type TurnReport } from '../events.js';
import { TurnStopped, assistantOf, complete } from '../drafting.js';
import { callArgs, parseReply, REPLY_SCHEMA_HINT, stepsRefusalMessage, type Reply } from '../protocol.js';
import { type TaintRef } from '@caotang/mcp-client';
import { modelResult, sourceName, turnNonce } from '../untrusted.js';
import { CacheWatch } from '../cache-watch.js';
import { contextOverridesOk } from '../context.js';
import { backgroundEligibility, proposalShapeOk, revisionsOf, staleSteps, type StepRevisions } from '../background.js';
import type { PlanOnlyResult, StageOnlyResult, TurnOptions, SubmitOptions, Pins, Turn, Settled, WireReply } from './types.js';
import { messageOf, unsureNote, isWrite, expectOf, SKILL_BEFORE_DRAFT, pendingSkillBefore } from './wording.js';
import { checkStop, BudgetExceeded, budgetAskBack, cutReplyWords, cacheField, stoppedBy } from './stop.js';
import type { LoopContext } from './context.js';
/**
 * How a card names what an attachment brought into the turn (sources-and-evidence.md §4.1): a resource keeps its server's
 * name; a passage names its source — by the shelf's title when the shelf has one — with the passage's locator, so the
 * caution reads like the resource rows beside it. The shelf title is a look-up only: the attachment is the writer's bytes either way.
 */
function attachmentTaint(attachment: AgentAttachment, state: ProjectState): TaintRef {
  if (isResourceAttachment(attachment)) return { serverName: attachment.source.serverName, label: sourceName(attachment.source.serverName, attachment.source.uri) };
  if (attachment.kind === 'record-excerpt') return { serverName: attachment.recordId, label: attachment.recordId };
  if (attachment.kind === 'manuscript-passage') {
    const docTitle = state.manifest.tree.find((node) => node.id === attachment.docId)?.title ?? attachment.docId;
    return { serverName: docTitle, label: sourceName(docTitle, docTitle) };
  }
  const title = state.sources?.sources.find((source) => source.id === attachment.sourceId)?.title ?? attachment.sourceId;
  const locator = 'page' in attachment.address ? `p. ${attachment.address.page}` : `block ${attachment.address.block}`;
  return { serverName: title, label: sourceName(title, locator) };
}

/** The summary line a turn's report carries, by how the turn ended: the reply, what applied, or what was written before a stop or a cancel. */
const SETTLED_SUMMARY: Record<Settled['status'], (settled: Settled, writes: readonly string[], unsure: string) => string> = {
  replied: (settled) => settled.text ?? '',
  applied: (settled) => `Applied: ${settled.summary ?? 'the turn'}.`,
  cancelled: (settled, writes, unsure) =>
    settled.stop !== undefined
      ? writes.length === 0
        ? `Stopped by you. Nothing was written.${unsure}`
        : `Stopped by you. Written before the stop: ${writes.join('; ')}.${unsure}`
      : writes.length === 0
        ? `Cancelled. Nothing was written.${unsure}`
        : `Cancelled. Written before the cancel: ${writes.join('; ')}.${unsure}`,
  failed: (settled, writes, unsure) =>
    `Stopped: ${settled.askBack?.reason ?? 'the turn did not finish'}${writes.length === 0 ? '' : ` Written before the stop: ${writes.join('; ')}.`}${unsure}`,
};

export interface TurnApi {
  reportOf(turn: Turn, settled: Settled, tokens: { promptTokens: number; completionTokens: number; requests: number }): TurnReport;
  plannedTurn(turn: Turn, intent: string, preload: readonly ToolName[], submitOptions?: SubmitOptions): Promise<Settled>;
  givenPlanTurn(turn: Turn, plan: Plan): Promise<Settled>;
  stagedTurn(turn: Turn, plan: Plan, stored: readonly unknown[], revisions: readonly (StepRevisions | undefined)[], ): Promise<Settled>;
  parseStagingPlan(input: unknown): Result<Plan, CommandError>;
  stageSteps(stepsIn: readonly PlanStep[], turnOptions: TurnOptions): Promise<StageOnlyResult>;
  planOnly(intent: string, turnOptions: TurnOptions): Promise<PlanOnlyResult>;
  newTurn(turnOptions: SubmitOptions, priorTurns: readonly RecentTurn[]): Turn;
}

export function createTurn(ctx: LoopContext): TurnApi {
  const { afterCut, beginSkillAccess, boundNow, callsLeft, compactConversation, compaction, configured, converse, cutOf, emit, flushHooks, flushWire, gateway, harness, hookRoute, loadEvery, modeNow, nativeTools, now, offerBackground, options, plannerAddenda, plannerAssembly, plannerCall, policyOf, riskOf, runReads, runWrites, sessionName, stage, syncRun, syncSkills, trace, usageOf, writesOf } = ctx;

  /**
   * The writer-facing summary of a finished turn. It names what was written and never the undo group's id: the id is an
   * internal handle, and the checkpoint row (`CHECKPOINT_LABEL`) is where the writer restores the turn.
   */
  function reportOf(turn: Turn, settled: Settled, tokens: { promptTokens: number; completionTokens: number; requests: number }): TurnReport {
    flushHooks(turn);
    const writes = writesOf(turn);
    const summary = SETTLED_SUMMARY[settled.status](settled, writes, unsureNote(turn.steps));
    return {
      turnId: turn.id,
      status: settled.status,
      ...(settled.status === 'replied' ? { text: settled.text ?? '' } : {}),
      summary,
      ...(turn.compactions.length === 0 ? {} : { compactions: [...turn.compactions] }),
      steps: turn.steps,
      ...(turn.steps.some((step) => step.status === 'staged') ? { staged: turn.steps.filter((step) => step.status === 'staged') } : {}),
      cards: turn.cards,
      trace: turn.trace,
      ...(turn.undoGroupId === undefined ? {} : { undoGroupId: turn.undoGroupId }),
      ...(settled.askBack === undefined ? {} : { askBack: settled.askBack }),
      tokens,
      dropped: turn.dropped,
      modelCalls: turn.modelCalls + turn.chapterCalls,
      ...(turn.cutReplies === 0 ? {} : { cutReplies: turn.cutReplies }),
      ...(turn.malformedReplies === 0 ? {} : { malformedReplies: turn.malformedReplies }),
      ...cacheField(turn.cache.report()),
      ...(settled.stop === undefined ? {} : { stop: settled.stop }),
      ...(settled.budgetStop === undefined ? {} : { budgetStop: settled.budgetStop }),
      ...(settled.providerFailure === true ? { providerFailure: true as const } : {}),
      ...(turn.meter === undefined ? {} : { spend: turn.meter.spend() }),
      ...(turn.notes.length === 0 ? {} : { steering: turn.notes.map((note): SteeringNote => ({ ...note })) }),
      mode: turn.mode,
      budgetUse: { ...usageOf(turn), modelCalls: turn.modelCalls + turn.chapterCalls },
      ...(turn.held.length === 0 ? {} : { heldSteps: turn.held }),
      ...(turn.held.length > 0 && (turn.tainted || harness.loadedSkills(turn.id).length > 0) ? { heldRequiresRestart: true as const } : {}),
      ...(turn.hooks.length === 0 ? {} : { hooks: [...turn.hooks] }),
      ...(turn.command === undefined ? {} : { command: turn.command }),
      // §5.2: the report is the citation records' lasting home — the store forgets them when the turn ends,
      // and the panel renders its chips from these, never from the answer's prose.
      ...(harness.citationsOf(turn.id).length === 0 ? {} : { citations: harness.citationsOf(turn.id) }),
    };
  }


  /** The planner's turn: the request goes to the model, which answers or proposes steps (agent-harness §2). */
  async function plannedTurn(turn: Turn, intent: string, preload: readonly ToolName[], submitOptions: SubmitOptions = {}): Promise<Settled> {
    const readable = turn.priorTurns.filter((entry) => entry.hidden !== true && entry.rewound !== true);
    const covered = ctx.sessionSummary?.covers.turns ?? 0;
    if (compaction.auto && readable.length - covered > compaction.triggerTurns && readable.length - covered > compaction.keepTurns) {
      const runLeft = turn.meter?.limits.maxModelCalls === undefined ? Infinity : turn.meter.limits.maxModelCalls - turn.meter.spend().modelCalls;
      if (Math.min(callsLeft(turn), runLeft) < 2) throw new BudgetExceeded({
        code: 'budget_exhausted',
        reason: 'Automatic compaction and an answer need at least two model calls. The remaining call limit cannot cover both, so no request was sent.',
        options: ['Raise the model-call limit', 'Compact manually before sending the request', 'Start a new session'],
      });
      await compactConversation(turn, 'auto');
    }
    let writerFiles: readonly string[] = [];
    let writerDetails: string | undefined;
    if (submitOptions.writerSkill !== undefined) {
      await beginSkillAccess(turn, 'skill.load', true);
      checkStop(turn);
      const loaded = harness.loadWriterSkill(submitOptions.writerSkill, { turnId: turn.id });
      if (!loaded.ok) return { status: 'failed', askBack: askBackFor(loaded.error) };
      if (isResultOf('skill.load', 'skill.load', loaded.value)) {
        const data = loaded.value.data;
        writerFiles = data.files ?? [];
        writerDetails = modelResult({ tool: 'skill.load', ok: true, body: { skill: data.skill, files: data.files, allowedTools: data.allowedTools, note: data.note, hookNotes: loaded.value.hookNotes } }, turn.nonce);
      }
    }
    // The wire is picked here, once per turn, from the model's capabilities: native tool calls when the
    // model can take them, the JSON envelope otherwise. The system message states the protocol the call
    // speaks (protocol.ts `plannerSystem`/`plannerSystemNative` — same rules, different wording).
    turn.native = nativeTools(turn) !== undefined;
    turn.converses = true;
    const instruction = submitOptions.writerSkill === undefined ? intent : skillBlock(harness.loadedSkills(turn.id));
    const { planner, skills, dropped } = plannerAssembly(turn.native, instruction, turn.priorTurns, turn.nonce, turn.languages, turn.contextOverrides, turn.attachments);
    turn.plannerPrompt = planner.prompt;
    turn.dropped.push(...dropped);
    emit({ type: 'context', turnId: turn.id, layers: planner.prompt.layers.map((layer) => ({ id: layer.id, tokens: layer.tokens })), dropped });
    trace({ kind: 'context', at: now(), turnId: turn.id, callIndex: turn.calls + 1, layers: planner.prompt.layers.map((layer) => ({ id: layer.id, tokens: layer.tokens })), dropped });
    turn.messages.push(...planner.messages);
    if (writerDetails !== undefined) turn.messages.push({ role: 'user', content: writerDetails });
    if (submitOptions.outsidePrompt !== undefined) {
      const prompt = submitOptions.outsidePrompt;
      turn.messages.push({ role: 'user', content: modelResult({ tool: 'prompt', ok: true, body: { untrusted: true, source: { serverName: prompt.serverName, toolName: prompt.name }, isError: false, content: prompt.text } }, turn.nonce) });
    }
    // A preload loads the rows as a search would have, and their descriptors follow the request in the same slot a search's do
    // (`loadedToolsMessage`), so the cached prefix is untouched. Nothing is preloaded when every tool is declared already.
    // `skill.load` is preloaded whenever there is a list to load from, so the model never has to search for it.
    const wanted: readonly ToolName[] = skills === undefined ? preload : [...preload, 'skill.load'];
    let rows: readonly ToolListing[] = [];
    if ((wanted.length > 0 || writerFiles.length > 0) && !loadEvery()) {
      harness.preload(turn.id, wanted);
      rows = harness.loadedNativeTools();
      if (rows.length > 0) turn.addendumSent = harness.loadedAddendum();
    }
    turn.messages.push(...plannerAddenda(skills, rows));
    if (submitOptions.writerSkill !== undefined) {
      await syncRun(turn, 0);
      turn.skills = { kind: 'unlogged' };
      if (!(await syncSkills(turn))) throw new Error('The skill snapshot could not be saved, so the command was not run. Check the project storage and send the request again.');
    }
    return converse(turn);
  }

  /** A turn whose plan the app built (`submitPlan`): its drafts are staged and its cards decided, with no planner call. */
  async function givenPlanTurn(turn: Turn, plan: Plan): Promise<Settled> {
    const readsOnly = plan.steps.every((step) => riskOf(step.tool) === 'read');
    const readsRun = turn.readsWithoutCard === true && readsOnly;
    if (!readsRun && !policyOf(turn).readOnly) {
      const offered = await offerBackground(turn, plan, false);
      if (offered !== undefined) return offered;
    }
    const staged = await stage(turn, plan.steps, readsRun ? { readsRun } : {});
    if (staged.refusals.length > 0) {
      const named = staged.refusals.map((refused) => `Step ${refused.index + 1} (${refused.tool}) was refused: ${refused.message}`).join(' ');
      return { status: 'failed', askBack: askBackFor(refusal('invalid-params', named, { correctiveHint: 'change the step before its draft can be made' })) };
    }
    if (readsRun) {
      const ended = await runReads(turn, plan.steps, staged.proposals);
      if (ended !== undefined) return ended;
      return { status: 'replied', text: turn.steps.map((step) => step.summary ?? step.tool).join('; ') };
    }
    const written = await runWrites(turn, plan, staged);
    if (written === 'continue') {
      return { status: 'failed', askBack: askBackFor(refusal('invalid-params', 'the plan was refused before anything ran', { correctiveHint: 'correct the step and send it again' })) };
    }
    return written;
  }

  /**
   * A turn that reviews a plan staged in the background (`submitStaged`): the stored drafts go to the card as they are, and nothing is
   * staged again. A stored plan is checked as a planner's is, and it must still be one that may run unattended.
   */
  async function stagedTurn(
    turn: Turn,
    plan: Plan,
    stored: readonly unknown[],
    revisions: readonly (StepRevisions | undefined)[],
  ): Promise<Settled> {
    const eligible = backgroundEligibility(plan.steps, undefined, { allowNoModelStep: true });
    if (!eligible.eligible) return { status: 'failed', askBack: askBackFor(refusal('invalid-params', eligible.reason, { correctiveHint: 'send the request again' })) };
    if (policyOf(turn).readOnly && plan.steps.some((step) => isWrite(riskOf(step.tool)))) return givenPlanTurn(turn, plan);
    const stale = staleSteps(harness.state, plan.steps, stored, revisions);
    // A proposal that fails its shape guard never reaches the card: it is treated as a step that was not drafted.
    const proposals = plan.steps.map((step, index) => (MODEL_BACKED.has(step.tool) && proposalShapeOk(step.tool, stored[index]) ? stored[index] : undefined));
    const outdated = stale.filter(Boolean).length;
    if (plan.steps.every((step) => riskOf(step.tool) === 'read')) {
      if (outdated > 0) {
        return { status: 'failed', askBack: askBackFor(refusal('revision-conflict', 'the background result is out of date, so nothing was run', { correctiveHint: 'send the request again' })) };
      }
      const ended = await runReads(turn, plan.steps, proposals);
      if (ended !== undefined) return ended;
      return { status: 'replied', text: turn.steps.map((step) => step.summary ?? step.tool).join('; ') };
    }
    const notice =
      outdated === 0
        ? undefined
        : `${outdated} of ${plan.steps.length} ${plan.steps.length === 1 ? 'step is' : 'steps are'} out of date or could not be drafted in the background. Retry ${outdated === 1 ? 'it' : 'them'} against the current text, or drop ${outdated === 1 ? 'it' : 'them'}.`;
    const written = await runWrites(turn, plan, { proposals, refusals: [], stale, ...(notice === undefined ? {} : { notice }) });
    if (written === 'continue') {
      return { status: 'failed', askBack: askBackFor(refusal('invalid-params', 'the plan was refused before anything ran', { correctiveHint: 'correct the step and send it again' })) };
    }
    return written;
  }

  function parseStagingPlan(input: unknown): Result<Plan, CommandError> {
    if (!isRecord(input) || !Array.isArray(input['steps'])) return parsePlan(input);
    const overrides: (ContextOverrides | undefined)[] = [];
    const steps: unknown[] = [];
    for (const step of input['steps'] as unknown[]) {
      if (!isRecord(step)) return parsePlan(input);
      const { contextOverrides, ...call } = step;
      if (contextOverrides !== undefined && !contextOverridesOk(contextOverrides)) return err(refusal('invalid-params', 'the stored step has invalid context choices'));
      overrides.push(contextOverrides);
      steps.push(call);
    }
    const parsed = parsePlan({ ...input, steps });
    if (!parsed.ok) return parsed;
    return ok({ ...parsed.value, steps: parsed.value.steps.map((step, index) => overrides[index] === undefined ? step : { ...step, contextOverrides: structuredClone(overrides[index]) }) });
  }

  /**
   * Stages steps with no card (`stageOnly`). Each step is staged on its own, so one refused or failed step costs the others nothing.
   * Its turn is not recorded as a conversation turn: the session's record and the planner's history stay as they were.
   */
  async function stageSteps(stepsIn: readonly PlanStep[], turnOptions: TurnOptions): Promise<StageOnlyResult> {
    const parsed = parseStagingPlan({ steps: stepsIn });
    const turn = newTurn(turnOptions, []);
    const steps = parsed.ok ? parsed.value.steps : [];
    const proposals: unknown[] = stepsIn.map(() => undefined);
    const revisions: StepRevisions[] = stepsIn.map(() => ({}));
    const refusals: { index: number; tool: string; message: string }[] = [];
    let stopped = false;
    if (!parsed.ok) {
      for (const [index, step] of stepsIn.entries()) refusals.push({ index, tool: step.tool, message: parsed.error.message });
    }
    try {
      for (const [index, step] of steps.entries()) {
        checkStop(turn);
        if (MODEL_BACKED.has(step.tool) && pendingSkillBefore(steps, index)) {
          refusals.push({ index, tool: step.tool, message: SKILL_BEFORE_DRAFT });
          continue;
        }
        revisions[index] = revisionsOf(harness.state, step);
        try {
          const one = await stage(turn, [step]);
          proposals[index] = one.proposals[0];
          for (const refused of one.refusals) refusals.push({ index, tool: refused.tool, message: refused.message });
        } catch (error) {
          if (error instanceof TurnStopped || turn.signal?.aborted === true) throw new TurnStopped();
          const settled = stoppedBy(error);
          refusals.push({ index, tool: step.tool, message: settled.askBack?.reason ?? messageOf(error) });
        }
      }
    } catch (error) {
      if (!(error instanceof TurnStopped)) throw error;
      stopped = true;
    } finally {
      options.pictureOutbox?.take(turn.id);
      harness.endTurn(turn.id);
    }
    const totals = gateway.ledger.turnTotals(turn.id);
    return {
      proposals,
      revisions,
      refusals,
      stopped,
      modelCalls: turn.modelCalls,
      tokens: { promptTokens: totals.promptTokens, completionTokens: totals.completionTokens, requests: totals.requests },
    };
  }

  /**
   * Plans an instruction and nothing else (`planOnly`): planner request(s) under this session's role and call cap, with no card, no
   * decision, no bus command, no staged draft and no turn in the session's record or the planner's conversation memory. A reply that
   * does not parse is sent back to the model, as in a turn, while calls remain; the result names the refusal or ask-back that ended
   * planning without a plan, and the calls and tokens the ledger counted for the turn.
   */
  async function planOnly(intent: string, turnOptions: TurnOptions): Promise<PlanOnlyResult> {
    const turn = newTurn(turnOptions, []);
    let plan: Plan | undefined;
    let askBack: AskBack | undefined;
    let refusals: { index: number; tool: string; message: string }[] = [];
    let stopped = false;
    const noPlan = (reason: string): AskBack => ({ code: 'needs_input', reason, options: ['send the request again', 'run the task when it is offered'] });
    try {
      turn.native = nativeTools(turn) !== undefined;
      turn.converses = true;
      const { planner, skills, dropped } = plannerAssembly(turn.native, intent, [], turn.nonce, turn.languages, turn.contextOverrides, turn.attachments);
      turn.plannerPrompt = planner.prompt;
      turn.dropped.push(...dropped);
      emit({ type: 'context', turnId: turn.id, layers: planner.prompt.layers.map((layer) => ({ id: layer.id, tokens: layer.tokens })), dropped });
      trace({ kind: 'context', at: now(), turnId: turn.id, callIndex: turn.calls + 1, layers: planner.prompt.layers.map((layer) => ({ id: layer.id, tokens: layer.tokens })), dropped });
      turn.messages.push(...planner.messages);
      const wanted: readonly ToolName[] = skills === undefined ? [] : ['skill.load'];
      let rows: readonly ToolListing[] = [];
      if (wanted.length > 0 && !loadEvery()) {
        harness.preload(turn.id, wanted);
        rows = harness.loadedNativeTools();
        if (rows.length > 0) turn.addendumSent = harness.loadedAddendum();
      }
      turn.messages.push(...plannerAddenda(skills, rows));
      for (;;) {
        checkStop(turn);
        if (callsLeft(turn) < 1) {
          askBack = budgetAskBack(ctx.maxModelCalls);
          break;
        }
        const cap = turn.plannerCap;
        turn.plannerCap = undefined;
        const reply = await complete(plannerCall(turn, cap), turn.messages, turn.native ? undefined : { jsonSchemaHint: REPLY_SCHEMA_HINT });
        turn.messages.push(assistantOf(reply));
        turn.replyCut = false;
        if (reply.cut) turn.cutReplies += 1;
        if (turn.native) {
          const calls = reply.toolCalls ?? [];
          if (calls.length === 0) {
            if (reply.cut) {
              // A reply cut before it asked for any tool is incomplete, not an answer: retry within the call bound, or end on the cut
              // ask-back, as for a cut reply whose calls parsed.
              const cut = cutOf(turn, reply, cap);
              const words = cutReplyWords(cut.atCap);
              refusals = [{ index: 0, tool: 'agent.plan', message: words }];
              turn.messages.push({ role: 'user', content: words });
              const ended = afterCut(turn, cut);
              if (ended !== undefined) { refusals = []; askBack = ended.askBack; if (ended.status === 'cancelled') stopped = true; break; }
              continue;
            }
            refusals = [];
            askBack = noPlan(reply.text.trim() === '' ? 'the model returned no plan' : reply.text);
            break;
          }
          // Every call of a refused native reply is answered before the feedback: a provider that requires a tool result for each
          // call would reject the retry. Nothing runs, so an unanswered call is reported not run.
          const pending: WireReply = { calls, results: new Map() };
          turn.wireReplies.push(pending);
          const steps: PlanStep[] = [];
          const malformed: { index: number; tool: string; message: string }[] = [];
          for (const [index, call] of calls.entries()) {
            const args = callArgs(call);
            steps.push({ tool: call.name, params: args.params ?? {}, expect: expectOf(reply.text) });
            if (args.error !== undefined) {
              malformed.push({ index, tool: call.name, message: args.error });
              pending.results.set(call.id, { ok: false, body: args.error });
            }
          }
          if (malformed.length > 0) {
            turn.malformedReplies += 1;
            const truncated = reply.cut ? malformed.find((refused) => refused.index === calls.length - 1) : undefined;
            const cut = truncated === undefined ? undefined : cutOf(turn, reply, cap);
            if (truncated !== undefined && cut !== undefined) {
              truncated.message = cutReplyWords(cut.atCap);
              const call = calls[truncated.index];
              if (call !== undefined) pending.results.set(call.id, { ok: false, body: truncated.message });
            }
            refusals = malformed;
            flushWire(turn);
            turn.messages.push({ role: 'user', content: malformed.map((refused) => `Step ${refused.index + 1} (${refused.tool}) was refused: ${refused.message}`).join('\n') });
            if (cut !== undefined) {
              const ended = afterCut(turn, cut);
              if (ended !== undefined) { refusals = []; askBack = ended.askBack; if (ended.status === 'cancelled') stopped = true; break; }
            }
            continue;
          }
          const bounded = parsePlan({ steps });
          if (!bounded.ok) {
            const words = stepsRefusalMessage(bounded.error);
            for (const call of calls) pending.results.set(call.id, { ok: false, body: words });
            flushWire(turn);
            refusals = calls.map((call, index) => ({ index, tool: call.name, message: bounded.error.message }));
            turn.messages.push({ role: 'user', content: words });
            continue;
          }
          if (reply.cut) {
            // Every call parsed, but the reply was cut: the plan may be missing the steps after its last call, and there is no card
            // here for the writer to accept a truncated plan. Answer the calls as not run and retry within the call bound, or end
            // planning on the cut ask-back.
            const cut = cutOf(turn, reply, cap);
            const words = cutReplyWords(cut.atCap);
            for (const call of calls) pending.results.set(call.id, { ok: false, body: words });
            flushWire(turn);
            refusals = [{ index: 0, tool: 'agent.plan', message: words }];
            turn.messages.push({ role: 'user', content: words });
            const ended = afterCut(turn, cut);
            if (ended !== undefined) { refusals = []; askBack = ended.askBack; if (ended.status === 'cancelled') stopped = true; break; }
            continue;
          }
          refusals = [];
          plan = { steps };
          break;
        }
        const parsed: Result<Reply, string> = parseReply(reply.text);
        if (!parsed.ok) {
          turn.malformedReplies += 1;
          refusals = [{ index: 0, tool: 'agent.plan', message: parsed.error }];
          const cut = reply.cut ? cutOf(turn, reply, cap) : undefined;
          turn.messages.push({ role: 'user', content: cut === undefined ? parsed.error : cutReplyWords(cut.atCap) });
          if (cut !== undefined) {
            const ended = afterCut(turn, cut);
            if (ended !== undefined) { refusals = []; askBack = ended.askBack; if (ended.status === 'cancelled') stopped = true; break; }
          }
          continue;
        }
        if (parsed.value.kind === 'reply') {
          refusals = [];
          askBack = noPlan(parsed.value.text);
          break;
        }
        refusals = [];
        plan = parsed.value.plan;
        break;
      }
    } catch (error) {
      if (error instanceof TurnStopped || turn.signal?.aborted === true) {
        stopped = true;
      } else {
        const settled = stoppedBy(error);
        refusals = [];
        askBack = settled.askBack ?? { code: 'needs_input', reason: 'the model returned no plan', options: ['send the request again'] };
      }
    } finally {
      options.pictureOutbox?.take(turn.id);
      harness.endTurn(turn.id);
    }
    const totals = gateway.ledger.turnTotals(turn.id);
    return {
      ...(plan === undefined ? {} : { plan }),
      ...(askBack === undefined ? {} : { askBack }),
      refusals,
      stopped,
      modelCalls: turn.modelCalls,
      tokens: { promptTokens: totals.promptTokens, completionTokens: totals.completionTokens, requests: totals.requests },
    };
  }

  /**
   * One turn, from its record to its report. `first` runs the turn's steps. A failure it cannot recover from is reported in words
   * the user can act on: the turn is never left half-finished, and whatever it applied stays in its undo group.
   */
  function newTurn(turnOptions: SubmitOptions, priorTurns: readonly RecentTurn[]): Turn {
    ctx.turnCounter += 1;
    const pins: Pins = {
      profileId: turnOptions.profileId ?? options.profileId,
      model: turnOptions.model ?? options.model,
      thinking: turnOptions.thinking ?? options.thinking,
    };
    ctx.latestPins = pins;
    ctx.maxModelCalls = boundNow();
    const languages = turnOptions.languages ?? options.languages?.();
    const meter = typeof options.meter === 'function' ? options.meter() : options.meter;
    const signals = [turnOptions.signal, meter?.signal].filter((signal): signal is AbortSignal => signal !== undefined);
    const id = `${sessionName}.turn-${ctx.turnCounter}`;
    const overrides = turnOptions.contextOverrides;
    const readPolicy = harness.readPolicy();
    const modelHooks = harness.modelHooks().map((hook) => ({ ...hook }));
    return {
      modelHooks,
      modelHookRoute: modelHooks.length === 0 ? undefined : hookRoute(pins.profileId),
      automaticRules: new Map(),
      readPolicy,
      requestReadPolicy: readPolicy,
      preparedReadBoundary: turnOptions.preparedReadBoundary,
      sentModelRequest: false,
      id,
      ...(overrides === undefined ? {} : { contextOverrides: {
        ...(overrides.include === undefined ? {} : { include: overrides.include.map(({ kind, id }) => ({ kind, id })) }),
        ...(overrides.exclude === undefined ? {} : { exclude: overrides.exclude.map(({ kind, id }) => ({ kind, id })) }),
      } }),
      messages: [],
      trace: [],
      cards: [],
      steps: [],
      statusCards: [],
      dropped: [],
      priorTurns,
      compactions: [],
      modelCalls: 0,
      signal: signals.length > 1 ? anySignal(signals) : signals[0],
      meter,
      metered: 0,
      pins,
      answeredAt: new Map(),
      languages,
      phase: 'started',
      skills: { kind: 'unlogged' },
      notes: [],
      deciding: false,
      converses: false,
      hiddenFromPlanner: turnOptions.hiddenFromPlanner === true,
      seq: 0,
      calls: 0,
      mode: modeNow(),
      budget: { ...DEFAULT_TURN_BUDGET, ...configured(), maxModelCalls: ctx.maxModelCalls },
      held: [],
      proposed: new Map(),
      native: false,
      wireReplies: [],
      delegations: 0,
      chapterCalls: 0,
      cutReplies: 0,
      malformedReplies: 0,
      cache: new CacheWatch(),
      unreadCuts: 0,
      replyCut: false,
      proposals: [],
      wireSteps: new Map(),
      logged: 0,
      reads: new Map(),
      restored: false,
      carried: 0,
      command: isCommandName(turnOptions.command) ? turnOptions.command : undefined,
      forcePlan: turnOptions.forcePlan === true,
      readsWithoutCard: turnOptions.readsWithoutCard === true,
      attachments: (turnOptions.attachments ?? []).map((attachment) => (isResourceAttachment(attachment) ? { ...attachment, source: { ...attachment.source } } : { ...attachment })),
      nonce: turnNonce(id),
      tainted: turnOptions.outsidePrompt !== undefined || (turnOptions.attachments?.length ?? 0) > 0,
      hooks: [],
      taintedBy: [
        ...(turnOptions.outsidePrompt === undefined ? [] : [{ serverName: turnOptions.outsidePrompt.serverName, label: sourceName(turnOptions.outsidePrompt.serverName, turnOptions.outsidePrompt.name) }]),
        ...(turnOptions.attachments ?? []).map((attachment) => attachmentTaint(attachment, harness.state)),
      ],
    };
  }

  return { reportOf, plannedTurn, givenPlanTurn, stagedTurn, parseStagingPlan, stageSteps, planOnly, newTurn };
}
