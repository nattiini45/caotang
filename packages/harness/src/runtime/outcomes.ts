/**
 * How a call's answer is settled once it has run (runtime.ts): a read measured against its cap, a refusal after earlier effects
 * annotated with them, a port that threw turned into the bus's own `internal` refusal, and a macro's plan run told as one call.
 */

import { err, ok, type CommandError } from '@caotang/bus';
import { messageOf } from '@caotang/ids';

import { invalidParams, limitExceeded, refusal } from '../errors.js';
import type { ToolMetadata } from '../metadata.js';
import type { PlanOutcome } from '../plan.js';
import { fitsCap } from '../tokens.js';
import type { CommandDone, MacroEntry, ToolOutcome } from '../types.js';

/** A call's answer, and whether it reached an effect (which is when the replay cache records it). */
export interface Ran {
  readonly outcome: ToolOutcome;
  readonly applied: boolean;
}

/** An answer that reached no effect: a refusal before anything ran. */
export const unapplied = (error: CommandError): Ran => ({ outcome: err(error), applied: false });

/** What one port call's dispatches did, tallied as the port runs (see `portContextOf`). */
export interface PortTally {
  done: CommandDone[];
  group?: string;
  effect: boolean;
  attempts: number;
}

export const newPortTally = (): PortTally => ({ done: [], effect: false, attempts: 0 });

/** What a call did before a refusal, so the refusal can say where the project stands. */
interface Earlier {
  /** The commands that completed, in order. */
  readonly done: readonly CommandDone[];
  /** The undo group the earlier effects are registered in, when there are any. */
  readonly group?: string;
  /** How many commands the call runs in all. A port does not say, so it is left out. */
  readonly total?: number;
}

/** The undo group the first completed command registered into, if one did. */
export function groupOf(done: readonly CommandDone[]): string | undefined {
  return done.find((entry) => entry.outcome.undoGroupId !== undefined)?.outcome.undoGroupId;
}

/** The undo group a refusal names, when the bus registered one before it refused (command-bus §7). */
export function undoGroupOf(error: CommandError): string | undefined {
  const group = error.details?.['undoGroupId'];
  return typeof group === 'string' ? group : undefined;
}

/**
 * The read-side safety net: a read's answer that is still over its cap after the
 * tool has done its own fitting is refused rather than returned. It applies to a
 * native read and to an injected read port alike. Writes are not measured here.
 * Their answers are bounded by their batch limits and their previews, and a refusal
 * after a write would misreport an effect that already happened.
 */
export function withinCap(meta: ToolMetadata, outcome: ToolOutcome): ToolOutcome {
  if (!outcome.ok || fitsCap(outcome.value.data, meta.response_token_cap)) return outcome;
  return err(
    limitExceeded(
      `${meta.name}'s answer is over its ${meta.response_token_cap}-token cap, so it was not returned. Ask for less at a time: a smaller root, range or subset.`,
      'narrow the request and call again',
      meta.name,
    ),
  );
}

/**
 * A refusal after some commands ran. The earlier effects are in place, so the
 * message says so, and names the group that reverses them. A refusal before any
 * effect is returned unchanged, because nothing needs saying.
 */
export function annotate(error: CommandError, name: string, earlier: Earlier): CommandError {
  const { done, group, total } = earlier;
  if (done.length === 0 && group === undefined) return error;
  const undo = group === undefined ? '' : ` and registered in undo group ${group}`;
  const said =
    done.length === 0
      ? `"${name}" changed the project before this one was refused${undo}.`
      : `"${name}" ran ${done.length}${total === undefined ? '' : ` of its ${total}`} ${done.length === 1 && total === undefined ? 'command' : 'commands'} before this one was refused, so those earlier effects are in place${undo}.`;
  return {
    ...error,
    message: `${said} ${error.message}`,
    details: {
      ...(error.details ?? {}),
      ...(done.length === 0 ? {} : { completedCommands: done.map((entry) => entry.name) }),
      ...(group === undefined ? {} : { undoGroupId: group }),
    },
  };
}

