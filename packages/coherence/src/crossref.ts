/**
 * Cross-references — the label and reference syntax of [exporter.md §2](../../../docs/architecture/exporter.md)
 * ("Cross-references, numbered captions and lists") and the check of [coherence.md §5.4](../../../docs/architecture/coherence.md)
 * (`reference.unresolved`).
 *
 * Two pieces of plain body text, read by one pure scanner so the exporter's compile and the coherence check can
 * never disagree about what a body declares or names:
 *
 * - a **label** is an attribute `{#<kind>:<name>}` at the end of the thing it labels: a figure's image, a table's
 *   caption line (`Table: … {#tbl:name}`), or a heading inside a body (`{#clause:name}` or `{#sec:name}`). The kinds
 *   are closed: `fig`, `tbl`, `clause`, `sec`; the name starts with a letter or digit and continues with letters,
 *   digits, `_` and `-`.
 * - a **reference** is `@<kind>:<name>` inline in a body (`@fig:map`, `see @clause:scope`). The kind prefix names
 *   the label's kind, so `@fig:map` resolves only against `{#fig:map}`.
 *
 * Code and URLs are not prose: fenced code blocks, inline code spans and `http(s)://` URLs are masked before the scan,
 * keeping every offset in the body valid for evidence quotes. The syntax is reserved: a body that writes neither form is
 * read as it always was.
 */

/** The closed label kinds: a figure, a table, a clause (the reference word "Clause") and a section ("Section"). */
export const CROSSREF_KINDS = ['fig', 'tbl', 'clause', 'sec'] as const;
export type CrossRefKind = (typeof CROSSREF_KINDS)[number];

/** One label a body declares. */
export interface CrossRefLabel {
  readonly kind: CrossRefKind;
  /** The name within the kind: `map` in `{#fig:map}`. */
  readonly local: string;
  /** `kind:local`, the name a reference writes after its `@`. */
  readonly name: string;
  /** Offset of the `{` in the body. */
  readonly from: number;
  /** Offset just past the `}`. */
  readonly to: number;
  /** 1-based line the label is on. */
  readonly line: number;
}

/** One reference a body writes. */
export interface CrossRefReference {
  readonly kind: CrossRefKind;
  readonly local: string;
  readonly name: string;
  /** The reference as written, `@fig:map`. */
  readonly written: string;
  readonly from: number;
  readonly to: number;
  readonly line: number;
}

