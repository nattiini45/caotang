/**
 * Resolving a defined term's declared definition position against the current body — [coherence.md §5.1](../../docs/architecture/coherence.md).
 *
 * A codex source's `from` is reported at extraction time and edits move the text, so the stored offset is trusted only when
 * the declared quote still sits at it. Otherwise a quote that occurs exactly once in the body relocates it; anything else
 * leaves the position unresolved, and the checks compare documents only. This is the one resolver both the check and the
 * worker scan projection call, so a direct scan and an app scan agree.
 */

export interface SourcePosition {
  readonly quote?: string;
  readonly from?: number;
  readonly to?: number;
}

/** The definition's offset in the current body, or undefined when the stored position fails and no unique exact quote relocates it. */
export function resolveDefinitionOffset(body: string, source: SourcePosition): number | undefined {
  const quote = source.quote ?? '';
  const from = source.from;
  if (typeof from === 'number' && Number.isInteger(from) && from >= 0 && from <= body.length) {
    if (quote === '' || body.slice(from, from + quote.length) === quote) return from;
  }
  if (quote === '') return undefined;
  const first = body.indexOf(quote);
  if (first === -1) return undefined;
  return body.indexOf(quote, first + 1) === -1 ? first : undefined;
}
