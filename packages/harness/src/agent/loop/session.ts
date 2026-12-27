/** session — the public AgentSession methods over the loop context and its first-writing lookup. `loop.ts` returns it once the phases are linked. */

import { entryOfCall, err, ok, type CommandError, type Result, type UndoOutcome } from '@caotang/bus';
import { summaryPrefix, type SessionSummary } from '@caotang/context';
import { estimateTokens } from '@caotang/gateway';
import type { StepRevisions } from '../background.js';
import { refusal } from '../../errors.js';
import type { TurnReport } from '../events.js';
import { askBackFor, type PlanStep } from '../../plan.js';
import { turnNonce } from '../untrusted.js';
import { CONTEXT_PREVIEW_REQUEST } from './previews.js';
import type { AgentSession, CompactionReport, ContextPreview, NoteRecord, Pins, PlanOnlyResult, RequestContextPreview, Settled, StageOnlyResult, SteerReceipt, SubmitOptions, TurnOptions } from './types.js';
import type { LoopContext } from './context.js';

export function createSessionApi(ctx: LoopContext): AgentSession {
  const { changeSummary, compactConversation, compaction, finished, gateway, givenPlanTurn, harness, loadEvery, markers, moveMarker, nativeToolsFor, now, options, parseStagingPlan, planOnly: planOnlyTurn, plannedTurn, plannerAddenda, plannerAssembly, previewWithPins, recentTurns, requestContext, resumeRun, runTurn, running, sessionName, stageSteps, stagedTurn, started, stepCalls } = ctx;

  /** The call id of the first step, from `stepId` on, that still has entries in the turn's undo group: where a restore to before `stepId` begins. */
  function firstWriting(turnId: string, groupId: string, stepId: string): string | undefined {
    const calls = stepCalls.get(turnId) ?? [];
    const at = calls.findIndex((call) => call.stepId === stepId);
    const group = harness.undo.group(groupId);
    if (at === -1 || group === undefined) return undefined;
    return calls.slice(at).find((call) => group.entries.some((entry) => entryOfCall(entry, call.callId)))?.callId;
  }

  return {
    summary: () => ctx.sessionSummary === undefined ? undefined : { ...ctx.sessionSummary, covers: { ...ctx.sessionSummary.covers } },
    editSummary(text: string): SessionSummary {
      if (running.size > 0) throw new Error('Wait for the running turn to finish or stop it before editing its summary.');
      if (ctx.sessionSummary === undefined || summaryPrefix(ctx.sessionSummary, recentTurns()) === undefined) throw new Error('There is no current summary to edit. Compact the conversation first.');
      const trimmed = text.trim();
      if (trimmed === '') throw new Error('The summary cannot be empty. Keep the earlier summary or write its replacement.');
      if (estimateTokens(trimmed) > compaction.summaryTokens) throw new Error(`The summary exceeds its ${compaction.summaryTokens}-token estimate. Shorten it before saving.`);
      const edited = { ...ctx.sessionSummary, covers: { ...ctx.sessionSummary.covers }, text: trimmed, editedAt: now() };
      changeSummary(edited.covers.to, edited, 'edit');
      return { ...edited, covers: { ...edited.covers } };
    },
    async compact(focus?: string, turnOptions: TurnOptions = {}): Promise<CompactionReport> {
      if (running.size > 0) throw new Error('Wait for the running turn to finish or stop it before compacting.');
      const readable = recentTurns().filter((entry) => entry.hidden !== true && entry.rewound !== true);
      if (ctx.sessionSummary === undefined && readable.length <= compaction.keepTurns) throw new Error('There are no older turns to compact. Keep writing, then try Compact again.');
      const focused = focus?.trim() || undefined;
      const report = await runTurn(focused === undefined ? 'Compact earlier conversation turns.' : `Compact earlier conversation turns. Focus: ${focused}`, { ...turnOptions, hiddenFromPlanner: true }, async (turn) => {
        await compactConversation(turn, 'manual', focused);
        return ctx.sessionSummary === undefined
          ? { status: 'failed', askBack: { code: 'needs_input', reason: 'There are no older turns to compact.', options: ['Continue the conversation'] } }
          : { status: 'replied', text: ctx.sessionSummary.text };
      }, { mode: 'new', wire: 'plan', compaction: focused === undefined ? {} : { focus: focused } });
      if (report.status !== 'replied' || ctx.sessionSummary === undefined) throw new Error(report.askBack?.reason ?? 'Compaction stopped. The earlier summary was kept.');
      return { summary: { ...ctx.sessionSummary, covers: { ...ctx.sessionSummary.covers } }, tokens: { promptTokens: report.tokens.promptTokens, completionTokens: report.tokens.completionTokens }, report };
    },
    submit(intent: string, submitOptions: SubmitOptions = {}): Promise<TurnReport> {
      return runTurn(intent, submitOptions, (turn) => plannedTurn(turn, intent, submitOptions.preload ?? [], submitOptions));
    },

    submitPlan(intent: string, plan: unknown, turnOptions: TurnOptions = {}): Promise<TurnReport> {
      const parsed = parseStagingPlan(plan);
      return runTurn(
        intent,
        turnOptions,
        (turn) => (parsed.ok ? givenPlanTurn(turn, parsed.value) : Promise.resolve<Settled>({ status: 'failed', askBack: askBackFor(parsed.error) })),
        { mode: 'new', wire: 'plan' },
      );
    },

    stageOnly: (steps: readonly PlanStep[], turnOptions: TurnOptions = {}): Promise<StageOnlyResult> => stageSteps(steps, turnOptions),

    planOnly: (intent: string, turnOptions: TurnOptions = {}): Promise<PlanOnlyResult> => planOnlyTurn(intent, turnOptions),

    submitStaged(
      intent: string,
      plan: unknown,
      proposals: readonly unknown[],
      revisions: readonly (StepRevisions | undefined)[],
      turnOptions: TurnOptions = {},
    ): Promise<TurnReport> {
      const parsed = parseStagingPlan(plan);
      return runTurn(
        intent,
        turnOptions,
        (turn) => (parsed.ok ? stagedTurn(turn, parsed.value, proposals, revisions) : Promise.resolve<Settled>({ status: 'failed', askBack: askBackFor(parsed.error) })),
        { mode: 'new', wire: 'plan' },
      );
    },

    resume: (runId: string, resumeOptions: TurnOptions = {}): Promise<TurnReport> => resumeRun(runId, resumeOptions),

    steer(turnId: string, text: string): Result<SteerReceipt, CommandError> {
      const turn = running.get(turnId);
      if (turn === undefined) {
        return err(refusal('not-found', `turn ${turnId} is not running, so a note cannot reach it`, { correctiveHint: 'send the note as a message of its own' }));
      }
      const trimmed = text.trim();
      if (trimmed === '') return err(refusal('invalid-params', 'a steering note needs some text', { correctiveHint: 'write the note, or leave it unsent' }));
      const note: NoteRecord = { noteId: `${turn.id}.note-${turn.notes.length + 1}`, text: trimmed };
      turn.notes.push(note);
      return ok({ noteId: note.noteId, lands: turn.deciding ? 'after-decision' : 'next-model-call' });
    },

    restore(turnId: string): Result<UndoOutcome, CommandError> {
      const report = finished.find((entry) => entry.turnId === turnId);
      if (report === undefined || report.undoGroupId === undefined) {
        return err(refusal('not-found', `turn ${turnId} has no checkpoint: it wrote nothing, or it has not finished`, { correctiveHint: 'restore a turn that wrote something, by its id' }));
      }
      return harness.undo.undo(report.undoGroupId);
    },

    restoreStep(turnId: string, stepId?: string): Result<UndoOutcome, CommandError> {
      const report = finished.find((entry) => entry.turnId === turnId);
      if (report === undefined || report.undoGroupId === undefined) {
        return err(refusal('not-found', `turn ${turnId} has no checkpoint: it wrote nothing, or it has not finished`, { correctiveHint: 'restore a turn that wrote something, by its id' }));
      }
      if (stepId === undefined) return harness.undo.undo(report.undoGroupId);
      const first = firstWriting(turnId, report.undoGroupId, stepId);
      if (first === undefined) {
        return err(refusal('not-found', `step ${stepId} of turn ${turnId} and the steps after it wrote nothing that is still in the project, so there is nothing to restore`, { correctiveHint: 'restore a step that changed the project, or the whole turn' }));
      }
      return harness.undo.undoFrom(report.undoGroupId, first);
    },

    stepStart(turnId: string, stepId: string): string | undefined {
      const groupId = finished.find((entry) => entry.turnId === turnId)?.undoGroupId;
      return groupId === undefined ? undefined : firstWriting(turnId, groupId, stepId);
    },

    restorableSteps(turnId: string): readonly string[] {
      const report = finished.find((entry) => entry.turnId === turnId);
      const calls = stepCalls.get(turnId) ?? [];
      if (report?.undoGroupId === undefined) return [];
      return calls.filter((call) => firstWriting(turnId, report.undoGroupId!, call.stepId) !== undefined).map((call) => call.stepId);
    },

    rewindConversation(turnId: string): { readonly intent: string; readonly rewound: readonly string[] } {
      const at = started.findIndex((entry) => entry.turnId === turnId);
      if (at === -1) return { intent: '', rewound: [] };
      for (let index = at; index < started.length; index++) moveMarker(started[index]!.turnId, { type: 'rewind' });
      return { intent: started[at]!.intent, rewound: started.slice(at).map((entry) => entry.turnId) };
    },

    markRestored(turnIds: readonly string[], at: number, fromStep?: number): () => void {
      const previousSummary = ctx.sessionSummary;
      const previous = turnIds.map((id) => ({ id, marker: markers.get(id) }));
      turnIds.forEach((id, position) => {
        moveMarker(id, { type: 'restore', at, ...(position === 0 && fromStep !== undefined ? { fromStep } : {}) });
      });
      const invalidated = previousSummary !== undefined && ctx.sessionSummary === undefined;
      return () => {
        for (const { id, marker } of previous) if (marker !== undefined) moveMarker(id, { type: 'undo-restore', previous: marker });
        if (invalidated && ctx.sessionSummary === undefined && summaryPrefix(previousSummary, recentTurns()) !== undefined) changeSummary(previousSummary.covers.to, previousSummary, 'undo-restore');
      };
    },

    turnMarker: (turnId: string) => markers.get(turnId),

    reports: () => [...finished],

    previewRequest(intent: string, pinned: SubmitOptions = {}): RequestContextPreview {
      const pins: Pins = { profileId: pinned.profileId ?? options.profileId, model: pinned.model ?? options.model, thinking: pinned.thinking ?? options.thinking };
      return previewWithPins(pins, () => {
        const nonce = turnNonce(`${sessionName}.turn-${ctx.turnCounter + 1}`);
        const { planner, skills } = plannerAssembly(nativeToolsFor(pins) !== undefined, intent, recentTurns(), nonce, pinned.languages ?? options.languages?.(), pinned.contextOverrides, pinned.attachments);
        const wanted = new Set<string>([...(pinned.preload ?? []), ...(skills === undefined ? [] : ['skill.load'])]);
        const rows = loadEvery() ? [] : harness.tools().filter((tool) => wanted.has(tool.name) && tool.load === 'deferred' && tool.callable && tool.wired && tool.externalOnly !== true && tool.name !== 'skill.read');
        const messages = [...planner.messages, ...plannerAddenda(skills, rows)];
        const limits = gateway.modelLimits(pins.profileId, pins.model, pins.thinking, options.role === undefined ? {} : { role: options.role });
        return requestContext(planner.prompt, messages, limits);
      });
    },

    contextPreview(pinned: TurnOptions = {}): ContextPreview {
      const pins: Pins = { profileId: pinned.profileId ?? options.profileId, model: pinned.model ?? options.model, thinking: pinned.thinking ?? options.thinking };
      return previewWithPins(pins, () => {
        const { planner, dropped } = plannerAssembly(nativeToolsFor(pins) !== undefined, CONTEXT_PREVIEW_REQUEST, recentTurns(), undefined, pinned.languages ?? options.languages?.(), pinned.contextOverrides);
        return {
          promptTokens: planner.preview.promptTokens,
          layers: planner.prompt.layers.map((layer) => ({ id: layer.id, name: layer.name, tokens: layer.tokens, included: layer.included, ...(layer.budget === undefined ? {} : { budget: layer.budget }) })),
          dropped,
        };
      });
    },
  };
}
