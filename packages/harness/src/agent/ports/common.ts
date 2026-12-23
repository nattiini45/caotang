/**
 * The helpers the agent ports share: the two refusals every model-backed write port can give, the document and
 * mode lookups, one dispatch's effect as a tool value, the verify refusal, and resolving a batch of document refs.
 */

import { ok, type CommandError, type ExecutionOutcome, type Result } from '@caotang/bus';
import type { ProjectState } from '@caotang/store';

import { DOCUMENT, resolveNode } from '../../resolve.js';
import type { CallParams, ToolValue } from '../../types.js';
import { refusal } from '../../errors.js';

/** The refusal for a port that was called with nothing staged for it. `needs_input` is the code the ladder reads. */
export function nothingStaged(tool: string, what: string): CommandError {
  return refusal('invalid-params', `${tool} has no ${what} to apply: the agent drafts it before the step runs, and none was staged for this call`, {
    correctiveHint: `ask the agent to produce the ${what} again`,
    target: tool,
  });
}

/**
 * The refusal for a proposal the provider cut at its output limit (agent-harness §8). Cut text reaches
 * a port only through a plan-card apply the writer accepted with `acceptTruncated`, which strips `cut`
 * from the proposal before the step runs (loop.ts); a call that still carries `cut: true` is a direct
 * call without that acceptance — refuse it, name the cut, and write nothing. One rule for every
 * model-backed write port, so none of them can apply a truncated proposal.
 */
export function cutRefusal(tool: string, what: string): CommandError {
  return refusal('invalid-params', `this ${what} was cut off at the model’s output limit, so it cannot be applied as-is`, {
    correctiveHint: `retry the ${what}, or apply through the plan card with acceptTruncated to keep the cut text`,
    target: tool,
  });
}

/** The document a step's `doc` param names, resolved as every port and preflight here resolves it. */
export function docOf(state: ProjectState, params: CallParams) {
  return resolveNode(state, String(params['doc']), DOCUMENT, 'document', 'params.doc');
}

/** A draft's mode; `draft` when the step names none. */
export function modeOf(params: CallParams): string {
  return typeof params['mode'] === 'string' ? params['mode'] : 'draft';
}

/** What a run of writes changed: every affected node, and the undo group the first write opened. */
interface Written {
  readonly affected: ToolValue['affected'][number][];
  readonly undoGroupId?: string;
}

/** One dispatch's effect, as a tool value carries it. */
export function writtenBy(outcome: ExecutionOutcome): Written {
  return { affected: [...outcome.affected], ...(outcome.undoGroupId === undefined ? {} : { undoGroupId: outcome.undoGroupId }) };
}

/** Each item's write, in order, stopping at the first refusal. */
export function dispatchEach<T>(items: readonly T[], write: (item: T) => Result<ExecutionOutcome, CommandError>): Result<Written, CommandError> {
  const affected: ToolValue['affected'][number][] = [];
  let undoGroupId: string | undefined;
  for (const item of items) {
    const result = write(item);
    if (!result.ok) return result;
    affected.push(...result.value.affected);
    undoGroupId ??= result.value.undoGroupId;
  }
  return ok({ affected, ...(undoGroupId === undefined ? {} : { undoGroupId }) });
}

/** The verify refusal (agent-harness §7) of a write whose document does not hold what was written. */
export function notHeld(message: string, outcome: ExecutionOutcome): CommandError {
  return refusal('postcondition', `${message} The undo group is registered and intact, so this is reversible.`, {
    correctiveHint: 'undo this turn and report the mismatch to the user',
    details: outcome.undoGroupId === undefined ? {} : { undoGroupId: outcome.undoGroupId },
  });
}

/** A batch of document references resolved in order, with one refusal per index that did not resolve. */
export interface ResolvedDocuments {
  readonly nodes: { id: string; title: string }[];
  readonly failures: { target: string; error: CommandError }[];
}

/** Resolves each reference in `refs` to a document, naming a failed target under `key` by its index. */
export function resolveDocuments(state: ProjectState, refs: readonly string[], key: string): ResolvedDocuments {
  const nodes: { id: string; title: string }[] = [];
  const failures: { target: string; error: CommandError }[] = [];
  for (const [index, ref] of refs.entries()) {
    const node = resolveNode(state, ref, DOCUMENT, 'document', `${key}[${index}]`);
    if (!node.ok) failures.push({ target: `${key}[${index}]`, error: node.error });
    else nodes.push({ id: node.value.id, title: node.value.title });
  }
  return { nodes, failures };
}
