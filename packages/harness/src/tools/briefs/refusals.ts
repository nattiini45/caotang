/**
 * The refusals a brief and an apply share (agent-harness.md §3): an off-limits node, a brief used with other
 * arguments than it was made from, a document or context that moved since, a missing reply, and the briefId param.
 */

// i18n: model-facing

import type { CommandError, Result } from '@caotang/bus';

import { invalidParams, refusal } from '../../errors.js';
import { param } from '../../schema.js';
import type { BriefRecord } from './ledger.js';

/** The refusal for a node a read rule withholds: it names nothing. */
export function offLimits(target: string): CommandError {
  return refusal('permission-denied', 'a part of the project is off limits to the agent, so nothing was written', { target });
}

/** The refusal for a brief used with other arguments than it was made from: `how` is "for another …" or "with …". */
export function otherBrief(record: BriefRecord, how: string): CommandError {
  return invalidParams(`briefId "${record.id}" was made ${how}, so nothing was written`, 'use the arguments in the brief’s applyWith, or ask for a new brief', 'params');
}

/** The refusal for documents whose revision moved since the brief, named by their titles. */
export function changedSinceBrief(titles: readonly string[], what: string, correctiveHint: string): CommandError {
  const named = titles.map((title) => `"${title}"`).join(', ');
  return refusal('revision-conflict', `${named} ${titles.length === 1 ? 'has' : 'have'} changed since the brief, so the ${what} may no longer fit, and nothing was written`, { correctiveHint, target: 'params.briefId' });
}

/** The refusal for a brief whose assembled context is no longer what the project assembles. */
export function contextChanged(context: string, kind: string, what: string, correctiveHint: string): CommandError {
  return refusal('revision-conflict', `the ${context} the ${kind} brief assembled has changed since the brief, so the ${what} may no longer fit, and nothing was written`, { correctiveHint, target: 'params.briefId' });
}

/** The refusal for an apply with no reply to read. */
export function needsReply(tool: string, correctiveHint: string): CommandError {
  return invalidParams(`${tool} needs its reply field, so nothing was written`, correctiveHint, 'params.reply');
}

/** A check's answer to the server's pre-confirmation question: none on a pass, and none for a withheld node, which the gate refuses. */
export function staleRefusal(checked: Result<unknown, CommandError>): CommandError | undefined {
  return checked.ok || checked.error.code === 'permission-denied' ? undefined : checked.error;
}


/** The briefId param of an extension apply: `source` names what moving invalidates it. */
export function briefIdParam(source: string) {
  return param.string(`The briefId the brief returned; it expires after 30 minutes or when ${source} changes.`, { nonBlank: true });
}
