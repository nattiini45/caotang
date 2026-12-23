/**
 * How an apply's call is checked against its brief before anything is written (agent-harness.md §3): the brief
 * names its node, mode, selection and revision, and the node must still hold the revision the brief read.
 */

import { ok, type CommandError, type Result } from '@caotang/bus';
import { resolveContainer } from '@caotang/dialogue';
import { getRevision, nodeById, type ProjectState } from '@caotang/store';

import { shotsApplyPreflight } from '../../agent/ports.js';
import { spanOf } from '../../agent/scene-task.js';
import { failure, invalidParams } from '../../errors.js';
import { DOCUMENT, resolveNode, withoutWithheld } from '../../resolve.js';
import type { CallParams } from '../../types.js';
import { BRIEF_TOOL, NO_NAMES, type BriefKind, type BriefLedger, type BriefRecord } from './ledger.js';
import { changedSinceBrief, offLimits, otherBrief, staleRefusal } from './refusals.js';

/** The node an apply names and the brief it stands on, once the ledger has agreed. */
interface Held {
  readonly record: BriefRecord;
  readonly node: { readonly id: string; readonly title: string };
}

type HeldTool = 'scene.apply' | 'dialogue.apply' | 'shots.apply';

/** How each first-load apply names its brief's node and words a stale brief. */
const HELD: Readonly<Record<HeldTool, { readonly kind: BriefKind; readonly noun: string; readonly stale: string; readonly hint: string }>> = {
  'scene.apply': { kind: 'scene', noun: 'item', stale: 'text written for it', hint: 'ask for a new brief with scene.brief, which is made from the text as it is now, and write from that' },
  'dialogue.apply': { kind: 'dialogue', noun: 'item', stale: 'text written for it', hint: 'ask for a new brief with dialogue.brief, which is made from the text as it is now, and write from that' },
  'shots.apply': { kind: 'shots', noun: 'scene', stale: 'shots planned for it', hint: 'ask for a new brief with shots.brief and plan from the scene as it is now' },
};

/**
 * Whether the apply's call stands on the brief it names: the ledger holds it, it is for this document or container, the same mode and
 * selection (for shots, the same derive arguments), and the text has not moved since. The document is named by its title, never by an
 * id. Shared by the port, which runs it at the accept, and by the server's check, which runs it before the host is asked.
 */
export function heldBrief(ledger: BriefLedger, tool: HeldTool, params: CallParams, state: ProjectState, withheld: ReadonlySet<string> = NO_NAMES): Result<Held, CommandError> {
  const { kind, noun, stale, hint } = HELD[tool];
  const recalled = ledger.recall(String(params['briefId']), kind);
  if (!recalled.ok) return recalled;
  const { value: record } = recalled;
  const resolved = kind === 'dialogue' ? resolveContainerNode(state, String(params['doc'])) : resolveNode(state, String(params['doc']), DOCUMENT, 'document', 'params.doc');
  // A title that several nodes answer to lists them, and the ones a read rule withholds are not named.
  if (!resolved.ok) return failure(withoutWithheld(resolved.error, withheld));
  const node = resolved.value;
  // A node a read rule withholds is never named, however the call reached it. The server's check leaves it to the gate, whose deny says
  // only that a part of the project is off limits (`briefRefusal`).
  if (withheld.has(node.id)) return failure(offLimits('params.doc'));
  const now = nodeById(state, record.focus);
  const focus = now !== undefined && !withheld.has(now.id) ? now : undefined;
  if (node.id !== record.focus) {
    return failure(
      invalidParams(`briefId "${record.id}" was made for "${focus?.title ?? `another ${noun}`}", and this call names "${node.title}", so nothing was written`, `apply it to "${focus?.title ?? `the ${noun} of the brief`}", or ask for a brief of "${node.title}" with ${BRIEF_TOOL[kind]}`, 'params.doc'),
    );
  }
  if (record.mode !== undefined) {
    const mode = typeof params['mode'] === 'string' ? params['mode'] : 'draft';
    if (mode !== record.mode) {
      return failure(
        invalidParams(`briefId "${record.id}" was made for mode ${record.mode}, and this call says ${mode}, so nothing was written`, `use the mode in the brief's applyWith, or ask for a new brief in mode ${mode}`, 'params.mode'),
      );
    }
    const selection = spanOf(params['selection']);
    if (mode === 'rewrite_selection' && (selection?.from !== record.selection?.from || selection?.to !== record.selection?.to || selection?.exact !== record.selection?.exact)) {
      return failure(
        invalidParams(`briefId "${record.id}" was made for another selection of "${node.title}", so nothing was written`, `use the selection in the brief's applyWith, or ask for a new brief of this selection`, 'params.selection'),
      );
    }
  }
  if (getRevision(state, node.id) !== record.revision) return failure(changedSinceBrief([node.title], stale, hint));
  if (kind === 'shots' && shotsVariant(params) !== record.variant) return failure(otherBrief(record, 'with different derive arguments'));
  return ok({ record, node });
}

/** A dialogue container by title or id, as the dialogue tools resolve it. */
function resolveContainerNode(state: ProjectState, ref: string): Result<{ id: string; title: string }, CommandError> {
  const resolved = resolveContainer(state, ref);
  return resolved.ok ? ok({ id: resolved.node.id, title: resolved.node.title }) : failure(resolved.error);
}

/**
 * The refusal an apply would get from its brief, or `undefined`: a call that is not an apply, or has no briefId and document to read, is
 * the tool's schema check to refuse. The server asks it before it asks the host, and before the placement checks, so a brief that has
 * gone stale is told so and not told about the Ink it no longer fits.
 */
export function briefRefusal(ledger: BriefLedger, tool: string, params: CallParams, state: ProjectState, withheld?: ReadonlySet<string>): CommandError | undefined {
  if (!Object.hasOwn(HELD, tool) || typeof params['briefId'] !== 'string' || typeof params['doc'] !== 'string') return undefined;
  const held = heldBrief(ledger, tool as HeldTool, params, state, withheld);
  // A call aimed at a withheld node is the gate's to refuse, in the words every other tool's deny uses.
  if (tool !== 'shots.apply' || !held.ok) return staleRefusal(held);
  return shotsApplyPreflight({ ...params, doc: held.value.node.id }, state);
}


/** The derive shape a shots brief is made for: its granularity and its style note. */
export function shotsShape(params: CallParams): { readonly granularity: 'full-coverage' | 'key-shots'; readonly styleNote?: string } {
  const granularity = params['granularity'] === 'full-coverage' ? 'full-coverage' : 'key-shots';
  const styleNote = typeof params['styleNote'] === 'string' && params['styleNote'] !== '' ? params['styleNote'] : undefined;
  return { granularity, ...(styleNote === undefined ? {} : { styleNote }) };
}

export const shotsVariant = (params: CallParams): string => JSON.stringify(shotsShape(params));
