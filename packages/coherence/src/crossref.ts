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
 * A fence opener: up to three columns of indentation, then a run of three or more backticks or tildes. A backtick
 * opener's info string may not contain a backtick (CommonMark), so a line like ```` ```a`b ```` is paragraph text, not
 * a fence. Openers and closers both take at most three columns; a deeper line is indented code or a lazy continuation.
 */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
function fenceOpener(text: string): string | undefined {
  const match = FENCE_OPEN.exec(text);
  const run = match?.[1];
  if (run === undefined) return undefined;
  if (run[0] === '`' && (match?.[2] ?? '').includes('`')) return undefined;
  return run;
}

/** A fence closer: up to three columns of indentation, the opener's character at least as many times, then only spaces or tabs. */
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/**
 * A line that opens a new block, so an inline code span inside a paragraph cannot cross onto it: a fence opener, a
 * heading, a blockquote, a list item, a thematic break or an HTML comment.
 */
const BLOCK_START =
  /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|<!--|(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)|(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$)/;
function startsBlock(text: string): boolean {
  return fenceOpener(text) !== undefined || BLOCK_START.test(text);
}

/**
 * Whether a line interrupts a paragraph (CommonMark): an ATX heading, a fence opener, a blockquote marker, a thematic
 * break, an HTML comment, a bullet list item with content, or an ordered list item starting at 1 with content. An
 * ordered marker with any other start number is ordinary paragraph text.
 */
function interruptsParagraph(text: string): boolean {
  if (fenceOpener(text) !== undefined || THEMATIC_BREAK.test(text)) return true;
  if (/^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|<!--)/.test(text)) return true;
  const bullet = /^ {0,3}[-+*](?:[ \t]+|$)/.exec(text);
  if (bullet !== null && text.slice(bullet[0].length).trim() !== '') return true;
  const ordered = /^ {0,3}(\d{1,9})[.)](?:[ \t]+|$)/.exec(text);
  return ordered !== null && Number(ordered[1]) === 1 && text.slice(ordered[0].length).trim() !== '';
}

/** A thematic break: three or more `*`, `-` or `_`, optional spaces, indented at most three columns. */
const THEMATIC_BREAK = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})[ \t]*$/;

/** A block container of one line, in source order: a blockquote marker, or a list item whose content starts at `contentCol` columns. */
type ContainerStep = { readonly kind: 'quote' } | { readonly kind: 'list'; readonly contentCol: number };

/** How a construct continues on a later line: not at all (an ATX heading), strictly inside its containers, or lazily in its paragraph. */
type Continuation = 'line' | 'strict' | 'lazy';

/** A list item marker: a bullet or an ordered marker, then whitespace or the line's end. */
const LIST_ITEM = /^([-+*]|\d{1,9}[.)])([ \t]+|$)/;

/** `text` with each tab replaced by spaces to the next four-column stop (CommonMark expands tabs before block parsing). */
function expandTabs(text: string): string {
  let out = '';
  let col = 0;
  for (const ch of text) {
    if (ch === '\t') {
      const width = 4 - (col % 4);
      out += ' '.repeat(width);
      col += width;
    } else {
      out += ch;
      col += 1;
    }
  }
  return out;
}

/** `text.slice(from, to)` with tabs expanded, keeping the source offset of every expanded character. */
function expandText(text: string, from: number, to: number): { readonly text: string; readonly at: (index: number) => number } {
  let out = '';
  const map: number[] = [];
  let col = 0;
  for (let k = from; k < to; k += 1) {
    const ch = text[k] ?? '';
    if (ch === '\t') {
      const width = 4 - (col % 4);
      out += ' '.repeat(width);
      for (let w = 0; w < width; w += 1) map.push(k);
      col += width;
    } else {
      out += ch;
      map.push(k);
      col += 1;
    }
  }
  return { text: out, at: (index: number) => (index >= map.length ? to : (map[index] as number)) };
}

/**
 * One source line with the ordered blockquote and list-item containers it sits in: the ones continued from earlier
 * lines, then the ones it opens, in source order. Tabs are expanded to four-column stops for block structure.
 */
interface SourceLine {
  readonly start: number;
  /** Offset just past the raw line, including a trailing `\r` and excluding the line feed. */
  readonly end: number;
  /** The line's text without its line ending. */
  readonly text: string;
  /** The line's text with tabs expanded to spaces (one per column). */
  readonly expanded: string;
  readonly containers: readonly ContainerStep[];
  /** Index in `expanded` where the line's own content starts. */
  readonly contentStart: number;
}

/**
 * The source lines of `text` with the ordered containers each line sits in, read in source order with four-column tab
 * stops: the open containers a line continues, then any blockquote or list marker it opens at that position.
 */
