/**
 * `comic.letter` (comics.md §3.2): letter one page of a comic book from the book's linked script, optionally
 * narrowed to one panel and one line of it. The script revision and the page's stored value guard the write.
 */

// i18n: model-facing

import { comicPagesOf, err, ok, type CommandError } from '@caotang/bus';
import { loadComicBook, loadComicPage, planComicLetter, renderMessage, serializeComicPage } from '@caotang/comic';
import { getBody, getRevision } from '@caotang/store';

import { invalidParams } from '../../errors.js';
import { resolveNode } from '../../resolve.js';
import { param, type ObjectSpec } from '../../schema.js';
import type { CallParams, PreparedCall, PrepareFn } from '../../types.js';
import { plural } from '../../util.js';
import { checkCommand, titleOf } from '../common.js';
import { textIn } from '../params-read.js';
import { affectedOf, outcomeOf, undoOf } from '../result.js';
import type { ComicLetterPreview } from './preview.js';
import { bookParam, COMIC_BOOK, COMIC_PAGE, speakerIdOf } from './shared.js';

export const comicLetterParams: ObjectSpec = param.object(
  'The comic book and the page of it to letter from the book’s linked script.',
  {
    book: bookParam,
    page: param.string('The page to letter: its title, or its id, among the book’s pages. An ambiguous title lists its candidates.', { nonBlank: true }),
    panel: param.integer('Letter only this panel of the script page, counted from 1. Default: every panel of the page.', { minimum: 1 }),
    line: param.integer('Letter only this lettering line of that panel, counted from 1. Needs panel.', { minimum: 1 }),
  },
  ['book', 'page'],
);

/** `line` names a line of a panel, so it is meaningless without `panel` (the command refuses it the same way). */
export function refineComicLetter(params: CallParams): CommandError | undefined {
  if (params['line'] !== undefined && params['panel'] === undefined) {
    return invalidParams('line names a lettering line of a panel, so it needs panel as well', 'send panel with line, or leave line out to letter every line of the page', 'params.line');
  }
  return undefined;
}

export const prepareComicLetter: PrepareFn = (params, context) => {
  const { state } = context;
  const book = resolveNode(state, textIn(params, 'book'), COMIC_BOOK, 'comic book', 'params.book');
  if (!book.ok) return err(book.error);
  const page = resolveNode(state, textIn(params, 'page'), COMIC_PAGE, 'comic page', 'params.page');
  if (!page.ok) return err(page.error);
  if (page.value.parentId !== book.value.id) {
    return err(
      invalidParams(`the page "${page.value.title}" is not in the comic book "${book.value.title}"`, `choose one of "${book.value.title}"’s pages`, 'params.page'),
    );
  }

  // Letter reads the book's linked script; it never links one itself.
  const settings = loadComicBook(book.value.comic).value;
  const linked = settings.scriptDocId;
  if (linked === undefined) {
    return err(
      invalidParams(
        `"${book.value.title}" has no script linked, so there is nothing to letter from`,
        'link a comic script to the book first, or derive the book’s pages from a script with comic.derive',
        'params.book',
      ),
    );
  }

  const panel = typeof params['panel'] === 'number' ? params['panel'] : undefined;
  const line = typeof params['line'] === 'number' ? params['line'] : undefined;
  const revision = getRevision(state, linked);
  const command: CallParams = {
    nodeId: page.value.id,
    doc: linked,
    expectedRevision: revision,
    expect: page.value.comicPage ?? null,
    ...(panel === undefined ? {} : { panel }),
    ...(line === undefined ? {} : { line }),
  };
  const checked = checkCommand(context, 'comic.letter', command);
  if (!checked.ok) return err(checked.error);

  const pages = comicPagesOf(state, book.value.id);
  const number = pages.findIndex((entry) => entry.id === page.value.id) + 1;
  const plan = planComicLetter({
    docId: linked,
    body: getBody(state, linked),
    revision,
    readingDirection: settings.readingDirection,
    page: loadComicPage(page.value.comicPage).value,
    pageNumber: number,
    ...(panel === undefined ? {} : { panel }),
    ...(line === undefined ? {} : { line }),
    speakerId: speakerIdOf(state),
  });
  if (!plan.ok) {
    return err(
      invalidParams(
        plan.problems.map((problem) => renderMessage(problem.message)).join(' '),
        'derive the page from the script with comic.derive, or change the script, and letter again',
        'params.page',
      ),
    );
  }

  const preview: ComicLetterPreview = {
    kind: 'comic-letter',
    book: { id: book.value.id, title: book.value.title },
    page: { id: page.value.id, title: page.value.title, number },
    script: { id: linked, title: titleOf(state, linked), revision },
    ...(panel === undefined ? {} : { panel }),
    ...(line === undefined ? {} : { line }),
    before: (page.value.comicPage ?? null) as Record<string, unknown> | null,
    after: serializeComicPage(plan.page),
    changed: plan.changed,
    placed: plan.placed,
    updated: plan.updated,
    lines: plan.lines,
  };

  return ok({
    commands: [{ name: 'comic.letter', params: checked.value }],
    preview,
    finish: (done) => {
      const taken = outcomeOf(done, 'comic.letter');
      if (!taken.ok) return taken;
      const outcome = taken.value;
      const result = outcome.result as Record<string, unknown>;
      const scriptTitle = titleOf(state, linked);
      const placed = Number(result['placed'] ?? 0);
      const updated = Number(result['updated'] ?? 0);
      return ok({
        data: {
          book: { id: book.value.id, title: book.value.title },
          page: { id: page.value.id, title: page.value.title, number },
          script: { id: linked, title: scriptTitle },
          ...(panel === undefined ? {} : { panel }),
          ...(line === undefined ? {} : { line }),
          placed: result['placed'],
          updated: result['updated'],
          lines: result['lines'],
        },
        summary: `lettered the page "${page.value.title}" of the comic book "${book.value.title}" from "${scriptTitle}": ${plural(placed, 'balloon')} placed, ${updated} updated`,
        affected: affectedOf(outcome),
        ...undoOf(outcome),
      });
    },
  } satisfies PreparedCall);
};
