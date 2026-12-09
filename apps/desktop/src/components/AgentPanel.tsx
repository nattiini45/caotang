/**
 * The agent panel (agent-harness §8, ui-modules §1): a drawer under the editor, where the writer states an intent and reads
 * what the agent did. Every turn is a block in order: the provider it ran on, its status cards, its plan or confirm card, any
 * ask-back, its findings, its checkpoint row and its report. The ghost draft is not here; it is shown in the editor, where it
 * will land.
 *
 * The Intent box stays open while a turn runs (agent-harness §8, "Stop and steer"): Enter queues what is typed as the next turn,
 * Ctrl+Enter sends it to the running turn as a note, and Stop (or Escape, with the box empty) stops the turn.
 */

import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import './request-context.css';
import './confirm-div.css';
// The Skills note in this panel's list is styled by the sheet the Skills dialog also uses.
import './skills-dialog.css';
import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { Button } from '@ui-sdk/react/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { isolate } from '@caotang/i18n';
import {
  groupCards,
  headerLineOf,
  headerRefOf,
  phraseFor,
  type AskBack,
  type Decision,
  type Finding,
  type PermissionMode,
  type StatusCard,
  type TurnReport,
  type ContextOverrides,
  type AgentAttachment,
  type ContextResourceAttachment,
  type ManuscriptPassageAttachment,
  type SourcePassageAttachment,
  type ContextRef,
  type RequestContextPreview,
} from '@caotang/harness';
import { SOURCE_LIMITS } from '@caotang/sources';
import type { ProjectState } from '@caotang/store';
import type { ExternalResourceDescriptor } from '@caotang/mcp-client';

import { DEMO_CHOICES } from '../app/demo.js';
import { askBackOptions, delegationViewOf, elapsedOf, formatElapsed, isSettled, MODE_HINTS, phaseLabel, progressViewOf, promptCacheLines, savesAsMacro, spendLine, stepMenuOf, type DelegationCardView, type TurnView } from '../app/agent-model.js';
import { formatUsd } from '../app/plan-preview.js';
import { sumUsage } from '@caotang/gateway';
import { groupUsage } from '../app/usage-model.js';
import { isImeEnter, keyFacts, keyboardLayoutStore, MODAL_DIALOG_SELECTOR, resolveKey, shortcutLabel } from '../app/keymap.js';
import type { ChatModelView } from '../app/chat-model.js';
import { providerLabel } from '../app/provider-label.js';
import { unresolvedNotice } from '../app/review-text.js';
import type { AgentController, AgentSnapshot, GoalRecoveryView } from '../app/agent.js';
import { ChatModelPicker } from './ChatModelPicker.js';
import { ElicitationCard } from './ElicitationCard.js';
import { CitedAnswer, CitesNothingLine, type ReportCitation } from './cited-answer.js';
import { useCitationStatuses, type CitationDisplay } from './citation-status.js';
import { CitationEvidencePicker } from './CitationEvidencePicker.js';
import { occurrencesInProjection, type EvidenceOccurrence } from './citation-evidence.js';
import { joined as joinedProjectionLines, sourceProjectionArtifactPath, validProjection } from '@caotang/sources';
import { readSourceFile } from '@caotang/store';
import { useNarrow } from './narrow.js';
import { THINKING_LEVEL_NAMES } from './thinking-levels.js';
import type { CommandNote } from '../app/slash-model.js';
import type { RecurringTasks } from '../app/recurring-tasks.js';
import type { StartIntent } from '../App.js';
import type { ProjectSession } from '../app/session.js';
import { useAssetRecords } from '../media/hooks.js';
import { TranscriptionReviewDialog } from '../media/TranscriptionReviewDialog.js';
import { ConfirmDialog, EmptyState, useComposingEnter, useReport, useSession } from './shared.js';
import { AgentQueue, type HeldNote } from './AgentQueue.js';
import { AgentSessions } from './AgentSessions.js';
import { AgentMemory } from './AgentMemory.js';
import { CompactionActivity } from './CompactionActivity.js';
import { CommandComposer } from './CommandComposer.js';
import { openDialog } from './dialog-requests.js';
import { PlanCard, planHeading, type TranscriptionRouteChoice } from './PlanCard.js';
import { SaveAsMacro } from './SaveAsMacro.js';
import { PlanOfferCard } from './PlanOfferCard.js';
import { BackgroundTasks } from './BackgroundTasks.js';
import { OvernightRuns } from './OvernightRuns.js';
import { RecurringTasksPanel } from './RecurringTasks.js';
import { TaskOffers } from './TaskOffers.js';
import { GoalRecovery } from './GoalRecovery.js';
import { InterruptedRuns } from './InterruptedRuns.js';
import { TaskChecklist } from './TaskChecklist.js';
import { renderRef, WRITER_VALUE_KEYS } from '../i18n/render-ref.js';
import { accessibleText } from '../i18n/accessible-text.js';
import { formatCount } from '../i18n/locale.js';
import { UserText } from '../i18n/UserText.js';
import { RestoreResult } from './RestoreResult.js';

import { TurnMenu } from './TurnMenu.js';
import { SaveCommand } from './SaveCommand.js';
import { SessionUsage, UsageBreakdown, UsageNotes } from './UsageBreakdown.js';
import { chooseContext, contextKey, droppedContextPins } from '../app/context-choices.js';
import { RequestContext } from './RequestContext.js';

/** Fetched when a turn has suggestions pending, which only an editor in review mode makes. */
const TurnReview = lazy(() => import('./TurnReview.js').then((module) => ({ default: module.TurnReview })));
const GoalComposer = lazy(() => import('./GoalComposer.js'));

/* lingui-set comment="Agent panel copy. Interpolated values: message and restored are restore outcome sentences, step is a step or tool name, name is a context label or tool name, id is a context ref id." */

const MODE_LABELS: Readonly<Record<PermissionMode, string>> = {
  get 'plan-only'() { return t`Plan only`; },
  get ask() { return t`Ask`; },
  get 'accept-edits'() { return t`Accept edits`; },
  get auto() { return t`Auto`; },
};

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
  readonly onOpenTaskFindings?: (taskId: string, runId: string) => void | Promise<void>;
  readonly inboxFocus?: { readonly taskId: string; readonly serial: number } | null;
  readonly onInboxFocused?: () => void;
}

/**
 * A restore the writer is asked to confirm: the turn, what it did, and the later changes the restore would also take back.
 * `both` also rewinds the conversation once the project is back. `note` is the scope note of a turn that called an external tool.
 */
interface PendingRestore {
  readonly turnId: string;
  readonly summary: string;
  readonly later: readonly string[];
  readonly both: boolean;
  readonly note?: string;
  /** The step (status-card id) the restore begins at; absent for the whole turn. */
  readonly stepId?: string;
  /** The planner proved this restore can leave the later changes standing: the dialog then offers to keep them. */
  readonly exact?: boolean;
}

/**
 * What outlives one panel instance, by agent: switching Classic and Modern remounts the panel (drawer or window), and the new one must
 * neither replay a start intent or palette draft the old one took nor lose the unsent Intent text.
 */
type ResourceChip =
  | { readonly status: 'reading'; readonly key: string; readonly choice: ExternalResourceDescriptor }
  | { readonly status: 'ready'; readonly key: string; readonly choice: ExternalResourceDescriptor; readonly attachment: ContextResourceAttachment }
  | { readonly status: 'failed'; readonly key: string; readonly choice: ExternalResourceDescriptor; readonly error: string };

interface PassageChip {
  readonly key: string;
  readonly attachment: SourcePassageAttachment | ManuscriptPassageAttachment;
}

interface PanelMemory {
  contextOverrides: ContextOverrides;
  intent: string;
  started: number;
  drafted: number;
  passaged: number;
  resources: readonly ResourceChip[];
  passages: readonly PassageChip[];
}
const panelMemory = new WeakMap<AgentController, PanelMemory>();
function memoryFor(agent: AgentController): PanelMemory {
  let memory = panelMemory.get(agent);
  if (memory === undefined) panelMemory.set(agent, (memory = { intent: '', contextOverrides: {}, started: 0, drafted: 0, passaged: 0, resources: [], passages: [] }));
  return memory;
}

