/**
 * The party-map textarea's lines, parsed as `real name = pseudonym`. Every non-blank line must be valid: a line without
 * a separator or with an empty side returns a problem naming its 1-based line number (and no pairs), so the form rejects
 * the whole draft instead of silently saving a partial map (hooks.md §5, provider-gateway.md §10).
 *
 * A field is escaped reversibly: `\\` and `=` as `\\\\` and `\\=`, line breaks and tabs as `\\n`, `\\r`, `\\t`, and
 * leading or trailing spaces as `\\ `, so a stored pair containing any of them round-trips through an unrelated edit.
 * Padding spaces beside the separator are removed before decoding, so only escaped edge spaces are significant.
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

const ESCAPED_EDGE_SPACE = '\\ ';

/** Escapes one side for the textarea so every stored value round-trips: equals, backslash, line breaks, tabs and edge spaces. */
export function escapePartyMapField(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/=/g, '\\=')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
  return escaped
    .replace(/^ +/, (run) => ESCAPED_EDGE_SPACE.repeat(run.length))
    .replace(/ +$/, (run) => ESCAPED_EDGE_SPACE.repeat(run.length));
}

function unescapePartyMapField(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch !== '\\' || i + 1 >= value.length) {
      out += ch;
      continue;
    }
    const next = value[i + 1];
    if (next === '\\' || next === '=' || next === ' ') {
      out += next;
      i += 1;
    } else if (next === 'n') {
      out += '\n';
      i += 1;
    } else if (next === 'r') {
      out += '\r';
      i += 1;
    } else if (next === 't') {
      out += '\t';
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

/** Removes unescaped padding spaces at the ends of one side, leaving escaped edge spaces (`\\ `) intact. */
function trimSeparatorPadding(raw: string): string {
  let start = 0;
  while (start < raw.length && raw[start] === ' ') start += 1;
  let end = raw.length;
  while (end > start && raw[end - 1] === ' ') {
    let slashes = 0;
    let at = end - 2;
    while (at >= start && raw[at] === '\\') {
      slashes += 1;
      at -= 1;
    }
    if (slashes % 2 === 0) end -= 1;
    else break;
  }
  return raw.slice(start, end);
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
  const from = unescapePartyMapField(trimSeparatorPadding(line.slice(0, separator)));
  const to = unescapePartyMapField(trimSeparatorPadding(line.slice(separator + 1)));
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
