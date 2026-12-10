/**
 * The agent controller's turns (agent.ts, "The decision is the user's" and "Stop, steer and the queue"): one turn at a time on the
 * session of its task role, the card the loop parks here until the writer answers it, the events folded into the panel's views, and
 * the messages and notes typed while a turn runs.
 */
import { plural, select, t } from '@lingui/core/macro';
import type { ProfileView, TaskRole } from '@caotang/gateway';
import { isMacroCommand, type AgentEvent, type AgentSession, type Decision, type PendingCard, type PermissionMode, type PlanCardView, type TurnOptions, type TurnReport } from '@caotang/harness';
import { messageOf } from '@caotang/ids';

import { noProviderText, pinsOf, type HarnessModule } from './agent-base.js';
import { AgentGoals } from './agent-goals.js';
import { goalAbort, runningGoal } from './agent-goal-state.js';
import { newTurnRecord, reduceTurn } from './agent-model.js';
import { agentControllerTable } from './agent-state.js';
import { recentSessionTurns } from './agent-session-model.js';
import type { QueuedMessage, SteerResult, SubmitOptions } from './agent-types.js';
import { copyContext } from './context-choices.js';
import { fixPlanFor } from './findings-model.js';
import { requestInkCompilerFor } from './ink-compiler.js';
import type { ProviderService } from './providers.js';
import { saveChannelMachine } from './save-channel.js';

/* lingui-set comment="Interpolated values: calls, count, error, focus, mode, readError, reason, waiting" */

/** What the panel says when the queue waits after a turn that stopped on a question. */
export function queuePausedText(): string {
  return t`The last turn stopped on a question. Answer it or choose Run the queue.`;
}

function noteSent(): string {
  return t`Note sent. The agent reads it at its next step.`;
}

export abstract class AgentTurns extends AgentGoals {
  /**
   * Runs one turn for `intent`. One turn runs at a time. A turn with no provider to run on is refused with a message, and no
   * model call is made. A demo turn runs on the built-in demo profile, whichever profile is active.
   */
  async submit(intent: string, options: SubmitOptions = {}): Promise<TurnReport | null> {
    options = { ...options, contextOverrides: copyContext(options.contextOverrides) };
    const trimmed = intent.trim();
    if (trimmed === '') return null;
    // A turn about a dialogue container or a storyboard starts with that module's tools loaded (PRELOAD_BY_CONTEXT), so it
    // costs no search. The node is the one the writer has selected, which is the document the centre pane shows.
    const node = this.activeNode();
    return this.turnWith(trimmed, options, (agent, turn, loop) =>
      agent.submit(trimmed, {
        preload: [...new Set([...loop.preloadFor(node), ...(options.preload ?? [])])],
        ...turn,
        ...(options.forcePlan === true ? { forcePlan: true } : {}),
        ...(options.writerSkill === undefined ? {} : { writerSkill: options.writerSkill }),
        ...(options.outsidePrompt === undefined ? {} : { outsidePrompt: options.outsidePrompt }),
        ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
        ...(options.hiddenFromPlanner === true ? { hiddenFromPlanner: true } : {}),
      }),
    );
  }

  /** Picks the mode for this panel. It applies from the next card, also in a turn that is running. Auto is refused while Settings has it off. */
  setMode(mode: PermissionMode): void {
    if (mode === 'auto' && this.agentSettings().lockAuto) return this.say(t`Auto is turned off in Settings › Agent.`, undefined);
    this.modeOverride = { mode };
    const modeKey = mode === 'plan-only' ? 'planOnly' : mode === 'accept-edits' ? 'acceptEdits' : mode;
    this.announcement = t`Mode: ${select(modeKey, {
        planOnly: 'Plan only',
        ask: 'Ask',
        acceptEdits: 'Accept edits',
        auto: 'Auto',
        other: 'Ask',
      })}. It applies from the next card.`;
    this.bump();
  }