export { agentCatalogueReady } from './agent-catalogue.js';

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
  onOpenTaskFindings,
  inboxFocus = null,
  onInboxFocused,
}: AgentPanelProps): ReactNode {
  const inWindow = placement === 'window';
  const sectionHeading = inWindow ? 3 : 4;
  // A window is always open: only the drawer folds.
  const open = inWindow || drawerOpen;
  const { i18n } = useLingui();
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
  const [commandsVersion, refreshCommands] = useState(0);
  useEffect(() => {
    const client = session.commandClient();
    const refresh = (): void => refreshCommands((value) => value + 1);
    const offHealth = client?.onHealthChange(refresh);
    const offTools = client?.onToolListChanged(refresh);
    return () => { offHealth?.(); offTools?.(); };
  }, [session]);
  const [intent, setIntent] = useState(() => memoryFor(agent).intent);
  const [goalOpen, setGoalOpen] = useState(false);
  const [goalLoaded, setGoalLoaded] = useState(false);
  const goalButtonRef = useRef<HTMLButtonElement>(null);
  const stopButtonRef = useRef<HTMLButtonElement>(null);
  const goalStopFocused = useRef(false);
  const previousGoal = useRef(snapshot.activeGoalId);
  const goalComposerId = useId();
  const goalEntryBlocked = snapshot.busy || snapshot.pending !== null || snapshot.offer !== null;
  const goalShowing = allowGoals && !goalEntryBlocked && (goalOpen || snapshot.goalDraft !== null);
  const goalWasShowing = useRef(goalShowing);
  useEffect(() => {
    if (goalWasShowing.current && !goalShowing) (snapshot.activeGoalId === null ? goalButtonRef : stopButtonRef).current?.focus();
    const settled = previousGoal.current !== null && snapshot.activeGoalId === null;
    if (settled && goalStopFocused.current && document.activeElement === document.body) goalButtonRef.current?.focus();
    if (settled) goalStopFocused.current = false;
    previousGoal.current = snapshot.activeGoalId;
    goalWasShowing.current = goalShowing;
  }, [goalShowing, snapshot.activeGoalId]);
  const [contextOverrides, setContextOverrides] = useState(() => memoryFor(agent).contextOverrides);
  const updateContext = useCallback((next: ContextOverrides): void => {
    memoryFor(agent).contextOverrides = next;
    setContextOverrides(next);
  }, [agent]);
  const [resources, setResources] = useState<readonly ResourceChip[]>(() => memoryFor(agent).resources);
  const [passages, setPassages] = useState<readonly PassageChip[]>(() => memoryFor(agent).passages);
  useEffect(() => {
    memoryFor(agent).resources = resources;
  }, [agent, resources]);
  useEffect(() => {
    memoryFor(agent).passages = passages;
  }, [agent, passages]);
  const resourceKey = (choice: ExternalResourceDescriptor): string => `${choice.serverKey}:${choice.uri}`;
  // Passage chips come first: they are what the writer attached most recently, and assembly keeps the order it is given.
  const readyAttachments = useMemo(() => [
    ...passages.map((chip) => chip.attachment as AgentAttachment),
    ...resources.flatMap((resource) => resource.status === 'ready' ? [resource.attachment as AgentAttachment] : []),
  ], [passages, resources]);
  const resourceChoices = useMemo(() => {
    void commandsVersion;
    const client = session.commandClient();
    if (client === undefined) return [];
    return client.settings().servers.flatMap((server) => server.enabled && client.healthOf(server.key)?.state !== 'configured'
      ? client.listResources(server.key).filter((resource) => !resource.template)
      : []);
  }, [session, commandsVersion]);
  useEffect(() => {
    if (!open || !/(?:^|\s)@[^\s@]*$/u.test(intent)) return undefined;
    const client = session.commandClient();
    if (client === undefined) return undefined;
    let current = true;
    for (const server of client.settings().servers) {
      if (!server.enabled || client.healthOf(server.key)?.state === 'configured') continue;
      void client.refreshCatalog(server.key).catch(() => undefined).then(() => {
        if (current) refreshCommands((value) => value + 1);
      });
    }
    return () => { current = false; };
  }, [agent, intent, open, session]);
  const attachResource = (choice: ExternalResourceDescriptor): void => {
    const key = resourceKey(choice);
    if (resources.length >= 8 || resources.some((resource) => resource.key === key && resource.status !== 'failed')) return;
    setResources((current) => [...current.filter((resource) => resource.key !== key), { status: 'reading', key, choice }]);
    void session.readMcpResource(choice.serverKey, choice.uri).then((result) => {
      setResources((current) => current.map((resource) => {
        if (resource.key !== key || resource.status !== 'reading') return resource;
        return result.ok
          ? { status: 'ready', key, choice, attachment: result.value }
          : { status: 'failed', key, choice, error: result.error.message };
      }));
    }).catch((error: unknown) => {
      setResources((current) => current.map((resource) => resource.key === key && resource.status === 'reading'
        ? { status: 'failed', key, choice, error: error instanceof Error ? error.message : String(error) }
        : resource));
    });
  };
  const choose = (ref: ContextRef, choice: 'pin' | 'exclude' | 'remove'): void => updateContext(chooseContext(contextOverrides, ref, choice));
  const [typedContext, setTypedContext] = useState<{ intent: string; choices: ContextOverrides; attachments: readonly AgentAttachment[]; source: AgentSnapshot; version: number; request: RequestContextPreview } | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  useEffect(() => {
    if (!open || snapshot.busy || snapshot.providerName === null || intent.trim() === '' || intent.trimStart().startsWith('/')) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void agent.previewRequest(intent, { contextOverrides, attachments: readyAttachments }).then((request) => {
        if (!current) return;
        setContextError(null);
        if (request !== null) setTypedContext({ intent, choices: contextOverrides, attachments: readyAttachments, source: snapshot, version: sessionVersion, request });
      }).catch(() => { if (current) setContextError(t`The context preview could not load. Edit the request to try again.`); });
    }, 300);
    return () => { current = false; window.clearTimeout(timer); };
  }, [agent, intent, contextOverrides, readyAttachments, open, sessionVersion, snapshot]);
  useEffect(() => {
    memoryFor(agent).intent = intent;
  }, [agent, intent]);
  const [restoring, setRestoring] = useState<PendingRestore | null>(null);
  // The instruction of a turn the writer rewound, offered when the Intent box already holds a draft: that draft is never replaced unasked.
  const [oldInstruction, setOldInstruction] = useState<string | null>(null);
  // A note the writer wrote while a card waits, until they choose what happens to it and the card.
  const [held, setHeld] = useState<HeldNote | null>(null);
  const handled = useRef(memoryFor(agent).started);
  const intentRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // A setup surface before the turns starts at its top; an ordinary conversation starts glued to its newest end.
  const bodyStuckToEnd = useRef(beforeTurns === undefined || beforeTurns === null || snapshot.turns.length > 0);
  const seenTurns = useRef(snapshot.turns.length);
  const wasBusy = useRef(snapshot.busy);
  // The form's own Enter path: its implicit submit does not pass through resolveKey (ui-modules §2.5).
  const intentIme = useComposingEnter();

  // A demo run that the first-run card started: the shell submits its intent once, when the panel is there. Every start is a
  // demo intent, so it runs on the built-in demo profile.
  useEffect(() => {
    if (startIntent === null || startIntent.serial === handled.current) return;
    handled.current = memoryFor(agent).started = startIntent.serial;
    void agent.submit(startIntent.intent, { demo: true });
  }, [agent, startIntent]);

  // Text from the palette: into the Intent box, after any draft already there, with the caret at its end. Nothing is sent.
  const drafted = useRef(memoryFor(agent).drafted);
  useEffect(() => {
    if (draft === null || draft.serial === drafted.current) return;
    drafted.current = memoryFor(agent).drafted = draft.serial;
    setIntent((current) => (current.trim() === '' ? draft.text : `${current.trimEnd()} ${draft.text}`));
    requestAnimationFrame(() => {
      const field = intentRef.current;
      if (field === null) return;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
  }, [agent, draft]);

  // A passage from the reader's Discuss selection: a visible chip, its source pinned, the Intent box seeded when it is
  // empty, focus to the box — and nothing sent (sources-and-evidence.md §4). The writer's own draft is never replaced:
  // the seed only fills an empty box, and the prepared sentence is plain editable text.
  const passaged = useRef(memoryFor(agent).passaged);
  const [passageRefusal, setPassageRefusal] = useState<string | null>(null);
  useEffect(() => {
    if (passage === null || passage.serial === passaged.current) return;
    passaged.current = memoryFor(agent).passaged = passage.serial;
    const { attachment } = passage;
    // The shelf's bounds are named in the refusal rather than silently crossed (sources-and-evidence.md §2.3): a turn
    // carries at most three passages, each at most 4,000 characters.
    const refusal = attachment.quote.length > SOURCE_LIMITS.quoteChars
      ? t`A passage is at most ${{ chars: formatCount(SOURCE_LIMITS.quoteChars) }} characters. Select a shorter passage.`
      : passages.length >= SOURCE_LIMITS.attachmentsPerTurn
        ? t`At most ${{ count: formatCount(SOURCE_LIMITS.attachmentsPerTurn) }} passages can be attached to one request. Remove one before attaching another.`
        : null;
    setPassageRefusal((current) => (current === refusal ? current : refusal));
    const source = attachment.kind === 'source-passage';
    const locator = source ? ('page' in attachment.address ? `p${attachment.address.page}` : attachment.address.block) : attachment.docId;
    const key = `${source ? attachment.sourceId : attachment.docId}:${locator}:${attachment.quote.length}:${attachment.quote.slice(0, 40)}`;
    setPassages((current) => refusal !== null || current.some((chip) => chip.key === key) ? current : [...current, { key, attachment }]);
    // A refused passage pins nothing and seeds nothing — the same overrides go back, a same-reference no-op — and the
    // bound's line above the box is the whole answer. Focus still moves to the box, so the writer reads the refusal
    // where the chip would have waited.
    updateContext(refusal === null ? chooseContext(contextOverrides, source ? { kind: 'source', id: attachment.sourceId } : { kind: 'doc', id: attachment.docId }, 'pin') : contextOverrides);
    setIntent((current) => (refusal !== null || current.trim() !== '' ? current : t`What does this passage say, and what supports it? Cite the original passages.`));
    requestAnimationFrame(() => {
      const field = intentRef.current;
      if (field === null) return;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
    // The serial guard is what keeps a re-run from replaying the gesture: the effect may re-run when the controls
    // change, and only a serial the panel has not seen acts.
  }, [agent, passage, updateContext, contextOverrides, passages]);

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

  // The dialog opens at once with the full restore; the planner is asked after pending typing is saved, and the dialog gains "keep your
  // later edits" only when it proves the later changes are elsewhere. A newer dialog is never changed by an older answer.
  const openRestore = (next: PendingRestore): void => {
    setRestoring(next);
    if (next.both || next.later.length === 0) return;
    void agent.restorePlan(next.turnId, next.stepId).then((plan) => {
      // Saving the typing may have added a change to the list the dialog shows, so the list is read again with the answer.
      setRestoring((now) =>
        now !== null && now.turnId === next.turnId && now.stepId === next.stepId && !now.both
          ? { ...now, later: agent.laterChanges(now.turnId), exact: plan?.kind === 'exact' }
          : now,
      );
    });
  };

  const confirmOnly = (): void => {
    if (restoring === null) return;
    const { turnId, stepId } = restoring;
    setRestoring(null);
    void agent.restoreOnly(turnId, stepId).then((outcome) => {
      if (!outcome.ok) report({ text: outcome.message, tone: 'error' });
      else report({ text: onlyLine(stepId !== undefined, outcome.kept), tone: 'info' });
    });
  };

  const confirmRestore = (): void => {
    if (restoring === null) return;
    const { turnId, both, stepId } = restoring;
    setRestoring(null);
    if (stepId !== undefined) {
      void agent.restoreStep(turnId, stepId).then((outcome) => {
        if (!outcome.ok) report({ text: outcome.message, tone: 'error' });
        else report({ text: restoredStepLine(outcome.later), tone: 'info' });
      });
      return;
    }
    if (!both) {
      void agent.restore(turnId).then((outcome) => {
        if (!outcome.ok) report({ text: outcome.message, tone: 'error' });
        else report({ text: restoredLine(outcome.later), tone: 'info' });
      });
      return;
    }
    void agent.restoreBoth(turnId).then((outcome) => {
      if (!outcome.ok) report({ text: outcome.projectRestored ? outcome.message : t`${{ message: outcome.message }} The conversation was not rewound.`, tone: 'error' });
      else {
        report({ text: t`${{ restored: restoredLine(outcome.later) }} The conversation was rewound too.`, tone: 'info' });
        refill(outcome.intent);
      }
    });
  };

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
        : session.state.manifest.tree.find((node) => node.id === attached.docId)?.title ?? attached.docId;
      const locator = attached.kind === 'source-passage'
        ? ('page' in attached.address ? t`page ${{ page: formatCount(attached.address.page) }}` : t`block ${{ block: attached.address.block }}`)
        : t`manuscript`;
      // A manuscript passage's locator is its document alone, so two passages of one document would read the same: the
      // first words of the quote tell them apart (the source passage's page already does).
      const firstLine = attached.quote.split('\n', 1)[0]?.replace(/\s+/g, ' ').trim() ?? '';
      const excerpt = attached.kind === 'manuscript-passage' && firstLine !== ''
        ? `“${firstLine.length > 40 ? `${firstLine.slice(0, 39)}…` : firstLine}”`
        : null;
      return <li key={chip.key}>
        <button type="button" className="button is-quiet" onClick={remove} aria-label={t`Remove attached passage ${{ name: isolate(title) }}`}>
          <Trans>Attached passage</Trans>: <UserText value={title} /> · {locator}{excerpt === null ? null : <> · <UserText value={excerpt} /></>} · <Trans>Remove</Trans>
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
  const closeGoal = (): void => {
    setGoalLoaded(true);
    setGoalOpen(false);
    if (snapshot.goalDraft !== null) agent.clearGoalDraft(snapshot.goalDraft.id);
  };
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
    if (body !== null) body.scrollTop = body.scrollHeight;
  }, [inWindow, snapshot]);

  useEffect(() => {
    // The transcript renders in stages after mount — the body div itself remounts when the session id arrives, and
    // the turns' lazy content resolves in commits the store snapshot never sees — so the mount-time snap above can
    // fire before any of it is measurable, and a reopened conversation would stay scrolled away from its end. While
    // the writer remains at the end, attach-time, growth and resize each re-snap; scrolling away stops it at once.
    if (!inWindow || !open) return;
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
  }, [inWindow, open, snapshot.sessionId]);

  const elicitationCard = elicitAsk !== undefined && elicitStore !== undefined
    ? <ElicitationCard key={elicitStore.getSerial()} ask={elicitAsk} answer={(answer) => elicitStore.answer(answer)} />
    : null;
  const passageRefusalLine = passageRefusal === null ? null : <p role="status" className="passage-refusal">{passageRefusal}</p>;
  const oneTurnComposer = <div className="agent-one-turn-composer" hidden={goalShowing}>{passageRefusalLine}{passageChips}{intentForm}{inWindow && snapshot.activeGoalId !== null ? null : contextControls}</div>;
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
      <header className="agent-head">
        {inWindow ? (
          <h2 className="agent-title">{t`Agent`}</h2>
        ) : (
          // aria-controls names the body only while the body is rendered: a closed drawer has no element with that id.
          <button type="button" className="button is-quiet agent-toggle" aria-expanded={open} aria-controls={open ? 'agent-body' : undefined} onClick={onToggle}>
            {open ? t`Hide the agent` : t`Agent`}
          </button>
        )}
        <span className="agent-provider" data-testid="agent-provider">
          {named === null ? t`No provider` : t`Provider: ${{ provider: named }}`}
        </span>
        {inWindow ? (
          <Button
            className="button agent-close"
            data-testid="agent-close"
            title={t`Close the agent (${{ shortcut: shortcutLabel('agent-toggle', keyboardLayout) }}). A running turn keeps working.`}
            onClick={onClose}
          >
            {t({ message: 'Close', context: 'agent window' })}
          </Button>
        ) : null}
        {model === undefined || onPickModel === undefined || snapshot.providerIsDemo ? null : (
          <ChatModelPicker
            groups={model.groups}
            value={model.value}
            levels={model.levels.map((level) => ({ id: level, label: i18n._(THINKING_LEVEL_NAMES[level]) }))}
            thinking={model.thinking}
            showConnection={narrow}
            disabled={snapshot.busy}
            onPick={(profileId, chosen) => onPickModel(profileId, chosen)}
            onPickThinking={(level) => {
              if (model.value !== null) onPickModel(model.value.profileId, model.value.model, level);
            }}
          />
        )}
        {/* The permission mode (agent-harness §4): a radio group named by its visible label, in the header so it shows with the drawer closed too. */}
        <fieldset className="agent-mode" data-testid="agent-mode">
          <legend><Trans>Mode</Trans></legend>
          {snapshot.modes.map((mode) => (
            <label key={mode} className={`agent-mode-option${snapshot.mode === mode ? ' is-on' : ''}`} title={MODE_HINTS[mode]}>
              <input type="radio" name="agent-mode" value={mode} checked={snapshot.mode === mode} onChange={() => agent.setMode(mode)} />
              <span>{MODE_LABELS[mode]}</span>
            </label>
          ))}
        </fieldset>
        <AgentSessions agent={agent} snapshot={snapshot} />
        {/* A card that waits for the writer is the turn's state, not work: the turn is still open, so Send stays off, but the header says so. */}
        {/* The step line names where the turn is, with the drawer open or closed. It is a live region that polite-announces a change
            of step, not each streamed word: the line is derived from the task list and only moves when the step does. */}
        {snapshot.pending !== null || snapshot.busy ? (
          <span className={goalWaiting ? 'agent-busy is-goal-waiting' : 'agent-busy'} role="status" aria-live="polite" data-testid="agent-step" title={stepStatus}>
            {stepStatus}
          </span>
        ) : null}
        {/* What the run has used of the limits the writer set: tokens, cost, steps and time worked, after each model call. */}
        {spend === undefined || (!snapshot.busy && snapshot.pending === null) ? null : (
          <span className="agent-spend" data-testid="agent-spend">
            {spend}
          </span>
        )}
        {snapshot.stoppable ? (
          <button
            type="button"
            className="button is-danger agent-stop"
            ref={stopButtonRef}
            data-testid="agent-stop"
            disabled={snapshot.stopping}
            onFocus={() => { goalStopFocused.current = snapshot.activeGoalId !== null; }}
            onBlur={(event) => { if (event.relatedTarget !== null) goalStopFocused.current = false; }}
            title={snapshot.activeGoalId === null ? t`Stop the turn (${{ shortcut: shortcutLabel('agent-stop', keyboardLayout) }} with the Intent box empty)` : t`Stop the whole goal (${{ shortcut: shortcutLabel('agent-stop', keyboardLayout) }} with the Intent box empty)`}
            onClick={() => agent.stop()}
          >
            {snapshot.stopping ? t`Stopping…` : t`Stop`}
          </button>
        ) : null}
        {/* What Stop, a note or the queue just did, for a screen reader: a status the header's step line does not carry. */}
        <p className="visually-hidden" role="status" aria-live="polite" data-testid="agent-announcement">
          {snapshot.announcement}
        </p>
      </header>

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

          <OvernightRuns agent={agent} headingLevel={sectionHeading} />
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
            <ol className="agent-turns" aria-label={t`Turns`}>
              {runsOf(snapshot.turns).map((run) => {
                const blocks = run.turns.map((turn) => (
                  <TurnBlock
                    key={turn.turnId}
                    turn={turn}
                    snapshot={snapshot}
                    project={session.state}
                    session={session}
                    transcriptionRoutes={transcriptionRoutes}
                    pictureNames={pictureNames}
                    stands={turn.checkpoint !== null && session.undo.group(turn.checkpoint.undoGroupId) !== undefined}
                    canRewind={agent.canRewind(turn.turnId)}
                    onFork={() => { void agent.forkSession(turn.turnId); }}
                    onDecide={(decision) => agent.answer(decision)}
                    onReviewedInDialog={(stepIndex) => agent.markReviewedInDialog(stepIndex)}
                    restorable={agent.restorableSteps(turn.turnId)}
                    onRestore={(turnId, summary, both) => openRestore(restoreOf(agent, turnId, summary, both))}
                    onRestoreStep={(turnId, summary, stepId) => openRestore(restoreOf(agent, turnId, summary, false, stepId))}
                    onRewind={rewind}
                    onRunHeld={(turnId) => void agent.runHeldPlan(turnId)}
                    windowRecovery={windowRecovery}
                    onOpenCitation={onOpenCitation}
                    onResolveReview={(turnId, mode) => {
                      // The card offers this only while it shows a pending count, so nothing settled means the marks are still there.
                      if (agent.resolveReview(turnId, mode) === 0) report({ text: unresolvedNotice(), tone: 'info' });
                    }}
                  />
                ));
                const turnCount = run.turns.length;
                return run.rewound ? (
                  // Rewound turns are kept, not deleted: the writer can read them and take their project changes back.
                  <li key={run.turns[0]!.turnId} className="agent-rewound">
                    <details data-testid="agent-rewound">
                      <summary>
                        {plural(turnCount, { one: 'Rewound - not sent to the model (# turn)', other: 'Rewound - not sent to the model (# turns)' })}
                      </summary>
                      <ol className="agent-turns" aria-label={t`Rewound turns`}>
                        {blocks}
                      </ol>
                    </details>
                  </li>
                ) : (
                  blocks
                );
              })}
            </ol>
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
      <ConfirmDialog
        open={restoring !== null}
        title={
          restoring?.stepId !== undefined
            ? t`Restore to before this step?`
            : restoring?.both === true
              ? t`Restore the project and rewind the conversation?`
              : t`Restore to before this turn?`
        }
        confirmLabel={restoring?.both === true ? t`Restore both` : t`Restore`}
        alternate={
          restoring?.exact === true && restoring.later.length > 0
            ? {
                label: restoring.stepId !== undefined ? t`Restore only this step (keep your later edits)` : t`Restore only this turn (keep your later edits)`,
                onSelect: confirmOnly,
              }
            : undefined
        }
        onCancel={() => setRestoring(null)}
        onConfirm={confirmRestore}
      >
        {restoring?.stepId !== undefined ? (
          <p>
            <Trans>This restores the project to its state before this step of the turn. The steps after it, and your edits since then, are included in the restore. The steps before it stay.</Trans>
          </p>
        ) : (
          <p>
            <Trans>This restores the project to its state before this turn. Your edits since then are included in the restore.</Trans>
            {restoring?.both === true ? <> {t`The agent then forgets this turn and the ones after it.`}</> : null}
          </p>
        )}
        {restoring?.summary ? <p className="muted"><RestoreResult summary={restoring.summary} /></p> : null}
        {restoring?.note === undefined ? null : <p className="muted">{restoring.note}</p>}
        {restoring?.exact === true && restoring.later.length > 0 ? (
          <p data-testid="restore-exact">
            <Trans>Your later changes are in other parts of the project, so this can be taken back on its own and they stay. Restore takes them back too.</Trans>
          </p>
        ) : null}
        {restoring !== null && restoring.later.length > 0 ? (
          <>
            <p>{restoring.exact === true ? t`Restore would also take back these later changes, oldest first:` : t`It also takes back these later changes, oldest first:`}</p>
            <ul aria-label={t`Later changes`}>
              {restoring.later.map((line, index) => (
                <li key={`${index}:${line}`}>{line}</li>
              ))}
            </ul>
          </>
        ) : null}
      </ConfirmDialog>
    </Root>
  );
}

