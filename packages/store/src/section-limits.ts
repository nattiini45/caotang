/**
 * Section limits — what a limited goal counts — [goals-progress.md §11](docs/architecture/goals-progress.md).
 *
 * A section limit is a project goal attached to a folder or the manuscript root that can leave parts of the section out of
 * its count: footnote definitions and markers, image captions, and descendant nodes carrying the keyword `references` or
 * `appendix`. The counted text is only read here; no function writes anything, and the same rule serves a goal's progress
 * and the hooks `words` check's enforcement.
 *
 * Markdown is read, not counted away: fenced code blocks and inline code spans (also across a soft line break) and
 * backslash escapes are literal text, so footnote syntax inside them is not a footnote, and a reference-style image's
 * caption is the title of the first definition its label resolves to, on the same line or a continuation line. Line endings
 * are normalised to LF before any offset is taken.
 *
 * Pages are an estimate: one page for each 250 counted words (the double-spaced manuscript page), so the count never
 * depends on fonts, paper or a layout pass.
 */
import type { TreeNode } from './manifest.js';
import { getBody, nodeById, type ProjectState } from './state.js';
import { countBody } from './word-count.js';

/** goals-progress §11: the parts a limited goal can leave out of its count. */
export const LIMIT_EXCLUSIONS = ['footnotes', 'references', 'appendix', 'captions'] as const;

export type LimitExclusion = (typeof LIMIT_EXCLUSIONS)[number];

/** The metrics a limited goal counts: words, non-whitespace characters, or estimated pages. */
export type LimitMetric = 'words' | 'chars' | 'pages';

/** goals-progress §11: counted words to an estimated page. */
export const LIMIT_WORDS_PER_PAGE = 250;

const FOOTNOTE_DEFINITION = /^ {0,3}\[\^[^\]\s]+\]:/;
const INDENTED = /^(?: {4}|\t)/;
const ATX_HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;

/** CRLF and lone CR line endings become LF, so offsets and slices agree whatever the body's line endings are. */
function normaliseNewlines(body: string): string {
  return body.replace(/\r\n?/g, '\n');
}

interface Fence {
  readonly char: string;
  readonly length: number;
}

/** The fence a line opens, if any: three or more backticks or tildes with up to three leading spaces. */
function fenceOpen(line: string): Fence | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (match === null) return undefined;
  const fence = match[1] ?? '';
  const info = match[2] ?? '';
  // A backtick fence's info string may not contain a backtick; such a line is inline code.
  if (fence[0] === '`' && info.includes('`')) return undefined;
  return { char: fence[0] ?? '`', length: fence.length };
}

/** Whether a line closes the open fence: the same character, at least as long, and nothing but spaces after it. */
function fenceClose(line: string, fence: Fence): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return match !== null && match[1]?.[0] === fence.char && (match[1]?.length ?? 0) >= fence.length;
}

/** Which lines of a body sit inside a fenced code block, the fence lines included. Fenced code is literal text, never markup. */
function fencedLines(lines: readonly string[]): boolean[] {
  const mask: boolean[] = [];
  let fence: Fence | undefined;
  for (const line of lines) {
    if (fence !== undefined) {
      mask.push(true);
      if (fenceClose(line, fence)) fence = undefined;
      continue;
    }
    const open = fenceOpen(line);
    if (open !== undefined) {
      fence = open;
      mask.push(true);
    } else {
      mask.push(false);
    }
  }
  return mask;
}

/** A run of contiguous non-blank lines outside any fence, both endpoints included. */
interface Paragraph {
  readonly fromLine: number;
  readonly toLine: number;
}

/**
 * A body laid out for reading: its LF-normalised text, its lines and each line's absolute start, which lines are fenced
 * code, the absolute [start, end) ranges of its inline code spans, and its paragraphs. A code span may cross a soft line
 * break inside one paragraph, but never a blank line or a fence.
 */
interface BodyLayout {
  readonly text: string;
  readonly lines: readonly string[];
  readonly starts: readonly number[];
  readonly fenced: readonly boolean[];
  readonly code: ReadonlyArray<readonly [number, number]>;
  readonly paragraphs: readonly Paragraph[];
}

