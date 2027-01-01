/**
 * The agent controller's conversations and restores (agent.ts, "Restore"): the stored sessions a panel lists, opens, forks, exports
 * and deletes, the turns each keeps, and the restore of the project or the conversation to before a turn.
 */
import { t } from '@lingui/core/macro';
import type { TaskRole } from '@caotang/gateway';
import { turnMarkerFields, type AgentSession, type TurnReport } from '@caotang/harness';
import { messageOf, newId } from '@caotang/ids';
import { pruneAgentSessions, readAgentSessions, readRun, readRuns, removeAgentSession, saveAgentSession, settleAgentSessionTurn, type AgentSessionRow, type AgentSessionTurnRef, type RunRow, type SessionSummary } from '@caotang/store';
import type { RestorePlan } from '@caotang/bus';

import { AgentGhosts } from './agent-ghosts.js';
import type { TurnRecord } from './agent-model.js';
import { projectSessionTurn, recentSessionTurns, sessionMarkdown, sessionPresentation, type SessionTurnPresentation } from './agent-session-model.js';
import { sessionSelectionMachine } from './agent-session-state.js';
import { fileNotSaved } from './bundle-save.js';
import { saveDownloadedFile } from './native-save.js';
import { saveChannelMachine } from './save-channel.js';
import type { RestoreResult } from './session.js';
import { formatCount } from '../i18n/locale.js';

/** The task roles a conversation keeps a session, a summary and a turn count for. */
export const SESSION_ROLES = ['chat', 'drafting', 'background'] as const;

/* lingui-set comment="Interpolated values: calls, count, error, focus, mode, readError, reason, waiting" */

export abstract class AgentConversations extends AgentGhosts {
  protected emptyConversation(): AgentSessionRow {
    const at = this.clock();
    return { projectId: this.session.projectId, sessionId: newId('cmd').slice('cmd_'.length), formatVersion: 1, title: '', createdAt: at, updatedAt: at, active: true, turns: [] };
  }

  async loadSessions(): Promise<boolean> {
    if (this.selection.kind === 'ready') return true;
    if (this.sessionLoading !== null) return this.sessionLoading;
    if (this.selection.kind === 'loading') return false;
    const request = ++this.selectionRequest;
    this.selection = sessionSelectionMachine.step(this.selection, { type: 'load', request });
    this.bump();
    this.sessionLoading = (async () => {
      try {
        await this.readConversations();
        const row = this.conversations.find((item) => item.active) ?? this.conversations[0] ?? this.emptyConversation();
        await this.showConversation(row);
        this.selection = sessionSelectionMachine.step(this.selection, { type: 'loaded', request });
        return true;
      } catch (error) {
        const message = t`Sessions could not be loaded: ${{ reason: messageOf(error) }}. Your saved conversations have not been changed. Try again.`;
        this.selection = sessionSelectionMachine.step(this.selection, { type: 'failed', request, message });
        return false;
      } finally {
        this.sessionLoading = null;
        this.bump();
        if (this.selection.kind === 'ready') this.drainLater();
      }
    })();
    return this.sessionLoading;
  }