/** What the last slash command said: help, a missing or ambiguous argument, the context, or why a line was kept. It is the panel's, not a turn's. */
function CommandNoteView({ note, onDismiss, onRun, onConfirmPrompt, contextOverrides, onContextChoice }: {
  note: CommandNote;
  onDismiss: () => void;
  onRun: (line: string, values?: Readonly<Record<string, string>>, promptSelection?: string) => void;
  onConfirmPrompt: () => void;
  contextOverrides: ContextOverrides;
  onContextChoice: (ref: ContextRef, choice: 'remove' | 'exclude') => void;
}): ReactNode {
  return (
    <section className={`agent-command-note is-${note.kind}`} role="status" aria-label={t`Command result`} data-testid="agent-command-note">
      <p className="agent-command-title">{note.title}</p>
      {note.requestContext === undefined ? null : <RequestContext request={note.requestContext} running={note.contextRunning === true} pinned={note.contextRunning ? undefined : contextOverrides.include}
        onExclude={note.contextRunning ? undefined : (ref) => onContextChoice(ref, 'exclude')} onRestore={note.contextRunning ? undefined : (ref) => onContextChoice(ref, 'remove')} />}
      {note.argument === undefined ? null : <CommandArgument key={`${note.argument.promptSelection ?? ''}:${note.argument.line}:${note.argument.name}`} argument={note.argument} onRun={onRun} />}
      {note.prompt === undefined ? null : <>
        <p><Trans>Read the messages in full before sending them. Nothing has been sent.</Trans></p>
        <pre className="mcp-prompt-preview" data-testid="mcp-prompt-preview">{note.prompt.text}</pre>
        <button type="button" className="button is-primary" onClick={onConfirmPrompt}><Trans>Send these messages</Trans></button>
      </>}
      {note.requestContext !== undefined ? <p>{note.contextRunning ? t`This is the active turn’s request. No additional request was sent.` : t`No request was sent to work this out.`}</p> : note.lines.length === 0 ? null : (
        <ul>
          {note.lines.map((line, index) => (
            <li key={`${index}:${line}`}>{line}</li>
          ))}
        </ul>
      )}
      <button type="button" className="button is-quiet" onClick={onDismiss}>
        <Trans>Dismiss</Trans>
      </button>
    </section>
  );
}