/** The matched backtick code spans of one paragraph, as absolute ranges. */
function findCodeSpans(text: string, from: number, to: number, out: Array<[number, number]>): void {
  let at = from;
  while (at < to) {
    const ch = text[at];
    if (ch === '\\' && at + 1 < to && text[at + 1] !== '\n') {
      at += 2;
      continue;
    }
    if (ch !== '`') {
      at += 1;
      continue;
    }
    let run = 1;
    while (at + run < to && text[at + run] === '`') run += 1;
    let search = at + run;
    let close = -1;
    while (search < to) {
      if (text[search] === '`') {
        let length = 1;
        while (search + length < to && text[search + length] === '`') length += 1;
        if (length === run) {
          close = search;
          break;
        }
        search += length;
        continue;
      }
      search += 1;
    }
    if (close === -1) {
      at += run;
      continue;
    }
    out.push([at, close + run]);
    at = close + run;
  }
}

function layoutBody(body: string): BodyLayout {
  const text = normaliseNewlines(body);
  const lines = text.split('\n');
  const fenced = fencedLines(lines);
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const code: Array<[number, number]> = [];
  const paragraphs: Paragraph[] = [];
  let index = 0;
  while (index < lines.length) {
    if (fenced[index] === true || (lines[index] ?? '').trim() === '') {
      index += 1;
      continue;
    }
    let end = index;
    while (end + 1 < lines.length && fenced[end + 1] !== true && (lines[end + 1] ?? '').trim() !== '') end += 1;
    paragraphs.push({ fromLine: index, toLine: end });
    const from = starts[index] ?? 0;
    const to = (starts[end] ?? 0) + (lines[end]?.length ?? 0);
    findCodeSpans(text, from, to, code);
    index = end + 1;
  }
  return { text, lines, starts, fenced, code, paragraphs };
}

/** The line-relative [start, end) ranges of a line that sit inside an inline code span. */
function protectedRanges(layout: BodyLayout, lineIndex: number): Array<[number, number]> {
  const lineStart = layout.starts[lineIndex] ?? 0;
  const lineEnd = lineStart + (layout.lines[lineIndex]?.length ?? 0);
  let low = 0;
  let high = layout.code.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((layout.code[mid]?.[1] ?? 0) <= lineStart) low = mid + 1;
    else high = mid;
  }
  const ranges: Array<[number, number]> = [];
  for (let at = low; at < layout.code.length; at += 1) {
    const span = layout.code[at];
    if (span === undefined) continue;
    if (span[0] >= lineEnd) break;
    const from = Math.max(span[0], lineStart) - lineStart;
    const to = Math.min(span[1], lineEnd) - lineStart;
    if (to > from) ranges.push([from, to]);
  }
  return ranges;
}

/** Whether `index` lies in one of the sorted, non-overlapping protected ranges. */
function inProtectedRange(ranges: readonly (readonly [number, number])[], index: number): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const range = ranges[mid];
    if (range === undefined) return false;
    if (index < range[0]) high = mid - 1;
    else if (index >= range[1]) low = mid + 1;
    else return true;
  }
  return false;
}

/** A line with `transform` applied outside its protected inline code ranges, which are copied verbatim. */
function outsideCodeRanges(line: string, ranges: readonly (readonly [number, number])[], transform: (chunk: string) => string): string {
  if (ranges.length === 0) return transform(line);
  let out = '';
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) out += transform(line.slice(at, start));
    out += line.slice(start, end);
    at = end;
  }
  if (at < line.length) out += transform(line.slice(at));
  return out;
}

/** The second character of every backslash escape in `text`; a backslash before a line break is not an escape. */
function escapeMask(text: string): Uint8Array {
  const escaped = new Uint8Array(text.length);
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === '\\' && at + 1 < text.length && text[at + 1] !== '\n') {
      escaped[at + 1] = 1;
      at += 1;
    }
  }
  return escaped;
}

/** The next unescaped occurrence of `char` at or after each index, or -1. */
function nextUnescaped(text: string, escaped: Uint8Array, char: string): Int32Array {
  const next = new Int32Array(text.length + 1).fill(-1);
  for (let at = text.length - 1; at >= 0; at -= 1) {
    next[at] = text[at] === char && escaped[at] !== 1 ? at : (next[at + 1] ?? -1);
  }
  return next;
}

/** The next unescaped whitespace character at or after each index, or the text's length. */
function nextWhitespace(text: string, escaped: Uint8Array): Int32Array {
  const next = new Int32Array(text.length + 1);
  next[text.length] = text.length;
  for (let at = text.length - 1; at >= 0; at -= 1) {
    const whitespace = escaped[at] !== 1 && /\s/.test(text[at] ?? '');
    next[at] = whitespace ? at : (next[at + 1] ?? text.length);
  }
  return next;
}

