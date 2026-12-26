/**
 * The manuscript's `[@key]` marks, as the citation checks read them — csl.md §13, coherence.md §5.4 (#437).
 *
 * The compile-time syntax lives in `@caotang/csl` (`findCitations`). This module reads the same brackets because the coherence
 * module cannot depend on the csl engine (the engine is its own lazy chunk, csl.md §14, while this module is in the first-load
 * graph), so the scan below is a mirror of csl's reader. `test/coherence-citation-syntax.test.ts` holds the two readers to the same
 * marks on one corpus, so a syntax change cannot land in only one of them.
 */

/** One citation a body writes: the key it names and the body offsets of the bracket. */
export interface CitationKey {
  readonly key: string;
  /** The `[` the bracket starts at. */
  readonly start: number;
  /** Just past the `]`. */
  readonly end: number;
}

/** The `[` a citation bracket would start at, or null when the text there is not a citation. */
function readCitationKey(markdown: string, start: number): CitationKey | null {
  const close = markdown.indexOf(']', start);
  if (close === -1) return null;
  const inner = markdown.slice(start + 1, close);
  // `[-@key]`, `[@key]`, `[@see @key, p. 12]` — one citation per bracket (csl.md §13).
  const match = /^(?<prefix>(?:[^@\n]*?))(?<suppress>-)?@(?<key>[A-Za-z0-9_:.#$%&+?<>~/-]+)(?<rest>(?:,[^@\n]*)?)$/u.exec(inner);
  if (match === null) return null;
  const key = match.groups?.['key'] ?? '';
  if (key === '') return null;
  return { key, start, end: close + 1 };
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

/** The citations in a Markdown body, in reading order. Code — a fenced block or a code span — is not a citation (csl.md §13). */
export function citationKeys(markdown: string): CitationKey[] {
  const found: CitationKey[] = [];
  let index = 0;
  while (index < markdown.length) {
    const char = markdown[index];
    if (char === '`') {
      const run = /^`+/.exec(markdown.slice(index))?.[0] ?? '`';
      const atLineStart = index === 0 || markdown[index - 1] === '\n';
      const lineEnd = markdown.indexOf('\n', index);
      const alone = (lineEnd === -1 ? markdown.slice(index + run.length) : markdown.slice(index + run.length, lineEnd)).trim() === '';
      if (run.length >= 3 && atLineStart && alone) {
        const closing = closingFence(markdown, index + run.length, run.length);
        if (closing !== -1) {
          index = closing;
          continue;
        }
      }
      const closing = markdown.indexOf(run, index + run.length);
      index = closing === -1 ? markdown.length : closing + run.length;
      continue;
    }
    const mark = char === '[' ? readCitationKey(markdown, index) : null;
    if (mark === null) {
      index += 1;
      continue;
    }
    found.push(mark);
    index = mark.end;
  }
  return found;
}