function CommandArgument({ argument, onRun }: { readonly argument: NonNullable<CommandNote['argument']>; readonly onRun: (line: string, values?: Readonly<Record<string, string>>, promptSelection?: string) => void }): ReactNode {
  const [value, setValue] = useState('');
  return <form className="settings-form" onSubmit={(event) => {
    event.preventDefault();
    if (argument.values !== undefined) {
      onRun(argument.line, { ...argument.values, [argument.name]: value }, argument.promptSelection);
      return;
    }
    const word = JSON.stringify(value);
    onRun(`${argument.line} ${/^[1-9]$/u.test(argument.name) ? word : `${argument.name}=${word}`}`);
  }}>
    <label>{t`Argument`}: <bdi>{argument.name}</bdi><input value={value} onChange={(event) => setValue(event.target.value)} required /></label>
    <button type="submit" className="button" disabled={value.trim() === ''}>{t`Run command`}</button>
  </form>;
}

/** The restore dialog's state for a turn: the later changes it would also take back are read now, from the undo stack. */
function restoreOf(agent: AgentController, turnId: string, summary: string, both: boolean, stepId?: string): PendingRestore {
  const note = agent.snapshot().turns.find((turn) => turn.turnId === turnId)?.checkpoint?.note;
  return { turnId, summary, later: agent.laterChanges(turnId), both, ...(note === undefined ? {} : { note }), ...(stepId === undefined ? {} : { stepId }) };
}