/** The next line break at or after each index, or the text's length. */
function nextNewline(text: string): Int32Array {
  const next = new Int32Array(text.length + 1);
  next[text.length] = text.length;
  for (let at = text.length - 1; at >= 0; at -= 1) {
    next[at] = text[at] === '\n' ? at : (next[at + 1] ?? text.length);
  }
  return next;
}

/** Every pair of `opener`…`closer` in one pass, skipping escapes and, when given, protected code ranges. */
function pairMap(
  text: string,
  escaped: Uint8Array,
  ranges: readonly (readonly [number, number])[] | undefined,
  opener: string,
  closer: string,
): Map<number, number> {
  const pairs = new Map<number, number>();
  const open: number[] = [];
  for (let at = 0; at < text.length; at += 1) {
    if (ranges !== undefined && ranges.length > 0 && inProtectedRange(ranges, at)) continue;
    if (escaped[at] === 1) continue;
    const ch = text[at];
    if (ch === opener) open.push(at);
    else if (ch === closer) {
      const start = open.pop();
      if (start !== undefined) pairs.set(start, at);
    }
  }
  return pairs;
}

/**
 * A chunk of prose without its GFM footnote markers: `[^label]` is dropped (with an empty replacement, so `word[^1].`
 * stays one word), while an escaped `\[^label]` stays as written. The next closing bracket and the next whitespace are
 * found from one index pass, so neither an unclosed opener nor many invalid labels sharing one closer rescan the chunk.
 */
function stripMarkersInChunk(chunk: string): string {
  if (!chunk.includes('[^')) return chunk;
  const escaped = escapeMask(chunk);
  const nextClose = nextUnescaped(chunk, escaped, ']');
  const nextSpace = new Int32Array(chunk.length + 1);
  nextSpace[chunk.length] = chunk.length;
  for (let at = chunk.length - 1; at >= 0; at -= 1) {
    nextSpace[at] = /\s/.test(chunk[at] ?? '') ? at : (nextSpace[at + 1] ?? chunk.length);
  }
  let out = '';
  let index = 0;
  while (index < chunk.length) {
    const ch = chunk[index] ?? '';
    if (ch === '\\' && index + 1 < chunk.length && chunk[index + 1] !== '\n') {
      out += ch + (chunk[index + 1] ?? '');
      index += 2;
      continue;
    }
    if (ch === '[' && chunk[index + 1] === '^') {
      const close = nextClose[index + 2] ?? -1;
      if (close === -1) {
        // No closing bracket remains anywhere after this opener, so no marker can close: the rest is literal text.
        out += chunk.slice(index);
        break;
      }
      const empty = close === index + 2;
      const hasWhitespace = (nextSpace[index + 2] ?? chunk.length) < close;
      if (!empty && !hasWhitespace) {
        index = close + 1;
        continue;
      }
    }
    out += ch;
    index += 1;
  }
  return out;
}

/** A body without its footnote definitions and markers; fenced and inline code (across line breaks) and escapes are kept. */
function withoutFootnotes(body: string): string {
  const layout = layoutBody(body);
  const kept: string[] = [];
  let inDefinition = false;
  layout.lines.forEach((line, index) => {
    if (layout.fenced[index] === true) {
      inDefinition = false;
      kept.push(line);
      return;
    }
    const ranges = protectedRanges(layout, index);
    const startsProtected = ranges.length > 0 && ranges[0]?.[0] === 0;
    if (!startsProtected && FOOTNOTE_DEFINITION.test(line)) {
      inDefinition = true;
      return;
    }
    if (inDefinition) {
      // A note continues over blank lines and lines indented four spaces; anything else ends it.
      if (line.trim() === '' || INDENTED.test(line)) return;
      inDefinition = false;
    }
    kept.push(outsideCodeRanges(line, ranges, stripMarkersInChunk));
  });
  return kept.join('\n');
}

/** A reference label as Markdown matches it: trimmed, inner whitespace collapsed, case-folded. */
function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Whether the character at `index` is preceded by an odd number of backslashes, so it is escaped. */
function escapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  for (let at = index - 1; at >= 0 && text[at] === '\\'; at -= 1) backslashes += 1;
  return backslashes % 2 === 1;
}

