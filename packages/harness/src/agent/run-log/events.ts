/**
 * The run-log events — agent-harness §5.1, "Durable runs and resume": the versioned v3 event shapes a run appends
 * ahead of its work, and the draft a caller hands the writer to stamp and number.
 *
 * One row per `t` in the `RunEvent` union. `run-log/validate.ts` holds the matching `SHAPES` table that checks a
 * stored row against its shape before `run-log/replay.ts` folds the log into `RunReplay`; `run-log.ts` re-exports
 * these names.
 */

import type { ChatMessage } from '@caotang/gateway';
import type { RunRow } from '@caotang/store';
import type { AgentAttachment, ContextOverrides } from '@caotang/context';

import type { PlanStep } from '../../plan.js';
import type { BudgetSpend } from '../budget.js';
import type { StepRevisions } from '../background.js';
import type { CompactionActivity, TurnStatus } from '../events.js';
import type { LoadedSkill } from '../../tools/skills.js';
import type { SourcedRule } from '../../rules.js';
import type { HookRewriteView } from '../cards.js';

/** The version of the event shapes below. A `turn.start` of another version is refused, not guessed at. */
export const RUN_LOG_VERSION = 3;

/** One run's record, as the store keeps it. */
export type RunRecord = RunRow;

type Stamp = { readonly seq: number; readonly at: number };

/** A document revision by document id. */
export type Revisions = Readonly<Record<string, number>>;

export interface OutsidePrompt {
  readonly serverName: string;
  readonly name: string;
  readonly text: string;
}

/** An external resource the writer attached to a planner turn, stored so an interrupted first request can be rebuilt exactly. */
/**
 * What a turn carries into its log (sources-and-evidence.md §4.1): an MCP resource by its server, or a passage or record
 * excerpt the writer attached. The union reads structurally — a passage has `sourceId`, an excerpt `recordId` — so a v3
 * log written before attachments widened still reads exactly as it did.
 */
export type RunAttachment = AgentAttachment;

export type RunEvent =
  | (Stamp & {
      readonly t: 'turn.start';
      readonly v: typeof RUN_LOG_VERSION;
      readonly turnId: string;
      readonly intent: string;
      /** `planner` converses with the model; `plan` is a plan the app built or a background task staged, which has no conversation to re-issue. */
      readonly wire: 'planner' | 'plan';
      /** Whether the planner spoke native tool calls, so a resume on a provider that does not is refused rather than sent a malformed history. */
      readonly native: boolean;
      /** The turn this one continues, when it is a resume. */
      readonly resumedFrom?: string;
      /** The nodes a read-deny kept from every tool when the turn began: what the conversation it holds was filtered by (absent: not recorded, read as none). */
      readonly withheld?: readonly string[];
      /** The slash command that started the turn, by name (`TurnReport.command`). Absent for any other turn. */
      readonly command?: string;
      readonly hiddenFromPlanner?: boolean;
      readonly outsidePrompt?: OutsidePrompt;
      readonly attachments?: readonly RunAttachment[];
      readonly compaction?: { readonly focus?: string };
      readonly contextOverrides?: ContextOverrides;
    })
  | (Stamp & { readonly t: 'messages'; readonly turnId: string; readonly appended: readonly ChatMessage[] })
  | (Stamp & { readonly t: 'skills.loading'; readonly turnId: string })
  | (Stamp & { readonly t: 'skills.loaded'; readonly turnId: string; readonly skills: readonly LoadedSkill[] })
  | (Stamp & {
      readonly t: 'card.pending';
      readonly turnId: string;
      readonly kind: 'plan' | 'confirm';
      readonly steps: readonly PlanStep[];
      /** One entry per step, `null` for a step with no draft. */
      readonly proposals: readonly unknown[];
      /** The documents each step's draft read, with their revisions when it was staged: `null` for a step that read none. */
      readonly revisions: readonly (StepRevisions | null)[];
      /** The positions of the steps that have already run, so a resumed card shows them done. */
      readonly done: readonly number[];
      readonly hookRewrites?: readonly (HookRewriteView | null)[];
    })
  | (Stamp & { readonly t: 'card.decided'; readonly turnId: string; readonly decision: 'approved' | 'auto' | 'cancelled' | 'staged' | 'refused' })
  | (Stamp & { readonly t: 'rule.approved'; readonly turnId: string; readonly callId: string; readonly tool: string; readonly rule: SourcedRule })
  | (Stamp & {
      readonly t: 'step.intent';
      readonly turnId: string;
      readonly callId: string;
      readonly index: number;
      readonly tool: string;
      /** The revision of every document when the step was about to run. */
      readonly expect: Revisions;
      /** A digest of the project's structure (its manifest) then: a step that moves a node or sets a label changes no document's revision. */
      readonly structure: string;
    })
  | (Stamp & {
      readonly t: 'step.applied';
      readonly turnId: string;
      readonly callId: string;
      readonly index: number;
      readonly tool: string;
      readonly summary?: string;
      /** The revision of each document the step changed, after it. The autosave had flushed when this was written. */
      readonly after: Revisions;
    })
  | (Stamp & { readonly t: 'step.failed'; readonly turnId: string; readonly callId: string; readonly index: number; readonly tool: string; readonly error: string })
  | (Stamp & {
      readonly t: 'spend';
      readonly turnId: string;
      readonly spend: BudgetSpend;
      /** Model calls started and not settled when this was written: a crash loses them, and a resume counts them as spent. */
      readonly reservedCalls: number;
    })
  | (Stamp & { readonly t: 'turn.end'; readonly turnId: string; readonly status: TurnStatus; readonly summary: string; readonly external?: boolean; readonly readPolicy?: string; readonly compactions?: readonly CompactionActivity[] });

/** An event as the writer is handed it: the writer numbers and stamps it. */
export type RunEventDraft = RunEvent extends infer E ? (E extends unknown ? Omit<E, 'seq' | 'at'> : never) : never;