  protected async readConversations(): Promise<void> {
    const store = this.session.runtimeStore();
    const [rows, runs] = await Promise.all([readAgentSessions(store, this.session.projectId), readRuns(store, this.session.projectId)]);
    const known = new Set(rows.flatMap((row) => row.turns.map((ref) => ref.runId)));
    const legacy = new Map<string, AgentSessionRow>();
    for (const run of runs) {
      this.sessionRunRows.set(run.runId, run);
      if (run.status !== 'finished' && run.status !== 'failed') continue;
      if (known.has(run.runId)) continue;
      const projected = await this.projectedTurn(run);
      if (projected === null) continue;
      const match = /^(.*?)(?:\.(drafting|background))?\.turn-(\d+)$/.exec(projected.turn.turnId);
      const role = (match?.[2] ?? 'chat') as TaskRole;
      this.rememberTurn(run.runId, run, projected, role);
      const sessionId = match?.[1] ?? run.runId;
      const row: AgentSessionRow = legacy.get(sessionId) ?? { projectId: this.session.projectId, sessionId, formatVersion: 1, title: run.intent.slice(0, 120), createdAt: run.createdAt, updatedAt: run.updatedAt, active: false, turns: [] };
      const nextTurn = { ...row.nextTurn };
      const next = Number(match?.[3]) + 1;
      if (Number.isSafeInteger(next) && next > 0) nextTurn[role] = Math.max(nextTurn[role] ?? 1, next);
      legacy.set(sessionId, { ...row, nextTurn, updatedAt: Math.max(row.updatedAt, run.updatedAt), turns: [...row.turns, { runId: run.runId, role }] });
    }
    for (const row of legacy.values()) {
      const existing = rows.find((item) => item.sessionId === row.sessionId);
      const nextTurn = { ...existing?.nextTurn };
      for (const role of SESSION_ROLES) {
        const next = row.nextTurn?.[role];
        if (next !== undefined) nextTurn[role] = Math.max(nextTurn[role] ?? 1, next);
      }
      await saveAgentSession(store, { ...(existing ?? row), nextTurn, turns: [...(existing?.turns ?? []), ...row.turns] });
    }
    if (rows.length > 0 || legacy.size > 0) {
      await pruneAgentSessions(store, this.session.projectId, this.clock(), this.sessionLimits());
      this.conversations = await readAgentSessions(store, this.session.projectId);
    } else this.conversations = [];
    const retained = new Set(this.conversations.map((row) => row.sessionId));
    for (const id of this.conversationAgents.keys()) if (!retained.has(id)) this.conversationAgents.delete(id);
    const referenced = new Set(this.conversations.flatMap((row) => row.turns.map((ref) => ref.runId)));
    for (const [id, presentation] of this.presentations) if (!referenced.has(id)) {
      this.presentations.delete(id);
      this.runForTurn.delete(presentation.turn.turnId);
      this.roleForTurn.delete(presentation.turn.turnId);
      this.liveTurnIds.delete(presentation.turn.turnId);
    }
    for (const id of this.sessionRunRows.keys()) if (!referenced.has(id)) this.sessionRunRows.delete(id);
  }

  /** A logged run as a turn of the conversation, or null when its log does not make one. */
  private async projectedTurn(run: RunRow): Promise<SessionTurnPresentation | null> {
    return projectSessionTurn(run, await this.runLog.events(run.runId), (id) => this.providers.gateway.ledger.turnRowsOf(id));
  }

  /** Holds a run's turn as the conversation shows it, and which run and role it belongs to. */
  private rememberTurn(runId: string, run: RunRow, presentation: SessionTurnPresentation, role: TaskRole): void {
    this.presentations.set(runId, presentation);
    this.sessionRunRows.set(runId, { ...run, presentation });
    this.runForTurn.set(presentation.turn.turnId, runId);
    this.roleForTurn.set(presentation.turn.turnId, role);
  }

  private async readSessionRecords(row: AgentSessionRow): Promise<TurnRecord[]> {
    for (const ref of row.turns) {
      if (this.presentations.has(ref.runId)) continue;
      const run = this.sessionRunRows.get(ref.runId);
      const presentation = run === undefined ? null : await this.projectedTurn(run);
      if (run === undefined || presentation === null) throw new Error(t`A turn in this session could not be read. Keep its run log and try again from Activity.`);
      this.rememberTurn(ref.runId, run, presentation, ref.role);
    }
    return row.turns.map((ref) => this.presentations.get(ref.runId)!.turn);
  }

  protected async showConversation(row: AgentSessionRow): Promise<void> {
    const turns = await this.readSessionRecords(row);
    const loop = row.turns.length === 0 ? null : await this.harnessLoop();
    this.conversation = row;
    this.sessionId = row.sessionId;
    this.summaryNotice = null;
    this.turns = turns;
    this.sessions = this.conversationAgents.get(row.sessionId) ?? new Map();
    this.usageCache = null;
    this.heldRun.clear();
    for (const turn of this.turns) this.heldRun.add(turn.turnId);
    if (loop !== null) {
      for (const role of new Set(row.turns.map((ref) => ref.role))) this.sessionFor(role, loop);
    }
  }