/** The lookups one paragraph's inline images share: bracket and parenthesis pairs, escapes and next delimiters. */
interface InlineIndex {
  readonly escaped: Uint8Array;
  readonly brackets: ReadonlyMap<number, number>;
  readonly parens: ReadonlyMap<number, number>;
  readonly doubles: Int32Array;
  readonly singles: Int32Array;
  readonly closes: Int32Array;
  readonly angles: Int32Array;
  readonly spaces: Int32Array;
  readonly newlines: Int32Array;
}

function inlineIndex(text: string, ranges: readonly (readonly [number, number])[]): InlineIndex {
  const escaped = escapeMask(text);
  return {
    escaped,
    brackets: pairMap(text, escaped, ranges, '[', ']'),
    parens: pairMap(text, escaped, undefined, '(', ')'),
    doubles: nextUnescaped(text, escaped, '"'),
    singles: nextUnescaped(text, escaped, "'"),
    closes: nextUnescaped(text, escaped, ')'),
    angles: nextUnescaped(text, escaped, '>'),
    spaces: nextWhitespace(text, escaped),
    newlines: nextNewline(text),
  };
}

interface InlineImage {
  readonly end: number;
  readonly alt: string;
  readonly destination: string;
}

/**
 * An inline image `![alt](destination "title")` starting at `start`, or undefined. The alt text may hold inline code
 * (whose brackets are not paired in `index.brackets`); the destination may hold balanced parentheses and backslash escapes
 * and is either `<…>` (on one line) or bare; a soft line break may separate the destination from its title, and the
 * title is quoted or parenthesized and may itself cross a soft line break.
 */
function parseInlineImage(text: string, start: number, index: InlineIndex): InlineImage | undefined {
  if (text[start] !== '!' || text[start + 1] !== '[') return undefined;
  const closeAlt = index.brackets.get(start + 1);
  if (closeAlt === undefined || text[closeAlt + 1] !== '(') return undefined;
  const alt = text.slice(start + 2, closeAlt);
  let cursor = closeAlt + 2;
  while (cursor < text.length && /\s/.test(text[cursor] ?? '')) cursor += 1;
  const destinationStart = cursor;
  let destination: string;
  if (text[cursor] === '<') {
    const contentStart = cursor + 1;
    const close = index.angles[contentStart] ?? -1;
    if (close === -1) return undefined;
    const newline = index.newlines[contentStart] ?? text.length;
    if (newline < close) return undefined;
    destination = text.slice(destinationStart, close + 1);
    cursor = close + 1;
  } else {
    const limit = cursor < text.length ? (index.spaces[cursor] ?? text.length) : text.length;
    let at = cursor;
    while (at < limit) {
      const ch = text[at] ?? '';
      if (index.escaped[at] === 1) {
        at += 1;
        continue;
      }
      if (ch === '(') {
        const close = index.parens.get(at);
        if (close === undefined || close >= limit) return undefined;
        at = close + 1;
        continue;
      }
      if (ch === ')') break;
      at += 1;
    }
    destination = text.slice(destinationStart, at);
    cursor = at;
  }
  if (destination === '') return undefined;
  const titleStart = cursor;
  while (cursor < text.length && /\s/.test(text[cursor] ?? '')) cursor += 1;
  const opener = text[cursor];
  if (cursor > titleStart && (opener === '"' || opener === "'" || opener === '(')) {
    const closers = opener === '"' ? index.doubles : opener === "'" ? index.singles : index.closes;
    const closer = closers[cursor + 1] ?? -1;
    if (closer === -1 || (opener === '(' && index.parens.get(cursor) !== closer)) return undefined;
    cursor = closer + 1;
  }
  while (cursor < text.length && /\s/.test(text[cursor] ?? '')) cursor += 1;
  if (text[cursor] !== ')') return undefined;
  return { end: cursor + 1, alt, destination };
}

/**
 * A paragraph with its inline images reduced to alt text and destination and its image reference labels collected:
 * inline `![alt](destination "title")` (across soft line breaks too), full `![alt][label]`, collapsed `![alt][]` and
 * shortcut `![label]`. Escaped openers (an odd number of backslashes before `!`) and code ranges are literal, the
 * brackets of a full or collapsed reference must be adjacent, and a shortcut image before a separate link
 * (`![Map] [guide]`) is the image's own label only.
 */