  /**
   * "Switch to Ask and run this plan": the writes Plan only refused in a turn, sent as the plan of a turn of their own, in Ask. The plan is
   * checked and drafted as a planner's is, and its card is the writer's.
   */
  async runHeldPlan(turnId: string): Promise<TurnReport | null> {
    const turn = this.turns.find((entry) => entry.turnId === turnId);
    const held = turn?.report?.heldSteps;
    if (this.runningTurnId === turnId && turn?.report !== null) await this.turnSettled;
    if (turn === undefined || held === undefined || held.length === 0 || this.busy || this.heldRun.has(turnId)) return null;
    if (turn.report?.heldRequiresRestart === true) {
      return this.say(t`This plan used skill instructions or outside text. Switch to Ask and start the original command or request again so its restrictions and warnings are kept.`, null);
    }
    this.heldRun.add(turnId);
    this.bump();
    // A macro's held plan stays the writer's: the retry is logged under the macro's command, so it is kept from the planner live and, if it is
    // interrupted, when it is resumed from the run log.
    const macro = isMacroCommand(turn.command ?? undefined) ? turn.command : null;
    const askMode = { mode: 'ask' as const };
    let previousMode = this.modeOverride;
    const report = await this.turnWith(turn.intent, macro === null ? {} : { command: macro }, (agent, options) => {
      previousMode = this.modeOverride;
      this.modeOverride = askMode;
      this.bump();
      return agent.submitPlan(turn.intent, { steps: held }, macro === null ? options : { ...options, hiddenFromPlanner: true });
    });
    if (report === null) {
      this.heldRun.delete(turnId);
      if (this.modeOverride === askMode) this.modeOverride = previousMode;
      this.bump();
    }
    return report;
  }

  /** Saves the writer's typing. False when it could not be written: the flush reports a failed write or a conflict rather than rejecting. */
  private async typingSaved(): Promise<boolean> {
    try {
      const reports = await this.session.autosave.flush();
      return !reports.some((report) => report.outcome === 'failed' || report.outcome === 'conflict');
    } catch {
      return false;
    }
  }

  /**
   * Saves the writer's typing before a card the mode approved applies, and lists the images again before a compile, as an approval does.
   * When either fails the card is not applied unattended: the reason is said here and returned, and the loop puts the card to the writer.
   */
  private async beforeAutoApply(card: PlanCardView): Promise<string | void> {
    let held: string | undefined;
    if (!(await this.typingSaved())) {
      held = t`Your typing could not be saved, so this card was not applied automatically. Approve it once your words are saved.`;
    } else if (card.steps.some((step) => step.tool.startsWith('export.compile'))) {
      try {
        await this.session.exportsReady();
      } catch {
        held = t`The project’s images could not be listed again, so this export was not applied automatically. Approve it to try again.`;
      }
    }
    if (held === undefined) {
      // A card the mode approved lands as an approved one does: its drafts are remembered by scene, so review marks can show it.
      this.armDrafts();
      this.clearGhosts();
      return;
    }
    return this.say(held, held);
  }

  /** How many turns this controller has started. A queued message counts once it starts, never while it waits. */
  turnCount(): number {
    return this.turnsStarted;
  }

  /**
   * "Fix with agent" on a finding (coherence.md §6.3): a turn whose plan is the finding's passage, rewritten. The plan is built
   * here, from the text as it stands, and the turn's card is decided like any other. Nothing is written until the writer approves.
   */
  async fixFinding(findingId: string): Promise<TurnReport | null> {
    const fix = fixPlanFor(this.session.state, this.session.coherenceFile(), findingId);
    if (typeof fix === 'string') return this.say(fix, null);
    return this.turnWith(fix.intent, {}, (agent, turn) => agent.submitPlan(fix.intent, fix.plan, turn));
  }

  protected begin(intent: string, command: string | null): AbortController {
    const owner = new AbortController();
    this.move({ type: 'begin', turn: { owner, agent: null, turnId: null, meter: null, mode: null, calls: null, intent, command, provider: null } });
    return owner;
  }

