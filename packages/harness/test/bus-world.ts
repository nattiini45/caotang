/**
 * A project on the shipped bus, with nothing mocked: the store's real command registry, an undo store that dispatches through
 * the same bus, and the bus context a tool's prepared commands run in. A test drives a tool beneath its registry row the way
 * the runtime does: `prepare`, then every prepared command through the bus, then `finish`.
 */

import {
  createActivityLog,
  createIdempotencyCache,
  createUndoStore,
  createViewState,
  execute,
  type BusContext,
  type Command,
  type CommandError,
  type CommandName,
  type ExecutionOutcome,
  type PermissionContext,
  type Result,
  type UndoStore,
} from '@caotang/bus';
import { createProjectCommandRegistry, type ProjectState } from '@caotang/store';

import type { CallParams, CommandDone, PreparedCall, ToolValue } from '../src/types.js';
import { clock as fixtureClock, makeState } from './fixtures.js';

export interface World {
  readonly state: ProjectState;
  readonly registry: ReturnType<typeof createProjectCommandRegistry>;
  readonly undo: UndoStore;
  readonly bus: (permission?: PermissionContext) => BusContext<ProjectState>;
}

/** The bus over a project. Default: the fixture project and the fixture clock. */
export function busWorld(state: ProjectState = makeState(), clock: { now(): number } = fixtureClock): World {
  const registry = createProjectCommandRegistry({ clock });
  const log = createActivityLog();
  const idempotency = createIdempotencyCache();
  const view = createViewState();
  const undo = createUndoStore({ dispatch: (command) => execute(command, bus(), registry) });
  function bus(permission?: PermissionContext): BusContext<ProjectState> {
    return {
      state,
      view,
      read: () => state,
      ...(permission === undefined ? {} : { permission }),
      undo,
      log,
      idempotency,
      notify: () => undefined,
    };
  }
  return { state, registry, undo, bus };
}

let sequence = 0;

/** A fresh id under a prefix, unique across the test file. */
export const next = (prefix: string): string => {
  sequence += 1;
  return `${prefix}-${sequence}`;
};

/** An agent's command in a turn and call. */
export function agentCommand(name: CommandName, params: CallParams, turnId: string, callId: string): Command {
  return { id: next('cmd'), name, params, issuedBy: 'agent', turnId, callId, createdAt: 1_000 };
}

/** One bus command straight at the registry, the way a fixture sets a project up. */
export function runCommand(w: World, name: CommandName, params: Record<string, unknown>): Result<ExecutionOutcome, CommandError> {
  return execute(agentCommand(name, params, next('turn'), next('call')), w.bus(), w.registry);
}

export function good<T>(result: Result<T, CommandError>): T {
  if (!result.ok) throw new Error(`refused: ${result.error.code}: ${result.error.message}`);
  return result.value;
}

export function refused<T>(result: Result<T, CommandError>): CommandError {
  if (result.ok) throw new Error('expected a refusal');
  return result.error;
}

/** The writer confirmed the card, the flow fact a write-confirm command needs (command-bus §4). */
export const CONFIRMED: PermissionContext = { confirmed: true };

/** Dispatches one prepared call's commands through the bus, in order, and finishes. */
export function dispatchPrepared(w: World, prepared: PreparedCall, permission: PermissionContext = CONFIRMED): Result<ToolValue, CommandError> {
  const turnId = next('turn');
  const callId = next('call');
  const done: CommandDone[] = [];
  for (const [index, step] of prepared.commands.entries()) {
    const params = typeof step.params === 'function' ? step.params(done) : step.params;
    const result = execute(agentCommand(step.name, params, turnId, `${callId}:${index}`), w.bus(permission), w.registry);
    if (!result.ok) return result;
    done.push({ name: step.name, outcome: result.value });
  }
  return prepared.finish(done);
}

/** Undoes the newest undo group, and throws when there is none or the undo is refused. */
export function undoLast(w: World): void {
  const last = w.undo.groups().at(-1);
  if (last === undefined) throw new Error('nothing to undo');
  const result = w.undo.undo(last.id);
  if (!result.ok) throw new Error(`undo refused: ${result.error.message}`);
}