function rewriteImages(text: string, ranges: readonly (readonly [number, number])[], labels: Set<string>): string {
  const index = inlineIndex(text, ranges);
  let out = '';
  let at = 0;
  while (at < text.length) {
    const ch = text[at] ?? '';
    if (ch !== '!' || escapedAt(text, at) || (ranges.length > 0 && inProtectedRange(ranges, at))) {
      out += ch;
      at += 1;
      continue;
    }
    const inline = parseInlineImage(text, at, index);
    if (inline !== undefined) {
      out += `![${inline.alt}](${inline.destination})`;
      at = inline.end;
      continue;
    }
    if (text[at + 1] === '[') {
      const closeAlt = index.brackets.get(at + 1);
      if (closeAlt !== undefined) {
        const alt = text.slice(at + 2, closeAlt);
        let label: string | undefined;
        let end = closeAlt + 1;
        if (text[closeAlt + 1] === '[') {
          const closeLabel = index.brackets.get(closeAlt + 1);
          if (closeLabel !== undefined) {
            const raw = text.slice(closeAlt + 2, closeLabel);
            label = raw.trim() === '' ? alt : raw;
            end = closeLabel + 1;
          }
        }
        if (label === undefined && text[closeAlt + 1] !== '(' && text[closeAlt + 1] !== '[') {
          label = alt;
        }
        if (label !== undefined) {
          if (label.trim() !== '') labels.add(normalizeLabel(label));
          out += text.slice(at, end);
          at = end;
          continue;
        }
      }
    }
    out += ch;
    at += 1;
  }
  return out;
}

/** The line whose start is at or just before `offset`, found by a binary search over the line starts. */
function lineOfOffset(layout: BodyLayout, offset: number): number {
  let low = 0;
  let high = layout.lines.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if ((layout.starts[mid] ?? 0) <= offset) low = mid;
    else high = mid - 1;
  }
  return low;
}

interface ReferenceDefinition {
  readonly label: string;
  readonly title?: readonly [number, number];
  readonly endLine: number;
}

/**
 * The reference definition that starts on `startLine`, with its label, its title's absolute span when it has one (on the
 * same line or a continuation line) and the line it ends on, or undefined when the line does not begin a valid definition.
 * The destination may hold escapes and either angle brackets or balanced parentheses; a title may span lines but not a
 * blank line or a fence. A tentative continuation title that does not parse leaves a valid titleless definition ending on
 * the destination line; a malformed tail on the destination line itself is still refused.
 */
