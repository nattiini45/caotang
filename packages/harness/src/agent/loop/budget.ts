/** budget — turn and session spend: usage measurement, budget holds, repeat guards and stop errors. Linked onto the loop context by `loop.ts`. */

import { costOf, usageFor, type ChatRequest, type RoleTarget } from '@caotang/gateway';
import { type PlanStep } from '../../plan.js';
import { DOCUMENT, resolveNode } from '../../resolve.js';
import { addUse, budgetHit, budgetStop, callDigest, repeatStop, type BudgetHit, type BudgetUse, type SessionBudget } from '../mode.js';
import { type EditableSteps } from '../cards.js';
import { runLimitWords, type BudgetMeter, type BudgetStop, type Reservation } from '../budget.js';
import { asSceneProposal, asSynopsisProposal, TurnStopped, wordsOf } from '../drafting.js';
import { transmittedOutputCap } from '../output-cap.js';
import type { Turn } from './types.js';
import { BudgetExceeded } from './stop.js';
import type { LoopContext } from './context.js';
export interface BudgetApi {
  sessionLimits(): SessionBudget;
  hitOf(turn: Turn, use: BudgetUse, reached: boolean): BudgetHit | undefined;
  takeBase(turn: Turn): void;
  touchedOf(turn: Turn): { readonly ids: Set<string>; readonly words: number };
  usageOf(turn: Turn): BudgetUse;
  reachOf(step: PlanStep, proposal: unknown): { readonly docs: readonly string[]; readonly words: number };
  holdToBudget(turn: Turn, editable: EditableSteps, writes: readonly PlanStep[]): void;
  hold(turn: Turn, step: PlanStep): void;
  guardRepeats(turn: Turn, steps: readonly PlanStep[]): void;
  writesOf(turn: Turn): string[];
  spentSteps(turn: Turn): number;
  syncSteps(turn: Turn): number;
  guardRecoveredSpend(turn: Turn): void;
  worstCaseOf(request: ChatRequest, target?: RoleTarget): Omit<Reservation, 'id'>;
  stopError(turn: Turn, request: ChatRequest, stop: BudgetStop, profileName?: string): Error;
  reserveCall(turn: Turn, request: ChatRequest, meter?: BudgetMeter, start?: RoleTarget): Reservation | undefined;
  callsLeft(turn: Turn): number;
}