  protected async persistSessionTurn(runId: string, turn: TurnRecord, hidden: boolean): Promise<void> {
    const current = this.conversation;
    if (current === null) return;
    const presentation = sessionPresentation(turn, hidden);
    const role = this.roleForTurn.get(turn.turnId) ?? 'chat';
    const refs = current.turns.some((ref) => ref.runId === runId) ? current.turns : [...current.turns, { runId, role }];
    const row: AgentSessionRow = { ...current, title: current.title || turn.intent.slice(0, 120), updatedAt: this.clock(), active: true, turns: refs,
      nextTurn: { ...current.nextTurn, [role]: this.nextSessionTurn(role) } };
    this.presentations.set(runId, presentation);
    this.conversation = row;
    await this.session.persistence.settle();
    await settleAgentSessionTurn(this.session.runtimeStore(), row, runId, presentation);
    const saved = await readRun(this.session.runtimeStore(), runId);
    if (saved !== undefined) this.sessionRunRows.set(runId, saved);
    this.presentations.set(runId, presentation);
    this.conversation = row;
    await pruneAgentSessions(this.session.runtimeStore(), this.session.projectId, this.clock(), this.sessionLimits());
    this.conversations = await readAgentSessions(this.session.runtimeStore(), this.session.projectId);
  }

  private async sessionAction(work: () => Promise<AgentSessionRow>): Promise<void> {
    if (this.selection.kind !== 'ready' && !(await this.loadSessions())) return;
    if (this.busy || this.queue.length > 0 || this.sessionSave.failure !== null) return;
    const request = ++this.selectionRequest;
    this.selection = sessionSelectionMachine.step(this.selection, { type: 'load', request });
    this.bump();
    try {
      await this.sessionWrites;
      if (this.sessionSave.failure !== null) {
        this.selection = sessionSelectionMachine.step(this.selection, { type: 'loaded', request });
        this.bump();
        return;
      }
      await this.session.saved();
      const row = await work();
      await this.readConversations();
      await this.showConversation(row);
      this.selection = sessionSelectionMachine.step(this.selection, { type: 'loaded', request });
      this.announcement = t`Session opened. The manuscript has not changed.`;
    } catch (error) {
      const message = t`The session action could not finish: ${{ reason: messageOf(error) }}. Try again.`;
      this.selection = sessionSelectionMachine.step(this.selection, { type: 'failed', request, message });
    }
    this.bump();
  }

  /** Saves `row` as the active conversation, which the session action then shows. */
  private async activate(row: AgentSessionRow): Promise<AgentSessionRow> {
    const active = { ...row, active: true };
    await saveAgentSession(this.session.runtimeStore(), active);
    return active;
  }

  async openSession(sessionId: string): Promise<void> {
    await this.sessionAction(async () => {
      const row = this.conversations.find((item) => item.sessionId === sessionId);
      if (row === undefined) throw new Error(t`That session is no longer available.`);
      return this.activate(row);
    });
  }

  async newSession(): Promise<void> {
    await this.sessionAction(() => this.activate(this.emptyConversation()));
  }

  async forkSession(turnId: string): Promise<void> {
    await this.sessionAction(async () => {
      const current = this.conversation;
      const at = current?.turns.findIndex((ref) => this.presentations.get(ref.runId)?.turn.turnId === turnId) ?? -1;
      if (current === null || at < 0) throw new Error(t`Only a saved, settled turn can be forked.`);
      let number = 1;
      let title: string;
      do {
        title = t`${{ title: current.title || t`New session` }} · fork ${{ number: formatCount(number++) }}`;
      } while (this.conversations.some((item) => item.title === title));
      const turns = current.turns.slice(0, at + 1).map((ref) => ({ ...ref, rewound: false }));
      const summaries: Partial<Record<TaskRole, SessionSummary>> = {};
      const loop = await this.harnessLoop();
      for (const role of SESSION_ROLES) {
        const summary = current.summaries?.[role];
        const history = recentSessionTurns(this.turns, turns.filter((ref) => ref.role === role), this.presentations);
        if (summary !== undefined && loop.summaryPrefix(summary, history) !== undefined) summaries[role] = summary;
      }
      const row: AgentSessionRow = { ...this.emptyConversation(), title, turns, ...(Object.keys(summaries).length === 0 ? {} : { summaries }), forkedFrom: { sessionId: current.sessionId, turnSeq: at + 1 } };
      await saveAgentSession(this.session.runtimeStore(), row);
      return row;
    });
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.sessionAction(async () => {
      await removeAgentSession(this.session.runtimeStore(), this.session.projectId, sessionId);
      this.conversationAgents.delete(sessionId);
      const rows = await readAgentSessions(this.session.runtimeStore(), this.session.projectId);
      return this.activate(sessionId === this.sessionId ? rows.find((item) => item.active) ?? rows[0] ?? this.emptyConversation() : this.conversation ?? this.emptyConversation());
    });
    await this.loadInterrupted();
    await this.loadGoals();
  }

