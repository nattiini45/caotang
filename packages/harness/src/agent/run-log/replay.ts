/**
 * Folding a stored log into what it says about its run — agent-harness §5.1: `replayOf` replays a log's events once
 * and returns the state a resumed turn starts from (conversation, skills, open card, applied steps, spend), plus the
 * step left pending and the revisions the run owns.
 *
 * `run-log/resume.ts` judges this state with `planResume` and `summarizeRun`; `run-log.ts` re-exports the shapes it
 * returns.
 */

import type { ChatMessage } from '@caotang/gateway';
import type { ContextOverrides } from '@caotang/context';

import type { PlanStep } from '../../plan.js';
import type { TurnStatus } from '../events.js';
import type { BudgetSpend } from '../budget.js';
import type { StepRevisions } from '../background.js';
import type { LoadedSkill } from '../../tools/skills.js';
import type { HookRewriteView } from '../cards.js';
import type { OutsidePrompt, Revisions, RunAttachment, RunEvent } from './events.js';

/** A step a log records as applied. */
export interface AppliedStep {
  readonly callId: string;
  readonly index: number;
  readonly tool: string;
  readonly summary?: string;
}

/** The card a run was showing, or running, when the log stopped. */
export interface ReplayCard {
  readonly kind: 'plan' | 'confirm';
  readonly steps: readonly PlanStep[];
  readonly proposals: readonly unknown[];
  readonly revisions: readonly (StepRevisions | undefined)[];
  /** Positions of the steps that have run, the card's own and those applied since it was shown. */
  readonly completed: readonly number[];
  readonly hookRewrites?: readonly (HookRewriteView | undefined)[];
  readonly decision?: 'approved' | 'auto' | 'cancelled' | 'staged' | 'refused';
}

/** What a log says about its run: the state a resumed turn starts from. */
export interface RunReplay {
  readonly compaction?: { readonly focus?: string };
  readonly contextOverrides?: ContextOverrides;
  readonly turnId: string;
  readonly intent: string;
  readonly wire: 'planner' | 'plan';
  readonly native: boolean;
  /** The nodes a read-deny kept from the agent when the conversation was last built on: what the messages below were filtered by. */
  readonly withheld: readonly string[];
  /** The slash command that started the run, when one did. */
  readonly command?: string;
  readonly hiddenFromPlanner?: boolean;
  readonly outsidePrompt?: OutsidePrompt;
  readonly attachments?: readonly RunAttachment[];
  /** The conversation as it was last written down, every message verbatim. */
  readonly messages: readonly ChatMessage[];
  readonly skills?: readonly LoadedSkill[];
  /** The card still open: shown and not answered, or answered and not yet fully run. Absent when the run was between cards. */
  readonly card?: ReplayCard;
  readonly applied: readonly AppliedStep[];
  readonly ended?: { readonly status: TurnStatus; readonly summary: string };
  /** The spend when last written, with the model calls a crash lost added: what the resumed turn starts from. */
  readonly spend?: BudgetSpend;
  readonly reservedCalls: number;
  /** The first free sequence number. */
  readonly nextSeq: number;
}

/** A step started and not recorded as applied or failed. */
export interface PendingStep {
  readonly callId: string;
  readonly index: number;
  readonly tool: string;
}

interface Replayed {
  readonly replay: RunReplay;
  readonly skillsPending: boolean;
  readonly events: readonly RunEvent[];
  /** The step the log ends inside, if it does. */
  readonly pending?: PendingStep & { readonly expect: Revisions; readonly structure: string };
  /** Revisions each applied step left, latest per document, over the whole run. */
  readonly owned: Map<string, number>;
  /** The same, over the steps applied since the last write of the conversation: what the open card was planned against. */
  readonly ownedOpen: Map<string, number>;
}

