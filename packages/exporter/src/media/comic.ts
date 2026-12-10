/**
 * The comic formats: the comic PDF, the CBZ and the fixed-layout comic EPUB (comics.md §5).
 */

import { PDF_MIME } from '@caotang/screenplay';
import { identifierUrn } from '@caotang/store';

import { ComicRasterUnavailableError, MediaRefusedError, NoPersistentIdentifierError } from '../errors.js';
import { CBZ_MIME, rasterizeComicBook } from '../comic-raster.js';
import { EPUB_MIME } from '../render-epub.js';
import { selectComic } from '../comic-book.js';
import type { ComicPdfPageInput } from '../render-comic-pdf.js';
import type { MediaRequest, MediaOutput } from './shared.js';

/**
 * The comic as a PDF (comics.md §5): one PDF page per comic page of the selection, at trim plus bleed. The pages are read here, so
 * the gate (a selection with no comic page, or with pages of two comics) refuses before anything is reserved; the pictures are read
 * and the PDF is drawn when the file renders.
 */
export function comicPdfOutput(request: MediaRequest): MediaOutput {
  const selected = selectComic(request.state, request.includeRootIds, request.title);
  if (!selected.ok) throw new MediaRefusedError('comic-pdf', selected.reasons);
  const { notes: bookNotes } = selected.comic;
  const book =
    request.readingDirection === undefined
      ? selected.comic.book
      : { ...selected.comic.book, settings: { ...selected.comic.book.settings, readingDirection: request.readingDirection } };
  const paper = request.paperFrames === true;
  const readAsset = request.readAsset;
  const notes = [...bookNotes];
  const hasPictures = book.pages.some((entry) => entry.page.panels.some((panel) => panel.assetId !== undefined));
  if (!paper && readAsset === undefined && hasPictures) {
    notes.push('comic PDF: this compile cannot read the pictures, so every panel is drawn as a grey frame');
  }
  const at = new Date(request.at ?? Date.now());
  return {
    files: [
      {
        name: `${request.base} (${paper ? 'comic paper frames' : 'comic'}).pdf`,
        mimeType: PDF_MIME,
        // Loaded on demand so the comic renderer and its lettering stay out of the app's first download.
        bytes: async () => {
          const { drawComicPdf } = await import('../render-comic-pdf.js');
          return drawComicPdf({
            book,
            readPicture: async (assetId) => {
              const record = request.assets.get(assetId);
              if (readAsset === undefined || record === undefined) return null;
              return readAsset(`assets/${record.fileName}`);
            },
            title: book.title,
            ...(request.author.trim() === '' ? {} : { author: request.author }),
            at,
            mode: paper ? 'paper-frame' : 'full-art',
            ...(request.bleed === undefined ? {} : { bleed: request.bleed }),
            ...(request.cropMarks === undefined ? {} : { cropMarks: request.cropMarks }),
            ...(request.loadComicFont === undefined ? {} : { loadComicFont: request.loadComicFont }),
            ...(request.loadFallbackFont === undefined ? {} : { loadFallbackFont: request.loadFallbackFont }),
            ...(request.loadEmojiFont === undefined ? {} : { loadEmojiFont: request.loadEmojiFont }),
            ...(request.loadArabicFont === undefined ? {} : { loadArabicFont: request.loadArabicFont }),
            ...(request.loadHebrewFont === undefined ? {} : { loadHebrewFont: request.loadHebrewFont }),
            ...(request.loadIndicFonts === undefined ? {} : { loadIndicFonts: request.loadIndicFonts }),
            ...(request.transcodePicture === undefined ? {} : { transcodePicture: request.transcodePicture }),
            ...(request.language === undefined ? {} : { language: request.language }),
          });
        },
      },
    ],
    blockCount: book.pages.length,
    chapterCount: 0,
    sceneCount: 0,
    wordCount: 0,
    skippedDocs: [],
    notes,
  };
}

export const comicCbzOutput = (request: MediaRequest): MediaOutput => comicRasterOutput(request, 'cbz');
export const comicEpubOutput = (request: MediaRequest): MediaOutput => comicRasterOutput(request, 'comic-epub');