  /** Runs one turn on the active provider (or the demo's), with `start` as the turn's entry point. One turn runs at a time. */
  protected override async turnWith(
    intent: string,
    options: SubmitOptions,
    start: (agent: AgentSession, turn: TurnOptions, loop: HarnessModule) => Promise<TurnReport>,
    goalIteration = false,
  ): Promise<TurnReport | null> {
    if (this.actionBusy || this.sessionSave.failure !== null) return null;
    if (!goalIteration && this.goalRun.kind !== 'idle') return null;
    let settle = (): void => {};
    this.turnSettled = new Promise<void>((resolve) => { settle = resolve; });
    this.message = null;
    this.announcement = '';
    this.turnsStarted += 1;
    const abort = this.begin(intent, options.command ?? null);
    this.bump();
    let report: TurnReport | null = null;
    let pinnedRole: TaskRole | null = null;
    try {
      if (this.selection.kind !== 'ready' && !(await this.loadSessions())) return null;
      await this.sessionWrites;
      if (this.sessionSave.failure !== null) return null;
      // Every turn runs under the 'chat' role unless the caller names one (provider-gateway §6). The role's profile, model and thinking
      // resolve once here and pin the session: a turn cannot change provider mid-flight, and the pinned id is what the loop's capability
      // reads must see. The session pins the destination its *planning* runs on; the turn's other steps resolve through the role's route.
      const role = options.role ?? 'chat';
      const resolved = options.demo === true ? undefined : this.providers.resolveForRole?.(role, 'plan');
      const profile: ProfileView | undefined =
        options.demo === true ? await this.providers.demoProfile() : (resolved?.profile ?? this.providers.active());
      if (profile === undefined) {
        this.message = noProviderText();
        return null;
      }
      // The dialogue tools compile Ink synchronously, so the compiler is loaded before the turn plans (ink-compiler.ts).
      await requestInkCompilerFor(this.session.state);
      this.move({ type: 'turn', owner: abort, patch: { provider: profile.name } });
      const model = resolved?.model;
      const thinking = resolved?.thinking;
      this.session.setPictureVision(() => this.providers.gateway.modelCaps(profile.id, model).vision === true);
      const loop = await this.harnessLoop();
      // A demo turn resolves no role, so its pins are the demo profile's alone.
      this.limitPins.set(role, pinsOf(resolved) ?? { profileId: profile.id });
      pinnedRole = role;
      // A session is kept for each role, so a turn under another role never carries the chat conversation or stamps its requests as chat.
      const agent = this.sessionFor(role, loop);
      const turn = this.turn;
      if (turn?.owner !== abort) return null;
      this.move({ type: 'ready', turn: { ...turn, agent, mode: options.mode ?? null, calls: options.maxModelCalls ?? null,
        meter: loop.createBudgetMeter(this.runLimits(), options.restoredSpend === undefined ? {} : { restored: options.restoredSpend }) } });
      this.bump();
      report = await start(
        agent,
        {
          signal: abort.signal,
          ...(options.contextOverrides === undefined ? {} : { contextOverrides: options.contextOverrides }),
          profileId: profile.id,
          ...(model === undefined ? {} : { model }),
          ...(thinking === undefined ? {} : { thinking }),
          ...(options.command === undefined ? {} : { command: options.command }),
        },
        loop,
      );
      return report;
    } catch (error) {
      this.message = t`The turn stopped unexpectedly: ${{ error: messageOf(error) }}`;
      return null;
    } finally {
      await this.sessionWrites;
      // The turn has settled, so the next one may start. Only the turn that set the per-turn fields clears them.
      const resolve = this.resolveDecision;
      this.retireApproval(this.approving?.token ?? null);
      this.dropOffer();
      this.clearGhosts();
      this.meter?.dispose();
      this.move({ type: 'finish', owner: abort });
      if (this.endTrace !== null) this.writeTrace({ ...this.endTrace, at: this.clock() });
      this.endTrace = null;
      resolve?.({ action: 'cancel' });
      // Between turns a role's prompts read what it would resolve to now, so a preview follows a change in Settings › Providers.
      if (pinnedRole !== null) this.limitPins.delete(pinnedRole);
      // The findings a turn's coherence tools wrote are saved with the turn, since no bus command reports them (coherence.md §3).
      this.session.coherenceChanged();
      // Usage and the request log are kept after every turn, so a closed tab loses at most the turn in flight.
      void this.providers.persist();
      this.afterTurn(report);
      void this.loadInterrupted();
      this.bump();
      settle();
    }
  }

