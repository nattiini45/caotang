/**
 * §5.5 (D13): the foreshadowing pass's reading of Stage 1 spans. A `timeline-plot` span whose note begins with
 * `thread <reference>:` for a declaration reference listed for that document is the thread's finding directly — no
 * contradiction pair and no Stage 2 call. Every other span, including one whose reference the model invented, stays an
 * ordinary span.
 */

import type { ExtractedSpan } from './parse.js';
import type { PromptThread } from './prompts.js';

/** A Stage 1 span that names a declared thread, with the declared thread it names. */
export interface ForeshadowingSpan {
  readonly span: ExtractedSpan;
  readonly thread: PromptThread;
}

/**
 * The note prefix the Stage 1 prompt asks for: `thread <reference>:`. The reference is the declaration's own id
 * (the setup document id and the thread's place in its scene's list), so it holds no quotes and no title or handle
 * can break the match; the handle and the title stay display text in the prompt.
 */
const THREAD_NOTE = /^\s*thread\s+([^\s:]+)\s*:/i;

/**
 * The declared thread a span is a foreshadowing finding for: the span is a `timeline-plot` span, its note begins with
 * `thread <reference>:`, and the reference is one listed for the span's document. The match is against the listed
 * references only — never against the note's prose, a handle or a title — so an invented reference names nothing.
 */
export function foreshadowingOf(span: ExtractedSpan, threads: readonly PromptThread[]): PromptThread | undefined {
  if (span.category !== 'timeline-plot') return undefined;
  const match = THREAD_NOTE.exec(span.note);
  const ref = match?.[1] ?? '';
  if (ref === '') return undefined;
  const wanted = ref.toLowerCase();
  const matches = threads.filter((thread) => thread.ref.toLowerCase() === wanted);
  return matches.length === 1 ? matches[0] : undefined;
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
