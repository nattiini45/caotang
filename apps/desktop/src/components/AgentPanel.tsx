/**
 * The agent panel (agent-harness §8, ui-modules §1): a drawer under the editor, where the writer states an intent and reads
 * what the agent did. Every turn is a block in order: the provider it ran on, its status cards, its plan or confirm card, any
 * ask-back, its findings, its checkpoint row and its report. The ghost draft is not here; it is shown in the editor, where it
 * will land.
 *
 * The Intent box stays open while a turn runs (agent-harness §8, "Stop and steer"): Enter queues what is typed as the next turn,
 * Ctrl+Enter sends it to the running turn as a note, and Stop (or Escape, with the box empty) stops the turn.
 *
 * This file owns the panel's state, effects and handlers and composes its pieces: the header, the Intent box and its context
 * controls, the turn list and the restore dialog. A turn's block is `agent/turn-block.tsx`, its status cards
 * `agent/status-cards.tsx`, its summary pieces `agent/turn-summary.tsx`, the ask-back card `agent/ask-back.tsx`, the slash
 * command note `agent/command-note.tsx`, the restore model `agent/restore.ts`, the memory record `agent/panel-memory.ts` and
 * the mode names `agent/mode-labels.ts`.
 */

import { lazy, Suspense, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import './request-context.css';
import './confirm-div.css';
// The Skills note in this panel's list is styled by the sheet the Skills dialog also uses.
import './skills-dialog.css';
import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { Button } from '@ui-sdk/react/button';
import { isolate } from '@caotang/i18n';
import {
  headerLineOf,
  headerRefOf,
  type ManuscriptPassageAttachment,
  type SourcePassageAttachment,
} from '@caotang/harness';

import { DEMO_CHOICES } from '../app/demo.js';
import { isSettled, spendLine } from '../app/agent-model.js';
import { isImeEnter, keyFacts, keyboardLayoutStore, MODAL_DIALOG_SELECTOR, resolveKey, shortcutLabel } from '../app/keymap.js';
import type { ChatModelView } from '../app/chat-model.js';
import { providerLabel } from '../app/provider-label.js';
import type { AgentController, GoalRecoveryView } from '../app/agent.js';
import { ElicitationCard } from './ElicitationCard.js';
import { useRestoredScroll } from './agent/use-restored-scroll.js';
import type { ReportCitation } from './cited-answer.js';
import { useNarrow } from './narrow.js';
import type { RecurringTasks } from '../app/recurring-tasks.js';
import type { StartIntent } from '../App.js';
import type { ProjectSession } from '../app/session.js';
import { useAssetRecords } from '../media/hooks.js';
import { TranscriptionReviewDialog } from '../media/TranscriptionReviewDialog.js';
import { EmptyState, useComposingEnter, useReport, useSession } from './shared.js';
import { AgentQueue, type HeldNote } from './AgentQueue.js';
import { AgentMemory } from './AgentMemory.js';
import { CommandComposer } from './CommandComposer.js';
import { openDialog } from './dialog-requests.js';
import { PlanOfferCard } from './PlanOfferCard.js';
import { BackgroundTasks } from './BackgroundTasks.js';
import { OvernightRuns } from './OvernightRuns.js';
import { RecurringTasksPanel } from './RecurringTasks.js';
import { TaskOffers } from './TaskOffers.js';
import { GoalRecovery } from './GoalRecovery.js';
import { InterruptedRuns } from './InterruptedRuns.js';
import { renderRef, WRITER_VALUE_KEYS } from '../i18n/render-ref.js';
import { formatCount } from '../i18n/locale.js';
import { UserText } from '../i18n/UserText.js';
import { SessionUsage } from './UsageBreakdown.js';
import { chooseContext, contextKey, droppedContextPins } from '../app/context-choices.js';
import { RequestContext } from './RequestContext.js';
import { AnchoredFoot } from './agent/anchored-foot.js';
import { memoryFor } from './agent/panel-memory.js';
import { restoreOf } from './agent/restore.js';
import { PanelHeader } from './agent/panel-header.js';
import { RestoreDialog } from './agent/restore-dialog.js';
import { TurnList } from './agent/turn-list.js';
import type { ResearchRecord } from '@caotang/sources';
import { CommandNoteView } from './agent/command-note.js';
import type { WindowRecovery } from './agent/ask-back.js';
import { usePanelContext } from './agent/use-panel-context.js';
import { usePanelDrafts } from './agent/use-panel-drafts.js';
import { usePanelGoal } from './agent/use-panel-goal.js';
import { usePanelRestore } from './agent/use-panel-restore.js';

const GoalComposer = lazy(() => import('./GoalComposer.js'));

/* lingui-set comment="Agent panel copy. Interpolated values: message and restored are restore outcome sentences, step is a step or tool name, name is a context label or tool name, id is a context ref id." */

export { agentCatalogueReady } from './agent-catalogue.js';
export { AskBackCard } from './agent/ask-back.js';
export { StatusCards } from './agent/status-cards.js';
export { CheckpointRow } from './agent/turn-summary.js';

export interface AgentPanelProps {
  readonly session: ProjectSession;
  readonly agent: AgentController;
  /** The project's recurring tasks (agent-harness.md §12). Absent without a project, where there are no recurring tasks. */
  readonly recurring?: RecurringTasks;
  readonly startIntent: StartIntent | null;
  /**
   * Text put in the Intent box from elsewhere (Modern's palette with no match, modern-interface.md §8.9), never sent: the writer
   * reads it and sends it. The serial makes a repeat of the same text count. A draft already in the box is kept, with the text after it.
   */
  readonly draft?: { readonly text: string; readonly serial: number } | null;
  /**
   * A source passage handed in from the reader's Discuss selection (sources-and-evidence.md §4), never sent: it becomes a
   * visible attachment chip, its source is pinned, the Intent box is seeded when empty, and focus moves there. The serial
   * makes a repeat of the same passage count.
   */
  readonly passage?: { readonly attachment: SourcePassageAttachment | ManuscriptPassageAttachment; readonly serial: number } | null;
  readonly open: boolean;
  readonly onToggle: () => void;
  /** The project is a sample the first-run card made, so the demo intents are offered here. */
  readonly sample: boolean;
  /**
   * Where the panel sits (modern-interface.md §7.4, §8.10). `'drawer'` (the default) is Classic's drawer under the centre, with its
   * toggle. `'window'` is Modern's companion window, which names itself: always open, no toggle, **Agent** as the header's title, the
   * Intent box in a footer under the turns, and **Close** in the header. Escape there keeps the drawer's meaning first (it stops a
   * stoppable turn while the Intent box is empty) and otherwise closes the window.
   */
  readonly placement?: 'drawer' | 'window';
  /** Closes the window. Only the window placement draws **Close** and calls it. */
  readonly onClose?: () => void;
  /**
   * The chat window's model picker (provider-gateway §2, "One connection, many models"): every model the writer's provider
   * connections hold, where chat runs now, and the write a pick makes. Absent in a host that draws no picker.
   */
  readonly model?: ChatModelView;
  readonly onPickModel?: (profileId: string, model: string, thinking?: string) => void;
  /** Opens Settings › Providers. Only the window gets it, and offers it under the demo's refusal (#363). */
  readonly onAddProvider?: () => void;
  readonly onOpenProviders?: () => void;
  /** Whether long-running goals are offered. False without a project, where a goal would have nothing to work on. */
  readonly allowGoals?: boolean;
  /** Content at the top of the conversation, for a host's inline setup. Absent in an ordinary project. */
  readonly beforeTurns?: ReactNode;
  /** Opens a citation's passage in its source reader (sources-and-evidence.md §5.2); the workspace switches to the shelf for it. */
  readonly onOpenCitation?: (citation: ReportCitation) => void;
  /** *Continue from here* (sources-and-evidence.md §6.2): a record to pin and seed a follow-up with; nothing is sent. */
  readonly recordContinue?: { readonly record: ResearchRecord; readonly serial: number } | null;
  /** Opens the saved answer's record in the Sources view (§6.3). */
  readonly onOpenRecord?: (recordId: string) => void;
  readonly onOpenTaskFindings?: (taskId: string, runId: string) => void | Promise<void>;
  readonly inboxFocus?: { readonly taskId: string; readonly serial: number } | null;
  readonly onInboxFocused?: () => void;
}

export function AgentPanel({
  session,
  agent,
  recurring,
  startIntent,
  draft = null,
  passage = null,
  open: drawerOpen,
  onToggle,
  sample,
  placement = 'drawer',
  onClose,
  model,
  onPickModel,
  onAddProvider,
  onOpenProviders,
  allowGoals = true,
  beforeTurns,
  onOpenCitation,
  recordContinue = null,
  onOpenRecord,
  onOpenTaskFindings,
  inboxFocus = null,
  onInboxFocused,
}: AgentPanelProps): ReactNode {
  const inWindow = placement === 'window';
  const anchoredFoot = useContext(AnchoredFoot);
  const sectionHeading = inWindow ? 3 : 4;
  // A window is always open: only the drawer folds.
  const open = inWindow || drawerOpen;
  useLingui();
  const sessionVersion = useSession(session);
  // A narrow header does not draw the provider line, so there the picker carries the connection's name itself.
  const narrow = useNarrow();
  const snapshot = useSyncExternalStore(agent.subscribe, agent.snapshot);
  const elicitStore = session.elicitation;
  const elicitVersion = useSyncExternalStore(
    elicitStore === undefined ? () => () => {} : (notify) => elicitStore.subscribe(notify),
    () => elicitStore?.getVersion() ?? 0,
  );
  const elicitAsk = useMemo(() => (elicitVersion >= 0 ? elicitStore?.snapshot() : undefined), [elicitStore, elicitVersion]);
  const goalInConversation = (goal: GoalRecoveryView): boolean => open && (goal.goalId === snapshot.activeGoalId || (goal.status === 'settled' && !goal.unreadable));
  const chatMemory = snapshot.sessionMemory.find((memory) => memory.role === 'chat');
  const windowRecovery: WindowRecovery = {
    disabled: snapshot.busy || snapshot.queue.length > 0 || snapshot.sessionSave.kind === 'writing' || snapshot.sessionSave.failure !== null,
    canCompact: chatMemory !== undefined && !chatMemory.withheld && (chatMemory.summary !== undefined || chatMemory.turns > 2),
    onCompact: () => { void agent.compactSession('chat'); },
    onNew: () => { void agent.newSession(); },
    onProviders: onOpenProviders,
  };
  const keyboardLayout = useSyncExternalStore(keyboardLayoutStore.subscribe, keyboardLayoutStore.snapshot);
  const report = useReport();
  // The pictures' file names, by id: a codex step's visual references are shown by name on its card (plan-preview.ts).
  // The images are listed when they can have changed, not on every change of the session (media/hooks.ts).
  const pictures = useAssetRecords(session.assets.artifactFs(), session.assetsVersion());
  const pictureNames = useMemo(() => new Map([...pictures.values()].map((picture) => [picture.id, picture.fileName] as const)), [pictures]);
  const transcriptionRoutes = agent.transcriptionRoutes();
  const waitingSkills = session.skills().waiting;
  const [intent, setIntent] = useState(() => memoryFor(agent).intent);
  const { contextOverrides, updateContext, resources, setResources, passages, setPassages, readyAttachments, resourceChoices, resourceKey, attachResource, choose, typedContext, contextError, setContextError } = usePanelContext({ agent, session, intent, open, snapshot, sessionVersion });
  const { setGoalOpen, goalLoaded, setGoalLoaded, goalButtonRef, stopButtonRef, goalStopFocusedRef, goalComposerId, goalEntryBlocked, goalShowing, closeGoal } = usePanelGoal({ agent, snapshot, allowGoals });

  useEffect(() => {
    memoryFor(agent).intent = intent;
  }, [agent, intent]);
  // A note the writer wrote while a card waits, until they choose what happens to it and the card.
  const [held, setHeld] = useState<HeldNote | null>(null);
  const intentRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // A setup surface before the turns starts at its top; an ordinary conversation starts glued to its newest end.
  const bodyStuckToEnd = useRef(beforeTurns === undefined || beforeTurns === null || snapshot.turns.length > 0);
  const bodyTop = useRef(0);
  const seenTurns = useRef(snapshot.turns.length);
  const wasBusy = useRef(snapshot.busy);
  // The form's own Enter path: its implicit submit does not pass through resolveKey (ui-modules §2.5).
  const intentIme = useComposingEnter();

  const { oldInstruction, setOldInstruction, passageRefusal, setPassageRefusal } = usePanelDrafts({ agent, startIntent, draft, passage, recordContinue, setIntent, intentRef, contextOverrides, updateContext, passages, setPassages });

  useEffect(() => {
    if (snapshot.message !== null) report({ text: snapshot.message, tone: 'error' });
  }, [snapshot.message, report]);

  // The note is held for one showing of one card: when that card is decided or shown again, the choice goes with it.
  const cardKey = snapshot.pending === null ? null : `${snapshot.pending.turnId}:${snapshot.pending.card.id}:${snapshot.pending.card.revision}`;
  const heldNow = held !== null && held.cardKey === cardKey ? held : null;

  // Enter: send when no turn runs, queue as the next turn when one does. A line that starts with a slash is read as a command first
  // (agent-harness §2): it may start a turn of its own, answer under the box, or ask to restore. A line the command could not use stays in
  // the box for the writer to correct.
  const send = (line: string, values?: Readonly<Record<string, string>>, promptSelection?: string): void => {
    const text = line.trim();
    if (text === '') return;
    if (resources.some((resource) => resource.status === 'reading')) {
      setContextError(t`Wait for the resource to finish reading, then send the request again.`);
      return;
    }
    setContextError(null);
    const outcome = agent.sendLine(text, values, promptSelection, contextOverrides, readyAttachments);
    if (outcome.kind === 'kept') return;
    if (outcome.kind === 'sent') {
      updateContext({});
      // A plan or macro makes no planner call, so it cannot carry the attachments: the chips stay for the next request (extensibility §8).
      if (outcome.attachmentsConsumed !== false) { setResources([]); setPassages([]); }
    }
    setIntent('');
    setOldInstruction(null);
    if (outcome.kind === 'restore') openRestore(restoreOf(agent, outcome.turnId, outcome.summary, false));
  };
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    // A form's Enter submission does not reach resolveKey, so it is guarded again here. A SubmitEvent carries no composition
    // fact of its own, so the mark the form's keydown left is the only fact this guard can read.
    if (intentIme.takesSubmit()) return;
    send(intent);
  };

  // Ctrl+Enter: send the text to the running turn as a note. While a card waits, the writer chooses what happens to the card first.
  const steer = (): void => {
    const text = intent.trim();
    if (text === '') return;
    const result = agent.steer(text);
    if (result === 'sent') setIntent('');
    else if (result === 'card-waiting' && cardKey !== null) {
      setHeld({ text, cardKey });
      setIntent('');
    } else if (result === 'idle') {
      if (resources.some((resource) => resource.status === 'reading')) {
        setContextError(t`Wait for the resource to finish reading, then send the request again.`);
        return;
      }
      setContextError(null);
      setIntent('');
      void agent.submit(text, { contextOverrides, attachments: readyAttachments });
      updateContext({});
      setResources([]);
      setPassages([]);
    }
  };

  const onPanelKey = (event: ReactKeyboardEvent<HTMLElement>): void => {
    // A dialog inside the panel (the restore confirmation) has Escape for itself.
    const target = event.target;
    if (event.defaultPrevented || (target instanceof HTMLElement && target.closest(MODAL_DIALOG_SELECTOR) !== null)) return;
    const action = resolveKey(
      // keyFacts reads AltGraph from the modifier state (Windows reports it as Ctrl+Alt); isImeEnter reads the native event's composition.
      { ...keyFacts(event), composing: isImeEnter(event) },
      {
        inTextField: target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement,
        inBinder: false,
        inAgent: true,
        agentIntentEmpty: intent.trim() === '',
        inAgentIntent: target === intentRef.current,
      },
    );
    if (action === 'agent-stop' && snapshot.stoppable) {
      event.preventDefault();
      agent.stop();
    } else if (action === 'agent-steer') {
      event.preventDefault();
      steer();
    } else if (inWindow && (action === 'escape' || action === 'agent-stop')) {
      // The window's Escape rule (modern-interface.md §8.10): with nothing to stop, or words in the Intent box, Escape closes the window.
      // A turn keeps running while it is closed.
      event.preventDefault();
      onClose?.();
    }
  };

  // The old instruction goes back into the Intent box when the box is empty, and is offered as a button when it is not.
  const refill = (text: string): void => {
    if (text === '') return;
    if (intent.trim() === '') {
      setIntent(text);
      setOldInstruction(null);
      intentRef.current?.focus();
    } else setOldInstruction(text);
  };

  const rewind = (turnId: string): void => {
    const result = agent.rewindConversation(turnId);
    if (result === null) {
      // The menu is enabled from the last render; a turn may have started, or the turn may already be rewound, since.
      report({
        text: agent.snapshot().busy ? t`The conversation could not be rewound: a turn is running.` : t`The conversation could not be rewound: that turn is no longer available to rewind.`,
        tone: 'error',
      });
      return;
    }
    report({ text: t`Rewound the conversation to before that turn. The project was not changed.`, tone: 'info' });
    refill(result.intent);
  };

  const { restoring, setRestoring, openRestore, confirmOnly, confirmRestore } = usePanelRestore({ agent, report, refill });

  const provider = snapshot.providerName;
  // A pick pins chat to its own connection, so this line names the connection the next turn goes through rather than the active
  // profile, and a narrow header can show the picker without hiding the only place the connection is named.
  const connection = model?.connection === null || model?.connection === undefined ? null : isolate(model.connection);
  // One message for one line: the connection a pick pinned, else the active profile's label.
  const named = connection ?? (provider === null ? null : isolate(providerLabel(provider, snapshot.providerIsDemo)));
  const runActionPending = snapshot.runHistory.some((run) => run.pending !== null && run.pending !== undefined);
  const running = snapshot.turns[snapshot.turns.length - 1];
  const stepRef = running === undefined || isSettled(running) ? null : headerRefOf(running.tasks, (ref) => renderRef(ref, { userValues: WRITER_VALUE_KEYS }));
  const stepLine = stepRef !== null ? renderRef(stepRef) : running === undefined || isSettled(running) ? null : headerLineOf(running.tasks);
  const stepOverride = snapshot.phase === 'starting' ? t`The agent is loading.`
    : snapshot.phase === 'approving' ? t`Your approval is being processed.`
      : snapshot.phase === 'stopping' ? t`The agent is stopping.`
        : running?.compacting === true ? t`Summarising earlier conversation with Background…`
          : null;
  const stepStatus = stepOverride ?? stepLine ?? (snapshot.pending !== null || snapshot.offer !== null ? t`Waiting for you` : t`Working…`);
  const goalWaiting = stepOverride === null && snapshot.activeGoalId !== null && (snapshot.pending !== null || snapshot.offer !== null);
  const spend = running === undefined || isSettled(running) ? undefined : spendLine(running.run);
  const sessionUsage = <SessionUsage usage={snapshot.sessionUsage} names={new Map(snapshot.usageProfiles.map((profile) => [profile.id, profile.name]))} />;
  const choices = agent.contextChoices();
  const included = new Set((contextOverrides.include ?? []).map(contextKey));
  const docCount = new Set((contextOverrides.include ?? []).filter((ref) => ref.kind === 'doc').map((ref) => ref.id)).size;
  const sourceCount = new Set((contextOverrides.include ?? []).filter((ref) => ref.kind === 'source').map((ref) => ref.id)).size;
  const request = snapshot.busy ? running === undefined || isSettled(running) ? undefined : running.requestContext : intent.trim() !== '' && !intent.trimStart().startsWith('/') ? typedContext?.request : undefined;
  const contextPending = !snapshot.busy && typedContext !== null && (typedContext.intent !== intent || typedContext.choices !== contextOverrides || typedContext.attachments !== readyAttachments || typedContext.source !== snapshot || typedContext.version !== sessionVersion);
  const droppedPins = new Set(!snapshot.busy && !contextPending && request !== undefined
    ? droppedContextPins(request.preview.layers, contextOverrides.include).map((drop) => contextKey(drop.ref!)) : []);
  const passageChips = passages.length === 0 ? null : <ul className="context-chips passage-chips" aria-label={t`Attached passages for the next request`}>
    {passages.map((chip) => {
      const remove = (): void => {
        setPassages((current) => current.filter((candidate) => candidate.key !== chip.key));
        // A freed place answers a bound refusal still showing, whichever bound it named.
        setPassageRefusal(null);
        intentRef.current?.focus();
      };
      const attached = chip.attachment;
      const title = attached.kind === 'source-passage'
        ? session.state.sources?.sources.find((source) => source.id === attached.sourceId)?.title ?? attached.sourceId
        : attached.kind === 'record-excerpt'
          ? session.state.research?.records.find((record) => record.id === attached.recordId)?.title ?? attached.recordId
          : session.state.manifest.tree.find((node) => node.id === attached.docId)?.title ?? attached.docId;
      const locator = attached.kind === 'source-passage'
        ? ('page' in attached.address ? t`page ${{ page: formatCount(attached.address.page) }}` : t`block ${{ block: attached.address.block }}`)
        : attached.kind === 'record-excerpt' ? t`research record` : t`manuscript`;
      // A manuscript passage's locator is its document alone, so two passages of one document would read the same: the
      // first words of the quote tell them apart (the source passage's page already does).
      const firstLine = attached.kind === 'record-excerpt' ? '' : attached.quote.split('\n', 1)[0]?.replace(/\s+/g, ' ').trim() ?? '';
      const excerpt = attached.kind === 'manuscript-passage' && firstLine !== ''
        ? `“${firstLine.length > 40 ? `${firstLine.slice(0, 39)}…` : firstLine}”`
        : null;
      return <li key={chip.key}>
        <button type="button" className="button is-quiet" onClick={remove} aria-label={t`Remove attached passage ${{ name: isolate(title) }}`}>
          {attached.kind === 'record-excerpt' ? <Trans>Attached record</Trans> : <Trans>Attached passage</Trans>}: <UserText value={title} /> · {locator}{excerpt === null ? null : <> · <UserText value={excerpt} /></>} · <Trans>Remove</Trans>
        </button>
      </li>;
    })}
  </ul>;
  const contextControls = <div className="composer-context">
    {included.size === 0 && (contextOverrides.exclude?.length ?? 0) === 0 ? null : <details className="context-scope">
      <summary><Trans>Context choices</Trans></summary>
      <p className="muted context-hint"><Trans>Pins and leave-outs stay with this request when it runs in the background.</Trans></p>
      <p className="muted context-hint"><Trans>Pins and leave-outs affect optional context only. Required tool input, conversation history and read permissions do not change.</Trans></p>
    </details>}
    {(contextOverrides.include?.length ?? 0) + (contextOverrides.exclude?.length ?? 0) === 0 ? null : <ul className="context-chips" aria-label={t`Context choices for the next request`}>
      {[...(contextOverrides.include ?? []), ...(contextOverrides.exclude ?? [])].map((ref) => {
        const item = choices.find((choice) => contextKey(choice) === contextKey(ref));
        const label = item?.label ?? t`Unavailable context`;
        const pin = included.has(contextKey(ref));
        return <li key={contextKey(ref)}><button type="button" className="button is-quiet" onClick={() => { choose(ref, 'remove'); intentRef.current?.focus(); }}
          aria-label={t`Remove context choice ${{ name: isolate(label) }} (${{ id: ref.id }})`}>
          {pin ? t`Pinned` : t`Optional context left out`}: <UserText value={label} />{item === undefined ? <> · <UserText value={ref.id} /></> : null}
          {pin && droppedPins.has(contextKey(ref)) ? <> · <Trans>Not sent in this estimate</Trans></> : null} · <Trans>Remove</Trans>
        </button></li>;
      })}
    </ul>}
    {resources.length === 0 ? null : <ul className="context-chips resource-chips" aria-label={t`External resources for the next request`}>
      {resources.map((resource) => {
        const remove = (): void => {
          setResources((current) => current.filter((candidate) => candidate.key !== resource.key));
          intentRef.current?.focus();
        };
        return <li key={resource.key}>
          <button type="button" className="button is-quiet" onClick={remove} aria-label={t`Remove external resource ${{ name: isolate(resource.choice.name) }}`}>
            {resource.status === 'reading' ? <>
              <Trans>Reading resource</Trans>: <UserText value={resource.choice.name} /> · <UserText value={resource.choice.serverName} />
            </> : resource.status === 'failed' ? <>
              <Trans>Resource not attached</Trans>: <UserText value={resource.choice.name} /> · <UserText value={resource.choice.serverName} /> · {resource.error} · <Trans>Remove</Trans>
            </> : <>
              <Trans>Attached resource</Trans>: <UserText value={resource.choice.name} /> · <UserText value={resource.choice.serverName} /> · {t`${{ tokens: formatCount(resource.attachment.tokens) }} tokens`} · <Trans>Remove</Trans>
            </>}
          </button>
        </li>;
      })}
    </ul>}
    {contextError !== null && !snapshot.busy ? <p role="status">{contextError}</p> : request === undefined ? null : <RequestContext request={request} running={snapshot.busy} pending={contextPending} pinned={snapshot.busy ? undefined : contextOverrides.include}
      onExclude={snapshot.busy ? undefined : (ref) => choose(ref, 'exclude')} onRestore={snapshot.busy ? undefined : (ref) => choose(ref, 'remove')} />}
  </div>;
  // The Intent box: at the top of the drawer's body, and in the window's footer under the turns (modern-interface.md §7.4).
  const intentForm = (
    <form className="agent-intent" onKeyDown={intentIme.noteKey} onSubmit={submit}>
      <CommandComposer
        contextChoices={choices.filter((choice) => !included.has(contextKey(choice)) && (choice.kind !== 'doc' || docCount < 3) && (choice.kind !== 'source' || sourceCount < 3))}
        resourceChoices={resources.length >= 8 ? [] : resourceChoices.filter((choice) => !resources.some((resource) => resource.key === resourceKey(choice) && resource.status !== 'failed'))}
        documentPinLimitReached={docCount >= 3}
        sourcePinLimitReached={sourceCount >= 3}
        onPin={(choice) => choose(choice, 'pin')}
        onResource={attachResource}
        commands={agent.commands()}
        inputRef={intentRef}
        value={intent}
        onChange={setIntent}
        onRun={send}
        disabled={snapshot.providerName === null || runActionPending || snapshot.sessionSave.failure !== null || snapshot.sessionLoad.kind === 'failed' || snapshot.sessionLoad.kind === 'loading'}
        placeholder={
          snapshot.busy
            ? t`${{ send: shortcutLabel('agent-send', keyboardLayout) }} queues it for the next turn, ${{ steer: shortcutLabel('agent-steer', keyboardLayout) }} sends it to this one`
            : t`Ask the agent to draft, fill, or check something, or type / for commands`
        }
      />
      <span className="context-submit">
        <button type="submit" className="button is-primary" disabled={intent.trim() === '' || snapshot.providerName === null || runActionPending || snapshot.sessionSave.failure !== null || snapshot.sessionLoad.kind === 'failed' || snapshot.sessionLoad.kind === 'loading'}>
          {snapshot.busy ? t`Queue` : t`Send`}
        </button>
        {snapshot.busy ? <small className="muted context-next"><Trans>For the next request</Trans></small> : null}
      </span>
      {allowGoals && snapshot.activeGoalId === null ? <Button ref={goalButtonRef} type="button" className="button is-quiet goal-entry" disabled={goalEntryBlocked} focusableWhenDisabled aria-expanded={goalShowing} aria-controls={goalLoaded || snapshot.goalDraft !== null ? goalComposerId : undefined} title={goalEntryBlocked ? t`A goal or turn is active. Wait for it to finish.` : t`Set up a goal run`} onClick={() => { setGoalLoaded(true); setGoalOpen(true); }}><Trans>Goal</Trans></Button> : null}
      {snapshot.busy ? (
        <button type="button" className="button" disabled={intent.trim() === '' || snapshot.providerName === null || runActionPending} onClick={steer}>
          <Trans>Steer</Trans>
        </button>
      ) : null}
    </form>
  );
  const goalComposer = allowGoals && (goalLoaded || snapshot.goalDraft !== null) ? <div id={goalComposerId} hidden={!goalShowing} className="goal-composer-slot"><Suspense fallback={<p role="status"><Trans>Loading the goal form…</Trans></p>}>
      <GoalComposer
        open={goalShowing}
        session={session}
        coherenceChecks={session.goalChecks()?.enabled ?? []}
        draft={snapshot.goalDraft}
        unavailable={snapshot.goalUnavailable ?? (snapshot.providerName === null ? t`Connect a provider in Settings before starting a goal.` : snapshot.sessionSave.failure ?? (snapshot.sessionLoad.kind === 'failed' || snapshot.sessionLoad.kind === 'loading' ? t`Wait for the conversation to load, or reopen the project to try again.` : null))}
        busy={snapshot.busy || runActionPending}
        onClose={closeGoal}
        onStart={(goal, approvedLargeScope) => {
          const running = agent.startGoal(goal, { approvedLargeScope });
          if (agent.snapshot().activeGoalId === goal.id) closeGoal();
          void running;
        }}
      />
    </Suspense></div> : null;
  useEffect(() => {
    // Starting a turn glues the conversation again, but a stream alone never pulls the writer away from where they scrolled.
    if (snapshot.turns.length > seenTurns.current || (snapshot.busy && !wasBusy.current)) bodyStuckToEnd.current = true;
    seenTurns.current = snapshot.turns.length;
    wasBusy.current = snapshot.busy;
    const needsDecision = snapshot.pending !== null || snapshot.offer !== null;
    if (!inWindow || (!bodyStuckToEnd.current && !needsDecision)) return;
    const body = bodyRef.current;
    if (body === null) return;
    // A closed window has no box to scroll, so the end waits for it to be drawn again.
    if (body.clientHeight === 0) bodyStuckToEnd.current = true;
    body.scrollTop = body.scrollHeight;
  }, [inWindow, snapshot]);
  useRestoredScroll(inWindow ? bodyRef : null, bodyStuckToEnd, bodyTop, snapshot.sessionId);

  // With no conversation yet there is no end to follow: the body holds setup sections and must open at its top.
  const hasTurns = snapshot.turns.length > 0;
  useEffect(() => {
    // The transcript renders in stages after mount — the body div itself remounts when the session id arrives, and
    // the turns' lazy content resolves in commits the store snapshot never sees — so the mount-time snap above can
    // fire before any of it is measurable, and a reopened conversation would stay scrolled away from its end. While
    // the writer remains at the end, attach-time, growth and resize each re-snap; scrolling away stops it at once.
    if (!inWindow || !open || !hasTurns) return;
    const body = bodyRef.current;
    if (body === null) return;
    const snap = (): void => {
      // A transient card in flow (the citation passage) never pulls the transcript: following its insertion would
      // move the hovered chip out from under the pointer, the held #1120 finding the scroller's overflow-anchor
      // rule alone cannot stop once growth re-snaps here.
      if (!bodyStuckToEnd.current || body.querySelector('[data-no-scroll-follow]') !== null) return;
      body.scrollTop = body.scrollHeight;
    };
    snap();
    const resize = new ResizeObserver(snap);
    // Observe the panel as well as the body's children: shrinking a settled window vertically can leave every child's box
    // unchanged. Not the body itself: the composer's context block growing under it must not pull the transcript away.
    if (body.parentElement !== null) resize.observe(body.parentElement);
    const watch = (): void => {
      for (const child of Array.from(body.children)) resize.observe(child);
    };
    watch();
    const mutations = new MutationObserver(() => {
      watch();
      snap();
    });
    mutations.observe(body, { childList: true, subtree: true, characterData: true });
    return () => {
      resize.disconnect();
      mutations.disconnect();
    };
    // The body div keys on the session id, so a session arriving after mount replaces it and the observers must reattach.
  }, [inWindow, open, hasTurns, snapshot.sessionId]);

  const elicitationCard = elicitAsk !== undefined && elicitStore !== undefined
    ? <ElicitationCard key={elicitStore.getSerial()} ask={elicitAsk} answer={(answer) => elicitStore.answer(answer)} />
    : null;
  const passageRefusalLine = passageRefusal === null ? null : <p role="status" className="passage-refusal">{passageRefusal}</p>;
  // The context block arrives and changes height after the writer has started. Where the foot is anchored at its bottom edge it
  // sits above the Intent box, since below it moved Send from under the pointer (modern-interface.md §8.10).
  const composerContext = inWindow && snapshot.activeGoalId !== null ? null : contextControls;
  const oneTurnComposer = <div className="agent-one-turn-composer" hidden={goalShowing}>{anchoredFoot ? composerContext : null}{passageRefusalLine}{passageChips}{intentForm}{anchoredFoot ? null : composerContext}</div>;
  // The drawer is a named region of its own; the window is inside Modern's `aside` "Agent", which names it.
  const Root = inWindow ? 'div' : 'section';
  const interrupted = <InterruptedRuns agent={agent} runs={snapshot.interrupted} busy={snapshot.busy} onResume={() => (open ? undefined : onToggle())} />;

  return (
    <Root
      className={`agent${open ? ' is-open' : ''}${inWindow ? ' is-window' : ''}${goalShowing ? ' is-goal-setup' : ''}${snapshot.activeGoalId === null ? '' : ' is-goal-running'}`}
      aria-label={inWindow ? undefined : t`Agent`}
      data-testid="agent-panel"
      data-state={snapshot.phase}
      onKeyDown={onPanelKey}
    >
      <PanelHeader
        snapshot={snapshot}
        inWindow={inWindow}
        open={open}
        onToggle={onToggle}
        named={named}
        model={model}
        onPickModel={onPickModel}
        narrow={narrow}
        onClose={onClose}
        keyboardLayout={keyboardLayout}
        agent={agent}
        stepStatus={stepStatus}
        goalWaiting={goalWaiting}
        spend={spend}
        stopButtonRef={stopButtonRef}
        goalStopFocusedRef={goalStopFocusedRef}
      />

      {inWindow ? null : interrupted}
      {elicitationCard}
      {allowGoals ? <GoalRecovery agent={agent} goals={snapshot.goals.filter((goal) => !goalInConversation(goal))} unavailable={snapshot.goalUnavailable} activeGoalId={snapshot.activeGoalId} compact={!open} onResume={() => (open ? undefined : onToggle())} /> : null}
      {inWindow || recurring === undefined ? null : <TaskOffers recurring={recurring} />}

      {open ? (
        <div
          key={snapshot.sessionId}
          id="agent-body"
          className="agent-body"
          ref={bodyRef}
          onScroll={(event) => {
            const node = event.currentTarget;
            bodyStuckToEnd.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
            bodyTop.current = node.scrollTop;
          }}
        >
          {inWindow ? <>{interrupted}{recurring === undefined ? null : <TaskOffers recurring={recurring} />}{beforeTurns}</> : null}
          {snapshot.goalDraft !== null && goalEntryBlocked ? <p className="form-message" role="status" data-testid="goal-draft-deferred">{t`A goal or turn is active. Wait for it to finish.`}</p> : null}
          {goalComposer}
          {inWindow ? sessionUsage : <>{oneTurnComposer}{sessionUsage}</>}
          {allowGoals ? <GoalRecovery agent={agent} goals={snapshot.goals.filter(goalInConversation)} unavailable={snapshot.goalUnavailable} activeGoalId={snapshot.activeGoalId} /> : null}
          {inWindow && snapshot.activeGoalId !== null ? contextControls : null}

          {oldInstruction !== null ? (
            <p className="agent-old-instruction" data-testid="agent-old-instruction">
              <span className="muted"><Trans>The Intent box holds your draft. The rewound instruction was:</Trans></span> <q>{oldInstruction}</q>{' '}
              <button
                type="button"
                className="button is-quiet"
                onClick={() => {
                  setIntent(oldInstruction);
                  setOldInstruction(null);
                  intentRef.current?.focus();
                }}
              >
                <Trans>Use the old instruction</Trans>
              </button>
              <button type="button" className="button is-quiet" onClick={() => setOldInstruction(null)}>
                <Trans>Dismiss</Trans>
              </button>
            </p>
          ) : null}

          {snapshot.command !== null ? <CommandNoteView note={snapshot.command} onRun={send} onDismiss={() => agent.dismissCommandNote()} onConfirmPrompt={() => agent.confirmPrompt()}
            contextOverrides={contextOverrides} onContextChoice={(ref, choice) => {
              const next = chooseContext(contextOverrides, ref, choice);
              updateContext(next);
              agent.sendLine('/context', {}, undefined, next);
            }} /> : null}

          {/* Skills the writer has not read and approved are not offered to the agent (extensibility.md §10). The panel says how many wait. */}
          {waitingSkills > 0 ? (
            <p className="agent-skills-note" data-testid="agent-skills-note">
              {plural(waitingSkills, { one: '# skill is waiting for you to approve it, so the agent cannot use it yet.', other: '# skills are waiting for you to approve them, so the agent cannot use them yet.' })}{' '}
              <button type="button" className="status-link" onClick={() => openDialog({ kind: 'skills' })}>
                <Trans>Review skills</Trans>
              </button>
            </p>
          ) : null}

          {/* In the window the panel's title is the h2 and its sections are h3; in the drawer they stay h4 (Classic's DOM unchanged). */}
          <AgentQueue
            agent={agent}
            snapshot={snapshot}
            held={heldNow}
            cardKey={cardKey}
            onHold={setHeld}
            onRelease={() => setHeld(null)}
            headingLevel={sectionHeading}
          />

          <OvernightRuns agent={agent} headingLevel={sectionHeading} coherenceChecks={session.goalChecks()?.enabled ?? []} />
          <BackgroundTasks agent={agent} tasks={agent.taskViews()} headingLevel={sectionHeading} onOpenFindings={onOpenTaskFindings} focusTask={inboxFocus} onTaskFocused={onInboxFocused} />

          {/* In the window it is one line under the turns, its explanation shown with a task's form (#363, companion.css). */}
          {recurring === undefined ? null : <RecurringTasksPanel recurring={recurring} headingLevel={sectionHeading} />}

          {snapshot.offer !== null ? <PlanOfferCard agent={agent} view={snapshot.offer} onReturnFocus={() => intentRef.current?.focus()} /> : null}

          {sample && snapshot.turns.length === 0 ? (
            <div className="agent-demos" role="group" aria-label={t`Demo intents`}>
              {DEMO_CHOICES.map((choice) => (
                <button key={choice.intent} type="button" className="button" disabled={snapshot.busy} onClick={() => void agent.submit(choice.intent, { demo: true })}>
                  {choice.label}
                </button>
              ))}
            </div>
          ) : null}

          <AgentMemory key={snapshot.sessionId} agent={agent} snapshot={snapshot} />
          {snapshot.turns.length === 0 ? (
            <EmptyState title={t`The agent has not run yet`}>
              <Trans>Ask it to draft a scene, fill the synopses of a chapter, or check the manuscript for continuity. It proposes each
              change first, and nothing is written until you approve it.</Trans>
            </EmptyState>
          ) : (
            <TurnList
              turns={snapshot.turns}
              snapshot={snapshot}
              project={session.state}
              session={session}
              transcriptionRoutes={transcriptionRoutes}
              pictureNames={pictureNames}
              windowRecovery={windowRecovery}
              agent={agent}
              report={report}
              openRestore={openRestore}
              rewind={rewind}
              onOpenCitation={onOpenCitation}
              {...(onOpenRecord === undefined ? {} : { onOpenRecord })}
            />
          )}
          {/* The demo answers its three intents with a tool call or a plan; a last turn with neither is its refusal (#363). */}
          {onAddProvider && snapshot.providerIsDemo && running?.report && !running.cards.length ? (
            <button type="button" className="button" onClick={onAddProvider}>
              <Trans>Add a provider</Trans>
            </button>
          ) : null}
        </div>
      ) : null}
      {inWindow ? <footer className="agent-foot" hidden={goalShowing}>{oneTurnComposer}</footer> : null}

      <TranscriptionReviewDialog session={session} broker={session.transcriptionReviews} />
      <RestoreDialog restoring={restoring} onCancel={() => setRestoring(null)} onConfirm={confirmRestore} onOnly={confirmOnly} />
    </Root>
  );
}