function sourceLines(text: string): readonly SourceLine[] {
  const out: SourceLine[] = [];
  let open: ContainerStep[] = [];
  let offset = 0;
  for (const rawLine of text.split('\n')) {
    const start = offset;
    const end = start + rawLine.length;
    offset = end + 1;
    const lineText = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const expanded = expandTabs(lineText);
    let i = 0;
    let kept = 0;
    for (const step of open) {
      if (step.kind === 'quote') {
        let j = i;
        while (j < expanded.length && j - i < 3 && expanded[j] === ' ') j += 1;
        if (expanded[j] !== '>') break;
        i = j + 1;
        if (expanded[i] === ' ') i += 1;
        kept += 1;
      } else if (expanded.slice(i).trim() === '') {
        // A list item continues across a blank remainder (after any outer quote markers) without its padding.
        kept += 1;
      } else {
        const need = step.contentCol - i;
        if (need > 0) {
          if (i + need > expanded.length) break;
          let spaces = true;
          for (let k = i; k < i + need; k += 1) {
            if (expanded[k] !== ' ') {
              spaces = false;
              break;
            }
          }
          if (!spaces) break;
          i += need;
        }
        kept += 1;
      }
    }
    const containers: ContainerStep[] = open.slice(0, kept);
    while (i < expanded.length) {
      let j = i;
      while (j < expanded.length && j - i < 3 && expanded[j] === ' ') j += 1;
      if (expanded[j] === '>') {
        containers.push({ kind: 'quote' });
        i = j + 1;
        if (expanded[i] === ' ') i += 1;
        continue;
      }
      const marker = LIST_ITEM.exec(expanded.slice(j));
      if (marker === null) break;
      const markerText = marker[1] ?? '';
      const gaps = (marker[2] ?? '').length;
      // A marker at the line's end, or followed by more than four columns of spaces, starts its content one column
      // after the marker; the extra columns belong to indented code inside the item.
      const pad = gaps === 0 || gaps > 4 ? 1 : gaps;
      const contentCol = j + markerText.length + pad;
      containers.push({ kind: 'list', contentCol });
      i = Math.min(contentCol, expanded.length);
    }
    open = containers;
    out.push({ start, end, text: lineText, expanded, containers, contentStart: i });
  }
  return out;
}

/**
 * Where the content of a line continuing `containers` starts in `expanded`, or undefined when the line left one of
 * them: each blockquote marker and each list item's content padding must be present in order. A blank line continues
 * list items only, never a blockquote.
 */
function continueContainers(expanded: string, containers: readonly ContainerStep[]): number | undefined {
  if (containers.length === 0) return 0;
  let i = 0;
  for (const step of containers) {
    if (step.kind === 'quote') {
      let j = i;
      while (j < expanded.length && j - i < 3 && expanded[j] === ' ') j += 1;
      if (expanded[j] !== '>') return undefined;
      i = j + 1;
      if (expanded[i] === ' ') i += 1;
      continue;
    }
    // A list item continues across a blank remainder (after any outer quote markers) without its padding.
    if (expanded.slice(i).trim() === '') continue;
    const need = step.contentCol - i;
    if (need > 0) {
      if (i + need > expanded.length) return undefined;
      for (let k = i; k < i + need; k += 1) if (expanded[k] !== ' ') return undefined;
      i += need;
    }
  }
  return expanded.slice(i).trim() === '' ? expanded.length : i;
}

/**
 * Where a line continuing a paragraph inside `containers` starts: the containers the line carries are consumed and a
 * nonblank remainder that does not open a new block is accepted without the missing ones (CommonMark lazy
 * continuation); undefined when the line is blank or interrupts the paragraph.
 */
function lazyContentStart(expanded: string, containers: readonly ContainerStep[]): number | undefined {
  const strict = continueContainers(expanded, containers);
  if (strict !== undefined) {
    const rest = expanded.slice(strict);
    return rest.trim() === '' || interruptsParagraph(rest) ? undefined : strict;
  }
  let i = 0;
  for (const step of containers) {
    if (step.kind === 'quote') {
      let j = i;
      while (j < expanded.length && j - i < 3 && expanded[j] === ' ') j += 1;
      if (expanded[j] !== '>') break;
      i = j + 1;
      if (expanded[i] === ' ') i += 1;
      continue;
    }
    if (expanded.slice(i).trim() === '') {
      i = expanded.length;
      continue;
    }
    const need = step.contentCol - i;
    if (need > 0) {
      if (i + need > expanded.length) break;
      let spaces = true;
      for (let k = i; k < i + need; k += 1) {
        if (expanded[k] !== ' ') {
          spaces = false;
          break;
        }
      }
      if (!spaces) break;
      i += need;
    }
  }
  const rest = expanded.slice(i);
  return rest.trim() === '' || interruptsParagraph(rest) ? undefined : i;
}