/**
 * The turns in panel order, as runs: consecutive rewound turns share one collapsed block, and the others stand alone. The order is
 * the order the turns happened in, so a turn the writer sent after a rewind comes after the rewound block.
 */
function runsOf(turns: readonly TurnView[]): readonly { readonly rewound: boolean; readonly turns: readonly TurnView[] }[] {
  const runs: { rewound: boolean; turns: TurnView[] }[] = [];
  for (const turn of turns) {
    const last = runs[runs.length - 1];
    if (turn.rewound && last?.rewound === true) last.turns.push(turn);
    else runs.push({ rewound: turn.rewound, turns: [turn] });
  }
  return runs;
}

/** What a restore that kept the later edits says. */
function onlyLine(step: boolean, kept: number): string {
  const what = step ? t`that step` : t`that turn`;
  return t`Restored to before ${what}. Your ${plural(kept, { one: '# later change was', other: '# later changes were' })} kept.`;
}

/** What a finished step restore says: how many later changes went back with it, if any. */
function restoredStepLine(later: number): string {
  if (later === 0) return t`Restored to before that step.`;
  return t`Restored to before that step. ${plural(later, { one: '# later change was', other: '# later changes were' })} taken back with it.`;
}

/** What a finished restore says: how many later changes went back with the turn, if any. */
function restoredLine(later: number): string {
  if (later === 0) return t`Restored to before that turn.`;
  return plural(later, { one: 'Restored to before that turn. # later change was taken back with it.', other: 'Restored to before that turn. # later changes were taken back with it.' });
}

/** An intent short enough to name a button for a screen reader. */
function clipIntent(intent: string): string {
  return intent.length <= 60 ? intent : `${intent.slice(0, 59)}…`;
}

