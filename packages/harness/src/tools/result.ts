/**
 * How a tool's answer is wrapped. Every native tool's `finish` and every port returns the same
 * `ToolValue`: `data`, one `summary` line, the `affected` nodes, an optional `undoGroupId` when the
 * call wrote in one group, and optional `notes` when the answer cut or withheld something. The shape
 * was spelled out by hand in each tool; it is written here once, so a tool reads as its own logic
 * plus one call to these helpers.
 *
 * Pure: nothing here dispatches a command, writes, or reads the clock.
 */

import { ok, type CommandError, type ExecutionOutcome, type Result } from '@caotang/bus';

import { failure } from '../errors.js';
import type { CommandDone, PreparedCall, ToolValue } from '../types.js';

/** A read's prepared call: no commands, and the whole value computed up front. */
export function readOnly(value: ToolValue): PreparedCall {
  return { commands: [], finish: () => ok(value) };
}

/** The nodes a command reported as affected, or none when no command reported. */
export function affectedOf(outcome: ExecutionOutcome | undefined): ToolValue['affected'] {
  return outcome === undefined ? [] : [...outcome.affected];
}

/** The undo group an outcome belongs to, as the optional property an answer spreads in. */
export function undoOf(outcome: ExecutionOutcome | undefined): { readonly undoGroupId?: string } {
  return outcome?.undoGroupId === undefined ? {} : { undoGroupId: outcome.undoGroupId };
}

/** The notes property of an answer: absent when the tool has nothing to say aloud. */
export function notesOf(notes: readonly string[]): { readonly notes?: readonly string[] } {
  return notes.length === 0 ? {} : { notes };
}

/** A read's answer: data, one summary line, no affected nodes, and notes when the read said something aloud. */
export function readAnswer(data: Record<string, unknown>, summary: string, notes: readonly string[] = []): ToolValue {
  return { data, summary, affected: [], ...notesOf(notes) };
}

/** A write's answer: the same envelope, plus the nodes its command touched and the undo group it sits in. */
export function writeAnswer(
  outcome: ExecutionOutcome | undefined,
  data: Record<string, unknown>,
  summary: string,
  notes: readonly string[] = [],
): ToolValue {
  return { data, summary, affected: affectedOf(outcome), ...undoOf(outcome), ...notesOf(notes) };
}

/**
 * The outcome of the one command a prepared call dispatched, or the internal refusal for a call
 * whose command never reported. A `finish` that expected a command and got none is a defect in the
 * harness and not a caller's mistake, so the model is told to report it and not to retry.
 */
export function outcomeOf(done: readonly CommandDone[], tool: string): Result<ExecutionOutcome, CommandError> {
  const outcome = done[0]?.outcome;
  if (outcome === undefined) {
    return failure({ code: 'internal', message: `"${tool}" dispatched nothing`, correctiveHint: 'report this as a defect' });
  }
  return ok(outcome);
}
