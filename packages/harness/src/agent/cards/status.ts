/**
 * The status card of a tool call (agent-harness §8) and the panel's grouping of consecutive calls.
 *
 * This module owns the card's shape, its lifecycle table (`card.status`, a registered state machine: its id and rows are
 * checked against docs/architecture/state-machines.tables.md) and the transition helpers the loop and the panel share.
 * Nothing here renders; a card is a value, and a change to it is a new value.
 */

import type { WireProgress } from '@caotang/mcp-client';
import { canMove, type Machine, type MachineTable } from '@caotang/machine';

import type { SubagentName } from '../../tools/delegate.js';
import type { CallParams } from '../../types.js';
import type { TraceEntry } from '../events.js';

/** pending-approval → running → done | failed, or pending-approval → cancelled (agent-harness §8). */
export type StatusState = 'pending-approval' | 'running' | 'done' | 'cancelled' | 'failed';

/**
 * What a delegated agent's call shows beside the generic card (agent-harness §8): the agent, the model calls reserved for it, how it
 * ended, its notes once it has finished, and its own trace rows as they happen. No new card kind: it rides on the `agent.delegate` call's card.
 */
export interface DelegationView {
  readonly agent: SubagentName;
  readonly agentPath: string;
  /** The model calls the turn reserved for the agent. */
  readonly reserved: number;
  /** `running` until the agent answers; then how it ended. */
  readonly outcome: 'running' | 'done' | 'partial' | 'failed';
  /** The agent's notes, once it has finished: what the planner reads of its work. */
  readonly result?: string;
  /** How many steps the agent proposed. */
  readonly proposed?: number;
  /** The agent's own tool rows, in order (`TraceEntry.agentPath` is this card's). */
  readonly trace: readonly TraceEntry[];
}

export interface StatusCard {
  readonly id: string;
  readonly turnId: string;
  readonly callId: string;
  readonly tool: string;
  readonly risk: string;
  readonly status: StatusState;
  readonly args: CallParams;
  /** What the call did, once it is done: the tool's one-line summary. */
  readonly summary?: string;
  /** Why it failed or was refused, once it has: the model-facing message. */
  readonly error?: string;
  /** When the call started running, in epoch milliseconds. Display only: the panel's elapsed timer (agent-harness §8). */
  readonly startedAt?: number;
  /** When the call reached done, failed or cancelled, in epoch milliseconds. Display only. */
  readonly finishedAt?: number;
  /** Set on an `agent.delegate` call's card (agent-harness §8). */
  readonly delegation?: DelegationView;
  /**
   * The last progress report of a running external call: a bar when it has a `total`, a counter when it has not, and the server's own words in
   * `message`, cut to 200 characters. Display only: it is never sent to the model, and it is gone once the card finishes.
   */
  readonly progress?: WireProgress;
  /**
   * Set on a card of an external call that was sent and then timed out or was cancelled: the server may already have done part of the
   * work, and Caotang can neither tell nor undo it. The step's rewind menu says so (agent-harness §8).
   */
  readonly mayHaveActed?: true;
}

export type CardStatus = { [K in StatusState]: { readonly kind: K } }[StatusState];
export type CardStatusEvent = { [K in StatusState]: { readonly type: K } }[StatusState];

export const cardStatusTable: MachineTable<CardStatus, CardStatusEvent> = {
  id: 'card.status', initial: 'pending-approval', final: ['done', 'cancelled', 'failed'],
  on: {
    'pending-approval': { running: ['running'], cancelled: ['cancelled'] },
    running: { done: ['done'], failed: ['failed'] },
    done: {}, cancelled: {}, failed: {},
  },
};

export const cardStatusMachine: Machine<CardStatus, CardStatusEvent> = {
  table: cardStatusTable,
  step: (state, event) => canMove(cardStatusTable, state.kind, event.type) ? { kind: event.type } : state,
};

/** Whether a card may move from one state to another. A card never moves backwards or out of a final state. */
export function canAdvance(from: StatusState, to: StatusState): boolean {
  return canMove(cardStatusTable, from, to);
}

/** A card in its next state. An illegal move is a defect in the caller, so it throws rather than returning a value. */
export function advance(
  card: StatusCard,
  to: StatusState,
  detail: { readonly summary?: string; readonly error?: string; readonly at?: number; readonly mayHaveActed?: true } = {},
): StatusCard {
  if (!canAdvance(card.status, to)) {
    throw new Error(`status card ${card.id} cannot move from ${card.status} to ${to}`);
  }
  const finished = to === 'done' || to === 'failed' || to === 'cancelled';
  const { progress: _running, ...rest } = card;
  return {
    ...(finished ? rest : card),
    status: to,
    ...(detail.summary === undefined ? {} : { summary: detail.summary }),
    ...(detail.error === undefined ? {} : { error: detail.error }),
    ...(detail.mayHaveActed === undefined ? {} : { mayHaveActed: true as const }),
    ...(to === 'running' && card.startedAt === undefined && detail.at !== undefined ? { startedAt: detail.at } : {}),
    ...(finished && detail.at !== undefined ? { finishedAt: detail.at } : {}),
  };
}

/** One row of the panel: a single card, or a run of consecutive calls grouped in one container. */
export type CardItem =
  | { readonly kind: 'card'; readonly card: StatusCard }
  | { readonly kind: 'group'; readonly turnId: string; readonly cards: readonly StatusCard[]; readonly expanded: boolean };

/**
 * Consecutive calls of one turn share a container (agent-harness §8). It is open while any of its
 * calls is still pending or running, which is the auto-expand, and it closes when they have all
 * finished, which is the collapse. A single call is shown on its own.
 */
export function groupCards(cards: readonly StatusCard[]): readonly CardItem[] {
  const items: CardItem[] = [];
  let run: StatusCard[] = [];
  const flush = (): void => {
    if (run.length === 0) return;
    if (run.length === 1) items.push({ kind: 'card', card: run[0] as StatusCard });
    else {
      const open = run.some((card) => card.status === 'running' || card.status === 'pending-approval');
      items.push({ kind: 'group', turnId: (run[0] as StatusCard).turnId, cards: [...run], expanded: open });
    }
    run = [];
  };
  for (const card of cards) {
    const last = run[run.length - 1];
    if (last !== undefined && last.turnId !== card.turnId) flush();
    run.push(card);
  }
  flush();
  return items;
}