  /**
   * What follows a settled turn (decisions.md: queued messages run one turn at a time). A note the turn ended without delivering
   * goes to the front of the queue as a message of its own. The queue then pauses after a turn that stopped on a question, or that
   * never ran, so it never piles writes on an unresolved failure; otherwise the next entry starts on a microtask, once `busy` is clear.
   */
  protected afterTurn(report: TurnReport | null): void {
    const stopped = report?.stop !== undefined;
    if (this.pendingNotes.length > 0) {
      const undelivered = this.pendingNotes.map(
        (note): QueuedMessage => ({ id: this.nextQueueId(), intent: note.text, options: {}, fromUndeliveredNote: true }),
      );
      this.move({ type: 'queue', messages: [...undelivered, ...this.queue] });
      this.move({ type: 'notes', pending: [] });
    }
    // A turn that stopped on a question, or never ran, holds the queue; a turn that went through (the answer to that question, say) lets it go.
    this.move({ type: 'queue', paused: (this.sessionSave.failure !== null || report === null || (report.status === 'failed' && report.askBack !== undefined)) && this.queue.length > 0 });
    if (stopped) {
      this.announcement =
        this.queue.length > 0 && !this.queuePaused
          ? t`Stopped by you. The next queued message runs now.`
          : t`Stopped by you.`;
    }
    else if (this.queuePaused) this.announcement = queuePausedText();
    this.drainLater();
  }

  private nextQueueId(): string {
    this.queueSeq += 1;
    return `queued-${this.queueSeq}`;
  }

  /**
   * Stops the running turn (agent-harness §2). The turn ends at its next boundary as cancelled by the writer: what it applied stays,
   * and a bus command that has started is not interrupted. A card that waits is cancelled, exactly as its Cancel does.
   */
  stop(): void {
    const goal = goalAbort(this.goalRun);
    goal?.abort();
    if (this.turnAbort === null || this.stopping) {
      if (goal !== null) this.bump();
      return;
    }
    this.announcement = t`Stopping the turn.`;
    const abort = this.turnAbort;
    const resolve = this.resolveDecision;
    this.retireApproval(this.approving?.token ?? null);
    this.dropOffer();
    this.move({ type: 'stop' });
    abort.abort();
    this.clearGhosts();
    resolve?.({ action: 'cancel' });
    this.bump();
  }

  /**
   * Sends the running turn a note, which the model reads at its next request. While a card waits the note is not sent: the panel
   * offers Send with Cancel and Queue as next turn, and neither approves or drops the card behind the writer's back.
   */
  steer(text: string): SteerResult {
    const note = text.trim();
    if (note === '') return 'refused';
    if (this.turn === null) return this.actionBusy ? 'refused' : 'idle';
    if (this.runningAgent === null || this.runningTurnId === null) return this.holdNote(note);
    if (this.pending !== null) return 'card-waiting';
    return this.sendNote(note);
  }

  /**
   * A turn is busy from the moment it is submitted, but its session is not ready until the harness has loaded. A note written in
   * that gap would otherwise read as "no turn running" and be submitted as a message that `busy` refuses, losing it. It is held,
   * shown as a waiting note, and handed to the turn when the turn starts, before its first request.
   */
  private holdNote(note: string): SteerResult {
    const held = { noteId: `early-${this.nextQueueId()}`, text: note };
    this.move({ type: 'notes', early: [...this.earlyNotes, held], pending: [...this.pendingNotes, { ...held, lands: 'next-model-call' }] });
    this.announcement = noteSent();
    this.bump();
    return 'sent';
  }

  /** Cancels the waiting card, and sends the note with the Cancel: the turn goes back to the model with it (agent-harness §2). */
  sendWithCancel(text: string): void {
    const note = text.trim();
    if (note === '' || this.pending === null) return;
    if (this.sendNote(note) === 'sent') this.answer({ action: 'cancel' });
  }