function parseReferenceDefinition(
  layout: BodyLayout,
  startLine: number,
  paragraphEnd: Int32Array,
  closers: Readonly<Record<string, Int32Array>>,
  openParens: Int32Array,
): ReferenceDefinition | undefined {
  const text = layout.text;
  const lineEndAt = (index: number): number => (layout.starts[index] ?? 0) + (layout.lines[index]?.length ?? 0);
  let line = startLine;
  let at = layout.starts[startLine] ?? 0;
  let spaces = 0;
  while (spaces < 3 && text[at] === ' ') {
    at += 1;
    spaces += 1;
  }
  if (text[at] !== '[') return undefined;
  at += 1;
  const labelStart = at;
  const labelEnd = lineEndAt(line);
  while (at < labelEnd) {
    const ch = text[at];
    if (ch === '\\' && at + 1 < labelEnd) {
      at += 2;
      continue;
    }
    if (ch === ']' || ch === '[') break;
    at += 1;
  }
  if (text[at] !== ']') return undefined;
  const label = text.slice(labelStart, at);
  if (label.trim() === '') return undefined;
  at += 1;
  if (text[at] !== ':') return undefined;
  at += 1;
  while (at < lineEndAt(line) && (text[at] === ' ' || text[at] === '\t')) at += 1;
  if (at >= lineEndAt(line)) {
    // The destination may sit on the next line.
    const next = line + 1;
    if (next >= layout.lines.length || layout.fenced[next] === true || (layout.lines[next] ?? '').trim() === '') return undefined;
    line = next;
    at = layout.starts[line] ?? 0;
    let indent = 0;
    while (indent < 3 && text[at] === ' ') {
      at += 1;
      indent += 1;
    }
  }
  const destinationStart = at;
  const destinationEnd = lineEndAt(line);
  if (text[at] === '<') {
    at += 1;
    while (at < destinationEnd && text[at] !== '>') {
      if (text[at] === '\\' && at + 1 < destinationEnd) at += 2;
      else at += 1;
    }
    if (text[at] !== '>') return undefined;
    at += 1;
  } else {
    let depth = 0;
    while (at < destinationEnd) {
      const ch = text[at] ?? '';
      if (ch === '\\' && at + 1 < destinationEnd) {
        at += 2;
        continue;
      }
      if (ch === ' ' || ch === '\t') break;
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        if (depth === 0) return undefined;
        depth -= 1;
      }
      at += 1;
    }
    if (depth !== 0 || at === destinationStart) return undefined;
  }
  const afterDestination = at;
  const withoutTitle = (): ReferenceDefinition => ({ label: normalizeLabel(label), endLine: line });
  while (at < destinationEnd && (text[at] === ' ' || text[at] === '\t')) at += 1;
  let titleLine = line;
  let titleAt = at;
  let titleOnNextLine = false;
  if (at >= destinationEnd) {
    const next = line + 1;
    if (next < layout.lines.length && layout.fenced[next] !== true) {
      const nextLine = layout.lines[next] ?? '';
      if (nextLine.trim() !== '') {
        let probe = layout.starts[next] ?? 0;
        let indent = 0;
        while (indent < 3 && text[probe] === ' ') {
          probe += 1;
          indent += 1;
        }
        const ch = text[probe];
        if (ch === '"' || ch === "'" || ch === '(') {
          titleLine = next;
          titleAt = probe;
          titleOnNextLine = true;
        }
      }
    }
  }
  const endOfTitleLine = lineEndAt(titleLine);
  if (titleAt < endOfTitleLine) {
    const opener = text[titleAt];
    if (opener === '"' || opener === "'" || opener === '(') {
      // A title on the same line needs whitespace after the destination.
      if (!titleOnNextLine && titleAt === afterDestination) return undefined;
      const closer = opener === '(' ? ')' : opener;
      const titleStart = titleAt;
      // A title may cross the soft breaks of its paragraph but not a blank line or a fence. The next unescaped closer was
      // indexed once for the whole body, so an unclosed title costs one lookup rather than a scan of every line after it.
      const lastParagraphLine = paragraphEnd[titleLine] ?? titleLine;
      const titleLimit = lineEndAt(lastParagraphLine);
      const closerAt = closers[closer]?.[titleAt + 1] ?? -1;
      if (closerAt === -1 || closerAt >= titleLimit) return titleOnNextLine ? withoutTitle() : undefined;
      // A parenthesized title holds no unescaped '(' of its own: another opener before the closer means this opener does
      // not close here, so it is rejected at once and only the last opener before a shared tail looks past it.
      if (opener === '(') {
        const nested = openParens[titleAt + 1] ?? -1;
        if (nested !== -1 && nested < closerAt) return titleOnNextLine ? withoutTitle() : undefined;
      }
      const lastLine = lineOfOffset(layout, closerAt);
      let tail = closerAt + 1;
      const tailEnd = lineEndAt(lastLine);
      while (tail < tailEnd && (text[tail] === ' ' || text[tail] === '\t')) tail += 1;
      if (tail < tailEnd) return titleOnNextLine ? withoutTitle() : undefined;
      return { label: normalizeLabel(label), title: [titleStart, closerAt + 1], endLine: lastLine };
    }
  }
  if (at < destinationEnd) return undefined;
  return withoutTitle();
}

/** The text with every given [start, end) range cut out. */
function cutRanges(text: string, ranges: readonly (readonly [number, number])[]): string {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  let out = '';
  let at = 0;
  for (const [from, to] of sorted) {
    if (from < at) continue;
    out += text.slice(at, from);
    at = to;
  }
  return out + text.slice(at);
}

/** A reader of the reference definition starting on a line, with the body's delimiters indexed once for all of them. */
function referenceReader(layout: BodyLayout): (line: number) => ReferenceDefinition | undefined {
  const paragraphEnd = new Int32Array(layout.lines.length);
  for (let line = 0; line < layout.lines.length; line += 1) paragraphEnd[line] = line;
  for (const paragraph of layout.paragraphs) {
    for (let line = paragraph.fromLine; line <= paragraph.toLine; line += 1) paragraphEnd[line] = paragraph.toLine;
  }
  const escaped = escapeMask(layout.text);
  const closers: Record<string, Int32Array> = {
    ')': nextUnescaped(layout.text, escaped, ')'),
    '"': nextUnescaped(layout.text, escaped, '"'),
    "'": nextUnescaped(layout.text, escaped, "'"),
  };
  const openParens = nextUnescaped(layout.text, escaped, '(');
  return (line) => parseReferenceDefinition(layout, line, paragraphEnd, closers, openParens);
}

