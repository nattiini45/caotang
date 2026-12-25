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

/**
 * The note prefix the Stage 1 prompt asks for: `thread "<handle>" set up in "<setup title>":`, in double quotes.
 * Naming the setup scene as well keeps two scenes that use one handle apart.
 */
const THREAD_NOTE = /^\s*thread\s+"([^"]+)"\s+set\s+up\s+in\s+"([^"]+)"\s*:/i;

/**
 * The declared thread a span is a foreshadowing finding for: the span is a `timeline-plot` span, its note begins with
 * `thread "<handle>" set up in "<setup title>":`, and the handle and setup title equal one thread listed for the
 * span's document without regard to case. The match is against the listed threads only, never against the note's
 * prose, so an invented handle or a setup scene that lists no such thread names nothing.
 */
export function foreshadowingOf(span: ExtractedSpan, threads: readonly PromptThread[]): PromptThread | undefined {
  if (span.category !== 'timeline-plot') return undefined;
  const match = THREAD_NOTE.exec(span.note);
  const handle = match?.[1]?.trim().toLowerCase() ?? '';
  const setup = match?.[2]?.trim().toLowerCase() ?? '';
  if (handle === '' || setup === '') return undefined;
  return threads.find((thread) => thread.id.toLowerCase() === handle && thread.setupTitle.toLowerCase() === setup);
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
