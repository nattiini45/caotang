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
 * The body with fenced code blocks and inline code spans turned into spaces. Length and every offset are kept, so a
 * match on the masked text is a match on the body at the same index.
 */
export function maskedMarkdown(body: string): string {
  // One entry per UTF-16 code unit, so every offset is the body's own (an astral character is two entries, as it is two code units).
  const chars = body.split('');
  let offset = 0;
  let fence: string | undefined;
  for (const rawLine of body.split('\n')) {
    const lineStart = offset;
    const lineEnd = offset + rawLine.length;
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trimStart();
    const run = /^(`{3,}|~{3,})/.exec(trimmed)?.[1];
    if (fence !== undefined) {
      if (run !== undefined && run[0] === fence[0] && run.length >= fence.length && trimmed.slice(run.length).trim() === '') fence = undefined;
      for (let i = lineStart; i < lineEnd; i += 1) chars[i] = ' ';
    } else if (run !== undefined) {
      fence = run;
      for (let i = lineStart; i < lineEnd; i += 1) chars[i] = ' ';
    } else {
      let i = 0;
      while (i < line.length) {
        if (line[i] !== '`') {
          i += 1;
          continue;
        }
        let open = 0;
        while (line[i + open] === '`') open += 1;
        let j = i + open;
        let closed = false;
        while (j < line.length) {
          if (line[j] === '`') {
            let close = 0;
            while (line[j + close] === '`') close += 1;
            if (close === open) {
              for (let k = lineStart + i; k < lineStart + j + close; k += 1) chars[k] = ' ';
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
      // A label or a reference is never part of a URL (`https://example.com/@fig:coast`): mask each URL's span too. The
      // scan reads the line as masked so far, so a URL inside a code span is already spaces and masks nothing after the span.
      const blanked = chars.slice(lineStart, lineStart + line.length).join('');
      for (const url of blanked.matchAll(/https?:\/\/[^\s<>()]+/gi)) {
        const at = url.index ?? 0;
        for (let k = lineStart + at; k < lineStart + at + url[0].length; k += 1) chars[k] = ' ';
      }
    }
    offset = lineEnd + 1;
  }
  return chars.join('');
}

/** The 1-based line an offset is on. */
export function lineOfOffset(body: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < body.length; i += 1) if (body[i] === '\n') line += 1;
  return line;
}

/** Every label a body declares, in body order. */
export function labelsOfBody(body: string): CrossRefLabel[] {
  const masked = maskedMarkdown(body);
  const out: CrossRefLabel[] = [];
  for (const match of masked.matchAll(LABEL)) {
    const kind = match[1] ?? '';
    const local = match[2] ?? '';
    if (!isCrossRefKind(kind)) continue;
    const from = match.index ?? 0;
    out.push({ kind, local, name: crossRefName(kind, local), from, to: from + match[0].length, line: lineOfOffset(body, from) });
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
