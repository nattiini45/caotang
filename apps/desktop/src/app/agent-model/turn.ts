/**
 * A turn as the agent panel holds it (agent-harness §8): the draft, ladder, context, task-list and spend shapes a turn's view
 * is made of, the constructors of a new turn, and the reducer that folds one harness event into it. Pure data; the words the
 * panel shows live in format.ts and cards.ts, and agent-model.ts re-exports this module's public names.
 */
import { emptyTaskList, reduceTaskList, type AgentEvent, type AskBack, type BudgetSpend, type ClearedToolResult, type Finding, type NameOf, type PermissionMode, type PlanCardView, type PreviewLayer, type RequestContextPreview, type RunLimits, type SteeringNote, type StatusCard, type TaskList, type TurnPhase, type TurnReport } from '@caotang/harness';

/** How much of the streamed model text the panel keeps to show that work is happening. */
export const STREAM_TAIL_CHARS = 240;

/** A draft the loop staged for a scene, as its `ghost` event carries it (agent-harness §8). */
export interface DraftEvent {
  readonly callId: string;
  /** The scene reference the step names, as the model wrote it. */
  readonly docTitle: string;
  readonly text: string;
  readonly words: number;
  readonly cut: boolean;
  /** The review before the ghost (agent-harness §8), present only when the writer turns draft review on. */
  readonly review?: DraftReviewView;
}

/** The review a ghost carries: the critic's notes, the introduced-finding count, whether a revision ran, and the keyed error of a malformed critique. */
export interface DraftReviewView {
  readonly notes: readonly {
    readonly id: string;
    readonly category: string;
    readonly severity: string;
    readonly quote: string;
    readonly note: string;
    readonly suggestion?: string;
  }[];
  readonly introduced: number;
  readonly critiqueError?: string;
  readonly revisions: 0 | 1;
}

/** A draft as the controller holds it: the event, and the document its reference names (`null` when it names none). */
export interface GhostView extends DraftEvent {
  readonly docId: string | null;
}

export interface LadderView {
  readonly callId: string;
  readonly attempt: number;
  readonly askBack: AskBack;
}

export interface ContextView {
  readonly layers: readonly Pick<PreviewLayer, 'id' | 'tokens'>[];
  readonly dropped: readonly string[];
}

export interface TurnRecord {
  readonly compacting?: boolean;
  readonly clearedResults?: readonly ClearedToolResult[];
  readonly accountingUnavailable?: true;
  readonly requestContext?: RequestContextPreview;
  readonly turnId: string;
  readonly intent: string;
  /** The slash command that started the turn (`draft`), or `null`. It is known when the turn starts; the report names it too. */
  readonly command: string | null;
  /** The name of the provider the turn runs on, or `null` before the turn has started. */
  readonly provider: string | null;
  /** The latest phase the turn reported (`started`, `planning`, `awaiting-approval`, …). */
  readonly phase: TurnPhase | 'idle';
  /** One status card per tool call, in the order the calls first appeared, each at its latest state. */
  readonly cards: readonly StatusCard[];
  /** The latest plan or one-step confirm card. It is the card the user is deciding while a decision is pending. */
  readonly plan: PlanCardView | null;
  /** Counts the plan cards the loop has shown in this turn. A card is re-read from the start each time it is shown. */
  readonly planSeq: number;
  /** The card above was approved by the mode's policy, not the writer (agent-harness §4): it is shown collapsed with an auto-approved badge. */
  readonly planAuto: boolean;
  /** The permission mode the turn is in: the mode it started in, and the one it ended in once it has reported. `null` before it has started. */
  readonly mode: PermissionMode | null;
  readonly ghost: DraftEvent | null;
  readonly ladder: readonly LadderView[];
  readonly findings: readonly Finding[];
  /** The checkpoint row, with its scope note when the turn called an external tool (extensibility §6). */
  readonly checkpoint: { readonly undoGroupId: string; readonly label: string; readonly mode: PermissionMode; readonly note?: string } | null;
  readonly report: TurnReport | null;
  /** The tail of the text the model is writing right now. */
  readonly streamed: string;
  /** The reasoning the model has streamed this turn, in full — the collapsed "Thinking" block's text. */
  readonly reasoning: string;
  readonly context: ContextView | null;
  /** The checklist of the turn, folded from the same events (agent-harness §8). Never sent to the model. */
  readonly tasks: TaskList;
  /** The notes the writer sent that the model has read, in order (agent-harness §2, "Stop and steer"). */
  readonly steering: readonly SteeringNote[];
  /** The run's spend and its limits after the last model call, for the live spend line (agent-harness §7.1). `null` before the first call. */
  readonly run: { readonly spend: BudgetSpend; readonly limits: RunLimits } | null;
}