/**
 * The body with fenced code blocks, indented code blocks, HTML comments, inline code spans and URLs turned into spaces.
 * Length and every offset are kept, so a match on the masked text is a match on the body at the same index. An inline
 * code span may cross a soft line break inside one block, so it is matched across the lines of its block.
 */
export function maskedMarkdown(
  body: string,
  options: { readonly urlPlaceholder?: boolean; readonly codePlaceholder?: boolean } = {},
): string {
  // One entry per UTF-16 code unit, so every offset is the body's own (an astral character is two entries, as it is two code units).
  const chars = body.split('');
  const blank = (from: number, to: number): void => {
    chars.fill(' ', from, to);
  };
  // Each line with the ordered containers it sits in (containers are read from the source, not from what is masked).
  const lines = sourceLines(body);
  // The closing backtick run of an inline code span opened after `from` on line `lineIndex`, or undefined. The span
  // stays in its block: it may cross a soft line break, never a blank line, a code line or a line that opens a block.
  const findCodeEnd = (lineIndex: number, from: number, open: number): { readonly at: number; readonly lineIndex: number } | undefined => {
    let last = lineIndex;
    while (last + 1 < lines.length) {
      const next = lines[last + 1];
      if (next === undefined || next.text.trim() === '' || startsBlock(next.text)) break;
      last += 1;
    }
    for (let index = lineIndex; index <= last; index += 1) {
      const line = lines[index];
      if (line === undefined) continue;
      let j = index === lineIndex ? from : line.start;
      while (j < line.end) {
        if (body[j] === '`') {
          let close = 0;
          while (j + close < line.end && body[j + close] === '`') close += 1;
          if (close === open) return { at: j, lineIndex: index };
          j += close;
        } else {
          j += 1;
        }
      }
    }
    return undefined;
  };
  const codeSpans: { readonly from: number; readonly to: number }[] = [];
  let fence: string | undefined;
  let fenceContainers: readonly ContainerStep[] = [];
  let blankBefore = true;
  let indentedCode = false;
  let inComment = false;
  let lineIndex = 0;
  while (lineIndex < lines.length) {
    let line = lines[lineIndex];
    if (line === undefined) break;
    // A fenced code block: every line is code until the matching closing fence, so a comment marker or a backtick
    // inside it is plain code and starts neither a comment nor a span. The fence is read inside the ordered containers
    // it opened in and ends when one of them ends.
    if (fence !== undefined) {
      const contentStart = continueContainers(line.expanded, fenceContainers);
      if (contentStart === undefined) {
        fence = undefined;
        fenceContainers = [];
      } else {
        blank(line.start, line.end);
        const run = FENCE_CLOSE.exec(line.expanded.slice(contentStart))?.[1];
        if (run !== undefined && run[0] === fence[0] && run.length >= fence.length) {
          fence = undefined;
          fenceContainers = [];
          blankBefore = true;
        } else {
          blankBefore = false;
        }
        indentedCode = false;
        lineIndex += 1;
        continue;
      }
    }
    // Outside a comment, a fence line or an indented code line is code from its first character. A fence line inside
    // an HTML comment is comment text, not a fence: the comment state decides.
    if (!inComment) {
      const run = fenceOpener(line.expanded.slice(line.contentStart));
      if (run !== undefined) {
        blank(line.start, line.end);
        fence = run;
        fenceContainers = line.containers;
        blankBefore = false;
        indentedCode = false;
        lineIndex += 1;
        continue;
      }
      if (line.text.trim() === '') {
        // A blank line cannot interrupt a paragraph, and an indented code block can hold one before its next code line.
        blankBefore = true;
        lineIndex += 1;
        continue;
      }
      if (/^(?: {4}|\t)/.test(line.text) && (blankBefore || indentedCode)) {
        // An indented code block starts after a completed block (a blank line, a heading, a closed fence or a thematic
        // break; or a code line of its own) and cannot interrupt a paragraph.
        blank(line.start, line.end);
        indentedCode = true;
        blankBefore = false;
        lineIndex += 1;
        continue;
      }
      blankBefore = false;
      indentedCode = false;
    }
    // HTML comments (`<!-- … -->`, one line or several) and inline code spans are read in source order, so whichever
    // delimiter comes first wins: a literal `<!--` inside backticks is code, and a backtick inside a comment is comment
    // text. A backslash-escaped backtick is literal text, not a span.
    let pos = 0;
    while (pos < line.end - line.start) {
      const at = line.start + pos;
      if (inComment) {
        const closeAt = body.indexOf('-->', at);
        if (closeAt < 0 || closeAt + 3 > line.end) {
          // The comment runs on past this line; the rest is comment text, blanked, and the state carries over.
          blank(at, line.end);
          break;
        }
        blank(at, closeAt + 3);
        pos = closeAt + 3 - line.start;
        inComment = false;
        continue;
      }
      if (body.startsWith('<!--', at) && at + 4 <= line.end && !isEscapedAt(body, at)) {
        inComment = true;
        blank(at, at + 4);
        pos += 4;
        continue;
      }
      if (body[at] === '`' && !isEscapedAt(body, at)) {
        let open = 0;
        while (at + open < line.end && body[at + open] === '`') open += 1;
        const end = findCodeEnd(lineIndex, at + open, open);
        if (end !== undefined) {
          if (options.codePlaceholder === true) {
            // The attachment pass keeps a non-whitespace placeholder for inline code, and keeps line endings so the
            // line being measured stays the same; the matching pass blanks code like a comment.
            for (let k = at; k < end.at + open; k += 1) {
              const ch = body[k];
              if (ch !== '\n' && ch !== '\r') chars.fill('x', k, k + 1);
            }
          } else {
            blank(at, end.at + open);
          }
          codeSpans.push({ from: at, to: end.at + open });
          const closeLine = lines[end.lineIndex];
          if (closeLine !== undefined) {
            if (end.lineIndex !== lineIndex) {
              lineIndex = end.lineIndex;
              line = closeLine;
              blankBefore = false;
              indentedCode = false;
            }
            pos = end.at + open - closeLine.start;
          }
          continue;
        }
        // No closing run in this block: the run is literal text.
        pos += open;
        continue;
      }
      pos += 1;
    }
    // An ATX heading or a thematic break completes its block, so an indented line that follows can be indented code
    // rather than a paragraph continuation.
    if (!inComment && (/^ {0,3}#{1,6}(?:[ \t]|$)/.test(line.text) || THEMATIC_BREAK.test(line.text))) blankBefore = true;
    lineIndex += 1;
  }

  // A label or a reference is never part of a link destination: mask every Markdown destination span (whatever its
  // scheme, and even when it starts on the line after \`](\` or a definition colon), then each bare URL
  // (\`https://example.com/@fig:coast\`). A destination may hold balanced parentheses (\`https://example.org/wiki/Foo_(bar)\`)
  // and backslash-escaped parentheses; an unmatched \`)\` ends it. The scan reads the body as masked so far, so a URL
  // inside code, a comment or an inline code span is already spaces. Only a GFM table row splits bare URLs at its
  // cells: a pipe inside an ordinary link destination is part of the URL.
  const URL_START = /https?:\/\//gi;
  const tableRows = tableRowLines(lines);
  // The attachment pass keeps a non-whitespace placeholder where a destination stood, so a labelled image still reads
  // as an image; the matching scan blanks it so no reference or label inside a destination is ever read.
  const maskSpan = (from: number, to: number): void => {
    if (options.urlPlaceholder === true) chars.fill('x', from, to);
    else blank(from, to);
  };
  const beforeUrls = chars.join('');
  // Destination and title syntax is read with inline code as a non-whitespace placeholder, so a code span after a
  // definition's destination is not mistaken for whitespace or a title; the matching scan still blanks code.
  let destinationText = beforeUrls;
  if (codeSpans.length > 0) {
    const view = beforeUrls.split('');
    for (const span of codeSpans) {
      for (let k = span.from; k < span.to; k += 1) {
        const ch = body[k];
        if (ch !== '\n' && ch !== '\r' && ch !== '\t') view.fill('x', k, k + 1);
      }
    }
    destinationText = view.join('');
  }
  for (const span of markdownDestinations(destinationText)) maskSpan(span.from, span.to);
  for (const [lineIndex, line] of lines.entries()) {
    const maskedLine = chars.slice(line.start, line.end).join('');
    // A table cell ends at an unescaped pipe, so a URL masks nothing in the next cell. An escaped pipe stays in its cell.
    const bounds: number[] = [-1];
    if (tableRows.has(lineIndex)) {
      for (let at = 0; at < maskedLine.length; at += 1) {
        if (maskedLine[at] === '|' && !isEscapedAt(maskedLine, at)) bounds.push(at);
      }
    }
    bounds.push(maskedLine.length);
    for (let cellIndex = 0; cellIndex + 1 < bounds.length; cellIndex += 1) {
      const cellStart = (bounds[cellIndex] ?? -1) + 1;
      const cell = maskedLine.slice(cellStart, bounds[cellIndex + 1] ?? maskedLine.length);
      URL_START.lastIndex = 0;
      for (let match = URL_START.exec(cell); match !== null; match = URL_START.exec(cell)) {
        const start = cellStart + match.index;
        const end = cellStart + urlEnd(cell, match.index + match[0].length);
        if (end > start + match[0].length) maskSpan(line.start + start, line.start + end);
        URL_START.lastIndex = end > start ? end - cellStart : match.index + match[0].length;
      }
    }
  }
  return chars.join('');
}

/** Whether `text[index]` starts a backslash-escaped parenthesis or backslash: literal characters in a URL destination. */
function escapedDestinationChar(text: string, index: number): boolean {
  if (text[index] !== '\\') return false;
  const next = text[index + 1];
  return next === '(' || next === ')' || next === '\\';
}

/** Where a URL destination ends in a masked line: balanced parentheses stay in it, an unmatched `)` ends it. */
function urlEnd(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const ch = text[i];
    if (ch === undefined || ch === '<' || ch === '>' || ch === ')' || (ch === '"' && !isEscapedAt(text, i)) || /\s/.test(ch)) break;
    if (escapedDestinationChar(text, i)) {
      i += 2;
      continue;
    }
    if (ch === '(') {
      let depth = 1;
      let j = i + 1;
      while (j < text.length && depth > 0) {
        const inner = text[j];
        if (inner === undefined || inner === '<' || inner === '>' || /\s/.test(inner)) break;
        if (escapedDestinationChar(text, j)) {
          j += 2;
          continue;
        }
        if (inner === '(') depth += 1;
        else if (inner === ')') depth -= 1;
        j += 1;
      }
      if (depth !== 0) break;
      i = j;
      continue;
    }
    i += 1;
  }
  return i;
}

/**
 * Where an inline link destination starting at `from` ends before `limit`: balanced parentheses and backslash escapes
 * stay inside, whitespace or an unmatched `)` ends it; -1 when parentheses stay unbalanced.
 */
function inlineDestinationEnd(text: string, from: number, limit: number): number {
  let i = from;
  let depth = 0;
  while (i < limit) {
    const ch = text[i];
    if (ch === undefined || /\s/.test(ch) || ch === '<' || ch === '>') break;
    if (escapedDestinationChar(text, i)) {
      i += 2;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      if (depth === 0) break;
      depth -= 1;
    }
    i += 1;
  }
  return depth === 0 ? i : -1;
}

/**
 * The destination spans of the Markdown links, images and link reference definitions in a body. Each opening line's
 * ordered blockquote and list-item containers are retained and consumed again on continuation lines (with lazy
 * paragraph continuation for links), tabs measured in columns, so a destination, title or closing parenthesis on a
 * later line is found at its absolute source offsets. Link text, image alt text and titles stay untouched, so
 * references written in them remain readable.
 */
function markdownDestinations(text: string): readonly { readonly from: number; readonly to: number }[] {
  const spans: { readonly from: number; readonly to: number }[] = [];
  const lines = sourceLines(text);
  const lineIndexAt = (offset: number): number => {
    let lo = 0;
    let hi = lines.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const line = lines[mid];
      if (line !== undefined && line.start <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  /**
   * The position after skipping whitespace from `from` on line `lineIndex`, crossing line breaks according to
   * `continuation`: not at all (`line`), only inside the link's ordered `containers`, or also lazily in its paragraph;
   * undefined at the end of the text, at a blank line, or where a container or paragraph ended.
   */
  const skipWhitespace = (
    from: number,
    lineIndex: number,
    containers: readonly ContainerStep[],
    continuation: Continuation,
  ): { readonly at: number; readonly lineIndex: number } | undefined => {
    let at = from;
    let li = lineIndex;
    for (;;) {
      while (at < text.length && (text[at] === ' ' || text[at] === '\t')) at += 1;
      if (at < text.length && text[at] === '\r' && text[at + 1] === '\n') at += 1;
      if (at >= text.length) return undefined;
      if (text[at] !== '\n') return { at, lineIndex: li };
      if (continuation === 'line') return undefined;
      const next = lines[li + 1];
      if (next === undefined) return undefined;
      const expanded = expandText(text, next.start, next.start + next.text.length);
      const contentStart =
        continuation === 'lazy' ? lazyContentStart(expanded.text, containers) : continueContainers(expanded.text, containers);
      if (contentStart === undefined) return undefined;
      let s = contentStart;
      while (s < expanded.text.length && expanded.text[s] === ' ') s += 1;
      if (s >= expanded.text.length) return undefined;
      if (interruptsParagraph(expanded.text.slice(s))) return undefined;
      at = expanded.at(s);
      li += 1;
    }
  };
  /**
   * The end of a link title opened at `from` (\`"\`, \`'\` or \`(\`), or undefined when it is unfinished or a
   * line it spans is blank or interrupts the paragraph.
   */
  const titleEnd = (
    from: number,
    lineIndex: number,
    containers: readonly ContainerStep[],
    continuation: Continuation,
  ): number | undefined => {
    const open = text[from];
    const quoted = open === '"' || open === "'";
    if (!quoted && open !== '(') return undefined;
    const closer = quoted ? (open as string) : ')';
    let at = from + 1;
    let li = lineIndex;
    while (at < text.length) {
      const ch = text[at];
      if (ch === '\\' && at + 1 < text.length && text[at + 1] !== '\n' && text[at + 1] !== '\r') {
        at += 2;
        continue;
      }
      if (ch === closer) return at + 1;
      if (!quoted && ch === '(') return undefined;
      if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[at + 1] === '\n') at += 1;
        if (continuation === 'line') return undefined;
        const next = lines[li + 1];
        if (next === undefined) return undefined;
        const expanded = expandText(text, next.start, next.start + next.text.length);
        const contentStart =
          continuation === 'lazy' ? lazyContentStart(expanded.text, containers) : continueContainers(expanded.text, containers);
        if (contentStart === undefined) return undefined;
        let s = contentStart;
        while (s < expanded.text.length && expanded.text[s] === ' ') s += 1;
        if (s >= expanded.text.length) return undefined;
        if (interruptsParagraph(expanded.text.slice(s))) return undefined;
        at = expanded.at(s);
        li += 1;
        continue;
      }
      at += 1;
    }
    return undefined;
  };
  /** The end of an angle-bracket destination opened at `from`, or undefined when it is unfinished. */
  const angleDestinationEnd = (from: number): number | undefined => {
    let j = from + 1;
    while (j < text.length && text[j] !== '>' && text[j] !== '\n' && text[j] !== '\r') {
      if (text[j] === '\\' && j + 1 < text.length) j += 1;
      j += 1;
    }
    return text[j] === '>' ? j + 1 : undefined;
  };
  /** Whether only whitespace, and optionally a valid title, follows a definition's destination on its line. */
  const definitionRestIsValid = (from: number, lineIndex: number, containers: readonly ContainerStep[]): boolean => {
    let j = from;
    while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j += 1;
    if (j >= text.length || text[j] === '\n' || text[j] === '\r') return true;
    if (text[j] !== '"' && text[j] !== "'" && text[j] !== '(') return false;
    const afterTitle = titleEnd(j, lineIndex, containers, 'strict');
    if (afterTitle === undefined) return false;
    let k = afterTitle;
    while (k < text.length && (text[k] === ' ' || text[k] === '\t')) k += 1;
    return k >= text.length || text[k] === '\n' || text[k] === '\r';
  };
  for (let i = 0; i + 1 < text.length; i += 1) {
    if (text[i] !== ']' || text[i + 1] !== '(' || isEscapedAt(text, i)) continue;
    const openLine = lineIndexAt(i);
    const openLineInfo = lines[openLine];
    const containers = openLineInfo?.containers ?? [];
    // A link opened in an ATX heading cannot leave that line; other links may continue lazily in their paragraph.
    const inHeading =
      openLineInfo !== undefined && /^ {0,3}#{1,6}(?:[ \t]|$)/.test(openLineInfo.expanded.slice(openLineInfo.contentStart));
    const continuation: Continuation = inHeading ? 'line' : 'lazy';
    const startAt = skipWhitespace(i + 2, openLine, containers, continuation);
    if (startAt === undefined) continue;
    const start = startAt.at;
    let destEnd: number;
    if (text[start] === '<') {
      const angleEnd = angleDestinationEnd(start);
      if (angleEnd === undefined) continue;
      destEnd = angleEnd;
    } else {
      destEnd = inlineDestinationEnd(text, start, text.length);
      if (destEnd < start) continue;
    }
    // Only a complete link masks its destination: an optional title, then the unescaped closing parenthesis, each
    // allowed to continue on a later line inside the same containers (or lazily in the same paragraph).
    const afterDest = skipWhitespace(destEnd, startAt.lineIndex, containers, continuation);
    if (afterDest === undefined) continue;
    if (text[afterDest.at] !== ')') {
      if (text[afterDest.at] !== '"' && text[afterDest.at] !== "'" && text[afterDest.at] !== '(') continue;
      const afterTitle = titleEnd(afterDest.at, afterDest.lineIndex, containers, continuation);
      if (afterTitle === undefined) continue;
      const afterTitlePos = skipWhitespace(afterTitle, lineIndexAt(afterTitle), containers, continuation);
      if (afterTitlePos === undefined || text[afterTitlePos.at] !== ')') continue;
    }
    if (destEnd > start) spans.push({ from: start, to: destEnd });
  }
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (line === undefined) continue;
    const rest = line.expanded.slice(line.contentStart);
    const definition = /^ {0,3}\[((?:[^\]\\]|\\.)*)\]:/.exec(rest);
    // A footnote definition (\`[^1]: …\`) is prose, not a link reference definition.
    if (definition === null || (definition[1] ?? '').startsWith('^')) continue;
    const expanded = expandText(text, line.start, line.start + line.text.length);
    const afterColon = expanded.at(line.contentStart + definition[0].length);
    const startAt = skipWhitespace(afterColon, lineIndex, line.containers, 'strict');
    if (startAt === undefined) continue;
    const start = startAt.at;
    if (text[start] === '<') {
      const angleEnd = angleDestinationEnd(start);
      if (angleEnd !== undefined && definitionRestIsValid(angleEnd, startAt.lineIndex, line.containers)) spans.push({ from: start, to: angleEnd });
      continue;
    }
    let end = start;
    while (end < text.length && !/\s/.test(text[end] ?? '')) end += 1;
    if (end > start && definitionRestIsValid(end, startAt.lineIndex, line.containers)) spans.push({ from: start, to: end });
  }
  return spans;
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