const LABEL = /\{#([a-z]+):([A-Za-z0-9][A-Za-z0-9_-]*)\}/g;
// A reference must not open an email address (`someone@fig:x`). A citation bracket (`[@key]`) is skipped where the
// match is read, because `![` opens an image's alt text, where a reference may stand.
const REFERENCE = /(?<![\w@])@(fig|tbl|clause|sec):([A-Za-z0-9][A-Za-z0-9_-]*)/g;

export function isCrossRefKind(value: string): value is CrossRefKind {
  return (CROSSREF_KINDS as readonly string[]).includes(value);
}

/** The one spelling of a label or a reference: `kind:local`, e.g. `fig:map`. */
export function crossRefName(kind: CrossRefKind, local: string): string {
  return `${kind}:${local}`;
}

/**
 * The body with fenced code blocks, indented code blocks, HTML comments, inline code spans and URLs turned into spaces.
 * Length and every offset are kept, so a match on the masked text is a match on the body at the same index. An inline
 * code span may cross a soft line break inside one block, so it is matched across the lines of its block.
 */
export function maskedMarkdown(body: string): string {
  // One entry per UTF-16 code unit, so every offset is the body's own (an astral character is two entries, as it is two code units).
  const chars = body.split('');
  const blank = (from: number, to: number): void => {
    chars.fill(' ', from, to);
  };
  // Where each line sits, and whether it is code: a fence line, a line inside a fence, or an indented code line.
  const lines: { readonly start: number; readonly end: number; readonly text: string; readonly code: boolean }[] = [];
  let offset = 0;
  let fence: string | undefined;
  let blankBefore = true;
  let indentedCode = false;
  for (const rawLine of body.split('\n')) {
    const start = offset;
    const end = offset + rawLine.length;
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trimStart();
    const run = /^(`{3,}|~{3,})/.exec(trimmed)?.[1];
    let code = false;
    if (fence !== undefined) {
      code = true;
      if (run !== undefined && run[0] === fence[0] && run.length >= fence.length && trimmed.slice(run.length).trim() === '') fence = undefined;
      blankBefore = false;
      indentedCode = false;
    } else if (run !== undefined) {
      fence = run;
      code = true;
      blankBefore = false;
      indentedCode = false;
    } else if (line.trim() === '') {
      // A blank line cannot interrupt a paragraph, and an indented code block can hold one before its next code line.
      blankBefore = true;
    } else if (/^(?: {4}|\t)/.test(line) && (blankBefore || indentedCode)) {
      // An indented code block starts after a blank line (or a code line of its own) and cannot interrupt a paragraph.
      code = true;
      indentedCode = true;
      blankBefore = false;
    } else {
      blankBefore = false;
      indentedCode = false;
    }
    lines.push({ start, end, text: line, code });
    offset = end + 1;
  }
  for (const line of lines) if (line.code) blank(line.start, line.end);

  // HTML comments (`<!-- … -->`, one line or several) and inline code spans are read in source order, so whichever
  // delimiter comes first wins: a literal `<!--` inside backticks is code, and a backtick inside a comment is comment
  // text. Code lines are spaces already, so neither delimiter is seen there. An inline code span stays inside its block
  // (it may cross a soft line break, never a blank line or a code line).
  let lineIndex = 0;
  let i = 0;
  while (i < body.length) {
    while (lineIndex < lines.length && i > (lines[lineIndex]?.end ?? 0)) lineIndex += 1;
    const line = lines[lineIndex];
    if (line === undefined) break;
    if (line.code) {
      i = line.end + 1;
      continue;
    }
    if (body.startsWith('<!--', i)) {
      const current = chars.join('');
      const closeAt = current.indexOf('-->', i + 4);
      const close = closeAt < 0 ? body.length : closeAt + 3;
      blank(i, close);
      i = close;
      continue;
    }
    if (body[i] === '`') {
      let open = 0;
      while (body[i + open] === '`') open += 1;
      let limit = line.end;
      for (let next = lineIndex + 1; next < lines.length; next += 1) {
        const nextLine = lines[next];
        if (nextLine === undefined || nextLine.code || nextLine.text.trim() === '') break;
        limit = nextLine.end;
      }
      let j = i + open;
      let closed = false;
      while (j < limit) {
        if (body[j] === '`') {
          let close = 0;
          while (j + close < limit && body[j + close] === '`') close += 1;
          if (close === open) {
            blank(i, j + close);
            i = j + close;
            closed = true;
            break;
          }
          j += close;
        } else {
          j += 1;
        }
      }
      if (closed) continue;
      i += open;
      continue;
    }
    i += 1;
  }

  // A label or a reference is never part of a URL (`https://example.com/@fig:coast`): mask each URL's span too. The
  // scan reads the line as masked so far, so a URL inside a code span is already spaces and masks nothing after the span.
  for (const line of lines) {
    if (line.code) continue;
    const blanked = chars.slice(line.start, line.end).join('');
    for (const url of blanked.matchAll(/https?:\/\/[^\s<>()]+/gi)) {
      const at = url.index ?? 0;
      blank(line.start + at, line.start + at + url[0].length);
    }
  }
  return chars.join('');
}

/** The 1-based line an offset is on. */
export function lineOfOffset(body: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < body.length; i += 1) if (body[i] === '\n') line += 1;
  return line;
}

/** The masked line an offset is on, with its bounds. */
function maskedLineOf(masked: string, offset: number): { readonly start: number; readonly end: number } {
  const start = masked.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
  const newline = masked.indexOf('\n', offset);
  let end = newline < 0 ? masked.length : newline;
  if (end > start && masked[end - 1] === '\r') end -= 1;
  return { start, end };
}

const FIGURE_BEFORE = /!\[[^\]\n]*\]\([^)\s\n]+(?:\s+"(?:[^"\\]|\\.)*")?\)\s*$/;
const HEADING_BEFORE = /^\s{0,3}#{1,6}[ \t]+\S/;

/** Whether the character at an offset is escaped by an odd number of backslashes before it (CommonMark's `\\{#x}` is text). */
function isEscapedAt(text: string, index: number): boolean {
  let slashes = 0;
  while (index - 1 - slashes >= 0 && text[index - 1 - slashes] === '\\') slashes += 1;
  return slashes % 2 === 1;
}

