/**
 * The agent controller: one per open project. It runs a turn on the harness's agent session, folds the turn's events into
 * views (agent-model.ts), holds the decision the loop is waiting for, and carries each drafted scene to its editor's ghost
 * preview (agent-harness §8).
 *
 * ## The decision is the user's, and the loop waits for it
 *
 * `createAgentSession` asks `decide` for every card and does nothing until it is answered. `decide` parks the card here
 * and resolves when the panel or the ghost calls `answer`. Approval first saves the writer's typing, so the agent applies
 * to the text the writer sees (the revision backstop still guards the rest, command-bus §6).
 *
 * ## Approval needs each draft on screen
 *
 * Prose is never applied without a preview (agent-harness §8). A pending card that drafts a scene can be approved only once
 * the draft has been on screen in its scene while the card was shown. The ghost region belongs to one open document, so a
 * plan that drafts several scenes is approved once each has been shown in turn; a draft not yet shown is written out in the
 * card (`draftCheckOf`). A scene is on screen only while its editor is shown, so the corkboard does not count.
 *
 * ## The ghost
 *
 * A drafted scene reaches the editor as a `ghost` event that names the scene as the model wrote it. `documentIdFor` resolves
 * the name the way the harness does, so the draft goes to the editor of the scene it will land in. Each open document has one
 * ghost region (editor-engine §8): the text is handed to the region of the draft's document when it is mounted, and that
 * document is opened first if it is not. Apply, Retry and Discard are the ghost's own callbacks, and they answer the decision
 * the loop is waiting on.
 *
 * ## Stop, steer and the queue
 *
 * Each turn has an `AbortController` of its own, and its signal rides in the turn's options. `stop` aborts it and answers a parked
 * card with Cancel, so a stopped turn ends exactly as a cancelled one does (agent-harness §2, "Stop and steer"). `steer` hands a note
 * to the running turn, which the model reads at its next request; a note the turn ends without delivering becomes the first queued
 * message. The queue holds messages typed while a turn ran: each is a future turn, started once the one before has settled, so no
 * two turns ever run at once (decisions.md: "An approved turn stays busy until it settles"). The queue is view state of this
 * controller: it is not project state, it is not undoable, and it never reaches the bus or the activity log.
 *
 * ## Background tasks
 *
 * A planner's plan that needs five or more model calls is offered to the background before any call is made (`beforeStage`): the
 * offer is parked here like a card, and the writer's answer is Run now, Run in background or Cancel. A plan sent to the background
 * becomes a task in the project's queue (task-queue.ts), the turn ends with a report that says so, and the writer can send the next
 * intent at once. The queue only stages. A ready task is reviewed from the Tasks list as a turn of its own (`reviewTask`): the
 * card, the ghost previews and the apply are the ordinary path, and no model call is made for a draft already held.
 *
 * ## Permission modes
 *
 * The mode (agent-harness §4) is the app's `agent.defaultMode` setting until the writer picks another for this panel; that pick is
 * the session override, held here and never saved. The loop reads it at each card, so a switch in the middle of a turn applies from
 * the next card. A card the mode approves never reaches `decide`: the loop applies it, and `beforeAutoApply` saves the writer's typing
 * first, as an approval here does. If the typing cannot be saved, the card is not applied: it is put to the writer with the reason, as a stale card is. Plan-only keeps the writes it refused, and "Switch to Ask and run this plan" sends them as a plan.
 *
 * ## Interrupted runs
 *
 * Every turn is logged ahead of its work in the runtime database (agent-harness §5.1). A run a reload, a crash or a closed tab left
 * unfinished is found marked interrupted when the project opens (lifecycle.ts), and the panel offers it as a card: Resume and Discard log.
 * Resume is the writer's click and nothing else: it can re-issue a paid model call. The log is checked against the project first, and a
 * write that did not land or a document that moved on is said by name instead of resuming. Discard log deletes the log and keeps the writes.
 *
 * ## Restore
 *
 * "Restore to before this turn" is the session's `restoreBefore`. It takes back every change made after the turn as well, so
 * the document ends where it was before the turn, and the confirmation says so.
 *
 * A turn has two axes. The project is restored as above, and every turn whose changes went with it is marked restored in the
 * agent's conversation, so the next prompt does not assume that work is there. The conversation is rewound apart from the project:
 * the turn and the ones after it stay in the panel, collapsed, and are no longer sent to the model. Both are the writer's action;
 * the agent has no tool for either. Conversation markers are retained with the session; live undo groups still belong to this tab.
 *
 * ## Where each part lives
 *
 * The controller is one class built in layers, each a file of its own, every field in the first: agent-base.ts (fields, state and
 * the session wiring every layer shares), agent-ghosts.ts (drafts and review marks), agent-conversations.ts (sessions and restore),
 * agent-run-history.ts (interrupted runs), agent-queued-review.ts (background tasks), agent-goals.ts (durable goals),
 * agent-turns.ts (turns, cards, stop, steer and the queue), agent-commands.ts (slash commands) and agent-unattended.ts.
 */

