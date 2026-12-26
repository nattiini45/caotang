/**
 * The party-map textarea's lines, parsed as `real name = pseudonym`. Every non-blank line must be valid: a line without
 * a separator or with an empty side returns a problem naming its 1-based line number (and no pairs), so the form rejects
 * the whole draft instead of silently saving a partial map (hooks.md §5, provider-gateway.md §10).
 *
 * A name or pseudonym containing `=` or `\` is escaped in the textarea (`\=`, `\\`), and a line splits at the first
 * unescaped `=`, so every stored pair round-trips through the text unchanged.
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

/** Escapes one side for the textarea: backslash and equals, so the separator stays unambiguous. */
export function escapePartyMapField(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/=/g, '\\=');
}

function unescapePartyMapField(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '\\' && i + 1 < value.length && (value[i + 1] === '\\' || value[i + 1] === '=')) {
      out += value[i + 1];
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function splitPartyMapLine(line: string): { readonly from: string; readonly to: string } | 'separator' | 'empty-side' {
  let separator = -1;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '=') {
      separator = i;
      break;
    }
  }
  if (separator < 0) return 'separator';
  const from = unescapePartyMapField(line.slice(0, separator)).trim();
  const to = unescapePartyMapField(line.slice(separator + 1)).trim();
  if (from === '' || to === '') return 'empty-side';
  return { from, to };
}

export function parsePartyMapText(text: string): PartyMapParse {
  const pairs: PartyMapPair[] = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? '';
    if (raw.trim() === '') continue;
    const split = splitPartyMapLine(raw);
    if (split === 'separator') return { pairs: [], problem: { line: index + 1, kind: 'separator' } };
    if (split === 'empty-side') return { pairs: [], problem: { line: index + 1, kind: 'empty-side' } };
    pairs.push(split);
  }
  return { pairs, problem: null };
}