  async compactSession(role: TaskRole = 'chat', focus?: string): Promise<TurnReport | null> {
    if (this.queue.length > 0) return null;
    const focused = focus?.trim();
    const intent = focused ? t`Compact earlier conversation turns. Focus: ${{ focus: focused }}` : t`Compact earlier conversation turns.`;
    return this.turnWith(intent, { role }, async (agent, turn) => (await agent.compact(focused, turn)).report);
  }

  async editSessionSummary(role: TaskRole, text: string, expected: SessionSummary): Promise<boolean> {
    if (this.selection.kind !== 'ready' || this.actionBusy || this.queue.length > 0 || this.sessionSave.kind === 'writing' || this.sessionSave.failure !== null) return false;
    const agent = this.sessions.get(role);
    if (agent === undefined) return false;
    this.message = null;
    try {
      if (JSON.stringify(this.conversation?.summaries?.[role]) !== JSON.stringify(expected)) throw new Error(t`The summary changed while you were editing it. Read the current summary before replacing it.`);
      agent.editSummary(text);
      await this.sessionWrites;
      return this.sessionSave.failure === null;
    } catch (error) {
      return this.say(t`The summary could not be changed: ${{ reason: messageOf(error) }}`, false);
    }
  }

  async exportSession(sessionId: string): Promise<void> {
    try {
      await this.sessionWrites;
      const row = this.conversations.find((item) => item.sessionId === sessionId);
      if (row === undefined) throw new Error(t`That session is no longer available.`);
      const turns = await this.readSessionRecords(row);
      const outcome = await saveDownloadedFile(
        new TextEncoder().encode(sessionMarkdown(row, turns)),
        `session-${row.sessionId}.md`,
        'text/markdown;charset=utf-8',
      );
      const notSaved = fileNotSaved(outcome);
      if (notSaved !== null) this.say(notSaved.text, undefined);
    } catch (error) {
      this.say(t`The session could not be exported: ${{ reason: messageOf(error) }}. Your saved session has not changed.`, undefined);
    }
  }