/** A port that threw: the bus's `internal` refusal, saying what its dispatches did before it threw (command-bus §7). */
export function portThrew(name: string, tally: PortTally, thrown: unknown): Ran {
  const where = !tally.effect
    ? 'Nothing was written.'
    : tally.group === undefined
      ? 'What it dispatched before throwing is in place.'
      : `What it dispatched before throwing is registered for undo as ${tally.group}, and nothing else was written.`;
  return {
    outcome: err(
      refusal('internal', `"${name}" threw before it answered: ${messageOf(thrown)}. ${where}`, {
        target: name,
        correctiveHint:
          'this is a defect in the port, not a refusal the harness made — inspect the project before retrying, because the call may already have written part of its effect',
        ...(tally.group === undefined ? {} : { details: { undoGroupId: tally.group } }),
      }),
    ),
    applied: tally.effect,
  };
}

/** A port's answer, settled as every port's is: a refusal names the effects before it, and a read is measured against its cap. */
export function portSettled(name: string, meta: ToolMetadata, tally: PortTally, outcome: ToolOutcome): Ran {
  if (!outcome.ok) {
    const earlier: Earlier = { done: tally.done, ...(tally.group === undefined ? {} : { group: tally.group }) };
    return { outcome: err(annotate(outcome.error, name, earlier)), applied: tally.effect };
  }
  return { outcome: meta.risk === 'read' && !tally.effect ? withinCap(meta, outcome) : outcome, applied: tally.effect };
}

/** A native call's refusal at its command `index`: the commands before it ran, and the refusal says so. */
export function commandRefused(error: CommandError, name: string, done: readonly CommandDone[], total: number): Ran {
  return { outcome: err(annotate(error, name, { done, group: groupOf(done), total })), applied: done.length > 0 };
}

/** A macro run's answer: the applied plan's value, or the refusal with what ran before it named, as a port's refusal does. */
export function settleMacro(callName: string, entry: MacroEntry, outcome: PlanOutcome): Ran {
  const name = entry.macro.name;
  if (outcome.status === 'refused') {
    const first = outcome.preflight.steps.find((step) => step.status === 'refused' && step.error !== undefined)?.error;
    return unapplied(
      first ?? invalidParams(`The macro “${name}” cannot run: its steps did not pass the preflight`, 'edit the macro, or run its steps one at a time to see which refuses', 'steps'),
    );
  }
  const applied = outcome.undoGroupId !== undefined;
  if (outcome.status === 'applied') {
    const value = ok({
      data: {
        status: 'applied',
        steps: outcome.steps.map((step) => ({ tool: step.tool, expect: step.expect, summary: step.value.summary })),
      },
      summary:
        outcome.steps.length === 1
          ? `The macro “${name}” ran: its step applied.`
          : `The macro “${name}” ran: its ${outcome.steps.length} steps applied.`,
      affected: outcome.steps.flatMap((step) => step.value.affected),
      ...(outcome.undoGroupId === undefined ? {} : { undoGroupId: outcome.undoGroupId }),
    });
    return { outcome: entry.meta.risk === 'read' && !applied ? withinCap(entry.meta, value) : value, applied };
  }
  if (outcome.status === 'stopped') {
    return {
      outcome: err(
        refusal('internal', `The macro “${name}” was stopped before step ${outcome.stoppedAt + 1}: ${outcome.completed.length} of its steps ran and are in place${outcome.undoGroupId === undefined ? '' : `, registered for undo as ${outcome.undoGroupId}`}.`, {
          target: callName,
          correctiveHint: 'inspect the project before retrying: the steps that ran are not run twice, but they are not undone either',
        }),
      ),
      applied,
    };
  }
  // A failed step: the macro's answer is the step's own refusal. What ran before it is in place, and the caller is told
  // so by the error's undo group, as a plan run's failure already carries it.
  return { outcome: err(outcome.error), applied };
}