  private sendNote(note: string): SteerResult {
    if (this.runningAgent === null || this.runningTurnId === null) return 'idle';
    const receipt = this.runningAgent.steer(this.runningTurnId, note);
    if (!receipt.ok) return this.say(receipt.error.message, 'refused');
    this.move({ type: 'notes', pending: [...this.pendingNotes, { noteId: receipt.value.noteId, text: note, lands: receipt.value.lands }] });
    this.announcement = noteSent();
    this.bump();
    return 'sent';
  }

  /** Adds a message to the queue. With no turn running (and the queue not paused) it starts at once. */
  enqueue(intent: string, options: SubmitOptions = {}): void {
    options = { ...options, contextOverrides: copyContext(options.contextOverrides) };
    const text = intent.trim();
    if (text === '') return;
    this.move({ type: 'queue', messages: [...this.queue, { id: this.nextQueueId(), intent: text, options }] });
    const waiting = this.queue.length;
    this.announcement = this.busy
      ? t`Queued. ${{ count: waiting }} ${plural(waiting, { one: 'message', other: 'messages' })} waiting.`
      : '';
    this.bump();
    if (!this.busy && !this.queuePaused) queueMicrotask(() => void this.runNext());
  }

  /** Replaces the queue's messages, and tells the panel. */
  private queueAs(messages: readonly QueuedMessage[]): void {
    this.move({ type: 'queue', messages });
    this.bump();
  }

  editQueued(id: string, intent: string): void {
    const text = intent.trim();
    if (text === '') return;
    this.queueAs(this.queue.map((entry) => (entry.id === id ? { ...entry, intent: text } : entry)));
  }

  /** Moves a queued message to a place in the queue (0 is next). A place past either end is the end. */
  moveQueued(id: string, to: number): void {
    const from = this.queue.findIndex((entry) => entry.id === id);
    if (from === -1) return;
    const entry = this.queue[from] as QueuedMessage;
    const rest = this.queue.filter((candidate) => candidate.id !== id);
    const at = Math.max(0, Math.min(rest.length, to));
    this.queueAs([...rest.slice(0, at), entry, ...rest.slice(at)]);
  }

  removeQueued(id: string): void {
    this.queueAs(this.queue.filter((entry) => entry.id !== id));
  }

  /** Promotes a queued message to a steering note for the running turn. Not while a card waits: that is the writer's decision to make. */
  steerQueued(id: string): SteerResult {
    const entry = this.queue.find((candidate) => candidate.id === id);
    if (entry === undefined) return 'idle';
    const result = this.steer(entry.intent);
    if (result === 'sent') this.removeQueued(id);
    return result;
  }

  /** Resumes a paused queue. */
  runQueue(): void {
    if (this.sessionSave.failure !== null) return;
    this.move({ type: 'queue', paused: false });
    this.announcement = '';
    this.bump();
    if (!this.busy) queueMicrotask(() => void this.runNext());
  }

  /** Starts the first queued message, when nothing runs and the queue is not paused. */
  protected override async runNext(): Promise<void> {
    if (this.busy || this.queuePaused || this.detached || this.drainingQueue) return;
    this.drainingQueue = true;
    try {
      const loaded = await this.loadSessions();
      await this.sessionWrites;
      if (!loaded || this.sessionSave.failure !== null) {
        this.move({ type: 'queue', paused: true });
        this.bump();
        return;
      }
      if (this.busy || this.queuePaused || this.detached) return;
      const next = this.queue[0];
      if (next === undefined) return;
      this.move({ type: 'queue', messages: this.queue.slice(1) });
      await this.submit(next.intent, next.options);
    } finally {
      this.drainingQueue = false;
      if (!this.busy) this.drainLater();
    }
  }

  /** The loop's decision request. The card is parked here until the panel or the ghost answers it. */
  private decide(pending: PendingCard): Promise<Decision> {
    return new Promise<Decision>((resolve) => {
      if (!this.busy || this.detached || this.stopping) {
        resolve({ action: 'cancel' });
        return;
      }
      // A card that arrives while an older one still waits settles the older one first, so no decision is left parked.
      this.resolveDecision?.({ action: 'cancel' });
      this.move({ type: 'card', decision: { pending, resolve } });
      this.bump();
    });
  }

