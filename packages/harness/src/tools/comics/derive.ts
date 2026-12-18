/**
 * `comic.derive` (comics.md §3.2): derive a comic book's pages from its script. The script revision and every
 * page's stored value are read at prepare and guard the write; the preview is the pure plan itself.
 */

// i18n: model-facing

import { comicPagesOf, err, ok } from '@caotang/bus';
import { loadComicBook, loadComicPage, planComicDerive, renderMessage, serializeComicPage } from '@caotang/comic';
import { getBody, getRevision } from '@caotang/store';

import { invalidParams } from '../../errors.js';
import { resolveNode } from '../../resolve.js';
import { param, type ObjectSpec } from '../../schema.js';
import type { CallParams, PreparedCall, PrepareFn } from '../../types.js';
import { plural } from '../../util.js';
import { checkCommand, titleOf } from '../common.js';
import { textIn } from '../params-read.js';
import { affectedOf, outcomeOf, undoOf } from '../result.js';
import type { ComicDerivePreview } from './preview.js';
import { bookParam, COMIC_BOOK, COMIC_SCRIPT, speakerIdOf } from './shared.js';

export const comicDeriveParams: ObjectSpec = param.object(
  'The comic book to derive, and the script to derive from.',
  {
    book: bookParam,
    script: param.string(
      'The comic script to derive the pages from: a document title, or its id. Default: the script the book links. A book with no link gets this one linked, when no other book holds it.',
      { nonBlank: true },
    ),
  },
  ['book'],
);

export const prepareComicDerive: PrepareFn = (params, context) => {
  const { state } = context;
  const book = resolveNode(state, textIn(params, 'book'), COMIC_BOOK, 'comic book', 'params.book');
  if (!book.ok) return err(book.error);
  const settings = loadComicBook(book.value.comic).value;

  // The script: the one named, else the book's linked one. Never guessed: an unlinked book without a named script is refused.
  let docId: string;
  const scriptRef = textIn(params, 'script');
  if (scriptRef.trim() !== '') {
    const doc = resolveNode(state, scriptRef, COMIC_SCRIPT, 'comic script', 'params.script');
    if (!doc.ok) return err(doc.error);
    docId = doc.value.id;
  } else if (settings.scriptDocId !== undefined) {
    docId = settings.scriptDocId;
  } else {
    return err(
      invalidParams(
        `"${book.value.title}" has no script linked, so name the comic script to derive from`,
        'pass script with the title or id of a comic-script document',
        'params.script',
      ),
    );
  }

  // The guards are read here, from the project as it stands: the script's revision and every page's stored value.
  const revision = getRevision(state, docId);
  const pages = comicPagesOf(state, book.value.id);
  const command: CallParams = {
    nodeId: book.value.id,
    doc: docId,
    expectedRevision: revision,
    expect: pages.map((page) => page.comicPage ?? null),
  };
  const checked = checkCommand(context, 'comic.derive', command);
  if (!checked.ok) return err(checked.error);

  // The preview is the pure plan over the same inputs the apply will read, so the card shows exactly what will be written.
  const plan = planComicDerive({
    docId,
    body: getBody(state, docId),
    revision,
    book: settings,
    pages: pages.map((page) => loadComicPage(page.comicPage).value),
    speakerId: speakerIdOf(state),
  });
  if (!plan.ok) {
    return err(
      invalidParams(
        plan.problems.map((problem) => renderMessage(problem.message)).join(' '),
        'change the script or the pages so the two agree, and plan again',
        'params.script',
      ),
    );
  }

  const preview: ComicDerivePreview = {
    kind: 'comic-derive',
    book: { id: book.value.id, title: book.value.title },
    script: { id: docId, title: titleOf(state, docId), revision },
    link: { before: settings.scriptDocId ?? null, after: docId },
    pages: plan.pages.map((derived) => {
      const existing = pages[derived.number - 1];
      return {
        number: derived.number,
        pageId: existing?.id ?? null,
        title: existing?.title ?? `Page ${derived.number}`,
        created: derived.created,
        changed: derived.changed,
        before: (existing?.comicPage ?? null) as Record<string, unknown> | null,
        after: serializeComicPage(derived.page),
        panels: derived.panels,
        lines: derived.lines,
        placed: derived.placed,
        updated: derived.updated,
        removed: derived.removed,
      };
    }),
    totals: { ...plan.totals },
  };

  return ok({
    commands: [{ name: 'comic.derive', params: checked.value }],
    preview,
    finish: (done) => {
      const taken = outcomeOf(done, 'comic.derive');
      if (!taken.ok) return taken;
      const outcome = taken.value;
      const result = outcome.result as Record<string, unknown>;
      const scriptTitle = titleOf(state, String(result['scriptDocId'] ?? docId));
      const pages_ = Number(result['pages'] ?? 0);
      const created = Number(result['created'] ?? 0);
      const placed = Number(result['placed'] ?? 0);
      const updated = Number(result['updated'] ?? 0);
      const removed = Number(result['removed'] ?? 0);
      return ok({
        data: {
          book: { id: book.value.id, title: book.value.title },
          script: { id: docId, title: scriptTitle },
          linked: result['linked'] === true,
          pageIds: result['pageIds'] ?? [],
          pages: result['pages'],
          created: result['created'],
          changed: result['changed'],
          placed: result['placed'],
          updated: result['updated'],
          removed: result['removed'],
        },
        summary: `derived ${plural(pages_, 'page')} of the comic book "${book.value.title}" from "${scriptTitle}": ${plural(created, 'new page')}, ${plural(placed, 'balloon')} placed, ${updated} updated, ${removed} removed`,
        affected: affectedOf(outcome),
        ...undoOf(outcome),
      });
    },
  } satisfies PreparedCall);
};