function TurnBlock({
  turn,
  snapshot,
  project,
  session,
  transcriptionRoutes,
  pictureNames,
  stands,
  canRewind,
  onFork,
  restorable,
  onDecide,
  onReviewedInDialog,
  onRestore,
  onRestoreStep,
  onRewind,
  onRunHeld,
  onResolveReview,
  windowRecovery,
  onOpenCitation,
}: {
  turn: TurnView;
  snapshot: AgentSnapshot;
  /** The open project, which a plan card reads its previews against. */
  project: ProjectState;
  /** The open project, which "Save as macro…" saves into. */
  session: ProjectSession;
  transcriptionRoutes: readonly TranscriptionRouteChoice[];
  /** The project's pictures by asset id, as their file names (a codex step names its visual references by these). */
  pictureNames: ReadonlyMap<string, string>;
  /** The turn's checkpoint is still on the undo stack, so it can be restored. */
  stands: boolean;
  /** The conversation can be rewound to before this turn: nothing runs and the turn is still sent to the model. */
  canRewind: boolean;
  onFork: () => void;
  /** The steps of the turn a restore to before that step would take something back, by status-card id. */
  restorable: ReadonlySet<string>;
  onDecide: (decision: Decision) => void;
  /** The review view showed a step's diff; the draft counts as previewed (issue #75). */
  onReviewedInDialog: (stepIndex: number) => void;
  onRestore: (turnId: string, summary: string, both: boolean) => void;
  onRestoreStep: (turnId: string, summary: string, stepId: string) => void;
  onRewind: (turnId: string) => void;
  /** Switches to Ask and runs the writes Plan only refused in the turn. */
  onRunHeld: (turnId: string) => void;
  /** Keeps or puts back the suggestions this turn's edits still have marked in the editor (editor-engine §15). */
  onResolveReview: (turnId: string, mode: 'accept' | 'reject') => void;
  windowRecovery: WindowRecovery;
  /** Opens a citation's passage in its reader (sources-and-evidence.md §5.2); the workspace wires the navigation. */
  onOpenCitation?: (citation: ReportCitation) => void;
}): ReactNode {
  useLingui();
  const live = snapshot.pending !== null && snapshot.pending.turnId === turn.turnId;
  const settled = isSettled(turn);
  // §5.2's chips read the shelf only for their titles: a citation of a source no longer shelved still renders, named by its id.
  const citationTitleOf = (sourceId: string): string => session.state.sources?.sources.find((source) => source.id === sourceId)?.title ?? sourceId;
  const shelfHasSources = (session.state.sources?.sources.length ?? 0) > 0;
  // §5.2's unverified states derive against the projection the shelf holds now: the report's records are immutable,
  // so a re-extraction or a machine without the file shows here, never in the record.
  const reportCitations = turn.report?.status === 'replied' ? (turn.report.citations ?? []) : [];
  const citationStatuses = useCitationStatuses(session, session.state.sources?.sources ?? [], reportCitations, session.state.sources?.annotations ?? []);
  const citationStatusOf = (citation: ReportCitation): CitationDisplay | undefined => citationStatuses.get(citation);
  // §5.3's picker: an ambiguous chip opens it rather than the reader. The choice is written as a citation
  // annotation — project data, so the derivation above settles the chip on the next render.
  const [evidenceCitation, setEvidenceCitation] = useState<ReportCitation | null>(null);
  const [evidenceHits, setEvidenceHits] = useState<readonly (EvidenceOccurrence & { readonly prefix: string; readonly suffix: string })[] | null>(null);
  const openEvidence = async (citation: ReportCitation): Promise<void> => {
    const source = session.state.sources?.sources.find((candidate) => candidate.id === citation.sourceId);
    if (source === undefined) return;
    const bytes = await readSourceFile(session.runtimeStore(), session.projectId, sourceProjectionArtifactPath(source));
    if (bytes === undefined) return;
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (!validProjection(parsed)) return;
      const pages = new Map((parsed.pages ?? []).map((page, index) => [index + 1, page.lines] as const));
      // prefix/suffix come from the page's joined text; compute them here once so the choice write needs no second read.
      const enriched = occurrencesInProjection(parsed, citation.quote).map((hit) => {
        const lines = pages.get(hit.page) ?? [];
        const text = joinedProjectionLines(lines);
        return { ...hit, prefix: text.slice(Math.max(0, hit.from - 32), hit.from), suffix: text.slice(hit.to, hit.to + 32) };
      });
      setEvidenceHits(enriched);
      setEvidenceCitation(citation);
    } catch {
      // A projection that cannot be read leaves the chip's ordinary navigation untouched.
    }
  };
  const openCitationWithEvidence = (citation: ReportCitation): void => {
    const display = citationStatuses.get(citation);
    if (display?.state === 'ambiguous') {
      void openEvidence(citation);
      return;
    }
    // A citation the writer settled navigates to the passage the choice verified at — at least its page, the
    // span travelling once the reader's passage request carries one.
    if (display?.state === 'verified' && display.resolved !== undefined) {
      const { resolved } = display;
      onOpenCitation?.({ ...citation, page: resolved.page, start: resolved.start, end: resolved.end });
      return;
    }
    onOpenCitation?.(citation);
  };
  const chooseEvidence = async (chosen: EvidenceOccurrence): Promise<void> => {
    const hit = evidenceHits?.find((candidate) => candidate.page === chosen.page && candidate.from === chosen.from);
    const citation = evidenceCitation;
    const source = session.state.sources?.sources.find((candidate) => candidate.id === citation?.sourceId);
    if (hit === undefined || citation === null || source?.text === undefined) return;
    const anchor = { address: { page: hit.page - 1 }, from: hit.from, to: hit.to, exact: citation.quote, prefix: hit.prefix, suffix: hit.suffix, sourceSha: source.sha256 ?? '', textSha: source.text.sha256 };
    // A citation annotation of the same quote already written for this source — an earlier settlement a re-extraction
    // drifted — is re-pointed in place, so its note, tags and id survive; only a first settlement creates one (§5.5).
    const existing = (session.state.sources?.annotations ?? [])
      .filter((annotation) => annotation.kind === 'citation' && annotation.sourceId === source.id && annotation.anchor.exact === citation.quote)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0];
    const outcome = existing === undefined
      ? await session.annotateSource({ ops: [{ action: 'create', sourceId: source.id, kind: 'citation', anchor }] })
      : await session.reanchorSource({ annotationId: existing.id, anchor });
    if (outcome.ok) {
      setEvidenceCitation(null);
      setEvidenceHits(null);
    }
  };
  const dropped = turn.context?.dropped.length ?? 0;
  return (
    <li className={`agent-turn is-${turn.phase}`} data-turn={turn.turnId}>
      <header className="agent-turn-head">
        {turn.command === null ? null : (
          <span className="agent-turn-command muted" data-testid="turn-command">
            /{turn.command}
          </span>
        )}
        <q className="agent-intent-text">{turn.intent}</q>
        {snapshot.storedTurnIds.has(turn.turnId) ? <span className="muted" data-testid="stored-turn"><Trans>From an earlier visit</Trans></span> : null}
        {turn.mode === null ? null : (
          <span className="agent-turn-mode muted" data-testid="turn-mode">
            {MODE_LABELS[turn.mode]}
          </span>
        )}
        {settled ? (
          <TurnMenu
            label={t`Turn actions for “${{ intent: isolate(clipIntent(turn.intent)) }}”`}
            toggleLabel={t`Turn actions`}
            testId="turn-menu"
            note={turn.checkpoint?.note}
            items={[
              {
                label: t`Restore project to before this turn`,
                hint: snapshot.storedTurnIds.has(turn.turnId) && !stands ? t`This restore point was kept for the tab it was made in.` : t`Keeps the conversation; the agent is told the changes are gone.`,
                disabled: snapshot.busy || !stands,
                onSelect: () => onRestore(turn.turnId, turn.report?.summary ?? '', false),
              },
              {
                label: t`Rewind conversation to before this turn`,
                hint: t`The agent forgets this turn and the ones after it. The project is not changed.`,
                disabled: !canRewind,
                onSelect: () => onRewind(turn.turnId),
              },
              {
                label: t`Restore both`,
                hint: t`Project first; the conversation is rewound only if that works.`,
                disabled: snapshot.busy || !stands || !canRewind,
                onSelect: () => onRestore(turn.turnId, turn.report?.summary ?? '', true),
              },
              {
                label: t`Fork from here`,
                hint: t`Starts a new conversation through this turn. The manuscript stays as it is now.`,
                disabled: snapshot.busy || snapshot.queue.length > 0,
                onSelect: onFork,
              },
            ]}
          />
        ) : null}
        <span className="agent-phase" aria-live="polite">
          {settled
            ? turn.report?.stop !== undefined
              ? t`Stopped by you`
              : turn.report?.status === 'applied'
                ? t`Applied`
                : turn.report?.status === 'replied'
                  ? t`Answered`
                  : phaseLabel(turn.phase)
            : phaseLabel(turn.phase)}
        </span>
      </header>
      {settled && !turn.report?.compactions?.some((entry) => entry.origin === 'manual') && !turn.command?.startsWith('mcp-') && !turn.command?.startsWith('macro-') ? <SaveCommand session={session} intent={turn.intent} /> : null}
      <TaskChecklist list={turn.tasks} settled={settled} />
      {turn.provider !== null ? <p className="agent-on muted"><Trans>Ran on <UserText value={turn.provider} /></Trans></p> : null}

      {!settled && turn.streamed !== '' ? <p className="agent-stream">{turn.streamed}</p> : null}

      {/* The model's thinking channel, kept collapsed and muted (provider-gateway §6/D12): it is the turn's record,
          so it stays after the turn settles — never in the editor, never inline-expanded. */}
      {turn.reasoning !== '' ? (
        <details className="agent-reasoning" data-testid="agent-thinking">
          <summary><Trans>Thinking</Trans></summary>
          <p className="agent-reasoning-text">{turn.reasoning}</p>
        </details>
      ) : null}

      {turn.context !== null && turn.context.dropped.length > 0 ? (
        <details className="agent-context">
          <summary>{plural(dropped, { one: '# context item left out', other: '# context items left out' })}</summary>
          <ul>
            {turn.context.dropped.map((reason, index) => (
              <li key={`${index}:${reason}`}>{reason}</li>
            ))}
          </ul>
        </details>
      ) : null}

      {turn.cards.length > 0 ? (
        <StatusCards
          cards={turn.cards}
          steps={
            settled
              ? { restorable, disabled: snapshot.busy || !stands, onRestore: (stepId) => onRestoreStep(turn.turnId, turn.report?.summary ?? '', stepId) }
              : undefined
          }
        />
      ) : null}

      {snapshot.reviews.length > 0 ? (
        <Suspense fallback={null}>
          <TurnReview turnId={turn.turnId} reviews={snapshot.reviews} onResolve={onResolveReview} />
        </Suspense>
      ) : null}

      {turn.steering.length > 0 ? (
        <ul className="agent-notes" aria-label={t`Notes you sent during this turn`}>
          {turn.steering.map((note) => (
            <li key={note.noteId}>
              <span className="muted"><Trans>You added:</Trans></span> <UserText value={note.text} />
            </li>
          ))}
        </ul>
      ) : null}

      {turn.plan !== null && turn.planAuto ? (
        // A card the mode approved is collapsed, with its badge: the writer was not asked, and can open it to read what ran.
        <details className="plan-auto" data-testid="plan-auto">
          <summary>
            {planHeading(turn.plan)} <span className="badge is-auto"><Trans>Auto-approved</Trans></span>
          </summary>
          <PlanCard key={turn.planSeq} card={turn.plan} live={false} drafts={null} project={project} session={session} transcriptionRoutes={transcriptionRoutes} pictureNames={pictureNames} onDecide={onDecide} auto />
        </details>
      ) : turn.plan !== null ? (
        // Keyed on the showing, so every field of the card is read again from the card the loop holds (agent-harness §2).
        <PlanCard key={turn.planSeq} card={turn.plan} live={live} drafts={live ? snapshot.drafts : null} project={project} session={session} transcriptionRoutes={transcriptionRoutes} pictureNames={pictureNames} onDecide={onDecide} onReviewedInDialog={onReviewedInDialog} />
      ) : null}

      {turn.plan !== null && savesAsMacro(turn) ? <SaveAsMacro session={session} steps={turn.plan.steps} intent={turn.intent} /> : null}

      {turn.report?.heldSteps !== undefined && !snapshot.heldRun.includes(turn.turnId) ? (
        <HeldPlan report={turn.report} disabled={snapshot.busy} onRun={() => onRunHeld(turn.turnId)} />
      ) : null}

      {turn.ladder.map((entry) => (
        <AskBackCard key={`${entry.callId}:${entry.attempt}`} askBack={entry.askBack} />
      ))}

      {turn.findings.length > 0 ? <FindingsList findings={turn.findings} /> : null}

      {turn.report?.askBack !== undefined ? <AskBackCard askBack={turn.report.askBack} windowRecovery={windowRecovery} /> : null}
      {(turn.clearedResults?.length ?? 0) === 0 ? null : <details className="agent-context"><summary><Trans>Older tool results cleared to fit the model window</Trans></summary><p><Trans>The call records remain. The model can call the tools again if it needs their results.</Trans></p><ul>{turn.clearedResults?.map((item, index) => <li key={index}><bdi>{item.tool}</bdi>{item.toolCallId === undefined ? null : <> · <bdi>{item.toolCallId}</bdi></>}</li>)}</ul></details>}

      {turn.checkpoint !== null ? (
        <CheckpointRow
          undoGroupId={turn.checkpoint.undoGroupId}
          mode={turn.checkpoint.mode}
          note={turn.checkpoint.note}
          taken={!stands}
          onRestore={() => onRestore(turn.turnId, turn.report?.summary ?? '', false)}
          disabled={snapshot.busy}
        />
      ) : null}

      {turn.restoredFromStep !== null && stands ? (
        <p className="muted agent-partial-restore" data-testid="partial-restore">
          <Trans>Restored from step {{ step: turn.restoredFromStep }}: the steps before it are still in the project.</Trans>
        </p>
      ) : null}

      {turn.report !== null ? <ReportLine report={turn.report} profiles={snapshot.usageProfiles} accountingUnavailable={turn.accountingUnavailable}
        restoration={turn.restoredAt === null ? null : turn.restoredFromStep === null ? 'whole' : 'partial'}
        citationTitleOf={citationTitleOf} onOpenCitation={openCitationWithEvidence} showCitesNothing={shelfHasSources} citationStatusOf={citationStatusOf} /> : null}
      {evidenceCitation === null ? null : (
        <CitationEvidencePicker
          sourceTitle={citationTitleOf(evidenceCitation.sourceId)}
          quote={evidenceCitation.quote}
          occurrences={evidenceHits ?? []}
          onChoose={(hit) => { void chooseEvidence(hit); }}
          onClose={() => { setEvidenceCitation(null); setEvidenceHits(null); }}
        />
      )}
    </li>
  );
}

