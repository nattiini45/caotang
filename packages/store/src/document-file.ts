/**
 * Document file codec — [project-format.md §3](docs/architecture/project-format.md): front matter, a blank line, the body.
 * The body is the irreplaceable content and is never normalised here (no line endings, trailing whitespace or title
 * heading), or the file would disagree with the in-memory state §8's acceptance test diffs against.
 */

import { formatFrontMatter, parseFrontMatter, FrontMatterError, type DocumentFrontMatter } from './frontmatter.js';
import { composeFile, splitFrontMatter } from './file-body.js';

interface ParsedDocument {
  frontMatter: DocumentFrontMatter;
  /** Exactly what the author wrote, with no title heading and no trailing newline. */
  body: string;
}

/**
 * Split a document file into its front matter and body.
 *
 * The body is sliced from the raw text by offset so its own line endings and
 * trailing whitespace survive untouched. The envelope around it (one blank line
 * before, one terminator after) is {@link readBody}'s, shared with the codex file.
 */
export function parseDocumentFile(raw: string): ParsedDocument {
  const split = splitFrontMatter(raw);
  if ('missing' in split) {
    throw new FrontMatterError(
      split.missing === 'opening'
        ? 'document file does not start with a `---` front matter fence'
        : 'document file has no closing `---` front matter fence',
    );
  }
  return { frontMatter: parseFrontMatter(split.yaml), body: split.body };
}

export function serializeDocumentFile(
  frontMatter: DocumentFrontMatter,
  body: string,
  /** Line ending for the fence block; the body is never touched. */
  options: { readonly newline?: '\n' | '\r\n' } = {},
): string {
  const nl = options.newline ?? '\n';
  const block = formatFrontMatter(frontMatter).replace(/\n/g, nl);
  return composeFile(block, body, nl);
}

export { FrontMatterError };