/**
 * The body without the caption titles of the reference definitions its images resolve to. The first valid definition of a
 * label wins — including a titleless one — and later definitions with the same label are unused and stay as written; a
 * title may sit on the definition line or continue on the lines after it.
 */
function withoutReferenceTitles(body: string, labels: ReadonlySet<string>): string {
  const layout = layoutBody(body);
  const definitionAt = referenceReader(layout);
  const seen = new Set<string>();
  const removals: Array<readonly [number, number]> = [];
  let index = 0;
  while (index < layout.lines.length) {
    const ranges = protectedRanges(layout, index);
    if (layout.fenced[index] === true || (ranges.length > 0 && ranges[0]?.[0] === 0)) {
      index += 1;
      continue;
    }
    const definition = definitionAt(index);
    if (definition === undefined) {
      index += 1;
      continue;
    }
    if (!seen.has(definition.label)) {
      seen.add(definition.label);
      if (labels.has(definition.label) && definition.title !== undefined) removals.push(definition.title);
    }
    index = definition.endLine + 1;
  }
  return removals.length === 0 ? layout.text : cutRanges(layout.text, removals);
}

/**
 * A body without image captions: an inline image keeps its alt text (inline code included) and destination and loses its
 * title, and the first definition a reference-style image (`![alt][label]`) resolves to loses its title — on its own or a
 * continuation line — while its label and destination stay, as do unused definitions and link definitions no image uses.
 * Fenced code, inline code (across line breaks) and escapes stay as written.
 */
function withoutCaptions(body: string): string {
  const layout = layoutBody(body);
  const labels = new Set<string>();
  const out: string[] = [];
  const definitionAt = referenceReader(layout);
  let lineIndex = 0;
  // The span cursor advances monotonically across paragraphs: each paragraph consumes only the code spans from there on,
  // so the whole walk through the body's spans is linear.
  let spanIndex = 0;
  for (const paragraph of layout.paragraphs) {
    while (lineIndex < paragraph.fromLine) {
      out.push(layout.lines[lineIndex] ?? '');
      lineIndex += 1;
    }
    const rewrite = (fromLine: number, toLine: number): void => {
      const from = layout.starts[fromLine] ?? 0;
      const to = (layout.starts[toLine] ?? 0) + (layout.lines[toLine]?.length ?? 0);
      const text = layout.text.slice(from, to);
      while (spanIndex < layout.code.length && (layout.code[spanIndex]?.[1] ?? 0) <= from) spanIndex += 1;
      const ranges: Array<[number, number]> = [];
      for (let at = spanIndex; at < layout.code.length; at += 1) {
        const span = layout.code[at];
        if (span === undefined) continue;
        if (span[0] >= to) break;
        ranges.push([Math.max(span[0], from) - from, Math.min(span[1], to) - from]);
      }
      out.push(rewriteImages(text, ranges, labels));
    };
    // A definition cannot interrupt running prose: it starts the paragraph or follows a heading or another definition.
    let proseFrom = paragraph.fromLine;
    let line = paragraph.fromLine;
    while (line <= paragraph.toLine) {
      const definition = definitionAt(line);
      if (definition !== undefined) {
        if (proseFrom < line) rewrite(proseFrom, line - 1);
        while (line <= definition.endLine) {
          out.push(layout.lines[line] ?? '');
          line += 1;
        }
        proseFrom = line;
      } else if (ATX_HEADING.test(layout.lines[line] ?? '')) {
        line += 1;
      } else {
        break;
      }
    }
    if (proseFrom <= paragraph.toLine) rewrite(proseFrom, paragraph.toLine);
    lineIndex = paragraph.toLine + 1;
  }
  while (lineIndex < layout.lines.length) {
    out.push(layout.lines[lineIndex] ?? '');
    lineIndex += 1;
  }
  const inline = out.join('\n');
  if (labels.size === 0) return inline;
  return withoutReferenceTitles(inline, labels);
}

/**
 * The text of a body a limited goal counts (goals-progress §11): the body with the excluded parts removed.
 * - `footnotes`: every GFM footnote definition (a `[^label]:` line and its indented continuation blocks) and every
 *   `[^label]` marker outside code and escapes.
 * - `captions`: the caption of an inline or reference-style Markdown image — its title, with any placement suffix —
 *   leaving alt text, destination, definition labels and unrelated definitions.
 * - `references` and `appendix` leave out whole nodes, so they are read by {@link sectionLimitCount}, not here.
 */