/** The status cards of one turn, consecutive calls grouped (agent-harness §8). */
export function StatusCards({ cards, steps }: { cards: readonly StatusCard[]; steps?: StepRestore }): ReactNode {
  useLingui();
  const items = groupCards(cards);
  return (
    <ol className="status-cards" aria-label={t`Tool calls`}>
      {items.map((item) =>
        item.kind === 'card' ? (
          <li key={item.card.id}>
            <StatusCardRow card={item.card} steps={steps} />
          </li>
        ) : (
          <li key={item.cards[0]?.id ?? item.turnId}>
            <details className="status-group" open={item.expanded}>
              <summary>
                {item.expanded
                  ? t`${{ count: item.cards.length }} calls · running`
                  : t`${{ count: item.cards.length }} calls · done`}
              </summary>
              {item.cards.map((card) => (
                <StatusCardRow key={card.id} card={card} steps={steps} />
              ))}
            </details>
          </li>
        ),
      )}
    </ol>
  );
}

/** What a finished turn lets the writer do with its steps: which can be restored to before, and how. */
interface StepRestore {
  readonly restorable: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onRestore: (stepId: string) => void;
}

const STATUS_WORDS: Readonly<Record<StatusCard['status'], string>> = {
  get 'pending-approval'() { return t`Waiting for approval`; },
  get running() { return t`Running`; },
  get done() { return t`Done`; },
  get cancelled() { return t`Cancelled`; },
  get failed() { return t`Failed`; },
};

function StatusCardRow({ card, steps }: { card: StatusCard; steps?: StepRestore }): ReactNode {
  const delegation = delegationViewOf(card);
  // A step of a finished turn, up to the last one that changed the project, can be restored to before it (a step that changed nothing starts the restore at the next one that did); a step that called an outside tool says its effects stay.
  const restorable = steps?.restorable.has(card.id) === true;
  const menu = stepMenuOf(card, restorable);
  const progress = progressViewOf(card);
  return (
    <article className={`status-card is-${card.status}`} data-tool={card.tool} data-status={card.status}>
      <header className="status-card-head">
        <code>{card.tool}</code>
        <span className={`badge is-risk-${card.risk.replace(/[^a-z]+/g, '-')}`}>{card.risk}</span>
        <span className={`status-pill is-${card.status}`}>{STATUS_WORDS[card.status]}</span>
        <ElapsedTime card={card} />
        {steps !== undefined && menu.show ? (
          <TurnMenu
            label={t`Rewind options for step ${{ step: card.tool }}`}
            testId="step-menu"
            note={menu.note}
            items={[
              {
                label: t`Restore project to before this step`,
                hint: t`Takes back this step and the ones after it. The steps before it stay.`,
                disabled: steps.disabled || !restorable,
                onSelect: () => steps.onRestore(card.id),
              },
            ]}
          />
        ) : null}
      </header>
      {delegation === undefined ? null : <DelegationBlock view={delegation} />}
      {progress === undefined ? null : (
        // The server's report on a call that is still running. The message is its own text, shown as text and labelled as the server's.
        <div className="status-card-progress" data-testid="call-progress">
          {progress.fraction === undefined ? null : <progress max={1} value={progress.fraction} aria-label={t`Progress of ${{ name: card.tool }}`} />}
          <span className="status-card-progress-count">{progress.label}</span>
          {progress.message === undefined ? null : (
            <p className="status-card-text status-card-progress-message">
              <span className="muted"><Trans>The server says: </Trans></span>
              {progress.message}
            </p>
          )}
        </div>
      )}
      {card.summary !== undefined || card.error !== undefined ? (
        // The result is collapsed once the call is done, and open when it failed, so the reason is in front of the writer.
        <details className="status-card-result" open={card.error !== undefined}>
          <summary>{card.error === undefined ? t`Result` : card.mayHaveActed === true ? t`Why it did not finish` : t`Why it did not run`}</summary>
          <p className={card.error === undefined ? 'status-card-text' : 'status-card-text is-error'}>{card.error ?? card.summary}</p>
        </details>
      ) : null}
      <details className="status-card-args">
        <summary><Trans>Arguments</Trans></summary>
        <pre>{JSON.stringify(card.args, null, 2)}</pre>
      </details>
    </article>
  );
}

/**
 * A delegated agent's part of its call's card (agent-harness §8): its name and reserved calls beside a word for how it stands, then
 * three disclosures, each a native `<details>` so the keyboard and a screen reader reach them: the brief it was given, its notes,
 * and its own trace rows. The call's summary and arguments stay below, as on every card.
 */
