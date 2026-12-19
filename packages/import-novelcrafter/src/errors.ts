/**
 * What a refused NovelCrafter manuscript read says (#292, epic #263): the Markdown reader's refusals in the writer's
 * own words, so the report names what happened to the manuscript rather than leaving it unexplained.
 */

import type { MarkdownError } from '@caotang/import-markdown';

/** The refusals whose message is fixed, by kind; an archive error keeps the Markdown reader's own message. */
const MANUSCRIPT_MESSAGES: ReadonlyMap<MarkdownError['kind'], string> = new Map([
  ['ask-encoding', 'The manuscript’s text encoding could not be recognised. Save it as UTF-8 and import it again.'],
  ['too-large', 'The manuscript is larger than a Markdown import reads.'],
  ['too-many-lines', 'The manuscript has more lines than a Markdown import reads.'],
]);

/** What the report says about a refused manuscript read. */
export function manuscriptMessage(error: MarkdownError): string {
  if (error.kind === 'archive') return error.message;
  return MANUSCRIPT_MESSAGES.get(error.kind) ?? 'The manuscript could not be read.';
}
