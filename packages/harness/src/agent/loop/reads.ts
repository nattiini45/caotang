/** reads — read steps: invoking a read, settling its result and running a plan reads. Linked onto the loop context by `loop.ts`. */

import { err } from '@caotang/bus';
import { refusal } from '../../errors.js';
import { type PlanStep } from '../../plan.js';
import { isResultOf } from '../../results.js';
import type { ToolCall, ToolOutcome } from '../../types.js';
import { TurnStopped } from '../drafting.js';
import { errorSummary, loadedToolsMessage, resultsMessage } from '../protocol.js';
import { outsideSources, sourceName } from '../untrusted.js';
import type { Turn, Settled } from './types.js';
import { needsWriterApproval, STAGED_STEP, STOPPED_STEP } from './wording.js';
import { signalOf, checkStop } from './stop.js';
import type { LoopContext } from './context.js';
export interface ReadsApi {
  invokeRead(turn: Turn, call: ToolCall, permission?: { readonly confirmed: true }): Promise<ToolOutcome>;
  settleRead(turn: Turn, index: number, step: PlanStep, callId: string, outcome: ToolOutcome): { tool: string; ok: boolean; body: unknown };
  runReads(turn: Turn, steps: readonly PlanStep[], proposals: readonly unknown[]): Promise<Settled | undefined>;
}

