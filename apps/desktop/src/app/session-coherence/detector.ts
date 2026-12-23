/**
 * The mention counter a deterministic scan runs over one document body: the codex's own detector, with the spellings the body
 * adds (a screenplay's cue names), counted here because a scan keeps no per-document cache. Part of the session's findings
 * (session-coherence.ts); the class lives in findings.ts and the shapes in types.ts.
 */
import { compileCodex, countMentions, type DocumentTerm } from '@caotang/codex';
import type { CodexEntry } from '@caotang/store';

/**
 * The mention counts of one body against the codex, for a scan: the codex's own detector, run over the text, with the spellings
 * the body adds (a screenplay's cue names). A scan has no per-document cache of its own, so it counts here.
 */
export function countInEntries(body: string, entries: readonly CodexEntry[], terms: readonly DocumentTerm[] = []): ReadonlyMap<string, number> {
  return countMentions(body, compileCodex(entries), terms);
}