/** One image construct at the end of the text before a figure label: `![alt](destination "title")`. */
export interface CrossRefImage {
  /** The alt text as written between the brackets. */
  readonly alt: string;
  /** Offset of the `!` that opens the image. */
  readonly from: number;
  /** Offset of the `(` that opens the destination. */
  readonly openParen: number;
  /** Offset where the destination starts (just after `(`). */
  readonly destinationFrom: number;
  /** Offset where the destination ends (before the closing `)` or trailing whitespace). */
  readonly destinationTo: number;
  /** Offset of the `)` that closes the image. */
  readonly closeParen: number;
  /** Offsets of the title's text between its quotes, when a double-quoted title is present. */
  readonly titleFrom?: number;
  readonly titleTo?: number;
  /** The title's text as written, when present. */
  readonly title?: string;
  /** Offset just past the closing `)`. */
  readonly to: number;
}

/**
 * The index of the \`]\` closing the alt text opened at `from` (\`![\`), counting nested brackets and skipping
 * backslash escapes and code spans; -1 when none closes before `limit`.
 */
function imageAltEnd(text: string, from: number, limit: number): number {
  let depth = 0;
  let i = from + 2;
  while (i < limit) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      let open = 0;
      while (i + open < limit && text[i + open] === '`') open += 1;
      let j = i + open;
      let closed = false;
      while (j < limit) {
        if (text[j] === '`') {
          let close = 0;
          while (j + close < limit && text[j + close] === '`') close += 1;
          if (close === open) {
            j += close;
            closed = true;
            break;
          }
          j += close;
        } else {
          j += 1;
        }
      }
      i = closed ? j : i + open;
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      if (depth === 0) return i;
      depth -= 1;
    } else if (ch === '\n') return -1;
    i += 1;
  }
  return -1;
}