export function createReads(ctx: LoopContext): ReadsApi {
  const { awaited, beginSkillAccess, bodyOf, cardFor, decideCard, emit, failedSources, flushPictures, flushWire, guardReadBoundary, harness, hasExecutionHook, loadEvery, loadedExternal, modelHookActor, moveCard, nextCallPrefix, oneStep, outsideOf, phase, progressTo, pushCard, pushRow, ruleOf, runDelegate, syncRun, syncSkills, taint, usageSessionId, wireResult, withLoadHint } = ctx;

  /**
   * Runs one read: a loaded external tool through the bus (`callExternal`, extensibility §6), a native async port through
   * `callAsync` (`pictures.view`), anything else through the synchronous harness. A read needs no approval card; only the
   * document guard may ask for the writer's one-step confirmation.
   */
  async function invokeRead(turn: Turn, call: ToolCall, permission?: { readonly confirmed: true }): Promise<ToolOutcome> {
    guardReadBoundary(turn);
    if (loadedExternal(call.name) !== undefined) return harness.callExternal(call, { turnId: turn.id, ...signalOf(turn), onProgress: progressTo(turn, call) });
    const granted = { turnId: turn.id, sessionId: usageSessionId, ...(call.name === 'session.history' ? { sessionHistory: turn.priorTurns } : {}), ...(permission === undefined ? {} : { permission }), ...(turn.contextOverrides === undefined ? {} : { contextOverrides: turn.contextOverrides }) };
    if (awaited(call.name)) return harness.callAsync(call, { ...granted, ...signalOf(turn) }, undefined, modelHookActor(turn));
    await beginSkillAccess(turn, call.name, true);
    return hasExecutionHook(turn, call.name)
      ? harness.callWithHooks(call, { ...granted, ...signalOf(turn) }, undefined, modelHookActor(turn))
      : harness.call(call, granted);
  }

  /** Records one read's outcome: its trace row, its step, its card's last move, and any findings it made. */
  function settleRead(turn: Turn, index: number, step: PlanStep, callId: string, outcome: ToolOutcome): { tool: string; ok: boolean; body: unknown } {
    if (outcome.ok) {
      pushRow(turn, { tool: step.tool, callId, outcome: 'ok', params: step.params }, bodyOf(outcome.value));
      turn.steps.push({ index, tool: step.tool, expect: step.expect, status: 'done', summary: outcome.value.summary, data: outcome.value.data });
      moveCard(turn, callId, 'done', { summary: outcome.value.summary });
      if (isResultOf('continuity.scan', step.tool, outcome.value)) {
        emit({ type: 'findings', turnId: turn.id, callId, findings: outcome.value.data.findings });
      }
      return { tool: step.tool, ok: true, body: bodyOf(outcome.value) };
    }
    const reason = errorSummary(withLoadHint(step.tool, outcome.error));
    pushRow(turn, { tool: step.tool, callId, outcome: 'refused', code: outcome.error.code, params: step.params }, reason);
    turn.steps.push({ index, tool: step.tool, expect: step.expect, status: 'failed', error: reason });
    moveCard(turn, callId, 'failed', { error: reason });
    return { tool: step.tool, ok: false, body: reason };
  }


  /**
   * Runs a reply's reads now, and returns their results to the model. A loaded external read runs through the bus
   * (`callExternal`, extensibility §6), and a search that loaded external tools puts their descriptors in front of the
   * model after the results (§5). A read whose scope is over the document guard is refused until the writer approves it:
   * the scope goes to the writer on a one-step card, and an approved scan runs under that one confirmation, as a call of
   * its own (coherence.md §7 tool 15). Returns the turn's end when the writer cancels that card, and nothing otherwise.
   */
  async function runReads(turn: Turn, steps: readonly PlanStep[], proposals: readonly unknown[]): Promise<Settled | undefined> {
    const results: { tool: string; ok: boolean; body: unknown }[] = [];
    const settlements: ((committed: boolean) => void)[] = [];
    const surfaced = new Set<string>();
    const unsaved = err(refusal('internal', 'The read result was not saved before the turn ended. Send the request again.'));
    let activeRead: { index: number; step: PlanStep; callId: string } | undefined;
    let committed = false;
    try {
      for (const [index, step] of steps.entries()) {
        checkStop(turn);
        const id = nextCallPrefix(turn, 'r');
        activeRead = { index, step, callId: id };
        const proposal = proposals[index];
        // A read a rule asks about goes to the writer's card first, as a scan over the document guard does.
        const ruled = ruleOf(step, turn.id);
        const asked = ruled.ask !== undefined;
        const isChapter = step.tool === 'agent.delegate' && step.params['fanOut'] === 'per-chapter';
        const first: ToolOutcome = ruled.denied !== undefined ? err(ruled.denied) : isChapter
          ? await runDelegate(turn, step, id)
          : asked
          ? err(refusal('permission-denied', `a rule asks for the writer’s confirmation of ${step.tool}`, { target: step.tool }))
          : step.tool === 'agent.delegate'
            ? await runDelegate(turn, step, id)
            : await invokeRead(turn, { name: step.tool, callId: id, params: step.params, ...(proposal === undefined ? {} : { proposal }) });
        // A read the stop cut short is not a refusal the model should hear about. Its card, if progress made one, is ended with it.
        if (!first.ok && turn.signal?.aborted === true) {
          if (turn.statusCards.some((card) => card.id === id)) moveCard(turn, id, 'failed', { error: STOPPED_STEP });
          throw new TurnStopped();
        }
        let callId = id;
        let outcome: ToolOutcome = first;
        let stagedConfirm = false;
        if (!first.ok && ((!isChapter && asked) || needsWriterApproval(first.error))) {
          // The refusal came before the scan ran, so nothing has run. The writer decides on a card of its own.
          callId = `${id}.confirm`;
          activeRead = { index, step, callId };
          const decided = await decideCard(turn, 'confirm', callId, { editable: oneStep(step, index, proposal), from: 0, revision: 0, humanOnly: true });
          if (decided.settled === 'staged') {
            stagedConfirm = true;
            pushCard(turn, { kind: 'confirm', tools: [step.tool], decision: 'staged', edits: decided.edits, retries: decided.retries });
            moveCard(turn, callId, 'cancelled');
            turn.steps.push({ index, tool: step.tool, expect: step.expect, status: 'staged' });
            emit({ type: 'staged', turnId: turn.id, kind: 'confirm', steps: [{ step, proposal }] });
            outcome = { ok: false, error: refusal('permission-denied', STAGED_STEP, { target: step.tool }) };
          } else if (decided.settled === 'cancelled') {
            pushCard(turn, { kind: 'confirm', tools: [step.tool], decision: 'cancelled', edits: decided.edits, retries: decided.retries });
            moveCard(turn, callId, 'cancelled');
            turn.steps.push({ index, tool: step.tool, expect: step.expect, status: 'cancelled' });
            return { status: 'cancelled' };
          }
          if (decided.settled === 'refused') {
            moveCard(turn, callId, 'cancelled');
            outcome = { ok: false, error: decided.error ?? refusal('internal', 'the card could not be checked', { correctiveHint: 'send the request again' }) };
          } else if (decided.settled === 'approved') {
            // The card may have edited the step, so the run takes the step as the writer left it.
            const approved = decided.editable.steps[0] ?? step;
            activeRead = { index, step: approved, callId };
            pushCard(turn, { kind: 'confirm', tools: [step.tool], decision: 'approved', edits: decided.edits, retries: decided.retries });
            phase(turn, 'running');
            moveCard(turn, callId, 'running');
            // agent.delegate is answered by the loop, not by the harness, so an approved one starts its agent the way an unasked one does.
            outcome =
              approved.tool === 'agent.delegate'
                ? await runDelegate(turn, approved, callId, typeof first.error.details?.['chapterApproval'] === 'string' ? first.error.details['chapterApproval'] : undefined)
                : await invokeRead(turn, { name: approved.tool, callId, params: approved.params, ...(proposal === undefined ? {} : { proposal }) }, { confirmed: true });
            if (!outcome.ok && turn.signal?.aborted === true) {
              moveCard(turn, callId, 'failed', { error: STOPPED_STEP });
              throw new TurnStopped();
            }
          }
        } else {
          cardFor(turn, id, step.tool, step.params, 'running');
        }
        const result = stagedConfirm
          ? (() => {
            pushRow(turn, { tool: step.tool, callId, outcome: 'refused', params: step.params }, STAGED_STEP);
            return { tool: step.tool, ok: false, body: STAGED_STEP };
          })()
          : turn.skills.kind === 'reading'
            ? { tool: step.tool, ok: outcome.ok, body: outcome.ok ? bodyOf(outcome.value) : errorSummary(withLoadHint(step.tool, outcome.error)) }
            : settleRead(turn, index, step, callId, outcome);
        if (turn.skills.kind === 'reading') settlements.push((committed) => { settleRead(turn, index, step, callId, committed || !outcome.ok ? outcome : unsaved); });
        taint(turn, result.ok ? outsideSources(result.body) : failedSources(step.tool));
        wireResult(turn, step, { ok: result.ok, body: result.body });
        results.push(result);
        if (outcome.ok && isResultOf('tool.search', step.tool, outcome.value)) {
          for (const name of outcome.value.data.surfaced) surfaced.add(name);
        }
        if (outcome.ok && step.tool === 'skill.load' && harness.loadedNativeTools().some((tool) => tool.name === 'skill.read')) surfaced.add('skill.read');
        activeRead = undefined;
      }
      const loadedNow = harness.loadedExternalTools().filter((tool) => surfaced.has(tool.qualifiedName));
      taint(turn, loadedNow.map((tool) => ({ serverName: tool.serverName, label: sourceName(tool.serverName, tool.toolName) })));
      // With every tool declared, a native row a search loads is already in front of the model, so only external descriptors follow.
      const nativeNow = loadEvery() ? [] : harness.loadedNativeTools().filter((tool) => surfaced.has(tool.name));
      const loadedAny = loadedNow.length > 0 || nativeNow.length > 0;
      if (turn.native) {
        // On the native wire each call is answered by its own tool message, keyed by its id; a search that
        // surfaced tools still puts their descriptors in a user note after the results, as the JSON wire does.
        flushWire(turn);
        if (loadedAny) turn.messages.push({ role: 'user', content: loadedToolsMessage(nativeNow, loadedNow, turn.nonce) });
      } else {
        const sections = [resultsMessage(results, turn.nonce, outsideOf), ...(loadedAny ? [loadedToolsMessage(nativeNow, loadedNow, turn.nonce)] : [])];
        turn.messages.push({ role: 'user', content: sections.join('\n\n') });
        flushPictures(turn);
      }
      // The descriptors just sent name every tool the search loaded, so the planner's one-line addendum for the same set is not
      // sent again in the next request: the same names would reach the model twice (context-assembly §2).
      if (loadedAny) turn.addendumSent = harness.loadedAddendum();
      await syncRun(turn, 0);
      if (turn.skills.kind === 'reading') {
        turn.skills = { kind: 'unlogged' };
        if (!(await syncSkills(turn))) throw new Error('The skill snapshot could not be saved, so the load was not reported as successful. Check the project storage and send the request again.');
      }
      committed = true;
      return undefined;
    } finally {
      for (const settle of settlements) settle(committed);
      const current = activeRead;
      if (current !== undefined) {
        const card = turn.statusCards.find((entry) => entry.id === current.callId);
        if (card?.status === 'running') settleRead(turn, current.index, current.step, current.callId, unsaved);
        else if (card?.status === 'pending-approval') {
          moveCard(turn, current.callId, 'cancelled');
          turn.steps.push({ index: current.index, tool: current.step.tool, expect: current.step.expect, status: 'cancelled' });
          pushRow(turn, { tool: current.step.tool, callId: current.callId, outcome: 'not-run', params: current.step.params });
        }
      }
    }
  }

  return { invokeRead, settleRead, runReads };
}
