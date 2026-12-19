// i18n: package-refs
/**
 * What a plan card's cost line shows (provider-gateway §6, coherence.md §5.3, pictures.md §8.4): a step's estimate at a
 * model's price, the line as a message reference, and the whole-figure rule for transcription's two routes.
 */

import type { MessageRef } from '@caotang/i18n';
import { DEFAULT_MAX_OUTPUT_TOKENS, type ModelLimits, type PromptPreview } from '@caotang/context';
import type { ThinkingLevel } from '@caotang/gateway';
import type { ReviewPlan } from '@caotang/coherence';
import type { PictureTranscriptionPlan } from '../../tools/transcription.js';

/**
 * A step's estimated cost at the profile's price (provider-gateway §6, display only): the shape a prompt preview's `cost` has,
 * so a card totals a step's cost the same way whether the step drafted a prompt or staged a review.
 */
export type StepCost = NonNullable<PromptPreview['cost']> & {
  /** The reply side counts the thinking the level asked for as well as the output cap; the card says "including thinking". */
  readonly includesThinking?: true;
};

/** A cost from its two sides, marked when the reply side counts thinking. */
function priced(promptUsd: number, completionUsd: number, thinking: boolean): StepCost {
  return { promptUsd, completionUsd, totalUsd: promptUsd + completionUsd, ...(thinking ? { includesThinking: true as const } : {}) };
}

/** The price of a prompt and reply token count at one model's per-1k price, marked when the reply side counts thinking. */
function tokenCost(price: NonNullable<ModelLimits['pricePer1k']>, promptTokens: number, replyTokens: number, thinking: boolean): StepCost {
  return priced((promptTokens / 1000) * price.prompt, (replyTokens / 1000) * price.completion, thinking);
}

/**
 * A dollar amount for a plan card: four decimals under a dollar, where a single step's cost sits, two above it, and a floor
 * word for an amount too small to show. Kept beside the reference below so the English and the id cannot drift.
 */
export function formatUsd(value: number): string {
  if (value < 0.0001) return 'under $0.0001';
  return value < 1 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

/**
 * The plan-card cost estimate as a message reference (I7): the same sentence {@link formatUsd} and the
 * card already render, with each amount as a value so a translation may reorder them. Undefined when
 * the profile has no price, as the English line is.
 */
export function costLineRef(cost: StepCost | undefined): MessageRef | undefined {
  if (cost === undefined) return undefined;
  const total = formatUsd(cost.totalUsd);
  const prompt = formatUsd(cost.promptUsd);
  const reply = formatUsd(cost.completionUsd);
  return cost.includesThinking === true
    ? {
        id: 'harness.plan.costThinking',
        message: 'About {total} (prompt {prompt}, reply {reply} including thinking).',
        values: { total, prompt, reply },
      }
    : { id: 'harness.plan.cost', message: 'About {total} (prompt {prompt}, reply {reply}).', values: { total, prompt, reply } };
}

/**
 * What a coherence review's plan is estimated to cost at the active model's price (coherence.md §5.3: the card shows the cost
 * "before running"; context-assembly §5 gives the same rule for a prompt). The prompt side is the plan's own token estimate. The
 * reply side is the output cap of each call the plan makes, which the plan does not estimate, so the card shows the bound the
 * spec names: `maxOutputTokens` (the model's, or the default) per call, extraction and verification alike. When the limits carry
 * `thinkingTokens` (a thinking level is set), each call's bound adds them and the cost says it includes thinking. Undefined when
 * the model has no price, so an unpriced profile shows no cost.
 */
export function reviewCostOf(plan: ReviewPlan, model: ModelLimits | undefined): StepCost | undefined {
  const price = model?.pricePer1k;
  if (price === undefined) return undefined;
  const calls = plan.estimate.extractCalls + plan.estimate.verifyCallsAtMost;
  const thinking = model?.thinkingTokens ?? 0;
  const replyTokens = calls * ((model?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS) + thinking);
  return tokenCost(price, plan.estimate.totalTokensAtMost, replyTokens, thinking > 0);
}

/** Where a review's cost reads its limits: the gateway's `modelLimits`, which carries the model's price and output cap. */
export interface ReviewLimitsSource {
  modelLimits(profileId?: string, model?: string, thinking?: ThinkingLevel): ModelLimits;
}

/**
 * A review plan's cost at the gateway's limits for a profile and model: the one place the agent's plan card and the Findings tab
 * read the limits from, so the two surfaces show one figure for one plan. `model` undefined is the profile's default model, which
 * is the model an agent session runs on when it names none. `thinking` is the level the review's calls run at, when one is set.
 */
export function reviewCostAt(
  plan: ReviewPlan,
  gateway: ReviewLimitsSource,
  profileId?: string,
  model?: string,
  thinking?: ThinkingLevel,
): StepCost | undefined {
  return reviewCostOf(plan, gateway.modelLimits(profileId, model, thinking));
}

export interface TranscriptionCosts {
  readonly primary?: StepCost;
  readonly second?: StepCost;
  /** The whole figure only when every selected route has a price; an unpriced second route never disappears into a partial total. */
  readonly total?: StepCost;
}

function transcriptionRouteCost(plan: PictureTranscriptionPlan, model: ModelLimits): StepCost | undefined {
  const price = model.pricePer1k;
  if (price === undefined) return undefined;
  const reads = plan.secondRead === undefined ? 1 : 2;
  const requests = plan.estimate.requests / reads;
  const promptTokens = plan.estimate.promptTokens / reads;
  const replyTokens = plan.estimate.outputTokens / reads + requests * (model.thinkingTokens ?? 0);
  return tokenCost(price, promptTokens, replyTokens, (model.thinkingTokens ?? 0) > 0);
}

/** Both explicitly selected transcription routes priced separately, before generation (pictures.md §8.4 step 1). */
export function transcriptionCostAt(
  plan: PictureTranscriptionPlan,
  gateway: ReviewLimitsSource,
  profileId?: string,
  model?: string,
  thinking?: ThinkingLevel,
): TranscriptionCosts {
  const primary = transcriptionRouteCost(plan, gateway.modelLimits(profileId, model, thinking));
  const second = plan.secondRead === undefined
    ? undefined
    : transcriptionRouteCost(plan, gateway.modelLimits(plan.secondRead.profileId, plan.secondRead.model));
  if (primary === undefined || (plan.secondRead !== undefined && second === undefined)) return { ...(primary === undefined ? {} : { primary }), ...(second === undefined ? {} : { second }) };
  return {
    primary,
    ...(second === undefined ? {} : { second }),
    total: priced(
      primary.promptUsd + (second?.promptUsd ?? 0),
      primary.completionUsd + (second?.completionUsd ?? 0),
      primary.includesThinking === true || second?.includesThinking === true,
    ),
  };
}