/**
 * The image construct ending at `end` with only whitespace after its closing `)` (`![alt](destination "title")`).
 * The destination may hold balanced parentheses and backslash escapes, as CommonMark allows; the optional title is
 * double-quoted, the form the picture model writes. Offsets are relative to `text`.
 */
export function imageBefore(text: string, end: number): CrossRefImage | undefined {
  let closeParen = end;
  while (closeParen > 0 && /\s/.test(text[closeParen - 1] ?? '')) closeParen -= 1;
  closeParen -= 1;
  if (closeParen < 0 || text[closeParen] !== ')') return undefined;
  for (let from = text.lastIndexOf('![', closeParen - 1); from >= 0; from = from === 0 ? -1 : text.lastIndexOf('![', from - 1)) {
    if (isEscapedAt(text, from)) continue;
    const altEnd = imageAltEnd(text, from, closeParen);
    if (altEnd < 0 || altEnd + 1 >= closeParen || text[altEnd + 1] !== '(') continue;
    const openParen = altEnd + 1;
    let i = openParen + 1;
    if (i >= closeParen) continue;
    if (text[i] === '<') {
      let j = i + 1;
      while (j < closeParen && text[j] !== '>') {
        if (text[j] === '\\' && j + 1 < closeParen) j += 1;
        j += 1;
      }
      if (j >= closeParen || text[j] !== '>') continue;
      i = j + 1;
    } else {
      const destEnd = inlineDestinationEnd(text, i, closeParen);
      if (destEnd <= i) continue;
      i = destEnd;
    }
    const destinationTo = i;
    let j = i;
    while (j < closeParen && /\s/.test(text[j] ?? '')) j += 1;
    let titleFrom: number | undefined;
    let titleTo: number | undefined;
    if (text[j] === '"') {
      titleFrom = j + 1;
      j += 1;
      while (j < closeParen) {
        if (text[j] === '\\' && j + 1 < closeParen) {
          j += 2;
          continue;
        }
        if (text[j] === '"') break;
        j += 1;
      }
      if (j >= closeParen || text[j] !== '"') continue;
      titleTo = j;
      j += 1;
      while (j < closeParen && /\s/.test(text[j] ?? '')) j += 1;
    }
    if (j !== closeParen) continue;
    const title = titleFrom === undefined || titleTo === undefined ? undefined : text.slice(titleFrom, titleTo);
    return {
      alt: text.slice(from + 2, altEnd),
      from,
      openParen,
      destinationFrom: openParen + 1,
      destinationTo,
      closeParen,
      ...(title === undefined || titleFrom === undefined || titleTo === undefined ? {} : { titleFrom, titleTo, title }),
      to: closeParen + 1,
    };
  }
  return undefined;
}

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
  // A line of pipes alone is not a row of cells.
  return cells.length === 0 ? undefined : cells;
}

