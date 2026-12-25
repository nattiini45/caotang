/**
 * §5.5 (D13): the foreshadowing pass's reading of Stage 1 spans. A span whose note begins with
 * `thread "<handle>":` for a handle listed for that document is the thread's finding directly — no contradiction pair
 * and no Stage 2 call. Every other span, including one whose handle the model invented, stays an ordinary span.
 */

import type { ExtractedSpan } from './parse.js';
import type { PromptThread } from './prompts.js';

/** A Stage 1 span that names a declared thread, with the declared thread it names. */
export interface ForeshadowingSpan {
  readonly span: ExtractedSpan;
  readonly thread: PromptThread;
}

/** The note prefix the Stage 1 prompt asks for: `thread "<handle>":`, with the handle in double quotes. */
const THREAD_NOTE = /^\s*thread\s+"([^"]+)"\s*:/i;

/**
 * The declared thread a span is a foreshadowing finding for: the note begins with `thread "<handle>":` and the handle
 * equals one listed for the span's document without regard to case. The match is against the listed handles only,
 * never against the note's prose, so an invented handle names nothing.
 */
export function foreshadowingOf(span: ExtractedSpan, threads: readonly PromptThread[]): PromptThread | undefined {
  const match = THREAD_NOTE.exec(span.note);
  const handle = match?.[1]?.trim().toLowerCase() ?? '';
  if (handle === '') return undefined;
  return threads.find((thread) => thread.id.toLowerCase() === handle);
}

/**
 * Splits a run's spans into the ones Stage 2 pairs (every span the foreshadowing pass did not take) and the
 * foreshadowing findings those spans name. `threadsFor` is the listed threads of a document, as its Stage 1 prompt showed them.
 */
export function splitForeshadowing(
  spans: readonly ExtractedSpan[],
  threadsFor: (docId: string) => readonly PromptThread[],
): { readonly pairSpans: ExtractedSpan[]; readonly foreshadowing: ForeshadowingSpan[] } {
  const pairSpans: ExtractedSpan[] = [];
  const foreshadowing: ForeshadowingSpan[] = [];
  for (const span of spans) {
    const thread = foreshadowingOf(span, threadsFor(span.docId));
    if (thread === undefined) pairSpans.push(span);
    else foreshadowing.push({ span, thread });
  }
  return { pairSpans, foreshadowing };
}