import { t } from '@lingui/core/macro';
import { PERMISSION_MODES, TRACE_REVIEWS, turnMarkerFields, type TraceInput } from '@caotang/harness';
import { valueRetentionRoot } from '@caotang/store';

import { goalAbort, goalActionView } from './agent-goal-state.js';
import { registerAgent } from './agent-registry.js';
import { recordedSessionTokens } from './agent-session-model.js';
import type { AgentSnapshot } from './agent-types.js';
import { AgentUnattended } from './agent-unattended.js';
import { viewOf } from './task-model.js';
import { groupUsage } from './usage-model.js';

export type * from './agent-types.js';
export { queuePausedText } from './agent-turns.js';
export { agentFor } from './agent-registry.js';

/* lingui-set comment="Interpolated values: calls, count, error, focus, mode, readError, reason, waiting" */

export class AgentController extends AgentUnattended {
  traceMachine(record: Pick<Extract<TraceInput, { kind: 'machine' }>, 'machine' | 'subjectId' | 'from' | 'event' | 'to'>): void {
    this.writeTrace({ kind: 'machine', at: this.clock(), turnId: TRACE_REVIEWS, ...record });
  }

  protected override buildSnapshot(): AgentSnapshot {
    const active = this.providers.active();
    const drafts = this.draftCheck();
    const ledger = this.providers.gateway.ledger;
    const readPolicy = this.sessions.size === 0 ? undefined : this.session.harness.readPolicy();
    if (this.usageCache?.revision !== ledger.revision) {
      this.usageCache = {
        revision: ledger.revision,
        value: {
          totals: ledger.sessionTotals(this.sessionId),
          rows: groupUsage(ledger.turnRows().filter((row) => row.sessionId === this.sessionId)),
        },
      };
    }
    const goalStop = goalAbort(this.goalRun);
    return {
      sessionId: this.sessionId,
      sessionLoad: this.selection,
      sessionSave: this.sessionSave,
      sessionMemory: (['chat', 'drafting', 'background'] as const).map((role) => {
        const summary = this.conversation?.summaries?.[role];
        const refs = this.conversation?.turns.filter((ref) => ref.role === role) ?? [];
        const turns = refs.filter((ref) => ref.rewound !== true && this.presentations.get(ref.runId)?.hidden !== true).length;
        return { role, turns, ...(summary === undefined ? {} : { summary }), withheld: summary !== undefined && readPolicy !== undefined && summary.readPolicy !== readPolicy };
      }),
      summaryNotice: this.summaryNotice,
      conversationSessions: this.conversations.map((row) => ({ ...row, tokens: row.turns.reduce<number | null>((sum, ref) => {
        const tokens = recordedSessionTokens(this.sessionRunRows.get(ref.runId));
        return sum === null || tokens === null ? null : sum + tokens;
      }, 0) })),
      storedTurnIds: new Set(this.turns.filter((turn) => !this.liveTurnIds.has(turn.turnId)).map((turn) => turn.turnId)),
      sessionUsage: this.usageCache.value,
      usageProfiles: this.providers.gateway.profiles.list().map(({ id, name }) => ({ id, name })),
      phase: this.state.kind,
      turns: this.turns.map((turn) => {
        const ref = this.conversation?.turns.find((item) => this.presentations.get(item.runId)?.turn.turnId === turn.turnId);
        const marker = [...this.sessions.values()].map((agent) => agent.turnMarker(turn.turnId)).find((value) => value !== undefined);
        const fields = marker === undefined ? { rewound: ref?.rewound === true, ...(ref?.restoredAt === undefined ? {} : { restoredAt: ref.restoredAt }), ...(ref?.restoredFromStep === undefined ? {} : { restoredFromStep: ref.restoredFromStep }) } : turnMarkerFields(marker);
        return { ...turn, ...fields, restoredAt: fields.restoredAt ?? null, restoredFromStep: fields.restoredFromStep ?? null };
      }),
      pending: this.pending,
      busy: this.busy,
      stoppable: this.turn !== null || this.pending !== null || goalStop !== null,
      stopping: this.stopping || goalStop?.signal.aborted === true,
      interrupted: this.interrupted,
      goals: this.goals,
      ...goalActionView(this.goalRun),
      goalDraft: this.goalDraft,
      goalUnavailable: this.goalUnavailable,
      runHistory: this.state.interrupted,
      runHistoryLoad: this.runHistoryLoad,
      runCopyFailure: this.runCopyFailure,
      queue: this.queue,
      queuePaused: this.queuePaused,
      notes: this.pendingNotes,
      announcement: this.announcement,
      heldRun: [...this.heldRun],
      mode: this.mode(),
      modes: PERMISSION_MODES.filter((mode) => mode !== 'auto' || !this.agentSettings().lockAuto),
      providerName: active?.name ?? null,
      providerIsDemo: active?.kind === 'mock',
      ghosts: this.ghosts,
      drafts,
      approvable: this.pending !== null && this.pending.card.approvable && (drafts === null || drafts.blocked === null),
      message: this.message,
      offer: this.offer?.view ?? null,
      tasks: this.tasks.snapshot().map((task) => viewOf(task, this.session.state)),
      command: this.commandNote,
      reviews: [...this.reviewing.values()].flatMap((hold) => hold.views),
    };
  }

