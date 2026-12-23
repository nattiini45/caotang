/**
 * The HTML reader (#299, epic #263): reads a saved HTML page or a Google Docs "Web page" zip (one `.html` plus
 * its images) over the own XHTML walker. `data:` images are decoded and relative-in-zip images resolved; remote
 * http(s) images are listed, not fetched. No DOM, no third-party dependencies, so it runs on the main thread, in
 * a 'self' Worker and in Node.
 */

import type { ImportDocument, ImportAsset } from '@caotang/import-core';
import { baseOf } from '@caotang/import-core';
import { decodePlainText, type PlainTextDecode } from '@caotang/import-read/text';
import { openZip, isArchiveResidue, type ImportArchive } from '@caotang/import-read/zip';
import { collectHtmlFootnotes, htmlToBlocks, type HtmlDropped } from './walker.js';
import { dropUnresolvedPictures, pictureRefusal, relativeCandidates, type PictureRefusal } from './pictures.js';

export interface HtmlImport {
  document: ImportDocument;
  title: string;
  /** Resolved picture bytes by asset ref (`data:` images and relative-in-zip images). */
  assetData: Map<string, Uint8Array>;
  /** Remote http(s) image targets, listed as not downloaded unless the writer opts in. */
  remoteImages: string[];
  dropped: HtmlDropped;
}

export type HtmlError =
  | { kind: 'ask-encoding' }
  | { kind: 'too-large' }
  | { kind: 'too-many-lines' }
  | { kind: 'no-html' }
  | { kind: 'not-xml'; message: string }
  | { kind: 'archive'; message: string };

export type HtmlResult = { ok: true; value: HtmlImport } | { ok: false; error: HtmlError };

const HTML_EXT = /\.(html?|xhtml)$/i;
const EMPTY_DROPPED: HtmlDropped = { scripts: 0, styles: 0, iframes: 0, forms: 0, eventAttrs: 0, unsafeLinks: 0, media: 0 };

type RefusedText = Exclude<PlainTextDecode, { status: 'decoded' }>['status'];
const TEXT_ERROR: Readonly<Record<RefusedText, HtmlError>> = {
  ask: { kind: 'ask-encoding' },
  'too-large': { kind: 'too-large' },
  'too-many-lines': { kind: 'too-many-lines' },
};

/** The bytes as text, or the refusal the preview shows for an encoding choice or a plain-text cap. */
function decodedText(bytes: Uint8Array): { ok: true; text: string } | { ok: false; error: HtmlError } {
  const decoded = decodePlainText(bytes);
  if (decoded.status !== 'decoded') return { ok: false, error: TEXT_ERROR[decoded.status] };
  return { ok: true, text: decoded.text };
}

/**
 * Whether the picture pipeline would take these bytes: a PNG, JPEG or WebP within its caps. A refused target is
 * recorded so the report names the reason, and never becomes an asset.
 */
function acceptPicture(ref: string, bytes: Uint8Array, refused: Map<string, PictureRefusal>): boolean {
  const why = pictureRefusal(bytes);
  if (why === undefined) return true;
  refused.set(ref, why);
  return false;
}

const titleOf = (html: string, fallback: string): string => {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const text = (match?.[1] ?? '').replace(/\s+/g, ' ').trim();
  return text !== '' ? text : fallback.replace(HTML_EXT, '');
};