/**
 * The comic's two raster formats (comics.md §5, D12): the CBZ, and the fixed-layout EPUB made from the same page pictures. A host with no
 * canvas has no `rasterizeComic` and is refused first of all, before the selection is read or a name is reserved, so nothing is written; the
 * gates that follow are the comic PDF's (a selection with no page, or with pages of two comics), and an EPUB's own (a persistent identifier).
 * The pages are drawn when the file renders, in the queue, one at a time.
 */
function comicRasterOutput(request: MediaRequest, format: 'cbz' | 'comic-epub'): MediaOutput {
  const rasterizer = request.rasterizeComic;
  if (rasterizer === undefined) throw new ComicRasterUnavailableError();
  const label = format === 'cbz' ? 'comic CBZ' : 'comic EPUB';
  const selected = selectComic(request.state, request.includeRootIds, request.title, label);
  if (!selected.ok) throw new MediaRefusedError(format, selected.reasons);
  const identifier = request.identifier?.trim() ?? '';
  if (format === 'comic-epub' && identifier === '') throw new NoPersistentIdentifierError();
  const book =
    request.readingDirection === undefined
      ? selected.comic.book
      : { ...selected.comic.book, settings: { ...selected.comic.book.settings, readingDirection: request.readingDirection } };
  const notes = [...selected.comic.notes];
  const readAsset = request.readAsset;
  if (readAsset === undefined && book.pages.some((entry) => entry.page.panels.some((panel) => panel.assetId !== undefined))) {
    notes.push(`${label}: this compile cannot read the pictures, so every panel is drawn as a grey frame`);
  }
  const language = request.language?.trim() ?? '';
  if (format === 'comic-epub' && language === '') {
    notes.push('comic EPUB: the project has no language on record, so dc:language is "en" (set one in the project panel)');
  }
  const at = new Date(request.at ?? Date.now());
  const direction = book.settings.readingDirection;
  return {
    files: [
      {
        name: `${request.base} (comic).${format === 'cbz' ? 'cbz' : 'epub'}`,
        mimeType: format === 'cbz' ? CBZ_MIME : EPUB_MIME,
        bytes: async () => {
          const signal = request.comicRasterSignal?.();
          const raster = await rasterizeComicBook({
            rasterizer,
            settings: book.settings,
            pages: book.pages,
            language: language === '' ? 'en' : language,
            readPicture: async (assetId) => {
              const record = request.assets.get(assetId);
              if (readAsset === undefined || record === undefined) return null;
              return readAsset(`assets/${record.fileName}`);
            },
            ...(signal === undefined ? {} : { signal }),
          });
          const first = raster.pages[0];
          const summary = `${label}: ${raster.pages.length} ${raster.pages.length === 1 ? 'page' : 'pages'} as JPEG, ${first?.height ?? 0} px tall${direction === 'rtl' ? ', right to left' : ''}`;
          // Loaded on demand, so the writers stay out of the app's first download.
          if (format === 'cbz') {
            const { renderCbz } = await import('../render-cbz.js');
            const contents = await renderCbz({
              title: book.title,
              ...(request.title.trim() === '' ? {} : { series: request.title }),
              ...(request.author.trim() === '' ? {} : { author: request.author }),
              ...(language === '' ? {} : { language }),
              readingDirection: direction,
              pages: raster.pages,
              mtime: at,
            });
            return { contents, notes: [summary, ...raster.notes] };
          }
          const { renderComicEpub } = await import('../render-comic-epub.js');
          const contents = await renderComicEpub({
            title: book.title,
            author: request.author,
            language: language === '' ? 'en' : language,
            identifier: identifierUrn(identifier),
            modified: at.toISOString().replace(/\.\d{3}Z$/, 'Z'),
            mtime: at,
            readingDirection: direction,
            pages: raster.pages.map((page, index) => ({ raster: page, page: (book.pages[index] as ComicPdfPageInput).page })),
          });
          return { contents, notes: [summary, ...raster.notes] };
        },
      },
    ],
    blockCount: book.pages.length,
    chapterCount: 0,
    sceneCount: 0,
    wordCount: 0,
    skippedDocs: [],
    notes,
  };
}