  /** Ends the controller. A decision still waiting is cancelled, so the turn ends and nothing is left parked. */
  detach(): void {
    this.letGoOfUsage();
    this.letGoOfUsage = () => undefined;
    this.letGoOfRetention();
    this.letGoOfRetention = () => undefined;
    const resolve = this.resolveDecision;
    this.retireApproval(this.approving?.token ?? null);
    this.dropOffer();
    this.preparedReview = null;
    this.preparedOfferApproval = null;
    this.preparedOffer = null;
    this.move({ type: 'detach' });
    this.clearGhosts();
    resolve?.({ action: 'cancel' });
    // The queue stops with the panel: a task in flight is interrupted and can be resumed when the project is open again.
    this.queueWork = this.queueWork.then(() => this.tasks.close());
    this.bump();
  }

  /**
   * The panel that shows this controller is (again) on screen. React runs effects twice in development, so a controller is
   * detached and attached again before the first screen is drawn; a detach is therefore not the end of the controller.
   */
  attach(): void {
    this.letGoOfUsage();
    this.letGoOfUsage = this.providers.gateway.ledger.subscribe(() => this.bump());
    this.move({ type: 'attach' });
    this.letGoOfRetention();
    this.letGoOfRetention = this.session.addRetentionRoot(
      valueRetentionRoot(t`the agent’s drafts`, () => {
        // A round trip through JSON: a value that cannot be written out cannot be read for the pictures it names, and a root that
        // cannot be read refuses the sweep rather than counting as empty.
        const held = { pending: this.pending, ghosts: this.ghosts, streams: [...this.streams], notes: this.pendingNotes, tasks: this.tasks.snapshot() };
        return JSON.parse(JSON.stringify(held)) as unknown;
      }),
    );
    void this.loadSessions().then(() => this.loadInterrupted()).then(() => this.loadGoals());
    this.queueWork = this.queueWork.then(() => this.tasks.open());
    // Registered here, where the panel that shows the controller attaches it, so a controller React discarded (StrictMode builds
    // one twice) is never the one a findings panel reaches.
    registerAgent(this.session, this);
  }
}
