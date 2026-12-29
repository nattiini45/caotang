/**
 * The manuscript's `[@key]` marks, as the citation checks read them — csl.md §13, coherence.md §5.4 (#437).
 *
 * The compile-time syntax lives in `@caotang/csl` (`findCitations`). This module reads the same brackets because the coherence
 * module cannot depend on the csl engine (the engine is its own lazy chunk, csl.md §14, while this module is in the first-load
 * graph), so the scan below is a mirror of csl's reader. `test/coherence-citation-syntax.test.ts` holds the two readers to the same
 * marks on one corpus, so a syntax change cannot land in only one of them.
 *
 * The mirror reads a body in one forward pass: the nearest `]`, `@`, newline and the end of each key-character run are tabulated
 * once, so a candidate bracket is judged in constant time and a malformed body of unmatched `[` costs linear time, not quadratic.
 */

/** One citation a body writes: the key it names and the body offsets of the bracket. */
export interface CitationKey {
  readonly key: string;
  /** The `[` the bracket starts at. */
  readonly start: number;
  /** Just past the `]`. */
  readonly end: number;
}

/** The characters csl's key class admits: ASCII letters and digits, plus `_:.#$%&+?<>~/-`. */
const KEY_PUNCTUATION = '_:.#$%&+?<>~/-';

function isKeyChar(character: string | undefined): boolean {
  if (character === undefined) return false;
  const code = character.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    KEY_PUNCTUATION.includes(character)
  );
}

/**
 * The offset just past the line that closes a fence opened with `length` backticks, or -1 when no line closes it (the same rule
 * csl's findCitations reads, so a writer documenting the syntax in a fence cites nothing).
 */
function closingFence(markdown: string, from: number, length: number): number {
  let line = markdown.indexOf('\n', from - 1);
  while (line !== -1) {
    const start = line + 1;
    const end = markdown.indexOf('\n', start);
    const text = (end === -1 ? markdown.slice(start) : markdown.slice(start, end)).trimEnd();
    if (text.length >= length && text.length <= length * 2 && /^`+$/.test(text)) return end === -1 ? markdown.length : end;
    line = end;
  }
  return -1;
}

interface ScanTables {
  /** The first `]` at or after each index, or -1. */
  readonly nextClose: Int32Array;
  /** The first `@` at or after each index, or -1. */
  readonly nextAt: Int32Array;
  /** The first newline at or after each index, or -1. */
  readonly nextNewline: Int32Array;
  /** Just past the run of key characters that starts at each index (the index itself when it is not a key character). */
  readonly keyEnd: Int32Array;
}

/** One backward pass tabulating what a candidate bracket needs, so each `[` is judged in O(1). */
function scanTables(markdown: string): ScanTables {
  const length = markdown.length;
  const nextClose = new Int32Array(length + 1).fill(-1);
  const nextAt = new Int32Array(length + 1).fill(-1);
  const nextNewline = new Int32Array(length + 1).fill(-1);
  const keyEnd = new Int32Array(length + 1);
  keyEnd[length] = length;
  let close = -1;
  let at = -1;
  let newline = -1;
  for (let index = length - 1; index >= 0; index -= 1) {
    const character = markdown[index];
    if (character === ']') close = index;
    else if (character === '@') at = index;
    else if (character === '\n') newline = index;
    nextClose[index] = close;
    nextAt[index] = at;
    nextNewline[index] = newline;
    keyEnd[index] = isKeyChar(character) ? (isKeyChar(markdown[index + 1]) ? (keyEnd[index + 1] ?? index + 1) : index + 1) : index;
  }
  return { nextClose, nextAt, nextNewline, keyEnd };
}

/**
 * The key a bracket starting at `start` and closing at `close` (the first `]` after it) names, or null when the text between them
 * is not a citation. The rule is csl's `readCitation` exactly: no newline, exactly one `@`, a non-empty key run right after it,
 * and nothing after the key but an optional `,…` locator.
 */
function readCitationKeyAt(markdown: string, start: number, close: number, tables: ScanTables): CitationKey | null {
  const from = start + 1;
  if (from >= close) return null;
  const newline = tables.nextNewline[from] ?? -1;
  if (newline !== -1 && newline < close) return null;
  const at = tables.nextAt[from] ?? -1;
  if (at === -1 || at >= close) return null;
  const secondAt = tables.nextAt[at + 1] ?? -1;
  if (secondAt !== -1 && secondAt < close) return null;
  const keyStart = at + 1;
  if (keyStart >= close || !isKeyChar(markdown[keyStart])) return null;
  const keyStop = tables.keyEnd[keyStart] ?? close;
  if (keyStop < close && markdown[keyStop] !== ',') return null;
  return { key: markdown.slice(keyStart, keyStop), start, end: close + 1 };
}

/** The citations in a Markdown body, in reading order. Code — a fenced block or a code span — is not a citation (csl.md §13). */
export function citationKeys(markdown: string): CitationKey[] {
  const found: CitationKey[] = [];
  const length = markdown.length;
  let tables: ScanTables | undefined;
  let index = 0;
  while (index < length) {
    const character = markdown[index];
    if (character === '`') {
      let runLength = 0;
      while (index + runLength < length && markdown[index + runLength] === '`') runLength += 1;
      const atLineStart = index === 0 || markdown[index - 1] === '\n';
      if (runLength >= 3 && atLineStart) {
        const lineEnd = markdown.indexOf('\n', index);
        const rest = (lineEnd === -1 ? markdown.slice(index + runLength) : markdown.slice(index + runLength, lineEnd)).trim();
        if (rest === '') {
          const closing = closingFence(markdown, index + runLength, runLength);
          if (closing !== -1) {
            index = closing;
            continue;
          }
        }
      }
      const run = '`'.repeat(runLength);
      const closing = markdown.indexOf(run, index + runLength);
      index = closing === -1 ? length : closing + runLength;
      continue;
    }
    if (character === '[') {
      tables ??= scanTables(markdown);
      const close = tables.nextClose[index + 1] ?? -1;
      // No closing bracket remains anywhere after this point, so no later bracket can close either.
      if (close === -1) break;
      const mark = readCitationKeyAt(markdown, index, close, tables);
      if (mark !== null) {
        found.push(mark);
        index = mark.end;
        continue;
      }
    }
    index += 1;
  }
  return found;
}
