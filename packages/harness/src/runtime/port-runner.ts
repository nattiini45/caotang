/**
 * Runs an injected port, the one kind of tool whose behaviour comes from outside this package. A port may dispatch bus commands before
 * it answers, and it is not trusted to answer well, so the harness does for it what the native path gets from `prepare`:
 *
 * - a throw becomes the bus's own `internal` refusal, naming the undo group the port's dispatches registered, because an error is data
 *   and not an exception (command-bus §7);
 * - a refusal after an earlier dispatch changed the project is annotated, so the caller is told the effects are in place and which group
 *   reverses them;
 * - a read's answer is measured against its cap, when nothing was written (`withinCap`).
 *
 * The call counts as applied whenever a dispatch reached an effect, so a replay of a call that wrote and then failed is answered from
 * the cache, and the port is not run a second time.
 */

import type { ActivityLog, AgentRisk, CommandError, CommandName, ExecutionOutcome, Result } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';

import type { AsyncToolPort, CallParams, PortContext, PortEntry, ToolCall, ToolOutcome, ToolPort, TurnContext } from '../types.js';
import { grantedBy } from './gate.js';
import { newPortTally, portSettled, portThrew, undoGroupOf, type PortTally, type Ran } from './outcomes.js';

type Dispatched = Result<ExecutionOutcome, CommandError>;

export interface PortRunnerDeps {
  readonly state: ProjectState;
  readonly log: ActivityLog;
  readonly clock: () => number;
  readonly readPolicy: () => string | undefined;
  readonly withheldFor: (tool: string) => ReadonlySet<string>;
  readonly dispatch: (name: CommandName, params: CallParams, turn: TurnContext, callId: string, inherit?: AgentRisk) => Dispatched;
  readonly dispatchAsync: (name: CommandName, params: CallParams, turn: TurnContext, callId: string) => Promise<Dispatched>;
}

export interface PortRunner {
  run(call: ToolCall, turn: TurnContext, entry: PortEntry, params: CallParams, port: ToolPort): Ran;
  /** An async port: the same context and the same settling, with the answer awaited. Only `callAsync` reaches it. */
  runAsync(call: ToolCall, turn: TurnContext, entry: PortEntry, params: CallParams, port: AsyncToolPort): Promise<Ran>;
}

export function createPortRunner({ state, log, clock, readPolicy, withheldFor, dispatch, dispatchAsync }: PortRunnerDeps): PortRunner {
  /** The context a port runs with. Its dispatches, effects and log rows are tallied into `tally`, which the settling reads. */
  const contextOf = (call: ToolCall, turn: TurnContext, tally: PortTally): PortContext => {
    const settle = (name: CommandName, result: Dispatched): Dispatched => {
      if (result.ok) tally.done.push({ name, outcome: result.value });
      // A refusal the bus made after its apply still names the group a capture was registered into.
      const registered = result.ok ? result.value.undoGroupId : undoGroupOf(result.error);
      if (result.ok || registered !== undefined) tally.effect = true;
      if (tally.group === undefined) tally.group = registered;
      return result;
    };
    const nextId = (): string => {
      tally.attempts += 1;
      return `${call.callId}:port:${tally.attempts}`;
    };
    const run = (name: CommandName, command: CallParams, inherit?: AgentRisk): Dispatched => settle(name, dispatch(name, command, turn, nextId(), inherit));
    const permission = grantedBy(turn);
    const history = call.name === 'session.history';
    const policy = history ? readPolicy() : undefined;
    return {
      state,
      turnId: turn.turnId,
      ...(policy === undefined ? {} : { readPolicy: policy }),
      ...(turn.sessionId === undefined ? {} : { sessionId: turn.sessionId }),
      ...(!history || turn.source === 'mcp' || turn.agentPath !== undefined || turn.sessionHistory === undefined ? {} : { sessionHistory: turn.sessionHistory }),
      dispatch: (name, command) => run(name, command),
      // A compound tool's own grant, inherited by the primitive it composes (command-bus §4).
      dispatchInherited: (name, command) => run(name, command, 'write-confirm'),
      dispatchAsync: async (name, command) => {
        const callId = nextId();
        return settle(name, await dispatchAsync(name, command, turn, callId));
      },
      ...(call.proposal === undefined ? {} : { proposal: call.proposal }),
      // The writer's approvals reach the port the way they reach the gate: none for an external caller.
      ...(permission === undefined ? {} : { permission }),
      ...(turn.signal === undefined ? {} : { signal: turn.signal }),
      withheld: withheldFor(call.name),
      ...(turn.contextOverrides === undefined ? {} : { contextOverrides: turn.contextOverrides }),
      // A change to held state outside the bus counts as an effect, so the answer is cached by callId and a replay is not run again
      // (command-bus §6). The port says so; the runtime cannot see the change.
      recordEffect: () => {
        tally.effect = true;
      },
      // The turn report's row for this call (coherence.md §9). Its source is the caller's, as a bus row's is.
      logRow: (summary) => {
        log.append({
          at: clock(),
          command: call.name,
          issuedBy: 'agent',
          turnId: turn.turnId,
          callId: call.callId,
          source: turn.source ?? 'native',
          affected: [],
          summary,
        });
      },
    };
  };

  return {
    run: (call, turn, entry, params, port) => {
      const tally = newPortTally();
      let outcome: ToolOutcome;
      try {
        outcome = port(params, contextOf(call, turn, tally));
      } catch (thrown) {
        return portThrew(call.name, tally, thrown);
      }
      return portSettled(call.name, entry.meta, tally, outcome);
    },
    runAsync: async (call, turn, entry, params, port) => {
      const tally = newPortTally();
      let outcome: ToolOutcome;
      try {
        outcome = await port(params, contextOf(call, turn, tally));
      } catch (thrown) {
        return portThrew(call.name, tally, thrown);
      }
      return portSettled(call.name, entry.meta, tally, outcome);
    },
  };
}
