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
// A reference must not open an email address (`someone@fig:x`) or a citation bracket (`[@key]`).
const REFERENCE = /(?<![\w@[])@(fig|tbl|clause|sec):([A-Za-z0-9][A-Za-z0-9_-]*)/g;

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

  // HTML comments (`<!-- … -->`, one line or several) are not prose either. The scan reads the masked-so-far text, so a
  // comment opener inside code is already spaces and cannot blank prose after the code.
  let searchFrom = 0;
  for (;;) {
    const current = chars.join('');
    const open = current.indexOf('<!--', searchFrom);
    if (open < 0) break;
    const closeAt = current.indexOf('-->', open + 4);
    const close = closeAt < 0 ? body.length : closeAt + 3;
    blank(open, close);
    searchFrom = close;
  }

  // Inline code spans, matched across the soft line breaks of one block (its consecutive non-code, non-blank lines).
  // The scan reads the masked-so-far text, so a backtick inside a comment, a code line or a URL never opens a span.
  const maskInlineCode = (from: number, to: number): void => {
    const text = chars.slice(from, to).join('');
    let i = 0;
    while (i < text.length) {
      if (text[i] !== '`') {
        i += 1;
        continue;
      }
      let open = 0;
      while (text[i + open] === '`') open += 1;
      let j = i + open;
      let closed = false;
      while (j < text.length) {
        if (text[j] === '`') {
          let close = 0;
          while (text[j + close] === '`') close += 1;
          if (close === open) {
            blank(from + i, from + j + close);
            i = j + close;
            closed = true;
            break;
          }
          j += close;
        } else {
          j += 1;
        }
      }
      if (!closed) i += open;
    }
  };
  let blockStart = -1;
  const endBlock = (end: number): void => {
    if (blockStart >= 0) maskInlineCode(blockStart, end);
    blockStart = -1;
  };
  for (const line of lines) {
    if (line.code || line.text.trim() === '') endBlock(line.start);
    else if (blockStart < 0) blockStart = line.start;
  }
  endBlock(body.length);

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

/** Whether the next non-blank line after an offset opens a GFM table (a `|` row). */
function tableFollows(masked: string, offset: number): boolean {
  let at = offset;
  while (at < masked.length) {
    const newline = masked.indexOf('\n', at);
    const end = newline < 0 ? masked.length : newline;
    const text = masked.slice(at, end).trim();
    if (text !== '') return text.startsWith('|');
    at = end + 1;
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
    const at = (match.index ?? 0) + 1;
    const from = match.index ?? 0;
    const to = from + match[0].length;
    const written = body.slice(from, to);
    out.push({ kind, local, name: crossRefName(kind, local), written: written.startsWith('@') ? written : `@${kind}:${local}`, from, to, line: lineOfOffset(body, at) });
  }
  return out;
}