export function createBudget(ctx: LoopContext): BudgetApi {
  const { emit, gateway, harness, options, policyOf, riskOf } = ctx;

  const sessionLimits = (): SessionBudget => (typeof options.sessionBudget === 'function' ? options.sessionBudget() : options.sessionBudget) ?? {};

  /** The first limit a use has reached (`reached`) or passed, the turn's before the session's. */
  const hitOf = (turn: Turn, use: BudgetUse, reached: boolean): BudgetHit | undefined =>
    budgetHit(use, turn.budget, reached) ?? budgetHit(addUse(ctx.sessionUse, { ...use, modelCalls: use.modelCalls + turn.chapterCalls }), sessionLimits(), reached, 'session');

  /** Notes the words in every document and where the activity log stands, so what the turn changes from here is measured. */
  const takeBase = (turn: Turn): void => {
    turn.base ??= {
      words: new Map([...harness.state.documents].map(([id, record]) => [id, wordsOf(record.body)] as const)),
      entries: harness.log.entries().length,
    };
  };

  /** The nodes the turn's commands changed since its base, and the words they now differ by from the base. */
  const touchedOf = (turn: Turn): { readonly ids: Set<string>; readonly words: number } => {
    const ids = new Set<string>();
    const base = turn.base;
    if (base === undefined) return { ids, words: 0 };
    for (const entry of harness.log.entries().slice(base.entries)) {
      if (entry.turnId === turn.id) for (const affected of entry.affected) ids.add(affected.nodeId);
    }
    let words = 0;
    for (const id of ids) {
      const record = harness.state.documents.get(id);
      if (record !== undefined) words += Math.abs(wordsOf(record.body) - (base.words.get(id) ?? 0));
    }
    return { ids, words };
  };

  /** What the turn has used of each budget dimension. An explicit legacy budget price overrides the recorded cost for budget checks only. */
  const usageOf = (turn: Turn): BudgetUse => {
    const totals = gateway.ledger.turnTotals(turn.id);
    const price = options.price?.();
    const newCost = price === undefined ? totals.costUsd : costOf(totals, price);
    const restored = turn.restoredChapterSpend;
    const costUsd = newCost === undefined && restored?.costUsd === undefined ? undefined : (newCost ?? 0) + (restored?.costUsd ?? 0);
    const touched = touchedOf(turn);
    return {
      modelCalls: turn.modelCalls,
      tokens: totals.promptTokens + totals.completionTokens + (restored?.promptTokens ?? 0) + (restored?.completionTokens ?? 0),
      ...(costUsd === undefined ? {} : { costUsd }),
      wordsChanged: touched.words,
      documents: touched.ids.size,
      steps: spentSteps(turn),
    };
  };

  /**
   * The documents and words a draft step will change, read from its draft before it applies. Only the two tools that draft text for
   * named documents say so up front; any other step is counted after it has run, from the activity log (`touchedOf`).
   */
  const reachOf = (step: PlanStep, proposal: unknown): { readonly docs: readonly string[]; readonly words: number } => {
    if (step.tool === 'scene.draft') {
      const node = resolveNode(harness.state, String(step.params['doc']), DOCUMENT, 'document', 'params.doc');
      return { docs: node.ok ? [node.value.id] : [], words: asSceneProposal(proposal)?.words ?? 0 };
    }
    if (step.tool === 'synopsis.fill') {
      const items = asSynopsisProposal(proposal)?.items ?? [];
      return { docs: items.map((item) => item.docId), words: items.reduce((sum, item) => sum + wordsOf(item.synopsis), 0) };
    }
    return { docs: [], words: 0 };
  };

  /**
   * Holds a card the mode is about to approve to the turn's and the session's budgets: what it would add to what the turn has used
   * must not pass a limit, so a turn may end exactly on one. A card that would pass one is not applied, and the turn stops on a question.
   */
  const holdToBudget = (turn: Turn, editable: EditableSteps, writes: readonly PlanStep[]): void => {
    takeBase(turn);
    const use = usageOf(turn);
    const ids = touchedOf(turn).ids;
    let words = use.wordsChanged;
    for (const step of writes) {
      const reach = reachOf(step, editable.proposals[editable.steps.indexOf(step)]);
      for (const id of reach.docs) ids.add(id);
      words += reach.words;
    }
    const hit = hitOf(turn, { ...use, steps: use.steps + writes.length, documents: ids.size, wordsChanged: words }, false);
    if (hit !== undefined) throw new BudgetExceeded(budgetStop(hit));
  };

  /** A write step plan-only refused. The same call proposed again is held once. */
  const hold = (turn: Turn, step: PlanStep): void => {
    if (!turn.held.some((held) => callDigest(held.tool, held.params) === callDigest(step.tool, step.params))) turn.held.push(step);
  };

  /** Counts a reply's calls against the repeat guard: the same tool with the same parameters, proposed too often in one turn, stops the turn. */
  const guardRepeats = (turn: Turn, steps: readonly PlanStep[]): void => {
    for (const step of steps) {
      const key = callDigest(step.tool, step.params);
      const count = (turn.proposed.get(key) ?? 0) + 1;
      turn.proposed.set(key, count);
      if (count >= turn.budget.doomLoopRepeats) throw new BudgetExceeded(repeatStop(step.tool, count));
    }
  };


  /** The writes a turn has applied so far, in order, as the report names them. Reads are not writes. */
  const writesOf = (turn: Turn): string[] =>
    turn.steps.filter((step) => step.status === 'done' && riskOf(step.tool) !== 'read').map((step) => step.summary ?? step.tool);

  /** The steps the run limit counts: the writes applied, and the external calls that were sent and did not finish, which may have acted all the same. */
  const spentSteps = (turn: Turn): number => writesOf(turn).length + turn.steps.filter((step) => step.mayHaveActed === true).length;

  /** Counts the write steps the turn has applied since the last count into the run's meter, and answers how many the run may still apply. */
  const syncSteps = (turn: Turn): number => {
    const { meter } = turn;
    if (meter === undefined) return Infinity;
    const done = spentSteps(turn);
    if (done > turn.metered) {
      meter.countStep(done - turn.metered);
      turn.metered = done;
    }
    return meter.stepsLeft();
  };

  const guardRecoveredSpend = (turn: Turn): void => {
    if ((turn.restoredChapterSpend?.reservedChapterCalls ?? 0) === 0) return;
    const run = turn.meter?.limits;
    const session = sessionLimits();
    const runBounded = run?.maxTokens !== undefined || run?.maxCostUsd !== undefined;
    const automaticBounded = policyOf(turn).decides
      && (turn.budget.maxTokens !== undefined || turn.budget.maxCostUsd !== undefined || session.maxTokens !== undefined || session.maxCostUsd !== undefined);
    if (runBounded || automaticBounded) {
      throw new BudgetExceeded({
        code: 'budget_exhausted',
        reason: 'The interrupted chapter batch has unknown token or cost usage. No further model requests were sent.',
        options: ['Check the earlier batch’s usage before starting a new request', 'Discard the interrupted run'],
      });
    }
  };

  /**
   * Reserves a request's worst case from the turn's meter before it is sent (agent-harness §7.1): the prompt's estimate plus the output
   * cap the request goes with, thinking included. A refusal ends the turn on a question, and the request is never sent. A time limit
   * that has passed is the turn's stop, ended the way the signal ends it. No meter, no reservation.
   */
  /**
   * A request's worst case at one target: its prompt estimate plus the output cap that target transmits, thinking included, priced
   * at that target's rate. A route's fallback is sized by its own row, never the primary's (provider-gateway §6).
   */
  const worstCaseOf = (request: ChatRequest, target?: RoleTarget): Omit<Reservation, 'id'> => {
    // The request as sent: its own profile, model and level, and its role, which the gateway routes a request with no profile by.
    // A call under another role carries none of the session's pins, so it is reserved on the role's route, never the session's.
    const limits = gateway.modelLimits(target?.profileId ?? request.profileId, target?.model ?? request.model, target?.thinking ?? request.thinking, request);
    const basePrice = options.price?.() ?? limits.pricePer1k;
    const writeMultiplier = request.expectedRoute?.stamp === undefined ? 1 : Math.max(1, limits.cache?.writeMultiplier ?? 1);
    const price = basePrice === undefined ? undefined : { prompt: basePrice.prompt * writeMultiplier, completion: basePrice.completion };
    return {
      promptTokens: usageFor(request.messages, '').promptTokens,
      maxOutputTokens: transmittedOutputCap(limits, request.maxOutputTokens),
      ...(price === undefined ? {} : { price }),
    };
  };

  /** The error that ends the turn on a limit the meter refused, naming the profile that would have run and what the call needed. */
  const stopError = (turn: Turn, request: ChatRequest, stop: BudgetStop, profileName?: string): Error => {
    if (stop.dimension === 'active-time' || stop.dimension === 'deadline') return new TurnStopped();
    const profile = profileName === undefined
      ? gateway.profiles.get(request.profileId ?? turn.pins.profileId ?? '') ?? gateway.profiles.active()
      : undefined;
    return new BudgetExceeded({ ...runLimitWords(stop, profileName ?? profile?.name), code: 'budget_exhausted' }, stop);
  };

  const reserveCall = (turn: Turn, request: ChatRequest, meter = turn.meter, start?: RoleTarget): Reservation | undefined => {
    guardRecoveredSpend(turn);
    if (meter === undefined) return undefined;
    const reserved = meter.reserve(worstCaseOf(request, start));
    if (reserved.ok) {
      if (meter === turn.meter) emit({ type: 'budget', turnId: turn.id, spend: meter.spend(), limits: meter.limits });
      return reserved.value;
    }
    throw stopError(turn, request, reserved.error, start === undefined ? undefined : gateway.profiles.get(start.profileId)?.name);
  };


  /** How many model calls the turn may still make. */
  const callsLeft = (turn: Turn): number => ctx.maxModelCalls - turn.modelCalls;

  return { sessionLimits, hitOf, takeBase, touchedOf, usageOf, reachOf, holdToBudget, hold, guardRepeats, writesOf, spentSteps, syncSteps, guardRecoveredSpend, worstCaseOf, stopError, reserveCall, callsLeft };
}
