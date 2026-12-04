/**
 * The render surface (csl.md §7). A citation or a bibliography entry renders to `Run[]`, the shape the exporter's prose
 * pipeline already writes into docx, EPUB, Markdown and the prose PDF (`packages/exporter/src/prose.ts`). The package
 * declares the interface structurally so it stays pure: H-11c proves the two are the same type where the exporter imports
 * this package.
 */

/** One run of text with the inline marks that apply to it; the exporter's own `Run`. */
export interface Run {
  readonly text: string;
  readonly em?: boolean;
  readonly strong?: boolean;
  readonly code?: boolean;
  readonly href?: string;
  readonly br?: boolean;
  readonly noteId?: string;
}

/** The marks the engine tracks while it renders; a run is built from them. */
export interface Marks {
  readonly em: boolean;
  readonly strong: boolean;
  readonly smallCaps: boolean;
  readonly underline: boolean;
}

export const NO_MARKS: Marks = Object.freeze({ em: false, strong: false, smallCaps: false, underline: false });

/** A stretch of rendered text with its marks, before it becomes a `Run`. */
export interface Piece {
  readonly text: string;
  readonly marks: Marks;
}

/**
 * A piece as the prose pipeline's `Run`. `Run` carries italics, bold and code but no small caps or underline, so small
 * caps become upper case (what a small-caps setting looks like beside normal text) and underline becomes `em`, the house
 * mark for emphasis. csl.md §7 says so, and nothing in a renderer changes.
 */
export function toRun(piece: Piece): Run {
  const text = piece.marks.smallCaps ? piece.text.toLocaleUpperCase('en') : piece.text;
  if (text === '') return { text };
  const run: { text: string; em?: boolean; strong?: boolean } = { text };
  if (piece.marks.em || piece.marks.underline) run.em = true;
  if (piece.marks.strong) run.strong = true;
  return run;
}

/** Pieces as runs, dropping the empty ones and merging neighbours whose marks are the same. */
export function toRuns(pieces: readonly Piece[]): Run[] {
  const out: Run[] = [];
  let previous: Marks | undefined;
  for (const piece of pieces) {
    if (piece.text === '') continue;
    const run = toRun(piece);
    const last = out[out.length - 1];
    if (last !== undefined && previous !== undefined && sameMarks(previous, piece.marks)) {
      out[out.length - 1] = { ...last, text: last.text + run.text };
      continue;
    }
    out.push(run);
    previous = piece.marks;
  }
  return out;
}

function sameMarks(a: Marks, b: Marks): boolean {
  return a.em === b.em && a.strong === b.strong && a.smallCaps === b.smallCaps && a.underline === b.underline;
}

/** Pieces as plain text, as a sort key or a fixture's expected result reads it. */
export function textOf(pieces: readonly Piece[]): string {
  return pieces.map((p) => p.text).join('');
}