  /**
   * The user's answer to the card the loop is waiting on. An approval first saves the writer's typing, so the agent applies
   * to the text on the screen; an approval whose drafts are not yet on screen is refused, and the card stays. A retry or a
   * cancel retires the drafts; an edit keeps them until the card is shown again.
   */
  answer(decision: Decision): void {
    const resolve = this.resolveDecision;
    if (resolve === null) {
      this.message = this.approving
        ? t`This approval is already saving your typing. Wait for it to finish.`
        : t`That card is no longer waiting for a decision, so nothing was sent.`;
      if (this.approving !== null) this.move({ type: 'approval-notice', token: this.approving.token, message: this.message });
      this.bump();
      return;
    }
    if (decision.action === 'approve') {
      const held = this.draftCheck()?.blocked ?? null;
      if (held !== null) return this.say(held, undefined);
    }
    // The card the decision answers, read before it leaves the screen: an approved compile needs its images listed again first.
    const parked = this.pending;
    const card = parked?.card ?? null;
    const abort = this.turnAbort;
    const approval = decision.action === 'approve' ? {} : null;
    this.move({ type: 'answer', ...(approval === null ? {} : { approval }) });
    // An approval keeps the drafts on screen until the typing is saved, so a card that has to wait again still has them.
    if (decision.action !== 'edit' && decision.action !== 'approve') this.clearGhosts();
    this.message = null;
    this.bump();
    if (approval === null) {
      resolve(decision);
      return;
    }
    // The turn is still running: the loop applies the approved steps under it, and an adjust call may follow. `busy` stays set
    // until the turn settles (turnWith), so the panel shows Working and no second turn starts meanwhile.
    const compiles = card?.steps.some((step) => step.tool.startsWith('export.compile')) ?? false;
    const cancel = (): void => resolve({ action: 'cancel' });
    // Nothing is applied on top of what did not reach the store: the card waits for the writer again, with the reason.
    const waitAgain = (message: string): void => {
      this.message = message;
      if (parked !== null && this.approving?.token === approval) this.move({ type: 'repark', token: approval });
      else cancel();
      this.bump();
    };
    void (async () => {
      const saved = await this.typingSaved();
      if (this.turnAbort !== abort) return cancel();
      if (!saved) return waitAgain(t`Your typing could not be saved, so the card was not applied. Approve it again once your words are saved.`);
      if (abort?.signal.aborted) return cancel();
      this.armDrafts();
      this.clearGhosts();
      // An approved compile lists the project's images again, as the export dialog's compile does (session.exportsReady): the
      // compile reads the listing it last made, and an image added since would be missing from the shot list. When the listing
      // fails the dialog does not compile, and neither does the card: it waits for the writer again, as for unsaved typing.
      if (compiles) {
        try {
          await this.session.exportsReady();
        } catch (error) {
          if (this.turnAbort !== abort) return cancel();
          const reason = messageOf(error);
          return waitAgain(abort?.signal.aborted
            ? t`The project’s images could not be listed again (${reason}). The turn was stopped, so nothing was exported.`
            : t`The project’s images could not be listed again (${reason}), so the export was not applied. Approve it again to try once more.`);
        }
      }
      if (this.turnAbort !== abort || abort?.signal.aborted) return cancel();
      resolve(decision);
      this.bump();
    })().finally(() => {
      if (this.retireApproval(approval)) this.bump();
    });
  }

  protected retireApproval(token: object | null): boolean {
    const approval = this.approving;
    if (token === null || approval?.token !== token) return false;
    this.move({ type: 'approval-finished', token });
    if (approval.waitMessage === null || this.message !== approval.waitMessage) return false;
    this.message = null;
    return true;
  }

  /** Gives the turn the notes written while its session was loading, in order, and swaps each provisional id for the turn's own. */
  private handEarlyNotes(turnId: string): void {
    const early = this.earlyNotes;
    this.move({ type: 'notes', early: [] });
    if (early.length === 0 || this.runningAgent === null) return;
    for (const held of early) {
      const receipt = this.runningAgent.steer(turnId, held.text);
      // A refused note stays waiting under its provisional id, so it still becomes a queued message when the turn ends.
      if (!receipt.ok) continue;
      this.move({ type: 'notes', pending: this.pendingNotes.map((note) => (note.noteId === held.noteId ? { ...note, noteId: receipt.value.noteId, lands: receipt.value.lands } : note)) });
    }
  }

