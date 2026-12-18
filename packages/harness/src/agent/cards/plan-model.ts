/**
 * The plan card's data shapes (agent-harness §2): the steps, the card, the editable state an edit works on, and the
 * list of tools whose content the model does not write directly. Nothing here renders or changes state.
 */

import type { CommandError } from '@caotang/bus';
import type { ContextOverrides, PromptPreview } from '@caotang/context';
import type { ApprovalCaution } from '@caotang/mcp-client';

import type { HookRun } from '../../hooks.js';
import type { PlanStep } from '../../plan.js';
import type { CallParams } from '../../types.js';
import { MODEL_BACKED } from '../model-backed.js';
import type { StepCost } from './cost.js';

export interface ModelHookEstimate {
  readonly id: string;
  readonly name: string;
  readonly event: 'tool.before' | 'tool.after';
  readonly promptTokens: number;
  readonly outputTokens: number;
}

export interface PlanStepView {
  readonly contextOverrides?: ContextOverrides;
  /** The step's index in the plan as it now stands. */
  readonly index: number;
  /** The step's index in the plan as the model first proposed it. Badges are read against this. */
  readonly origin: number;
  readonly tool: string;
  readonly expect: string;
  readonly risk: string;
  readonly params: CallParams;
  /** `done` is a step that has run: it is never run again, and no edit can change it (agent-harness §7). */
  readonly status: 'ready' | 'deferred' | 'refused' | 'done';
  readonly preview?: unknown;
  readonly error?: CommandError;
  /** What the writer's hooks said about this step at preflight: a warning shown on the step, or the block beside the disabled Approve (hooks.md §3). */
  readonly hooks?: readonly HookRun[];
  /** agent-harness §2: a flag on a step whose inputs an edit has moved. */
  readonly badges: readonly string[];
  /** The draft was written against a revision the document has since left. It cannot be approved until it is drafted again. */
  readonly stale: boolean;
  /** The provider stopped the draft at its output limit. It cannot be approved until it is drafted again or its cut text is accepted. */
  readonly cut: boolean;
  /** The prompt that produced this step's draft, as the card shows it (context-assembly §5). */
  readonly context?: PromptPreview;
  readonly modelHooks?: readonly ModelHookEstimate[];
  readonly hookRewrite?: HookRewriteView & { readonly after: string };
  /** The step's estimated cost at the profile's price, when the step carries one: a coherence review's plan (coherence.md §5.3). */
  readonly cost?: StepCost;
  /** The delegated agent that proposed this step, when the step is the one it proposed as it was proposed (agent-harness §2). An edited step has none. */
  readonly proposedBy?: string;
}

export interface HookRewriteView {
  readonly tool: string;
  readonly field: string;
  readonly name: string;
  readonly before: string;
  readonly edited?: true;
}

export interface PlanCardView {
  readonly id: string;
  readonly turnId: string;
  /** `confirm` is the one-step card a single write-confirm call gets. Everything else is `plan`. */
  readonly kind: 'plan' | 'confirm';
  /** Bumped by every edit. A decision names the revision it was made against. */
  readonly revision: number;
  /** The revision the last preview ran against. Approval needs the two to agree (agent-harness §2). */
  readonly previewRevision: number;
  readonly from: number;
  readonly steps: readonly PlanStepView[];
  /** True when the latest preview is current, nothing is refused or stale or cut, and there is something to run. */
  readonly approvable: boolean;
  /** True when the only thing stopping approval is a cut draft or a cut planner reply: the user may approve by accepting the cut text. */
  readonly canAcceptCut: boolean;
  /** True when a step still to run is a draft the provider cut at its output limit, or the planner's reply itself was cut (`replyCut`). */
  readonly cut: boolean;
  /**
   * The planner's reply that proposed these steps was cut (finish reason `length`), though every call in it parsed (native wire only):
   * the plan may be missing steps. Like a cut draft, it is approved only with `acceptTruncated`. Absent when the reply was whole.
   */
  readonly replyCut?: true;
  /** Why the last edit or draft was not applied, when one was refused. The card is shown as it was before it. */
  readonly notice?: string;
  /**
   * What the card says beside its steps (issue #54): the outside text the turn read before it, the project text an external step would send
   * (with `step`, the step's number on the card), and whether Approve needs a second click. Absent when there is nothing to say.
   */
  readonly caution?: ApprovalCaution;
}

/** The text a dependent step carries after an edit moved something it reads (agent-harness §2). */
export const RESOLVE_BADGE = 'will re-resolve at execution';

/**
 * Tools whose content the model does not write directly: the loop drafts (or stages) it before the card is shown, so a
 * change to their params means the draft is stale until it is drafted again (agent-harness §8). Every other tool is checked
 * again by its preflight when the card is shown, and has no draft to go stale. The names are the rows of the model-backed
 * table (model-backed.ts), so the card and the loop read one list.
 */
export const MODEL_BACKED_TOOLS: ReadonlySet<string> = new Set(Object.keys(MODEL_BACKED));

/** A superseded step: one an edit dropped or changed, with the position it held when the model proposed it. */
export interface Superseded {
  readonly origin: number;
  readonly step: PlanStep;
}

/** The state an edit works on: the steps and, for each, its origin, its staged proposal and whether that proposal is stale. */
export interface EditableSteps {
  readonly steps: readonly PlanStep[];
  readonly origins: readonly number[];
  readonly proposals: readonly unknown[];
  readonly stale: readonly boolean[];
  readonly superseded: readonly Superseded[];
  readonly hookRewrites?: readonly (HookRewriteView | undefined)[];
  /**
   * The origins of the steps this turn has already applied. Such a step has run: it is shown as done,
   * it is never run again, and no edit may drop, change or move it. A pending step may not be moved
   * across one, so the steps that have run stay at the front of the plan.
   */
  readonly completed: readonly number[];
}

/** The edits a user can make in place (agent-harness §2): reorder, drop, and set a param, including a range anchor's fields. */
export type PlanEdit =
  | { readonly op: 'context'; readonly index: number; readonly overrides: ContextOverrides }
  | { readonly op: 'reorder'; readonly from: number; readonly to: number }
  | { readonly op: 'drop'; readonly index: number }
  | { readonly op: 'set'; readonly index: number; readonly path: readonly string[]; readonly value: unknown };
