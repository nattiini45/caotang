/**
 * **Import EPUB…** through the shared preview (import-epub.md, issue #296): the EPUB reader (`@caotang/import-epub`)
 * turns a book's spine, navigation and XHTML into blocks, and the splitter source shows them. The navigation's own
 * chapter titles name the proposed chapters, the matter the book marks is offered as Research, and the cover and the
 * pictures come in. Nothing is written until Import, which commits one `binder.importTree`.
 *
 * The reader runs in the preview's `'self'` Worker host (reader-host.ts). Loaded on first use by the Import EPUB action
 * (ManuscriptImport.tsx), with the reader host and the splitter, so the first load carries neither.
 */
/* lingui-set comment="The EPUB import. Interpolated values: file (the file's name), count (pictures, chapters), size (megabytes)" */

import { plural, t } from '@lingui/core/macro';
import type { EpubImport, EpubError } from '@caotang/import-epub';

import { formatCount } from '../i18n/locale.js';
import type { ImportPreviewSource, PreviewNode } from './model.js';
import { documentParts, droppedLines, picturesOption, readerCache, remotePicturesList, replyValue, reportList, sourceUnitAt } from './source-factory.js';
import { splitterPreviewSource } from './splitter-source.js';

export const EPUB_OPTIONS = { pictures: 'pictures' } as const;

/** Why the reader stopped, in words. */
export function epubErrorText(error: EpubError): string {
  switch (error.kind) {
    case 'ask-encoding':
      return t`Its text encoding could not be recognised. Save it as UTF-8 and import it again.`;
    case 'too-large':
      return t`It is larger than an EPUB import reads.`;
    case 'no-opf':
      return t`It is not an EPUB: it has no package document.`;
    case 'not-xml':
      return t`Its markup is not well-formed, so the import cannot read it.`;
    case 'drm': {
      const file = error.message;
      return t`This book is protected by DRM (${file}), so Caotang cannot read it. Remove the protection with the tool you bought it from, then import it again.`;
    }
    case 'empty':
      return t`Its reading order holds no text.`;
    case 'archive':
      return error.message;
  }
}

/**
 * Why a file of this size is not read at all, before its bytes are loaded; undefined when the reader takes it. `maxBytes` is the
 * archive reader's cap for the book, as the HTML and captions actions check their own before reading.
 */
export function epubSizeRefusal(fileName: string, size: number, maxBytes: number): string | undefined {
  if (size <= maxBytes) return undefined;
  return t`${{ file: fileName }} is too large to import as an EPUB (${{ limit: formatCount(Math.round(maxBytes / (1024 * 1024))) }} MB max).`;
}

/** Name the proposed chapters with the book's own contents, and offer the matter it marks as Research. */
function applyNavigation(tree: readonly PreviewNode[], read: EpubImport): readonly PreviewNode[] {
  const titleOf = new Map(read.chapters.map((chapter) => [chapter.unit, chapter.title]));
  const matterOf = new Map(read.matter.map((matter) => [matter.unit, matter]));
  const walk = (nodes: readonly PreviewNode[]): readonly PreviewNode[] =>
    nodes.map((node) => {
      const unit = sourceUnitAt(read.document, node);
      const title = unit === undefined ? undefined : titleOf.get(unit);
      const matter = unit === undefined ? undefined : matterOf.get(unit);
      const children = node.children === undefined ? undefined : walk(node.children);
      return {
        ...node,
        ...(children === undefined ? {} : { children }),
        ...(title === undefined || title === '' || node.role === 'scene' ? {} : { title }),
        ...(matter === undefined ? {} : { place: 'research' as const }),
      };
    });
  return walk(tree);
}

/** An EPUB in the preview, read in the Worker. */
export function epubPreviewSource(fileName: string, bytes: Uint8Array): ImportPreviewSource {
  const cache = readerCache({
    fileName,
    open: { kind: 'open', reader: 'epub', bytes },
    read: async (host, _settings, signal) => replyValue(await host.read({ kind: 'read', reader: 'epub' }, signal), 'epub', t`It is not an EPUB import.`, epubErrorText),
  });
  const parts = documentParts(cache, EPUB_OPTIONS.pictures);

  const base = splitterPreviewSource({
    fileName,
    ...parts,
    readerOptions: () => picturesOption(EPUB_OPTIONS.pictures, parts.pictures()),
    // The contents' own titles are the book's text too, so they are scanned with the bodies.
    scanExtra: () =>
      (cache.current()?.chapters ?? [])
        .filter((chapter) => chapter.title !== '')
        .map((chapter) => {
          const title = chapter.title;
          return { label: t`Contents: ${title}`, text: title };
        }),
    report: () => {
      const read = cache.current();
      if (read === null) return [];
      const kept: string[] = [];
      const named = read.chapters.filter((chapter) => chapter.title !== '').length;
      const matter = read.matter.length;
      if (named > 0) kept.push(plural(named, { one: '# chapter title came from the book’s contents', other: '# chapter titles came from the book’s contents' }));
      if (matter > 0) kept.push(plural(matter, { one: '# section the book marks as matter is offered as Research', other: '# sections the book marks as matter are offered as Research' }));
      if (read.cover !== null) kept.push(t`The cover came in as a picture; setting it as the project’s cover is not part of this import.`);
      return [
        ...reportList(t`EPUB`, t`What the book named`, kept),
        ...reportList(t`EPUB safety`, t`What the import removed`, droppedLines(read.dropped, ['scripts', 'styles', 'iframes', 'media', 'eventAttrs', 'unsafeLinks'])),
        ...remotePicturesList(read.remoteImages.length),
      ];
    },
  });

  return {
    ...base,
    plan: (settings, overrides) => {
      const plan = base.plan(settings, overrides);
      const read = cache.current();
      if (read === null) return plan;
      return { ...plan, tree: applyNavigation(plan.tree, read) };
    },
  };
}