/** The cells of a GFM table row: split on unescaped pipes, an optional outer pipe at either end dropped; undefined when the line holds no pipe. */
function tableRowCells(line: string): string[] | undefined {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return undefined;
  const cells: string[] = [];
  let current = '';
  let escaped = false;
  for (const char of trimmed) {
    if (escaped) {
      current += char;
      escaped = false;
    } else if (char === '\\') {
      current += char;
      escaped = true;
    } else if (char === '|') {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  if (cells.length > 0 && (cells[0] ?? '').trim() === '') cells.shift();
  if (cells.length > 0 && (cells[cells.length - 1] ?? '').trim() === '') cells.pop();
  return cells;
}

const DELIMITER_CELL = /^\s*:?-+:?\s*$/;

/**
 * Whether the first non-blank line after an offset opens a GFM table: a header row with a delimiter row of the same cell
 * count directly under it (`| A | B |` then `| --- | --- |`). Pipe-led prose is not a table.
 */
function tableFollows(masked: string, offset: number): boolean {
  let at = offset;
  while (at < masked.length) {
    const newline = masked.indexOf('\n', at);
    const end = newline < 0 ? masked.length : newline;
    const headerLine = masked.slice(at, end).replace(/\r$/, '');
    if (headerLine.trim() === '') {
      at = end + 1;
      continue;
    }
    const header = tableRowCells(headerLine);
    if (header === undefined || newline < 0) return false;
    const after = newline + 1;
    const nextEnd = masked.indexOf('\n', after);
    const delimiterLine = masked.slice(after, nextEnd < 0 ? masked.length : nextEnd).replace(/\r$/, '');
    const delimiter = tableRowCells(delimiterLine);
    if (delimiter === undefined || delimiter.length !== header.length) return false;
    return delimiter.every((cell) => DELIMITER_CELL.test(cell));
  }
  return false;
}

/**
 * Whether a label stands on the construct it names (exporter.md §2): a `fig` directly after an image, a `tbl` closing
 * a `Table:` caption line directly above a table, a `clause` or `sec` closing a heading line. A marker anywhere else
 * is ordinary text, not a label.
 */
function labelIsAttached(masked: string, label: { readonly kind: CrossRefKind; readonly from: number; readonly to: number }): boolean {
  const line = maskedLineOf(masked, label.from);
  const before = masked.slice(line.start, label.from);
  const after = masked.slice(label.to, line.end);
  if (label.kind === 'fig') return FIGURE_BEFORE.test(before);
  if (after.trim() !== '') return false;
  if (label.kind === 'tbl') return /^\s*Table:[ \t]*/.test(before) && tableFollows(masked, line.end + 1);
  return HEADING_BEFORE.test(before);
}

/** Every label a body declares on the construct it names, in body order. */
export function labelsOfBody(body: string): CrossRefLabel[] {
  const masked = maskedMarkdown(body);
  const out: CrossRefLabel[] = [];
  for (const match of masked.matchAll(LABEL)) {
    const kind = match[1] ?? '';
    const local = match[2] ?? '';
    if (!isCrossRefKind(kind)) continue;
    const from = match.index ?? 0;
    if (isEscapedAt(masked, from)) continue;
    const to = from + match[0].length;
    if (!labelIsAttached(masked, { kind, from, to })) continue;
    out.push({ kind, local, name: crossRefName(kind, local), from, to, line: lineOfOffset(body, from) });
  }
  return out;
}

/** Every reference a body writes, in body order. */
export function referencesOfBody(body: string): CrossRefReference[] {
  const masked = maskedMarkdown(body);
  const out: CrossRefReference[] = [];
  for (const match of masked.matchAll(REFERENCE)) {
    const kind = match[1] ?? '';
    const local = match[2] ?? '';
    if (!isCrossRefKind(kind)) continue;
    const from = match.index ?? 0;
    // A bracket that opens a citation (`[@key]`, `[@see @key]`) is not a place for a cross-reference; an image's `![` alt is.
    if (masked[from - 1] === '[' && masked[from - 2] !== '!') continue;
    if (isEscapedAt(masked, from)) continue;
    const at = from + 1;
    const to = from + match[0].length;
    const written = body.slice(from, to);
    out.push({ kind, local, name: crossRefName(kind, local), written: written.startsWith('@') ? written : `@${kind}:${local}`, from, to, line: lineOfOffset(body, at) });
  }
  return out;
}
