/**
 * The AO3 reader (#297, epic #263): an Archive of Our Own work download, HTML or EPUB, read into the same blocks and
 * the same metadata. The prose comes from the shared XHTML walker (HTML) or the shared EPUB reader (EPUB); the
 * preface — tags, summary, notes, series and stats — is kept apart by this adapter, so the text is not imported
 * twice. No DOM, no third-party dependency, no script ever run.
 */

import type { ImportDocument } from '@caotang/import-core';
import { dropUnresolvedPictures, htmlToBlocks, type HtmlDropped } from '@caotang/import-html';
import { readEpubArchive, containerOpfPath, parseOpf, type EpubError } from '@caotang/import-epub';
import { decodePlainText } from '@caotang/import-read/text';
import { openZip } from '@caotang/import-read/zip';

import { notesOf, plainHeadings } from './notes.js';
import { collectInlinePictures } from './pictures.js';
import { AO3_SKIP, ao3Keywords, ao3SeriesNote, looksLikeAo3, parseAo3Preface, proseOf } from './preface.js';
import type { Ao3Error, Ao3Result } from './types.js';

const EMPTY_DROPPED: HtmlDropped = { scripts: 0, styles: 0, iframes: 0, forms: 0, eventAttrs: 0, unsafeLinks: 0, media: 0 };

/** How an EPUB refusal reads as an AO3 refusal: the same kind, keeping the message when the EPUB error carries one. */
function ao3ErrorOf(error: EpubError): Ao3Error {
  switch (error.kind) {
    case 'archive':
    case 'not-xml':
    case 'drm':
      return { kind: error.kind, message: error.message };
    default:
      return { kind: error.kind };
  }
}

/** Read an AO3 HTML download: one page with the whole work. */
export function readAo3Html(bytes: Uint8Array, fileName: string): Ao3Result {
  const decoded = decodePlainText(bytes);
  if (decoded.status === 'ask') return { ok: false, error: { kind: 'ask-encoding' } };
  if (decoded.status === 'too-large' || decoded.status === 'too-many-lines') return { ok: false, error: { kind: 'too-large' } };
  if (!looksLikeAo3(decoded.text)) return { ok: false, error: { kind: 'not-ao3' } };

  const preface = parseAo3Preface(decoded.text);
  if (preface === null) return { ok: false, error: { kind: 'not-ao3' } };

  const walked = htmlToBlocks(decoded.text, { unit: fileName, refPrefix: 'import:ao3-image-', skip: AO3_SKIP });
  if (!walked.ok) return { ok: false, error: { kind: 'not-xml', message: walked.error.message } };

  const { assetData, assets, refused } = collectInlinePictures(walked.value.images);

  // A picture with no bytes behind it keeps its alt text and is named, rather than leaving a ref that resolves to nothing.
  const kept = dropUnresolvedPictures(walked.value.blocks, new Set(assetData.keys()), walked.value.images, refused);

  const document: ImportDocument = {
    blocks: plainHeadings(kept.blocks),
    losses: [...walked.value.losses, ...kept.losses],
    assets,
    metadata: { title: preface.meta.title, ...(preface.meta.author === '' ? {} : { author: preface.meta.author }), ...(preface.meta.language === '' ? {} : { language: preface.meta.language }) },
  };
  const notes = notesOf(document, walked.value.skipped.map((region) => ({ selector: region.selector, blockIndex: region.blockIndex, text: proseOf(region.element) })), preface.meta);

  return {
    ok: true,
    value: {
      document,
      title: preface.meta.title || fileName.replace(/\.[a-z0-9]+$/i, ''),
      meta: preface.meta,
      keywords: ao3Keywords(preface.meta),
      summary: preface.meta.summary,
      seriesNote: ao3SeriesNote(preface.meta),
      notes,
      assetData,
      remoteImages: walked.value.remoteImages,
      dropped: walked.value.dropped,
      chapters: [],
      matter: [],
      format: 'html',
    },
  };
}

