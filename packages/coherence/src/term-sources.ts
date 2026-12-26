/**
 * Resolving a defined term's declared definition position against the current body — [coherence.md §5.1](../../docs/architecture/coherence.md).
 *
 * A codex source's `from` is reported at extraction time and edits move the text, so the stored offset is trusted only when
 * the declared quote sits at it. A persisted quote must be non-empty: an empty quote verifies nothing, and the worker scan
 * carries its already-verified positions separately (below) rather than reusing this shape. A quote that occurs exactly
 * once in the body relocates its offset; anything else leaves the position unresolved, and the checks compare documents
 * only. This is the one resolver both the check and the worker scan projection call, so a direct scan and an app scan agree.
 */

export interface SourcePosition {
  readonly quote?: string;
  readonly from?: number;
  readonly to?: number;
}

/** The definition's offset in the current body, or undefined when the stored position fails and no unique exact quote relocates it. */
export function resolveDefinitionOffset(body: string, source: SourcePosition): number | undefined {
  const quote = source.quote ?? '';
  if (quote === '') return undefined;
  const from = source.from;
  if (typeof from === 'number' && Number.isInteger(from) && from >= 0 && from <= body.length && body.slice(from, from + quote.length) === quote) {
    return from;
  }
  const first = body.indexOf(quote);
  if (first === -1) return undefined;
  return body.indexOf(quote, first + 1) === -1 ? first : undefined;
}

/** One definition site as the worker scan verified it against the current body before projection. */
export interface VerifiedDefinitionSite {
  readonly docId: string;
  readonly offset?: number;
}

/** Worker-verified definition sites keyed by entry id, in the same order as the entry's `sources`. */
export type VerifiedDefinitionSites = ReadonlyMap<string, readonly VerifiedDefinitionSite[]>;
