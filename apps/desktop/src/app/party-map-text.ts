/**
 * The party-map textarea's lines, parsed as `real name = pseudonym`. Every non-blank line must be valid: a line without
 * a separator or with an empty side returns a problem naming its 1-based line number (and no pairs), so the form rejects
 * the whole draft instead of silently saving a partial map (hooks.md §5, provider-gateway.md §10).
 */

/** One pair as written in the textarea. */
export interface PartyMapPair {
  readonly from: string;
  readonly to: string;
}

/** What is wrong with one line: missing `=`, or an empty side. Carries the 1-based line number. */
export interface PartyMapProblem {
  readonly line: number;
  readonly kind: 'separator' | 'empty-side';
}

export interface PartyMapParse {
  /** Every pair, in line order; empty when any line is malformed. */
  readonly pairs: readonly PartyMapPair[];
  /** The first malformed line, or null when every non-blank line is valid. */
  readonly problem: PartyMapProblem | null;
}

export function parsePartyMapText(text: string): PartyMapParse {
  const pairs: PartyMapPair[] = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? '';
    if (raw.trim() === '') continue;
    const separator = raw.indexOf('=');
    if (separator < 0) return { pairs: [], problem: { line: index + 1, kind: 'separator' } };
    const from = raw.slice(0, separator).trim();
    const to = raw.slice(separator + 1).trim();
    if (from === '' || to === '') return { pairs: [], problem: { line: index + 1, kind: 'empty-side' } };
    pairs.push({ from, to });
  }
  return { pairs, problem: null };
}
