/** wire — the native tool-call wire: result bookkeeping, picture flushing, taint and reply reconciliation. Linked onto the loop context by `loop.ts`. */

import { type PlanStep } from '../../plan.js';
import { pictureViewMessage } from '../../tools/pictures.js';
import { type EditableSteps } from '../cards.js';
import { type TaintRef } from '@caotang/mcp-client';
import { modelResult } from '../untrusted.js';
import type { WireResult, Turn } from './types.js';
import { NOT_RUN } from './wording.js';
import type { LoopContext } from './context.js';
export interface WireApi {
  wireResult(turn: Turn, step: PlanStep, result: WireResult): void;
  flushPictures(turn: Turn): void;
  taint(turn: Turn, sources: readonly TaintRef[]): void;
  flushWire(turn: Turn): void;
  transferWire(turn: Turn, from: PlanStep, to: PlanStep): void;
  reconcileWire(turn: Turn, before: EditableSteps, after: EditableSteps): void;
}

export function createWire(ctx: LoopContext): WireApi {
  const { options, outsideOf } = ctx;

  /**
   * Records a step's outcome as the result its native call is answered with. The step is found by its
   * own object — an edited step is a new object, so `reconcileWire` re-binds edits before they run.
   * A step with no call (an app-built plan, or the JSON wire) records nothing.
   */
  const wireResult = (turn: Turn, step: PlanStep, result: WireResult): void => {
    const call = turn.wireSteps.get(step);
    if (call === undefined) return;
    const pending = turn.wireReplies.find((reply) => reply.calls.some((candidate) => candidate.id === call.id));
    pending?.results.set(call.id, result);
  };

  /** Sends the pictures a view held for this turn, once, after the tool results already pushed. */
  const flushPictures = (turn: Turn): void => {
    const images = options.pictureOutbox?.take(turn.id) ?? [];
    if (images.length > 0) turn.messages.push(pictureViewMessage(images));
  };

  /** Marks the turn as having taken in text from outside the project (agent-harness §4, "Tainted turns"), and remembers where from. */
  const taint = (turn: Turn, sources: readonly TaintRef[]): void => {
    if (sources.length === 0) return;
    turn.tainted = true;
    for (const source of sources) if (!turn.taintedBy.some((known) => known.label === source.label)) turn.taintedBy.push(source);
  };

  /**
   * The tool messages the next request carries, one per call the model made and has not yet heard back
   * for — every call is answered, so the model is never left guessing whether one ran. A call with no
   * recorded outcome is reported not run: its step was cancelled, declined or edited away. Any viewed
   * pictures follow all of those results in one user message: an image is valid on no tool message.
   */
  const flushWire = (turn: Turn): void => {
    for (const reply of turn.wireReplies) {
      for (const call of reply.calls) {
        const result = reply.results.get(call.id) ?? { ok: false, body: NOT_RUN };
        turn.messages.push({
          role: 'tool',
          toolCallId: call.id,
          content: modelResult({ tool: call.name, ok: result.ok, body: result.body }, turn.nonce, false, outsideOf),
          ...(result.ok ? {} : { isError: true }),
        });
      }
    }
    turn.wireReplies.length = 0;
    flushPictures(turn);
  };

  /** Gives a step the wire call of the one it replaced, when an edit or a retry made it a new object. */
  const transferWire = (turn: Turn, from: PlanStep, to: PlanStep): void => {
    if (turn.wireSteps.has(to)) return;
    const call = turn.wireSteps.get(from);
    if (call !== undefined) turn.wireSteps.set(to, call);
  };

  /**
   * Re-binds the wire calls of an editable plan after the writer decided its card: an edited step is a
   * new object, so its call follows it by its origin — the reply step it stands for — or its result
   * would be reported not run. Steps that kept their objects (moves, and steps no edit touched) are
   * already bound, and a dropped step keeps no binding: its call is reported not run.
   */
  const reconcileWire = (turn: Turn, before: EditableSteps, after: EditableSteps): void => {
    if (turn.wireSteps.size === 0) return;
    for (const [index, step] of after.steps.entries()) {
      if (turn.wireSteps.has(step)) continue;
      const prior = before.steps[before.origins.indexOf(after.origins[index] ?? index)];
      if (prior !== undefined) transferWire(turn, prior, step);
    }
  };

  return { wireResult, flushPictures, taint, flushWire, transferWire, reconcileWire };
}