/** Read an AO3 EPUB download: the same work, its chapters from the book's own navigation. */
export async function readAo3Epub(bytes: Uint8Array): Promise<Ao3Result> {
  const archive = await openZip(bytes);
  if (!archive.ok) return { ok: false, error: { kind: 'archive', message: archive.error.message } };
  const read = await readEpubArchive(archive.value, { skip: AO3_SKIP });
  if (!read.ok) return { ok: false, error: ao3ErrorOf(read.error) };

  // The preface sits on the first page of the download: read it again as markup, without the text import's skipping.
  const container = await archive.value.read('META-INF/container.xml');
  if (!container.ok) return { ok: false, error: { kind: 'no-opf' } };
  const containerText = decodePlainText(container.value);
  if (containerText.status !== 'decoded') return { ok: false, error: { kind: 'ask-encoding' } };
  const opfPath = containerOpfPath(containerText.text);
  if (opfPath === null) return { ok: false, error: { kind: 'no-opf' } };
  const opfRead = await archive.value.read(opfPath);
  if (!opfRead.ok) return { ok: false, error: { kind: 'no-opf' } };
  const opfText = decodePlainText(opfRead.value);
  if (opfText.status !== 'decoded') return { ok: false, error: { kind: 'ask-encoding' } };
  const opf = parseOpf(opfText.text, opfPath);
  if (!opf.ok) return { ok: false, error: { kind: 'not-xml', message: opf.message } };

  let preface: ReturnType<typeof parseAo3Preface> = null;
  let prefaceHref = '';
  for (const item of opf.value.spine) {
    const entry = opf.value.manifest.get(item.idref);
    if (entry === undefined) continue;
    const page = await archive.value.read(entry.href);
    if (!page.ok) continue;
    const text = decodePlainText(page.value);
    if (text.status !== 'decoded') continue;
    preface = parseAo3Preface(text.text);
    if (preface !== null) {
      prefaceHref = entry.href;
      break;
    }
  }
  if (preface === null) return { ok: false, error: { kind: 'not-ao3' } };

  const document: ImportDocument = { ...read.value.document, blocks: plainHeadings(read.value.document.blocks) };
  const notes = notesOf(
    document,
    read.value.skipped.map((region) => ({
      selector: region.selector,
      blockIndex: region.blockIndex,
      text: proseOf(region.element),
    })),
    preface.meta,
  );
  // The work's own summary and notes are also on the preface page, which the EPUB reader may place before chapter one.
  if (preface.meta.summary !== '' && !notes.some((note) => note.kind === 'work-summary')) notes.unshift({ blockIndex: 0, kind: 'work-summary', text: preface.meta.summary });
  if (preface.meta.notes !== '' && !notes.some((note) => note.kind === 'work-notes')) notes.unshift({ blockIndex: 0, kind: 'work-notes', text: preface.meta.notes });
  if (preface.meta.endNotes !== '' && !notes.some((note) => note.kind === 'end-notes')) notes.push({ blockIndex: document.blocks.length, kind: 'end-notes', text: preface.meta.endNotes });

  const dropped: HtmlDropped = { ...EMPTY_DROPPED, ...read.value.dropped };
  return {
    ok: true,
    value: {
      document,
      title: preface.meta.title || read.value.title,
      meta: preface.meta,
      keywords: ao3Keywords(preface.meta),
      summary: preface.meta.summary,
      seriesNote: ao3SeriesNote(preface.meta),
      notes,
      assetData: read.value.assetData,
      remoteImages: read.value.remoteImages,
      dropped,
      chapters: read.value.chapters.filter((chapter) => chapter.title !== '' && !chapter.unit.startsWith(prefaceHref)),
      matter: read.value.matter,
      format: 'epub',
    },
  };
}

export { AO3_SKIP, ao3Keywords, ao3SeriesNote, looksLikeAo3, parseAo3Preface, proseOf } from './preface.js';
export type { Ao3Meta, Ao3Preface, Ao3ChapterNote, Ao3Stats } from './preface.js';
export type { Ao3Import, Ao3Note, Ao3Error, Ao3Result } from './types.js';