  private onEvent(event: AgentEvent): void {
    if ((event.type === 'session.compacted' || event.type === 'session.summary.changed') && this.conversation !== null) {
      const role = event.type === 'session.summary.changed' ? event.role : this.roleForTurn.get(event.turnId) ?? 'chat';
      const summaries = { ...this.conversation.summaries };
      if (event.summary === undefined) delete summaries[role];
      else summaries[role] = event.summary;
      this.conversation = { ...this.conversation, summaries, updatedAt: this.clock() };
      this.summaryNotice = event.type === 'session.compacted' ? null : event.summary === undefined
        ? t`An earlier summary was removed because its covered turns changed. The original turns remain. Compact again to make a new summary.`
        : event.reason === 'edit' ? t`Summary changed locally. No provider call was made.`
          : t`The earlier summary was restored with the conversation markers.`;
      this.persistConversationState();
    }
    if (event.turnId === this.runningTurnId && this.commandNote?.contextRunning === true) {
      if (event.type === 'context-meter') this.commandNote = { ...this.commandNote, title: t`Current request context`, lines: [], requestContext: { preview: event.preview, meter: event.meter } };
      if (event.type === 'report') this.commandNote = null;
    }
    if (event.type === 'turn' && event.phase === 'started' && this.intentForNextTurn !== null) {
      this.liveTurnIds.add(event.turnId);
      this.roleForTurn.set(event.turnId, this.runningAgent === null ? 'chat' : [...this.sessions.entries()].find(([, agent]) => agent === this.runningAgent)?.[0] ?? 'chat');
      if (this.turnAbort !== null) this.move({ type: 'turn', owner: this.turnAbort, patch: { turnId: event.turnId } });
      this.turns = [...this.turns, newTurnRecord(event.turnId, this.intentForNextTurn, this.providerForNextTurn, this.commandForNextTurn)];
      this.handEarlyNotes(event.turnId);
    }
    // A note has reached the model: it is no longer waiting.
    if (event.type === 'steer') this.move({ type: 'notes', pending: this.pendingNotes.filter((note) => note.noteId !== event.note.noteId) });
    // A card is shown again after every edit and redraft, and each showing brings its own drafts, which follow its steps.
    if (event.type === 'plan') this.clearGhosts();
    const tree = this.session.state.manifest.tree;
    const nameOf = (ref: string): string => tree.find((node) => node.id === ref)?.title ?? ref;
    this.turns = this.turns.map((turn) => reduceTurn(turn, event, nameOf));
    if (event.type === 'ghost') this.addGhost(event);
    if (event.type === 'draft.delta') this.streamDraft(event);
    if (event.type === 'report') {
      this.clearGhosts();
      this.armed.clear();
      const turn = this.turns.find((item) => item.turnId === event.turnId);
      const runId = this.runForTurn.get(event.turnId);
      if (turn !== undefined && runId !== undefined) {
        const hidden = this.hiddenTurnIds.has(event.turnId);
        this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'enqueue' });
        this.sessionWrites = this.sessionWrites.then(async () => {
          await this.persistSessionTurn(runId, turn, hidden);
          this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'settle', failure: null });
        }).catch((error: unknown) => {
          this.message = t`The conversation could not be saved: ${{ reason: messageOf(error) }}. The run log is still available in Activity. Try again before closing this project.`;
          this.sessionSave = saveChannelMachine.step(this.sessionSave, { type: 'settle', failure: this.message });
          this.bump();
        });
      }
    }
    this.bump();
  }

  /** Keeps the project as the turn that just started found it, for a replay of it (§8.1). Off, nothing is kept. */
  private keepSnapshot(turnId: string): void {
    const trace = (this.providers as Partial<ProviderService>).trace;
    if (trace === undefined || !trace.enabled) return;
    trace.snapshots.keep(turnId, this.session.state);
  }

  /** The session of a task role, made on its first use (see `sessions`). The harness has loaded (`harnessLoop`) before this runs. */
  protected override sessionFor(role: TaskRole, loop: HarnessModule): AgentSession {
    const kept = this.sessions.get(role);
    if (kept !== undefined) return kept;
    const harness = this.session.harness.withRules(() => {
      const scope = runningGoal(this.goalRun)?.scope ?? null;
      return scope === null ? { rules: [] } : loop.goalRules(undefined, scope, this.session.state)();
    });
    const agent = loop.createAgentSession({
      harness,
      gateway: this.providers.gateway,
      // A model hook is pinned to the Background role's own destination: its consent names one profile, and the turn's request carries
      // that as its approved route, so it is never routed by a step.
      modelHookRoute: () => pinsOf(this.providers.resolveForRole?.('background')),
      pictureOutbox: this.session.pictureOutbox,
      transcribe: (input) => this.session.transcribePictures(input),
      transcriptionRoute: (profileId, model) => this.transcriptionRoute(profileId, model),
      languages: () => this.languagePolicy(),
      context: loop.createContextPort({ state: this.session.state, config: this.contextConfigFor(() => this.limitPins.get(role) ?? pinsOf(this.providers.resolveForRole?.(role))), withheld: (tool) => harness.withheld(tool) }),
      decide: (pending) => this.decide(pending),
      emit: (event) => this.onEvent(event),
      role,
      sessionId: role === 'chat' ? this.sessionId : `${this.sessionId}.${role}`,
      history: recentSessionTurns(this.turns, this.conversation?.turns.filter((ref) => ref.role === role) ?? [], this.presentations),
      ...(this.conversation?.summaries?.[role] === undefined ? {} : { summary: this.conversation.summaries[role] }),
      nextTurn: this.nextSessionTurn(role),
      usageSessionId: this.sessionId,
      clock: this.clock,
      trace: () => {
        const sink = this.traceSink();
        return sink === undefined ? undefined : { write: (record) => {
          if (record.kind === 'turn.end') this.endTrace = record;
          else if (record.kind === 'turn.start') {
            this.tracedTurnId = record.turnId;
            this.writeTrace({ ...record, at: this.startupTrace[0]?.at ?? record.at });
            for (const pending of this.startupTrace) this.writeTrace({ kind: 'machine', turnId: record.turnId, machine: agentControllerTable.id, ...pending });
            this.startupTrace = [];
            // A replay runs on the project as the turn found it, which nothing else keeps (agent-harness §8.1).
            this.keepSnapshot(record.turnId);
          }
          else this.writeTrace(record);
        } };
      },
      loadEveryTool: this.loadEveryTool,
      beforeStage: (offer) => this.askOffer(offer),
      reviewOffer: (step, plan) => this.reviewOfferFor(step, plan),
      mode: () => this.mode(),
      lockAuto: () => this.agentSettings().lockAuto,
      draftReview: () => ({ review: this.agentSettings().reviewDrafts, autoRevise: this.agentSettings().autoReviseDrafts }),
      budget: () => {
        // The model-call bound is read at each turn; the time limit is the meter's, not a turn budget.
        const { maxActiveMinutes: _minutes, ...budget } = this.agentSettings().budget;
        // A task's cap can only lower the writer's limit, never raise it.
        return this.runCalls === null ? budget : { ...budget, maxModelCalls: Math.min(budget.maxModelCalls ?? Infinity, this.runCalls) };
      },
      // A goal run's iterations spend from one meter across turns; an ordinary turn carries its own (`turnWith`).
      meter: () => runningGoal(this.goalRun)?.meter ?? this.meter ?? undefined,
      beforeAutoApply: (card) => this.beforeAutoApply(card),
      runLog: {
        required: () => runningGoal(this.goalRun) !== null,
        port: this.runLog,
        projectId: this.session.projectId,
        // A step's record is written only once the project holds the step, so "applied" in the log means saved.
        flush: () => this.session.saved(),
        beforeWrite: (runId) => this.session.captureRunBaseline(runId),
        onNotice: (message) => this.say(message, undefined),
      },
    });
    this.sessions.set(role, agent);
    this.conversationAgents.set(this.sessionId, this.sessions);
    return agent;
  }
}