  async retrySessionSave(): Promise<void> {
    if (this.busy || this.sessionSave.kind === 'writing') return;
    this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'enqueue' });
    this.bump();
    this.sessionWrites = this.sessionWrites.then(async () => {
      try {
        for (const turn of this.turns) {
          const runId = this.runForTurn.get(turn.turnId);
          if (runId !== undefined && turn.report !== null) await this.persistSessionTurn(runId, turn, this.presentations.get(runId)?.hidden ?? this.hiddenTurnIds.has(turn.turnId));
        }
        if (this.conversation !== null) await saveAgentSession(this.session.runtimeStore(), this.conversation);
        this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'settle', failure: null });
        this.message = null;
      } catch (error) {
        const failure = t`The conversation could not be saved: ${{ reason: messageOf(error) }}. Keep this tab open and try again.`;
        this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'settle', failure });
      }
      this.bump();
    });
    await this.sessionWrites;
  }

  protected persistConversationState(): void {
    const current = this.conversation;
    if (current === null) return;
    const turns = current.turns.map((ref): AgentSessionTurnRef => {
      const turnId = this.presentations.get(ref.runId)?.turn.turnId;
      const marker = turnId === undefined ? undefined : this.sessionOf(turnId)?.turnMarker(turnId);
      return marker === undefined ? ref : { runId: ref.runId, role: ref.role, ...turnMarkerFields(marker) };
    });
    this.conversation = { ...current, turns };
    const row = this.conversation;
    this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'enqueue' });
    this.sessionWrites = this.sessionWrites.then(async () => {
      await saveAgentSession(this.session.runtimeStore(), row);
      this.conversations = await readAgentSessions(this.session.runtimeStore(), this.session.projectId);
      this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'settle', failure: null });
      this.bump();
    }).catch((error: unknown) => {
      this.message = t`The conversation change could not be saved: ${{ reason: messageOf(error) }}. Keep this tab open and try again.`;
      this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'settle', failure: this.message });
      this.bump();
    });
  }

  /** How many stored sessions name this run among their turns, for "Discard log"'s confirmation. */
  sessionReferenceCount(runId: string): number {
    return this.conversations.filter((row) => row.turns.some((ref) => ref.runId === runId)).length;
  }

  /** The session that ran this turn: a turn belongs to the session of the role it ran under. */
  protected sessionOf(turnId: string): AgentSession | undefined {
    return [...this.sessions.values()].find((agent) => agent.turnMarker(turnId) !== undefined);
  }

  /**
   * Restores the project to before a turn: its checkpoint, through the session's `restoreBefore`. The result says how many
   * later changes went back with it, or why the restore stopped.
   */
  async restore(turnId: string): Promise<RestoreResult> {
    if (this.sessionSave.failure !== null) return { ok: false, message: this.sessionSave.failure, undone: [] };
    const group = this.checkpointOf(turnId);
    if (group === undefined) return { ok: false, message: wroteNothing(), undone: [] };
    const outcome = await this.session.restoreBefore(group);
    // The restore takes every later group back too, so every turn whose group went is told to the planner as restored, not only this one.
    this.noteRestored(outcome.undone);
    this.bump();
    return outcome;
  }

  /**
   * Restores the project to before one step of a turn (`stepId` is the step's status-card id). The turns after it are taken back
   * first, as `restore` does, and then the turn's own steps from that one onward; the steps before stay. Every turn that was taken
   * back whole is marked restored for the agent, and this one is marked as restored from this step.
   */
  async restoreStep(turnId: string, stepId: string): Promise<RestoreResult> {
    if (this.sessionSave.failure !== null) return { ok: false, message: this.sessionSave.failure, undone: [] };
    const group = this.checkpointOf(turnId);
    const agent = this.sessionOf(turnId);
    if (group === undefined || agent === undefined) return { ok: false, message: wroteNothing(), undone: [] };
    const held = this.entriesIn(group);
    const outcome = await this.session.restoreBefore(group, () => agent.restoreStep(turnId, stepId));
    this.noteStepRestored(outcome, group, held, turnId, stepId);
    return outcome;
  }

  /**
   * Whether the turn (or its steps from `stepId` on) can be taken back without the changes made after it: the planner's answer for
   * the dialog, after pending typing is saved. `null` when the turn or the step has nothing to restore.
   */
  async restorePlan(turnId: string, stepId?: string): Promise<RestorePlan | null> {
    const group = this.checkpointOf(turnId);
    if (group === undefined) return null;
    const from = stepId === undefined ? undefined : this.sessionOf(turnId)?.stepStart(turnId, stepId);
    if (stepId !== undefined && from === undefined) return null;
    return this.session.restorePlanFor(group, from);
  }

  /**
   * "Restore only this (keep your later edits)": the turn, or its steps from `stepId` on, are taken back and the changes after it stay.
   * The plan is proved again first (`ProjectSession.restoreExact`), so edits typed since the dialog opened cannot be taken back by
   * mistake. `kept` is how many later changes stayed.
   */
  async restoreOnly(turnId: string, stepId?: string): Promise<RestoreResult & { readonly kept: number }> {
    if (this.sessionSave.failure !== null) return { ok: false, message: this.sessionSave.failure, undone: [], kept: 0 };
    const group = this.checkpointOf(turnId);
    const from = stepId === undefined ? undefined : this.sessionOf(turnId)?.stepStart(turnId, stepId);
    if (group === undefined || (stepId !== undefined && from === undefined)) return { ok: false, message: wroteNothing(), undone: [], kept: 0 };
    const held = this.entriesIn(group);
    const outcome = await this.session.restoreExact(group, from);
    this.noteStepRestored(outcome, group, held, turnId, stepId);
    return outcome;
  }

  /**
   * Marks what a step restore took back. The turn itself is marked restored from that step when the restore went through, or when
   * it failed after taking part of the turn's own steps back: its group then holds fewer entries than before, or is gone.
   */
  private noteStepRestored(outcome: RestoreResult, group: string, held: number | undefined, turnId: string, stepId: string | undefined): void {
    const number = stepId === undefined ? 0 : (this.turns.find((turn) => turn.turnId === turnId)?.cards.findIndex((card) => card.id === stepId) ?? -1) + 1;
    const now = this.entriesIn(group);
    const stepWent = held !== undefined && (now === undefined || now < held);
    this.noteRestored(outcome.undone, number > 0 && (outcome.ok || stepWent) ? { turnId, step: number } : undefined);
    this.bump();
  }

  /** The steps of a turn a restore to before that step would take something back, by status-card id. Read from the undo stack each time. */
  restorableSteps(turnId: string): ReadonlySet<string> {
    return new Set(this.sessionOf(turnId)?.restorableSteps(turnId) ?? []);
  }

  /**
   * "Restore both": the project first, then the conversation. If the project restore stops part way, or a turn started meanwhile, the conversation is left as it is,
   * the turns that were taken back are still marked restored, and the reason is returned.
   */
  async restoreBoth(
    turnId: string,
  ): Promise<{ readonly ok: true; readonly later: number; readonly intent: string } | { readonly ok: false; readonly message: string; readonly projectRestored: boolean }> {
    const outcome = await this.restore(turnId);
    if (!outcome.ok) return { ok: false, message: outcome.message, projectRestored: false };
    // The restore awaits the autosave flush, so a turn may have started since the menu opened; the rewind is refused while one runs.
    const rewound = this.rewindConversation(turnId);
    if (rewound === null) {
      const message = this.busy
        ? t`The project was restored, but a turn is running, so the conversation was not rewound.`
        : t`The project was restored, but that turn is no longer in this session’s conversation, so nothing was rewound.`;
      return { ok: false, message, projectRestored: true };
    }
    return { ok: true, later: outcome.later, intent: rewound.intent };
  }

  /**
   * Rewinds the conversation to before this turn: the turn and every later one of its session leave what the model is sent (L6) and show
   * collapsed in the panel. The project is not touched. Returns the turn's instruction, for the Intent box; `null` when the turn is not
   * held here or a turn is running.
   */
  rewindConversation(turnId: string): { readonly intent: string; readonly rewound: readonly string[] } | null {
    if (this.busy || this.sessionSave.failure !== null) return null;
    const agent = this.sessionOf(turnId);
    if (agent === undefined) return null;
    const result = agent.rewindConversation(turnId);
    if (result.rewound.length === 0) return null;
    this.persistConversationState();
    this.announcement = t`Conversation rewound. The agent no longer sees that turn or the ones after it.`;
    this.bump();
    return result;
  }

  /** Whether the conversation can be rewound to before this turn: nothing is running and the turn is still sent to the model. */
  canRewind(turnId: string): boolean {
    const agent = this.sessionOf(turnId);
    return !this.busy && this.sessionSave.failure === null && this.turns.some((entry) => entry.turnId === turnId) && agent !== undefined && agent.turnMarker(turnId)?.kind !== 'rewound';
  }

  /**
   * Tells each session which of its turns the writer took back, so the next prompt says so. `groups` are the undo groups taken back
   * whole; `partial` is the turn whose steps from `step` (1-based) onward were taken back, and it comes first among the turns of its session.
   */
  protected noteRestored(groups: readonly string[], partial?: { readonly turnId: string; readonly step: number }): () => void {
    const whole = this.turns.filter((turn) => groups.includes(turn.checkpoint?.undoGroupId ?? turn.report?.undoGroupId ?? ''));
    const taken = partial === undefined ? whole : [...this.turns.filter((turn) => turn.turnId === partial.turnId), ...whole];
    if (taken.length === 0) return () => undefined;
    const undo: (() => void)[] = [];
    const at = this.clock();
    for (const agent of this.sessions.values()) {
      const ids = taken.filter((turn) => this.sessionOf(turn.turnId) === agent).map((turn) => turn.turnId);
      if (ids.length > 0) undo.push(agent.markRestored(ids, at, partial !== undefined && ids[0] === partial.turnId ? partial.step : undefined));
    }
    this.persistConversationState();
    return () => { for (const restore of undo) restore(); this.persistConversationState(); this.bump(); };
  }

  /** Whether a restore to before this turn can be offered: the turn is still held here and wrote something. */
  canRestore(turnId: string): boolean {
    return this.checkpointOf(turnId) !== undefined;
  }

  /** The changes a restore to before this turn would also take back, oldest first, as the activity log words them. */
  laterChanges(turnId: string): readonly string[] {
    const group = this.checkpointOf(turnId);
    return group === undefined ? [] : this.session.laterChangesAfter(group);
  }

  /** How many entries the undo group still holds, or `undefined` once it is off the stack. */
  private entriesIn(group: string): number | undefined {
    return this.session.undo.group(group)?.entries.length;
  }

  private checkpointOf(turnId: string): string | undefined {
    const turn = this.turns.find((entry) => entry.turnId === turnId);
    return turn?.checkpoint?.undoGroupId ?? turn?.report?.undoGroupId;
  }
}

function wroteNothing(): string {
  return t`That turn wrote nothing, so there is nothing to restore.`;
}