function DelegationBlock({ view }: { view: DelegationCardView }): ReactNode {
  return (
    <section className="delegation" aria-label={accessibleText(view.title)}>
      <p className="delegation-line">
        <strong>{view.title}</strong>
        <span className="muted">{view.reserved}</span>
        <span className="delegation-standing">{view.standing}</span>
      </p>
      <details className="delegation-brief">
        <summary><Trans>Brief</Trans></summary>
        <p className="status-card-text">{view.brief}</p>
        {view.scope.length > 0 ? <p className="status-card-text muted"><Trans>Starts from: <UserText value={view.scope.join(', ')} /></Trans></p> : null}
      </details>
      {view.result === undefined ? null : (
        <details className="delegation-result">
          <summary><Trans>Notes</Trans></summary>
          <p className="status-card-text">{view.result === '' ? t`The agent gave no notes.` : view.result}</p>
        </details>
      )}
      {view.proposed === undefined ? null : <p className="status-card-text delegation-proposed">{view.proposed}</p>}
      {view.trace.length === 0 ? null : (
        <details className="delegation-trace">
          <summary>{t`Transcript (${{ count: view.trace.length }})`}</summary>
          <ol>
            {view.trace.map((row) => (
              <li key={row.key}>{row.text}</li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}

/** A call's elapsed time: live while it runs, fixed once it finishes, and absent until it starts (agent-harness §8). */
function ElapsedTime({ card }: { card: StatusCard }): ReactNode {
  const running = card.startedAt !== undefined && card.finishedAt === undefined;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const elapsed = elapsedOf(card, now);
  if (elapsed === undefined) return null;
  return <span className="status-card-elapsed">{formatElapsed(elapsed)}</span>;
}

const ASKBACK_TITLES: Readonly<Record<AskBack['code'], string>> = {
  get needs_input() { return t`Needs your input`; },
  get conflict() { return t`The text changed under this draft`; },
  get verify_failed() { return t`The change did not check out`; },
  get anchor_unresolvable() { return t`The selected text could not be found`; },
  get budget_exhausted() { return t`The run reached a limit`; },
  get hook_blocked() { return t`A hook stopped the step`; },
};

/** The ask-back envelope (agent-harness §2): why the turn stopped and the next actions it offers, as a card. */
interface WindowRecovery {
  readonly disabled: boolean;
  readonly canCompact: boolean;
  readonly onCompact: () => void;
  readonly onNew: () => void;
  readonly onProviders?: () => void;
}

export function AskBackCard({ askBack, windowRecovery }: { askBack: AskBack; windowRecovery?: WindowRecovery }): ReactNode {
  useLingui();
  const options = askBackOptions(askBack);
  const window = askBack.window;
  return (
    <aside className={`askback is-${askBack.code}`} aria-label={ASKBACK_TITLES[askBack.code]}>
      <h4>{ASKBACK_TITLES[askBack.code]}</h4>
      <p>{window === undefined ? askBack.reason : t`This request needs about ${{ promptTokens: formatCount(window.promptTokens) }} prompt tokens plus ${{ reserveTokens: formatCount(window.reserveTokens) }} reserved tokens. The model window is ${{ windowTokens: formatCount(window.windowTokens) }} tokens. No request was sent.`}</p>
      {window === undefined ? null : <>
        <p><Trans>A larger budget does not enlarge this model’s window. Choose a model with a larger window in Settings › Providers, compact the earlier Chat conversation, or start a new session. Send your request again when ready.</Trans></p>
        <p className="muted"><Trans>Compact makes a separate Background request within your current limits. It does not retry the stopped request or change the manuscript.</Trans></p>
        {windowRecovery === undefined ? null : <div className="agent-memory-actions">
          <Button className="button" data-agent-confirm={t`Compact makes a separate Background request within your current limits. It does not retry the stopped request or change the manuscript.`} disabled={windowRecovery.disabled || !windowRecovery.canCompact} onClick={windowRecovery.onCompact}><Trans>Compact Chat conversation</Trans></Button>
          <Button className="button is-quiet" disabled={windowRecovery.disabled} onClick={windowRecovery.onNew}><Trans>Start a new session</Trans></Button>
          {windowRecovery.onProviders === undefined ? null : <Button className="button is-quiet" disabled={windowRecovery.disabled} onClick={windowRecovery.onProviders}><Trans>Open provider settings</Trans></Button>}
        </div>}
      </>}
      {askBack.candidates !== undefined && askBack.candidates.length > 0 ? (
        <ul className="askback-candidates">
          {askBack.candidates.map((candidate) => (
            <li key={`${candidate.from}:${candidate.to}`}>
              {t`characters ${{ from: candidate.from }}–${{ to: candidate.to }}, ${{ similarity: Math.round(candidate.similarity * 100) }}% alike`}
            </li>
          ))}
        </ul>
      ) : null}
      {window === undefined && options.length > 0 ? (
        <ul className="askback-options" aria-label={t`Next steps`}>
          {options.map((option) => (
            <li key={option}>{option}</li>
          ))}
        </ul>
      ) : null}
    </aside>
  );
}

function FindingsList({ findings }: { findings: readonly Finding[] }): ReactNode {
  const count = findings.length;
  return (
    <section className="findings" aria-label={t`Findings`}>
      <h4>{plural(count, { one: '# finding', other: '# findings' })}</h4>
      <ul>
        {findings.map((finding, index) => (
          <li key={index}>
            <strong>{finding.aspect}</strong>, {finding.severity}: {finding.note}{' '}
            <q>{finding.quote}</q> <span className="muted">({finding.docs.join(', ')})</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The checkpoint row (agent-harness §5): one click puts the project back to before this turn, unless it has been taken back already. */
export function CheckpointRow({
  undoGroupId,
  mode,
  note,
  taken,
  onRestore,
  disabled,
}: {
  undoGroupId: string;
  /** The permission mode the turn ended in. */
  mode: PermissionMode;
  /** The scope note of a turn that called an external tool, which restoring cannot reverse (extensibility §6). */
  note?: string;
  taken: boolean;
  onRestore: () => void;
  disabled: boolean;
}): ReactNode {
  useLingui();
  return (
    <div className="checkpoint-row" data-testid="checkpoint" data-undo-group={undoGroupId}>
      <span className="checkpoint-label">
        <Trans>Checkpoint · restore to before this turn</Trans> · {MODE_LABELS[mode]}
      </span>
      {taken ? (
        <span className="muted"><Trans>Taken back</Trans></span>
      ) : (
        <button type="button" className="button is-quiet" disabled={disabled} onClick={onRestore}>
          <Trans>Restore to before this turn</Trans>
        </button>
      )}
      {note === undefined ? null : <span className="muted checkpoint-note">{note}</span>}
    </div>
  );
}

/**
 * What Plan only kept (agent-harness §4): the writes the turn wanted to make, none of them run, with the way to run them. The steps are
 * listed in the words the task list uses; there is no Approve here, because nothing in this card can run until the writer is in Ask.
 */
function HeldPlan({ report, disabled, onRun }: { report: TurnReport; disabled: boolean; onRun: () => void }): ReactNode {
  const held = report.heldSteps ?? [];
  const count = held.length;
  return (
    <section className="held-plan" aria-label={t`Plan, not run`} data-testid="held-plan">
      <h3>{plural(count, { one: 'Plan only: # step not run', other: 'Plan only: # steps not run' })}</h3>
      <ol>
        {held.map((step, index) => {
          const phrase = phraseFor(step.tool, step.params);
          return <li key={`${index}:${step.tool}`}>{phrase.contentRef === undefined ? phrase.content : renderRef(phrase.contentRef, { userValues: WRITER_VALUE_KEYS })}</li>;
        })}
      </ol>
      {report.heldRequiresRestart === true ? <p role="status"><Trans>This plan used skill instructions or outside text. Switch to Ask and start the original command or request again so its restrictions and warnings are kept.</Trans></p> : <button type="button" className="button" disabled={disabled} onClick={onRun}>
        <Trans>Switch to Ask and run this plan</Trans>
      </button>}
    </section>
  );
}

function ReportLine({ report, profiles, restoration, accountingUnavailable, citationTitleOf, onOpenCitation, showCitesNothing, citationStatusOf }: {
  report: TurnReport;
  profiles: AgentSnapshot['usageProfiles'];
  restoration: 'whole' | 'partial' | null;
  accountingUnavailable?: boolean;
  /** Names a citation's source by its shelf id (sources-and-evidence.md §5.2); the id itself when it is no longer shelved. */
  citationTitleOf: (sourceId: string) => string;
  /** Opens a citation's passage in its reader. Undefined where no navigation exists yet. */
  onOpenCitation?: (citation: ReportCitation) => void;
  /** Whether the shelf carries sources at all: the nothing-cited line exists so a citationless answer is noticed where citing is possible. */
  showCitesNothing: boolean;
  /** The citation's state against the current projection, derived at render time (sources-and-evidence.md §5.2). */
  citationStatusOf?: (citation: ReportCitation) => CitationDisplay | undefined;
}): ReactNode {
  const citations = report.status === 'replied' ? (report.citations ?? []) : [];
  const tokens = report.tokens;
  const calls = report.modelCalls;
  const prompt = tokens.promptTokens;
  const completion = tokens.completionTokens;
  const totals = sumUsage(report.usage ?? []);
  const summary = report.status === 'replied' && report.compactions?.some((entry) => entry.origin === 'manual' && entry.status === 'replied')
    ? t`Earlier conversation summarised. Read or edit the summary above.`
    : report.summary;
  if (report.usage === undefined && report.costUsd === undefined) totals.unpricedRequests = report.tokens.requests;
  const cost = report.costUsd;
  return (
    <div className="agent-report" aria-label={t`Report`} data-input-tokens={accountingUnavailable ? undefined : prompt} data-output-tokens={accountingUnavailable ? undefined : completion} data-cost-usd={cost}>
      {citations.length === 0
        ? <p className="agent-report-text">{restoration === null ? summary : <RestoreResult summary={summary} restoration={restoration} />}</p>
        : <CitedAnswer text={summary} citations={citations} titleOf={citationTitleOf} onOpen={onOpenCitation} {...(citationStatusOf === undefined ? {} : { statusOf: citationStatusOf })} />}
      {citations.length > 0 || !showCitesNothing || report.status !== 'replied' ? null : <CitesNothingLine />}
      <p className="muted agent-report-meta">
        {accountingUnavailable ? <Trans>Usage was not recorded for this earlier turn.</Trans> : plural(calls, { one: `# model call · about ${prompt} tokens in, ${completion} out`, other: `# model calls · about ${prompt} tokens in, ${completion} out` })}
      </p>
      {cost !== undefined ? <p className="muted agent-report-meta" data-testid="agent-turn-cost">{t`About ${{ cost: formatUsd(cost) }} for this turn, using recorded call costs.`}</p> : null}
      <UsageNotes totals={totals} />
      {(report.compactions?.length ?? 0) === 0 ? null : <Collapsible className="agent-context"><CollapsibleTrigger className="button is-quiet agent-memory-disclosure"><Trans>Conversation compaction</Trans></CollapsibleTrigger><CollapsiblePanel><CompactionActivity entries={report.compactions ?? []} profiles={profiles} /></CollapsiblePanel></Collapsible>}
      {report.usage === undefined || report.usage.length === 0 ? null : <details className="agent-context">
        <summary><Trans>Usage by profile, model and role</Trans></summary>
        <UsageBreakdown rows={groupUsage(report.usage)} names={new Map(profiles.map((profile) => [profile.id, profile.name]))} />
      </details>}
      {promptCacheLines(report).map((line) => (
        <p key={line} className="muted agent-report-meta" data-testid="agent-report-cache">
          {line}
        </p>
      ))}
      {report.dropped.length > 0 ? (
        <details className="agent-context">
          <summary><Trans>What the prompt left out</Trans></summary>
          <ul>
            {report.dropped.map((reason, index) => (
              <li key={`${index}:${reason}`}>{reason}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