export interface TurnView extends TurnRecord {
  /** The writer rewound the conversation past this turn: the model is not sent it (context-assembly §2, L6). It stays in the panel, collapsed. */
  readonly rewound: boolean;
  /** When the writer took this turn's project changes back while keeping the conversation (epoch ms), or `null`. L6 says so too. */
  readonly restoredAt: number | null;
  /** With `restoredAt`: the 1-based step the restore began at, when it took back that step and the later ones only. */
  readonly restoredFromStep: number | null;
}

/** A turn that has been submitted and has not yet reported its id. */
export function newTurnRecord(
  turnId: string,
  intent: string,
  provider: string | null = null,
  command: string | null = null,
): TurnRecord {
  return {
    turnId,
    intent,
    command,
    provider,
    phase: 'idle',
    cards: [],
    plan: null,
    planSeq: 0,
    planAuto: false,
    mode: null,
    ghost: null,
    ladder: [],
    findings: [],
    checkpoint: null,
    report: null,
    streamed: '',
    reasoning: '',
    context: null,
    tasks: emptyTaskList(turnId),
    steering: [],
    run: null,
  };
}

export function newTurnView(turnId: string, intent: string, provider: string | null = null,
  command: string | null = null): TurnView {
  return { ...newTurnRecord(turnId, intent, provider, command), rewound: false, restoredAt: null, restoredFromStep: null };
}

/**
 * Folds one event into a turn, and into the turn's task list beside it. An event for another turn is returned unchanged, so a
 * caller may pass every event through every turn it holds. `nameOf` shows a document reference by its title in the task list.
 */
export function reduceTurn(turn: TurnView, event: AgentEvent, nameOf?: NameOf): TurnView;
export function reduceTurn(turn: TurnRecord, event: AgentEvent, nameOf?: NameOf): TurnRecord;
export function reduceTurn(turn: TurnRecord, event: AgentEvent, nameOf?: NameOf): TurnRecord {
  if (event.turnId !== turn.turnId) return turn;
  const tasks = reduceTaskList(turn.tasks, event, nameOf);
  const next = reduceView(turn, event);
  return tasks === next.tasks ? next : { ...next, tasks };
}

function reduceView(turn: TurnRecord, event: AgentEvent): TurnRecord {
  switch (event.type) {
    case 'turn':
      return { ...turn, phase: event.phase, mode: event.mode ?? turn.mode };
    case 'model.delta':
      return { ...turn, streamed: `${turn.streamed}${event.delta}`.slice(-STREAM_TAIL_CHARS) };
    case 'model.reasoning':
      return { ...turn, reasoning: `${turn.reasoning}${event.delta}` };
    case 'context':
      return { ...turn, context: { layers: event.layers, dropped: event.dropped } };
    case 'context-meter':
      return { ...turn, requestContext: { preview: event.preview, meter: event.meter } };
    case 'context.cleared':
      return { ...turn, clearedResults: [...(turn.clearedResults ?? []), ...event.cleared] };
    case 'session.compacting':
      return { ...turn, compacting: true };
    case 'session.compaction':
      return { ...turn, compacting: false };
    case 'steer':
      return { ...turn, steering: [...turn.steering, event.note] };
    case 'budget':
      return { ...turn, run: { spend: event.spend, limits: event.limits } };
    case 'card': {
      const index = turn.cards.findIndex((card) => card.id === event.card.id);
      const cards = index === -1 ? [...turn.cards, event.card] : turn.cards.map((card, at) => (at === index ? event.card : card));
      return { ...turn, cards };
    }
    case 'plan':
      return { ...turn, plan: event.card, planSeq: turn.planSeq + 1, planAuto: event.auto === true, streamed: '' };
    case 'ghost':
      return {
        ...turn,
        ghost: {
          callId: event.callId,
          docTitle: event.docTitle,
          text: event.text,
          words: event.words,
          cut: event.cut === true,
        },
      };
    case 'findings':
      return { ...turn, findings: event.findings };
    case 'ladder':
      return { ...turn, ladder: [...turn.ladder, { callId: event.callId, attempt: event.attempt, askBack: event.askBack }] };
    case 'checkpoint':
      return {
        ...turn,
        checkpoint: { undoGroupId: event.undoGroupId, label: event.label, mode: event.mode, ...(event.note === undefined ? {} : { note: event.note }) },
      };
    case 'report':
      return { ...turn, compacting: false, requestContext: undefined, report: event.report, mode: event.report.mode, ghost: null, plan: turn.plan, streamed: '' };
    default:
      return turn;
  }
}
