/**
 * `comic.scriptFromPages` (comics.md §3.2): write a comic book's comic-script document from its pages. A book
 * with no script gets one and the link in the same undo group; the preview is the pure writer's output.
 */

// i18n: model-facing

import { comicPagesOf, err, ok } from '@caotang/bus';
import { loadComicBook, loadComicPage, scriptFromPages } from '@caotang/comic';
import { getBody, getRevision } from '@caotang/store';

import { resolveNode } from '../../resolve.js';
import { param, type ObjectSpec } from '../../schema.js';
import type { CallParams, PreparedCall, PrepareFn } from '../../types.js';
import { plural } from '../../util.js';
import { checkCommand, titleOf } from '../common.js';
import { textIn } from '../params-read.js';
import { affectedOf, outcomeOf, undoOf } from '../result.js';
import type { ComicScriptFromPagesPreview } from './preview.js';
import { bookParam, COMIC_BOOK, coverageCountOf } from './shared.js';

export const comicScriptFromPagesParams: ObjectSpec = param.object(
  'The comic book whose pages to write the script from.',
  {
    book: bookParam,
  },
  ['book'],
);

export const prepareComicScriptFromPages: PrepareFn = (params, context) => {
  const { state } = context;
  const book = resolveNode(state, textIn(params, 'book'), COMIC_BOOK, 'comic book', 'params.book');
  if (!book.ok) return err(book.error);

  // The guard: the linked script's revision the plan read, filled here; absent when the book has no script, because the command makes one.
  const settings = loadComicBook(book.value.comic).value;
  const linked = settings.scriptDocId;
  const command: CallParams = {
    nodeId: book.value.id,
    ...(linked === undefined ? {} : { expectedRevision: getRevision(state, linked) }),
  };
  const checked = checkCommand(context, 'comic.scriptFromPages', command);
  if (!checked.ok) return err(checked.error);

  // The preview is the pure writer over the book's pages as they stand, so the card shows the script it will write.
  const pages = comicPagesOf(state, book.value.id);
  const codexName = new Map((state.manifest.codex ?? []).map((entry) => [entry.id, entry.name]));
  const generated = scriptFromPages(
    pages.map((node, index) => ({ number: index + 1, page: loadComicPage(node.comicPage).value })),
    { speakerName: (id) => codexName.get(id) },
  );
  const coveragePages = pages.map((node, index) => ({
    number: index + 1,
    pageId: node.id,
    before: coverageCountOf(node, linked),
    after: generated.lines.filter((line) => line.pageIndex === index).length,
  }));

  const preview: ComicScriptFromPagesPreview = {
    kind: 'comic-script-from-pages',
    book: { id: book.value.id, title: book.value.title },
    link: { before: linked ?? null, after: linked ?? null, created: linked === undefined },
    script: {
      id: linked ?? null,
      title: linked === undefined ? `${book.value.title} script` : titleOf(state, linked),
      revision: linked === undefined ? null : getRevision(state, linked),
    },
    body: { before: linked === undefined ? null : getBody(state, linked), after: generated.body },
    lines: generated.lines.length,
    coverage: {
      pages: coveragePages,
      before: coveragePages.reduce((sum, entry) => sum + entry.before, 0),
      after: generated.lines.length,
    },
  };

  return ok({
    commands: [{ name: 'comic.scriptFromPages', params: checked.value }],
    preview,
    finish: (done) => {
      const taken = outcomeOf(done, 'comic.scriptFromPages');
      if (!taken.ok) return taken;
      const outcome = taken.value;
      const result = outcome.result as Record<string, unknown>;
      const scriptDocId = String(result['scriptDocId'] ?? '');
      const scriptTitle = titleOf(state, scriptDocId);
      const created = result['created'] === true;
      const lines = Number(result['lines'] ?? 0);
      const covered = Number(result['covered'] ?? 0);
      return ok({
        data: {
          book: { id: book.value.id, title: book.value.title },
          script: { id: scriptDocId, title: scriptTitle, created },
          lines: result['lines'],
          covered: result['covered'],
        },
        summary: created
          ? `created "${scriptTitle}" from the pages of the comic book "${book.value.title}" (${plural(lines, 'line')})`
          : `wrote "${scriptTitle}" from the pages of the comic book "${book.value.title}" (${plural(lines, 'line')} lettered, ${covered} covered)`,
        affected: affectedOf(outcome),
        ...undoOf(outcome),
      });
    },
  } satisfies PreparedCall);
};