export function limitBodyText(body: string, exclude: readonly LimitExclusion[]): string {
  let text = body;
  if (exclude.includes('footnotes')) text = withoutFootnotes(text);
  if (exclude.includes('captions')) text = withoutCaptions(text);
  return text;
}

/** Characters as the `chars` metric counts them (goals-progress §9.2): non-whitespace code points. */
function nonWhitespace(text: string): number {
  let count = 0;
  for (const character of text) if (!/\s/u.test(character)) count += 1;
  return count;
}

export interface SectionLimitOptions {
  /** Bodies that stand in for a document's stored body: the prose a call is about to write. */
  readonly replace?: ReadonlyMap<string, string>;
  /** Documents a read rule withholds, which a limit count must not read. */
  readonly skip?: ReadonlySet<string>;
  /** Refuse a section whose bodies are longer than this many characters, as a hook's prose cap does. */
  readonly cap?: number;
}

/**
 * Thrown when a section's bodies pass the read cap (goals-progress §11). `count` is the section's metric over the documents
 * completed before the cap was reached, so a caller can tell an overrun that the rest of the section cannot lower.
 */
export class SectionLimitCapError extends Error {
  readonly count: number;

  constructor(cap: number, count: number) {
    super(`the text is over ${cap} characters`);
    this.name = 'SectionLimitCapError';
    this.count = count;
  }
}

/** Whether a node carries one of the keyword exclusions (`references`, `appendix`). */
function excludedNode(node: TreeNode, names: ReadonlySet<string>): boolean {
  if (names.size === 0) return false;
  return node.keywords.some((keyword) => names.has(keyword.trim().toLowerCase()));
}

/**
 * The body-holding ids of a folder's or the manuscript root's subtree, in tree order, leaving out excluded nodes and
 * subtrees. A document and a dialogue container each hold a body; a folder is walked, and any other node holds none.
 */
function sectionDocuments(state: ProjectState, rootId: string, exclude: readonly LimitExclusion[]): string[] {
  const children = new Map<string, TreeNode[]>();
  for (const node of state.manifest.tree) {
    if (node.parentId === null) continue;
    const list = children.get(node.parentId) ?? [];
    list.push(node);
    children.set(node.parentId, list);
  }
  const names = new Set(exclude.filter((name) => name === 'references' || name === 'appendix'));
  const ids: string[] = [];
  const walk = (id: string): void => {
    for (const child of children.get(id) ?? []) {
      if (excludedNode(child, names)) continue;
      if (child.type === 'folder') walk(child.id);
      else if (state.documents.has(child.id)) ids.push(child.id);
    }
  };
  walk(rootId);
  return ids;
}

/**
 * A section's count for one limit (goals-progress §11): the subtree of `nodeId` in every metric the goals use, with the
 * exclusions applied and, optionally, the body a call would leave a document holding. A node that is not a folder (or the
 * manuscript root) counts 0. When the read cap is passed, the thrown {@link SectionLimitCapError} carries the metric over
 * the documents completed so far.
 */
export function sectionLimitCount(
  state: ProjectState,
  nodeId: string,
  metric: LimitMetric,
  exclude: readonly LimitExclusion[] = [],
  options: SectionLimitOptions = {},
): number {
  const root = nodeById(state, nodeId);
  if (root === undefined || (root.type !== 'folder' && nodeId !== 'manuscript')) return 0;
  const exclusions = exclude.filter((name) => (LIMIT_EXCLUSIONS as readonly string[]).includes(name));
  let words = 0;
  let chars = 0;
  let read = 0;
  const total = (): number => {
    if (metric === 'pages') return words === 0 ? 0 : Math.ceil(words / LIMIT_WORDS_PER_PAGE);
    return metric === 'chars' ? chars : words;
  };
  for (const id of sectionDocuments(state, nodeId, exclusions)) {
    if (options.skip?.has(id) === true) continue;
    const body = options.replace?.get(id) ?? getBody(state, id);
    read += body.length + 1;
    if (options.cap !== undefined && read > options.cap) throw new SectionLimitCapError(options.cap, total());
    const text = limitBodyText(body, exclusions);
    words += countBody(text).words;
    if (metric === 'chars') chars += nonWhitespace(text);
  }
  return total();
}
