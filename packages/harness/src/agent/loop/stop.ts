/** stop — the stop, refusal and ask-back types the loop throws and returns. Shared by the loop phase modules and `loop.ts`. */

import { ProviderError } from '@caotang/gateway';

import { askBackFor, type AskBack, type AskBackCode, type PlanPreflight } from '../../plan.js';
import { isRecord } from '../../util.js';
import { budgetStop } from '../mode.js';
import { type BudgetStop } from '../budget.js';
import { GenerationStopped, TurnStopped } from '../drafting.js';
import { type TurnCacheUse } from '../cache-watch.js';
import type { Turn, Settled } from './types.js';
import { messageOf } from './wording.js';

/**
 * The refusals the ladder may adjust: a refusal that changed nothing and that the model can correct.
 * A revision conflict is not one of them. It is a race with the user, so the draft goes back to the
 * card, where the user retries it or cancels it (agent-harness §8).
 */
export const ADJUSTABLE = new Set<AskBack['code']>(['needs_input']);

/** The options a failed provider call offers: the user's own next actions, since the provider is outside the turn. */
export const PROVIDER_OPTIONS = ['check the provider profile and its key in Settings, then send the request again', 'switch to another provider profile in Settings'];

/** The turn's signal, as the optional field a call or an option bag carries. */
export const signalOf = (turn: Turn): { readonly signal?: AbortSignal } => (turn.signal === undefined ? {} : { signal: turn.signal });

/** The writer stopped the turn: ends it at this boundary. Nothing is started after it, and nothing already applied is undone. */
export function checkStop(turn: Turn): void {
  if (turn.signal?.aborted === true) throw new TurnStopped();
}

/**
 * A bound the turn ran into: a model call refused at the bound (the staging and card paths check it first, so this is a backstop), or a
 * budget a mode that decides cards reached. It ends the turn on an ask-back that carries `stop`'s words.
 */
export class BudgetExceeded extends Error {
  constructor(
    readonly stop: { readonly reason: string; readonly options: readonly string[]; readonly code?: AskBackCode; readonly window?: AskBack['window'] },
    /** Set when a run limit refused the call (agent-harness §7.1). */
    readonly budgetStop?: BudgetStop,
  ) {
    super(stop.reason);
    this.name = 'BudgetExceeded';
  }
}

/** The report's `cache` field: present only when a call of the turn reported a prompt-cache breakdown. */
export const cacheField = (use: TurnCacheUse | undefined): { readonly cache?: TurnCacheUse } => (use === undefined ? {} : { cache: use });

export const modelCallBound = (limit: number): BudgetExceeded => new BudgetExceeded(budgetStop({ dimension: 'model-calls', used: limit, limit, scope: 'turn' }));

/** The ask-back for a turn that used its model-call bound. The user decides what to do with the rest. */
export function budgetAskBack(limit: number): AskBack {
  return askBackOf(modelCallBound(limit).stop);
}

/**
 * The words the model reads after a planner reply the provider cut and that could not be read. `atCap` says the reply reached the output
 * cap the request was sent with; otherwise the provider said `length` for a reason of its own, and the words say only that it was cut.
 */
export function cutReplyWords(atCap: boolean): string {
  const how = atCap ? 'was cut off at the model’s output limit' : 'was cut off before it ended';
  return `Your reply ${how}, so it arrived incomplete and was not run. Send a shorter reply: fewer steps, and shorter parameters and expectations.`;
}

/** The ask-back for a turn whose planner reply was cut and could not be retried: a second cut, or no model call left for the retry. */
export function cutAskBack(atCap: boolean, cap: number | undefined): AskBack {
  const limit = atCap && cap !== undefined ? `at the model’s output limit (${cap} tokens)` : atCap ? 'at the model’s output limit' : 'before it ended';
  return {
    code: 'needs_input',
    reason: `the model’s reply was cut off ${limit}, so it could not be read and the turn stopped before anything ran`,
    options: ['ask for less in one request, such as fewer steps or scenes', 'raise the profile’s output cap in Settings › Providers, then send the request again'],
  };
}

export function askBackOf(stop: { readonly reason: string; readonly options: readonly string[]; readonly code?: AskBackCode; readonly window?: AskBack['window'] }): AskBack {
  return { code: stop.code ?? 'needs_input', reason: stop.reason, options: stop.options, ...(stop.window === undefined ? {} : { window: stop.window }) };
}

