/** status-cards — the live status of a card: call prefixes, card records, progress and refusal timing. Linked onto the loop context by `loop.ts`. */

import { type PlanStep } from '../../plan.js';
import type { CallParams, ToolCall } from '../../types.js';
import { advance, canAdvance, cardStatusTable, type EditableSteps, type StatusCard, type StatusState } from '../cards.js';
import { type WireProgress } from '@caotang/mcp-client';
import type { Turn } from './types.js';
import { PROGRESS_EVERY_MS } from './wording.js';
import type { LoopContext } from './context.js';
export interface StatusCardsApi {
  nextCallPrefix(turn: Turn, letter: string): string;
  cardFor(turn: Turn, id: string, tool: string, params: CallParams, state: StatusState): StatusCard;
  moveCard(turn: Turn, id: string, to: StatusState, detail?: { summary?: string; error?: string; mayHaveActed?: true }): void;
  progressTo(turn: Turn, call: ToolCall): ((progress: WireProgress) => void);
  refusedBeforeCard(turn: Turn, step: PlanStep, message: string): void;
  oneStep(step: PlanStep, index: number, proposal: unknown): EditableSteps;
}

export function createStatusCards(ctx: LoopContext): StatusCardsApi {
  const { emit, now, riskOf, trace, wireResult } = ctx;

  const nextCallPrefix = (turn: Turn, letter: string): string => {
    turn.seq += 1;
    return `${turn.id}:${letter}${turn.seq}`;
  };

  /**
   * The status card of one call, created or updated. A card keeps its id from the moment it is shown
   * as pending until it finishes, so the panel and the trace see one card per call.
   */
  const cardFor = (turn: Turn, id: string, tool: string, params: CallParams, state: StatusState): StatusCard => {
    const existing = turn.statusCards.find((card) => card.id === id);
    const status = existing?.status ?? state;
    // A call that is running from the start is stamped here, as a call that moves to running is stamped in `moveCard`.
    const startedAt = existing?.startedAt ?? (status === 'running' ? now() : undefined);
    const card: StatusCard = {
      id,
      turnId: turn.id,
      callId: id,
      tool,
      risk: riskOf(tool),
      status,
      args: params,
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(existing?.finishedAt === undefined ? {} : { finishedAt: existing.finishedAt }),
      ...(existing?.delegation === undefined ? {} : { delegation: existing.delegation }),
      ...(existing?.progress === undefined ? {} : { progress: existing.progress }),
      ...(existing?.mayHaveActed === undefined ? {} : { mayHaveActed: existing.mayHaveActed }),
    };
    if (existing === undefined) {
      turn.statusCards.push(card);
      emit({ type: 'card', turnId: turn.id, card });
      return card;
    }
    const index = turn.statusCards.indexOf(existing);
    turn.statusCards[index] = card;
    return card;
  };

  /** Moves a card to its next state and reports it. The transition is checked, so a card cannot skip one. */
  const moveCard = (turn: Turn, id: string, to: StatusState, detail: { summary?: string; error?: string; mayHaveActed?: true } = {}): void => {
    const card = turn.statusCards.find((entry) => entry.id === id);
    if (card === undefined) throw new Error(`status card ${id} does not exist`);
    trace({ kind: 'machine', at: now(), turnId: turn.id, machine: cardStatusTable.id, from: card.status, event: to, to: canAdvance(card.status, to) ? to : card.status });
    const next = advance(card, to, { ...detail, at: now() });
    turn.statusCards[turn.statusCards.indexOf(card)] = next;
    emit({ type: 'card', turnId: turn.id, card: next });
  };

  /**
   * Where a server's progress report on an external call goes: onto the call's running card (made now when the call has none yet), and into the
   * trace. It is the server's text and numbers, shown on the card as the server's words and never sent to the model. A burst of reports is shown
   * at most four times a second; the card keeps the last one it showed.
   */
  const progressTo = (turn: Turn, call: ToolCall): ((progress: WireProgress) => void) => {
    let shownAt = -Infinity;
    return (progress) => {
      const at = now();
      if (at - shownAt < PROGRESS_EVERY_MS) return;
      shownAt = at;
      const card = cardFor(turn, call.callId, call.name, call.params as CallParams, 'running');
      if (card.status !== 'running') return;
      const next: StatusCard = { ...card, progress };
      turn.statusCards[turn.statusCards.indexOf(card)] = next;
      emit({ type: 'card', turnId: turn.id, card: next });
      trace({
        kind: 'tool.progress',
        at,
        turnId: turn.id,
        callId: call.callId,
        progress: progress.progress,
        ...(progress.total === undefined ? {} : { total: progress.total }),
        ...(progress.message === undefined ? {} : { message: progress.message }),
      });
    };
  };

  /**
   * A step refused before any card was shown for it (agent-harness §8): a draft the loop refused, an external tool the turn has not
   * loaded, or a single write-auto step the preflight refused. Its status card is shown in the turn and failed, with the refusal in
   * the words the planner reads, so the refusal is a card as well as the planner's next request.
   */
  const refusedBeforeCard = (turn: Turn, step: PlanStep, message: string): void => {
    const id = nextCallPrefix(turn, 'x');
    cardFor(turn, id, step.tool, step.params, 'running');
    moveCard(turn, id, 'failed', { error: message });
    wireResult(turn, step, { ok: false, body: message });
  };


  /** One step as the plan a single-step card shows: the step, its index and the draft it carries. */
  const oneStep = (step: PlanStep, index: number, proposal: unknown): EditableSteps => ({
    steps: [step],
    origins: [index],
    proposals: [proposal],
    stale: [false],
    superseded: [],
    completed: [],
  });

  return { nextCallPrefix, cardFor, moveCard, progressTo, refusedBeforeCard, oneStep };
}
