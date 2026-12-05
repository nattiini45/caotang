/**
 * The `[@key]` syntax (csl.md §13): finding the citations a body writes, and writing a rendered citation back as the Markdown
 * the prose pipeline already reads. The body stays Markdown — a citation becomes inline Markdown, and a note-style citation
 * becomes a footnote marker and its definition — so no renderer and no block kind changes.
 */

/** One citation a body writes. */
export interface CitationMark {
  /** The `[@` it starts at. */
  readonly start: number;
  /** Just past the `]`. */
  readonly end: number;
  /** The `bibliographyKey` the citation names. */
  readonly key: string;
  /** A locator the writer gave after a comma (`[@key, p. 12]`), and which it is. */
  readonly locator?: string;
  readonly locatorLabel?: string;
  /** `-@key` asks for the author to be left out. */
  readonly suppressAuthor: boolean;
  /** Text before the key inside the bracket (`[@see @key]`), and text after the locator. */
  readonly prefix?: string;
  readonly suffix?: string;
}

const LOCATOR_LABELS: Readonly<Record<string, string>> = {
  p: 'page', pp: 'page', page: 'page', pages: 'page',
  chap: 'chapter', ch: 'chapter', chapter: 'chapter', chapters: 'chapter',
  sec: 'section', section: 'section', sections: 'section',
  para: 'paragraph', paragraph: 'paragraph', paragraphs: 'paragraph',
  fig: 'figure', figure: 'figure', figures: 'figure',
  n: 'note', note: 'note', notes: 'note',
};

/** A `[@key, p. 12]` locator: its label if the writer gave one, and the locator text itself. */
export function parseLocator(text: string): { readonly locator: string; readonly label?: string } {
  const trimmed = text.trim();
  // A section sign is the label itself (`§3`, `§ 3`); a letter word is looked up in the table and left alone when unknown. Both
  // read the label by slicing rather than by a regular expression whose two parts could both consume the same spaces.
  if (trimmed.startsWith('\u00a7')) {
    const rest = trimmed.slice(1).trim();
    if (rest !== '') return { locator: rest, label: 'section' };
    return { locator: trimmed };
  }
  // The whole word must be letters and must end before a dot, a space or the locator's end: `página 12` is a label no table
  // holds, and must not read as the `p` table entry with `ágina 12` behind it.
  const word = /^[A-Za-z]+(?=[.\s]|$)/.exec(trimmed)?.[0] ?? '';
  if (word === '') return { locator: trimmed };
  const after = trimmed.slice(word.length);
  const rest = (after.startsWith('.') ? after.slice(1) : after).trim();
  const label = LOCATOR_LABELS[word.toLowerCase()];
  if (label === undefined || rest === '') return { locator: trimmed };
  return { locator: rest, label };
}

/**
 * The citations in a Markdown body, in reading order. Code — a fenced block or a code span — is not a citation, because a
 * writer documenting the syntax is not citing; a `[@` outside one is.
 */
export function findCitations(markdown: string): CitationMark[] {
  const found: CitationMark[] = [];
  let index = 0;
  while (index < markdown.length) {
    const char = markdown[index];
    if (char === '`') {
      // A code span runs to the next run of backticks of the same length; a fence to its closing fence, which is a line that
      // holds a run of at least the opener's length and nothing after it.
      const run = /^`+/.exec(markdown.slice(index))?.[0] ?? '`';
      const atLineStart = index === 0 || markdown[index - 1] === '\n';
      // Text after an opener on its own line is not an info string here: such a line is a code span, not a fence, so a writer's
      // inline example never opens one.
      const lineEnd = markdown.indexOf('\n', index);
      const alone = (lineEnd === -1 ? markdown.slice(index + run.length) : markdown.slice(index + run.length, lineEnd)).trim() === '';
      if (run.length >= 3 && atLineStart && alone) {
        // A fence opens only when its closing fence is there: an inline run of three backticks at the start of a line is a code
        // span, and reading it as an unclosed fence would skip the rest of the body and its citations.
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
    const mark = char === '[' ? readCitation(markdown, index) : null;
    if (mark === null) {
      index += 1;
      continue;
    }
    found.push(mark);
    index = mark.end;
  }
  return found;
}

/**
 * The offset just past the line that closes a fence opened with `length` backticks, or -1 when no line closes it. A closing
 * fence is a line of backticks at least as long as the opener, twice the opener's length at most (CommonMark: a longer run
 * closes a shorter fence, but a body that keeps opening and closing beyond that is treated as an open fence, so its code
 * stays code).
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

function readCitation(markdown: string, start: number): CitationMark | null {
  const close = markdown.indexOf(']', start);
  if (close === -1) return null;
  const inner = markdown.slice(start + 1, close);
  // `[-@key]`, `[@key]`, `[@see @key, p. 12]` — one citation per bracket, which is what the Halls spec's syntax allows.
  const match = /^(?<prefix>(?:[^@\n]*?))(?<suppress>-)?@(?<key>[A-Za-z0-9_:.#$%&+?<>~/-]+)(?<rest>(?:,[^@\n]*)?)$/u.exec(inner);
  if (match === null) return null;
  const groups = match.groups ?? {};
  const key = groups['key'] ?? '';
  if (key === '') return null;
  const prefix = (groups['prefix'] ?? '').trim();
  const rest = (groups['rest'] ?? '').replace(/^,/, '').trim();
  const { locator, label } = rest === '' ? { locator: undefined, label: undefined } : parseLocator(rest);
  return {
    start,
    end: close + 1,
    key,
    suppressAuthor: groups['suppress'] === '-',
    ...(locator !== undefined && locator !== '' ? { locator } : {}),
    ...(label !== undefined ? { locatorLabel: label } : {}),
    ...(prefix !== '' ? { prefix } : {}),
  };
}

/** The Markdown characters a piece's own text may not carry unescaped into an inline position. */
function escapeInline(text: string): string {
  return text.replace(/([\\`*_[\]<>])/g, '\\$1');
}

/**
 * A rendered citation as inline Markdown. The prose pipeline parses this back into `Run[]`, so an italic or a bold mark
 * survives as the same mark, and a footnote marker stays a footnote marker.
 */
export function piecesToMarkdown(pieces: readonly { readonly text: string; readonly em?: boolean; readonly strong?: boolean }[]): string {
  // The marks are applied over a whole run of text, so adjacent pieces with the same marks are one span; a mark that starts
  // or ends beside punctuation would be read as emphasis by accident, so the delimiters are escaped when the text is only
  // whitespace.
  return pieces
    .map((piece) => {
      const text = escapeInline(piece.text);
      if (text.trim() === '') return text;
      if (piece.strong === true) return `**${text}**`;
      if (piece.em === true) return `*${text}*`;
      return text;
    })
    .join('');
}