/**
 * How a card that cannot be approved says why, in the words the user needs to act on (agent-harness §2). A stale step names its
 * own remedy: a draft is drafted again, and a step with no draft is dropped or the card is cancelled, since a retry does not
 * draft it.
 */

/**
 * A refusal at the approval that is a staged value gone stale: a 
evision-conflict the preflight found for a step whose guards were read when it was
 * proposed. It keeps its own code, so the card shows the step stale for a retry, as it does when a single call is refused the same way, and not as a plan
 * that was malformed. Anything else keeps the plan's generic refusal.
 */
export function staleRefusal(preflight: PlanPreflight): { readonly index: number; readonly askBack: AskBack } | undefined {
  const found = preflight.steps.find((entry) => entry.tool === 'timeline.edit' && entry.status === 'refused' && entry.error?.code === 'revision-conflict');
  return found?.error === undefined ? undefined : { index: found.index, askBack: askBackFor(found.error) };
}

/**
 * The writer approved a cut card with `acceptTruncated` (agent-harness §8). The proposal the port sees must not carry
 * `cut: true`, or the port refuses it as truncated. Return the proposals with `cut` stripped on every cut entry.
 */
export function stripCut(proposals: readonly unknown[]): readonly unknown[] {
  return proposals.map((proposal) => {
    if (!isRecord(proposal) || proposal['cut'] !== true) return proposal;
    const { cut: _omit, ...rest } = proposal as { cut?: unknown } & Record<string, unknown>;
    return rest;
  });
}

/**
 * The settled outcome for a turn that stopped on a failure outside its steps: a provider error (the gateway marks one at its
 * request or stream boundary with `ProviderError`), a local failure (a run log or store that refused, a guard that stopped the
 * turn), or the bound. Only a provider error sets `providerFailure`, so a local failure never pauses an unattended run.
 */
export function stoppedBy(error: unknown): Settled {
  // The writer's Stop is a stop, not a provider failure (agent-harness §2): no ask-back, and the report says who stopped it.
  if (error instanceof TurnStopped) return { status: 'cancelled' };
  if (error instanceof BudgetExceeded) return { status: 'failed', askBack: askBackOf(error.stop), ...(error.budgetStop === undefined ? {} : { budgetStop: error.budgetStop }) };
  if (error instanceof GenerationStopped) {
    return {
      status: 'failed',
      askBack: {
        code: 'needs_input',
        reason: `the model stopped before its answer was finished, so nothing was written from it: ${error.message}`,
        options: ['send the request again', 'ask for a shorter change'],
      },
    };
  }
  if (error instanceof ProviderError) {
    return { status: 'failed', providerFailure: true, askBack: { code: 'needs_input', reason: `the model call failed: ${messageOf(error)}`, options: PROVIDER_OPTIONS } };
  }
  return {
    status: 'failed',
    askBack: {
      code: 'needs_input',
      reason: `the turn stopped on a local failure: ${messageOf(error)}`,
      options: ['fix the problem named above, then send the request again', 'stop here and keep what was applied'],
    },
  };
}

/** How each resume refusal reads: its ask-back code, the sentence after the detail, and the writer's next steps. */
const RESUME_REFUSALS: Record<'write-lost' | 'revision-drift' | 'ask-back' | 'schema', {
  readonly code: AskBackCode;
  readonly after: string;
  readonly options: readonly string[];
}> = {
  'write-lost': {
    code: 'conflict',
    after: '',
    options: ['check the document, then discard the run and send the request again', 'keep what is there and discard the run'],
  },
  'revision-drift': {
    code: 'conflict',
    after: " Your text outranks the agent's, so nothing was applied.",
    options: ['discard the run and send the request again against the current text', 'keep what is there and discard the run'],
  },
  'ask-back': {
    code: 'needs_input',
    after: '',
    options: ['check the external server yourself, then discard the run and send the request again', 'discard the run'],
  },
  schema: {
    code: 'needs_input',
    after: '',
    options: ['discard the log and send the request again'],
  },
};

/** What a resume the log does not allow says to the writer. The run is left as it was; the writer can discard it. */
export function resumeAskBack(reason: keyof typeof RESUME_REFUSALS, detail: string): AskBack {
  const row = RESUME_REFUSALS[reason];
  return { code: row.code, reason: `The run was not resumed: ${detail}.${row.after}`, options: [...row.options] };
}