const DELIMITER_CELL = /^\s*:?-+:?\s*$/;

/**
 * The line indexes that belong to a GFM table: the header line directly above a delimiter row of the same cell count,
 * its delimiter row, and the body rows that follow before a blank line or another block start. Pipe boundaries for the
 * URL mask apply only on these lines; an ordinary line is scanned as a whole, so a pipe inside a link destination stays
 * part of its URL.
 */
function tableRowLines(lines: readonly { readonly text: string }[]): ReadonlySet<number> {
  const rows = new Set<number>();
  let index = 0;
  while (index < lines.length) {
    const headerText = lines[index]?.text ?? '';
    const delimiterText = lines[index + 1]?.text ?? '';
    const header = headerText.trim() === '' ? undefined : tableRowCells(headerText);
    const delimiter = delimiterText.trim() === '' ? undefined : tableRowCells(delimiterText);
    if (
      header !== undefined &&
      delimiter !== undefined &&
      delimiter.length === header.length &&
      delimiter.every((cell) => DELIMITER_CELL.test(cell))
    ) {
      rows.add(index);
      rows.add(index + 1);
      let body = index + 2;
      while (body < lines.length) {
        const text = lines[body]?.text ?? '';
        if (text.trim() === '' || startsBlock(text)) break;
        rows.add(body);
        body += 1;
      }
      index = body;
      continue;
    }
    index += 1;
  }
  return rows;
}

