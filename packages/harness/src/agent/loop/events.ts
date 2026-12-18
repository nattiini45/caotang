/** events — what the loop reports as it runs: hook runs, trace rows, card records and turn phase moves. Linked onto the loop context by `loop.ts`. */

import { type HookRun } from '../../hooks.js';
import { canMove } from '@caotang/machine';
import { turnPhaseTable } from '../turn-machine.js';
import { type CardRecord, type TraceEntry, type TurnPhase } from '../events.js';
import type { Turn } from './types.js';
import type { LoopContext } from './context.js';
export interface EventsApi {
  flushHooks(turn: Turn, continuation?: HookRun): void;
  pushRow(turn: Turn, row: TraceEntry, body?: unknown): void;
  pushCard(turn: Turn, card: CardRecord): void;
  phase(turn: Turn, to: TurnPhase): void;
}

export function createEvents(ctx: LoopContext): EventsApi {
  const { emit, harness, hasSink, now, riskOf, trace } = ctx;

  /** Drains what the writer's hooks said on this turn's calls into its report, its event stream and its trace (hooks.md §7). */
  const flushHooks = (turn: Turn, continuation?: HookRun): void => {
    const runs = harness.takeHookRuns(turn.id);
    for (const run of continuation === undefined ? runs : [...runs, continuation]) {
      turn.hooks.push(run);
      emit({ type: 'hook', turnId: turn.id, run });
      const said = run.decision.action === 'allow' ? '' : run.decision.action === 'context' ? run.decision.text : run.decision.reason;
      if (run.decision.action === 'allow') continue;
      trace({
        kind: 'hook',
        at: now(),
        turnId: turn.id,
        hookId: run.hookId,
        name: run.name,
        event: run.event,
        tool: run.tool,
        ...(run.callId === undefined ? {} : { callId: run.callId }),
        action: run.decision.action,
        text: said,
        ms: run.ms,
        ...(run.failed === undefined ? {} : { failed: run.failed }),
      });
    }
  };

  /**
   * Adds a call's row to the turn's trace and tells the trace sink the call and the result the model is handed back: the same
   * value that goes into the results message or the native tool message. A call a delegated agent made has no body here.
   */
  const pushRow = (turn: Turn, row: TraceEntry, body?: unknown): void => {
    flushHooks(turn);
    turn.trace.push(row);
    if (!hasSink()) return;
    const finishedAt = now();
    const startedAt = turn.statusCards.find((card) => card.id === row.callId)?.startedAt;
    trace({ kind: 'tool.call', at: startedAt ?? finishedAt, turnId: turn.id, callId: row.callId, tool: row.tool, risk: riskOf(row.tool), ...(row.agentPath === undefined ? {} : { agentPath: row.agentPath }), params: row.params });
    trace({
      kind: 'tool.result',
      at: finishedAt,
      turnId: turn.id,
      callId: row.callId,
      outcome: row.outcome,
      ...(row.code === undefined ? {} : { code: row.code }),
      ...(startedAt === undefined ? {} : { startedAt }),
      finishedAt,
      ...(body === undefined ? {} : { body }),
    });
  };

  /** Adds a card decision to the turn's report, and to the trace. */
  const pushCard = (turn: Turn, card: CardRecord): void => {
    turn.cards.push(card);
    trace({ kind: 'card', at: now(), turnId: turn.id, card });
  };


  function phase(turn: Turn, to: TurnPhase): void {
    const from = turn.phase;
    if (!canMove(turnPhaseTable, from, to)) throw new Error(`turn ${turn.id} cannot move from ${from} to ${to}`);
    turn.phase = to;
    trace({ kind: 'machine', at: now(), turnId: turn.id, machine: turnPhaseTable.id, from, event: to, to });
    emit({ type: 'turn', turnId: turn.id, phase: to, ...(to === 'started' ? { mode: turn.mode } : {}) });
  }

  return { flushHooks, pushRow, pushCard, phase };
}
