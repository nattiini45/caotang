/**
 * Writing rendered citations back into a body (csl.md §13). An in-text citation becomes inline Markdown where its `[@key]`
 * was; a note-style citation becomes a footnote marker there and its text as a footnote definition at the end of the body,
 * which is the mechanism the prose pipeline already carries (`Run.noteId`). The body stays Markdown, so no renderer changes.
 */

import { piecesToMarkdown } from './citations.js';
import { toRuns } from './run.js';
import type { RenderedCitations } from './resolve.js';

export interface RewrittenBody {
  readonly body: string;
  /** The footnote labels this body defines, in the order it writes them, so a caller can count a document's notes. */
  readonly notes: readonly string[];
}

/**
 * Rewrite one body: `[@key]` becomes the rendered citation. A citation a note style renders becomes `[^csl-N]` and a
 * `[^csl-N]: …` definition, numbered from `firstNote` so the numbering runs through the compile rather than restarting in
 * each body. `log` collects the sentences a compile log carries.
 */
export function rewriteBody(
  body: string,
  citations: RenderedCitations['citations'],
  options: { readonly noteMode: boolean; readonly firstNote: number },
): RewrittenBody {
  const spans = [...citations].sort((a, b) => a.start - b.start);
  if (spans.length === 0) return { body, notes: [] };
  const definitions: string[] = [];
  const notes: string[] = [];
  let out = '';
  let cursor = 0;
  let number = options.firstNote;
  for (const span of spans) {
    if (span.start < cursor) continue;
    const markdown = piecesToMarkdown(toRuns(span.pieces));
    out += body.slice(cursor, span.start);
    if (options.noteMode) {
      const label = `csl-${number}`;
      number += 1;
      notes.push(label);
      definitions.push(`[^${label}]: ${markdown}`);
      out += `[^${label}]`;
    } else {
      out += markdown;
    }
    cursor = span.end;
  }
  out += body.slice(cursor);
  if (definitions.length === 0) return { body: out, notes };
  // The definitions go at the end of the body, each on its own line after a blank one, which is the GFM footnote form the
  // prose pipeline reads back into `Run.noteId` and its note blocks.
  return { body: `${out.trimEnd()}\n\n${definitions.join('\n\n')}\n`, notes };
}

/** The bibliography as Markdown: one entry per paragraph, indented with a hanging marker so a Markdown reader keeps them apart. */
export function bibliographyMarkdown(entries: RenderedCitations['bibliography']): string {
  return entries.map((entry) => piecesToMarkdown(toRuns(entry.pieces))).join('\n\n');
}