/**
 * Whether the first non-blank line after an offset opens a GFM table: a header row with a delimiter row of the same cell
 * count directly under it (`| A | B |` then `| --- | --- |`). Pipe-led prose is not a table.
 */
function tableFollows(body: string, masked: string, offset: number): boolean {
  let at = offset;
  while (at < masked.length) {
    const newline = masked.indexOf('\n', at);
    const end = newline < 0 ? masked.length : newline;
    const headerRaw = body.slice(at, end).replace(/\r$/, '');
    if (headerRaw.trim() === '') {
      at = end + 1;
      continue;
    }
    // A line masked because it is code or a comment is not a blank line: it breaks the caption from any table under it.
    if (masked.slice(at, end).replace(/\r$/, '').trim() === '') return false;
    // The cells are read from the source line: GFM splits on every unescaped pipe, including a pipe inside inline
    // code or a comment, so a masked line would count fewer cells than the parser does.
    const header = tableRowCells(headerRaw);
    if (header === undefined || newline < 0) return false;
    const after = newline + 1;
    const nextEnd = masked.indexOf('\n', after);
    const delimiter = tableRowCells(body.slice(after, nextEnd < 0 ? masked.length : nextEnd).replace(/\r$/, ''));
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
function labelIsAttached(body: string, masked: string, label: { readonly kind: CrossRefKind; readonly from: number; readonly to: number }): boolean {
  const line = maskedLineOf(masked, label.from);
  const before = masked.slice(line.start, label.from);
  const after = masked.slice(label.to, line.end);
  if (label.kind === 'fig') return imageBefore(before, before.length) !== undefined;
  if (after.trim() !== '') return false;
  if (label.kind === 'tbl') return /^\s*Table:[ \t]*/.test(before) && tableFollows(body, masked, line.end + 1);
  return HEADING_BEFORE.test(before);
}

/** Every label a body declares on the construct it names, in body order. */
export function labelsOfBody(body: string): CrossRefLabel[] {
  const masked = maskedMarkdown(body);
  // Attachment checks see a placeholder where a URL destination stands, so a labelled image with an `https:` source
  // still reads as an image, while nothing inside the URL can be read as a label or a reference.
  const attachment = maskedMarkdown(body, { urlPlaceholder: true, codePlaceholder: true });
  const out: CrossRefLabel[] = [];
  for (const match of masked.matchAll(LABEL)) {
    const kind = match[1] ?? '';
    const local = match[2] ?? '';
    if (!isCrossRefKind(kind)) continue;
    const from = match.index ?? 0;
    if (isEscapedAt(masked, from)) continue;
    const to = from + match[0].length;
    if (!labelIsAttached(body, attachment, { kind, from, to })) continue;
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