/** Decode a `data:` image URI to bytes, or null when it is not a base64 image we can read. */
function dataUriBytes(target: string): Uint8Array | null {
  const match = target.match(/^data:[^;,]*;base64,(.*)$/i);
  if (match === null) return null;
  try {
    const binary = atob(match[1] ?? '');
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** Read one HTML page's bytes into blocks and its resolved pictures. */
export function readHtmlFile(bytes: Uint8Array, fileName: string): HtmlResult {
  const decoded = decodedText(bytes);
  if (!decoded.ok) return decoded;

  const walked = htmlToBlocks(decoded.text);
  if (!walked.ok) return { ok: false, error: { kind: 'not-xml', message: walked.error.message } };
  const { blocks, losses, images, remoteImages, dropped, noterefs, notes } = walked.value;

  const assetData = new Map<string, Uint8Array>();
  const assets: ImportAsset[] = [];
  const refused = new Map<string, PictureRefusal>();
  for (const [ref, target] of images) {
    const data = dataUriBytes(target);
    if (data === null) continue; // a relative target with no archive to resolve it against
    // The commit's picture pipeline is strict over the whole batch, so bytes it would refuse never become an offer.
    if (!acceptPicture(ref, data, refused)) continue;
    assetData.set(ref, data);
    assets.push({ ref, name: ref, bytes: data.length });
  }

  // A picture with no bytes behind it keeps its alt text and is named, rather than leaving a ref that resolves to nothing.
  const kept = dropUnresolvedPictures(blocks, new Set(assetData.keys()), images, refused);
  const title = titleOf(decoded.text, fileName);
  const document: ImportDocument = { blocks: kept.blocks, footnotes: collectHtmlFootnotes(noterefs, notes).footnotes, losses: [...losses, ...kept.losses], assets, metadata: { title } };
  return { ok: true, value: { document, title, assetData, remoteImages, dropped } };
}

/** Read a Google Docs "Web page" zip: its HTML page(s) and the images they name. */
export async function readHtmlZip(bytes: Uint8Array): Promise<HtmlResult> {
  const archive = await openZip(bytes);
  if (!archive.ok) return { ok: false, error: { kind: 'archive', message: archive.error.message } };
  return readHtmlArchive(archive.value);
}

/** Read an opened archive of HTML pages and their images. */
export async function readHtmlArchive(archive: ImportArchive): Promise<HtmlResult> {
  const paths = archive.entries.map((entry) => entry.path).filter((path) => HTML_EXT.test(path) && !isArchiveResidue(path));
  if (paths.length === 0) return { ok: false, error: { kind: 'no-html' } };

  const blocks: ImportDocument['blocks'] = [];
  const footnotes: NonNullable<ImportDocument['footnotes']> = [];
  const losses: NonNullable<ImportDocument['losses']> = [];
  const assetData = new Map<string, Uint8Array>();
  const assets = new Map<string, ImportAsset>();
  const targets = new Map<string, string>();
  const refused = new Map<string, PictureRefusal>();
  const remoteImages: string[] = [];
  const dropped: HtmlDropped = { ...EMPTY_DROPPED };
  let title: string | undefined;
  let nextNoteLabel = 1;

  for (const [pageIndex, path] of paths.entries()) {
    const read = await archive.read(path);
    if (!read.ok) return { ok: false, error: { kind: 'archive', message: read.error.message } };
    const decoded = decodedText(read.value);
    if (!decoded.ok) return decoded;

    // Each page has its own image-ref namespace: two pages' pictures must never share a ref.
    const walked = htmlToBlocks(decoded.text, { unit: path, refPrefix: `import:html-image-${pageIndex}-`, firstNoteLabel: nextNoteLabel });
    if (!walked.ok) return { ok: false, error: { kind: 'not-xml', message: walked.error.message } };
    if (title === undefined) title = titleOf(decoded.text, path);

    const offset = blocks.length;
    blocks.push(...walked.value.blocks);
    const collectedNotes = collectHtmlFootnotes(walked.value.noterefs, walked.value.notes, offset, nextNoteLabel);
    footnotes.push(...collectedNotes.footnotes);
    nextNoteLabel = collectedNotes.nextLabel;
    losses.push(...walked.value.losses.map((loss) => ({ ...loss, blockIndex: loss.blockIndex === undefined ? undefined : loss.blockIndex + offset })));
    remoteImages.push(...walked.value.remoteImages);
    for (const key of Object.keys(dropped) as (keyof HtmlDropped)[]) dropped[key] += walked.value.dropped[key];

    // Resolve each image: a data: URI decodes; a relative path reads from the zip near the page, `./` and `../` included.
    for (const [ref, target] of walked.value.images) {
      targets.set(ref, target);
      const data = dataUriBytes(target);
      if (data !== null) {
        if (acceptPicture(ref, data, refused)) {
          assetData.set(ref, data);
          assets.set(ref, { ref, name: ref, bytes: data.length });
        }
        continue;
      }
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) continue; // remote: listed, not fetched
      const resolved = relativeCandidates(path, target).find((candidate) => archive.entry(candidate) !== undefined) ?? null;
      if (resolved === null) continue;
      const imageRead = await archive.read(resolved);
      if (!imageRead.ok) continue;
      if (!acceptPicture(ref, imageRead.value, refused)) continue;
      assetData.set(ref, imageRead.value);
      assets.set(ref, { ref, name: baseOf(resolved), bytes: imageRead.value.length });
    }
  }

  // Every picture the pages name but the archive does not carry keeps its alt text and is named once for the whole import.
  const kept = dropUnresolvedPictures(blocks, new Set(assetData.keys()), targets, refused);
  const document: ImportDocument = { blocks: kept.blocks, footnotes, losses: [...losses, ...kept.losses], assets: [...assets.values()], ...(title === undefined ? {} : { metadata: { title } }) };
  return { ok: true, value: { document, title: title ?? '', assetData, remoteImages, dropped } };
}
