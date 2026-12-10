/**
 * The envelope the front-matter file codecs share — [project-format.md §3](docs/architecture/project-format.md) and
 * [codex.md §3](docs/architecture/codex.md): a front-matter block, one blank line, the body, one terminating line ending.
 *
 * The body is never edited here, and the envelope is exactly invertible: the writer always appends the terminator, and the
 * reader strips exactly that one, so a body comes back byte-for-byte whatever it ends with. "One" line ending is the one the
 * file's own opening fence uses; a file that mixes endings is read leniently on its terminator only.
 */

export type LineEnding = '\n' | '\r\n';

const OPENING_FENCE = /^---[ \t]*\r?\n/;
const CLOSING_FENCE = /^---[ \t]*(?:\r?\n|$)/m;

/** The line ending of an opening fence line (`---\n` or `---\r\n`). */
export function fenceLineEnding(openingFence: string): LineEnding {
  return openingFence.endsWith('\r\n') ? '\r\n' : '\n';
}

/**
 * Read the body out of the text that follows the closing fence: exactly one blank line before it (so an author's leading
 * blank line round-trips) and exactly one terminator after it.
 */
export function readBody(afterClosingFence: string, eol: LineEnding): string {
  let body = afterClosingFence;
  if (body.startsWith(eol)) {
    body = body.slice(eol.length);
  } else if (eol === '\r\n' && body.startsWith('\n')) {
    // A hand-edited CRLF file whose blank line is bare LF, read leniently rather than refused.
    body = body.slice(1);
  }
  if (body.endsWith(eol)) return body.slice(0, body.length - eol.length);
  if (eol === '\r\n' && body.endsWith('\n')) return body.slice(0, -1);
  return body;
}

/** A file's front-matter text and its body (sliced by offset, so its own line endings survive), or which fence is missing. */
export function splitFrontMatter(raw: string): { readonly yaml: string; readonly body: string } | { readonly missing: 'opening' | 'closing' } {
  const opening = OPENING_FENCE.exec(raw);
  if (opening === null) return { missing: 'opening' };
  const rest = raw.slice(opening[0].length);
  const closing = CLOSING_FENCE.exec(rest);
  if (closing === null) return { missing: 'closing' };
  return {
    yaml: rest.slice(0, closing.index),
    body: readBody(rest.slice(closing.index + closing[0].length), fenceLineEnding(opening[0])),
  };
}

/**
 * Assemble a file from its front-matter block (already ending in `eol`) and body. An empty body writes the block alone,
 * which is how {@link readBody} reads back `''`.
 */
export function composeFile(block: string, body: string, eol: LineEnding): string {
  if (body === '') return block;
  return `${block}${eol}${body}${eol}`;
}