export function replayOf(events: readonly RunEvent[]): Replayed {
  let turnId = '';
  let intent = '';
  let wire: 'planner' | 'plan' = 'planner';
  let native = false;
  let withheld: readonly string[] = [];
  let command: string | undefined;
  let hiddenFromPlanner = false;
  let outsidePrompt: OutsidePrompt | undefined;
  let attachments: readonly RunAttachment[] | undefined;
  let compaction: RunReplay['compaction'];
  let contextOverrides: ContextOverrides | undefined;
  const messages: ChatMessage[] = [];
  let skills: readonly LoadedSkill[] | undefined;
  let skillsPending = false;
  let card: { -readonly [K in keyof ReplayCard]: ReplayCard[K] } | undefined;
  let cardSeq = -1;
  let lastMessages = -1;
  const applied: AppliedStep[] = [];
  let ended: RunReplay['ended'];
  let spend: BudgetSpend | undefined;
  let reservedCalls = 0;
  const intents = new Map<string, PendingStep & { expect: Revisions; structure: string }>();
  const owned = new Map<string, number>();
  const ownedOpen = new Map<string, number>();
  let started = false;

  for (const event of events) {
    switch (event.t) {
      case 'turn.start':
        turnId = event.turnId;
        native = event.native;
        withheld = event.withheld ?? [];
        if (!started) {
          intent = event.intent;
          command = event.command;
          hiddenFromPlanner = event.hiddenFromPlanner === true;
          outsidePrompt = event.outsidePrompt;
          attachments = event.attachments;
          compaction = event.compaction;
          contextOverrides = event.contextOverrides;
          wire = event.wire;
          started = true;
        }
        break;
      case 'messages':
        messages.push(...event.appended);
        lastMessages = event.seq;
        ownedOpen.clear();
        break;
      case 'skills.loading':
        skills = undefined;
        skillsPending = true;
        break;
      case 'skills.loaded':
        skills = event.skills;
        skillsPending = false;
        break;
      case 'card.pending':
        cardSeq = event.seq;
        card = {
          kind: event.kind,
          steps: event.steps,
          proposals: event.proposals.map((proposal) => (proposal === null ? undefined : proposal)),
          revisions: event.revisions.map((revisions) => revisions ?? undefined),
          completed: [...event.done],
          ...(event.hookRewrites === undefined ? {} : { hookRewrites: event.hookRewrites.map((rewrite) => rewrite ?? undefined) }),
        };
        break;
      case 'card.decided':
        if (card !== undefined) card.decision = event.decision;
        break;
      case 'step.intent':
        intents.set(event.callId, { callId: event.callId, index: event.index, tool: event.tool, expect: event.expect, structure: event.structure });
        break;
      case 'step.applied':
        applied.push({ callId: event.callId, index: event.index, tool: event.tool, ...(event.summary === undefined ? {} : { summary: event.summary }) });
        intents.delete(event.callId);
        for (const [id, revision] of Object.entries(event.after)) {
          owned.set(id, revision);
          ownedOpen.set(id, revision);
        }
        if (card !== undefined && event.seq > cardSeq && !card.completed.includes(event.index)) card.completed = [...card.completed, event.index];
        break;
      case 'step.failed':
        intents.delete(event.callId);
        break;
      case 'spend':
        spend = event.spend;
        reservedCalls = event.reservedCalls;
        break;
      case 'turn.end':
        ended = { status: event.status, summary: event.summary };
        break;
    }
  }

  const open = card !== undefined && cardSeq > lastMessages && ended === undefined;
  const pending = [...intents.values()].at(-1);
  const replay: RunReplay = {
    turnId,
    intent,
    wire,
    native,
    withheld,
    ...(command === undefined ? {} : { command }),
    ...(hiddenFromPlanner ? { hiddenFromPlanner: true } : {}),
    ...(outsidePrompt === undefined ? {} : { outsidePrompt }),
    ...(attachments === undefined ? {} : { attachments }),
    ...(compaction === undefined ? {} : { compaction }),
    ...(contextOverrides === undefined ? {} : { contextOverrides }),
    messages,
    ...(skills === undefined ? {} : { skills }),
    ...(open && card !== undefined ? { card } : {}),
    applied,
    ...(ended === undefined ? {} : { ended }),
    ...(spend === undefined ? {} : { spend }),
    reservedCalls,
    nextSeq: (events.at(-1)?.seq ?? -1) + 1,
  };
  return { replay, skillsPending, events, ...(pending === undefined ? {} : { pending }), owned, ownedOpen };
}

