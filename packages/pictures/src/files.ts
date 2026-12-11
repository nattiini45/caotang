/**
 * The `assets/` folder's file names and what a file's leading bytes say it is (pictures.md §0, §6.1; storyboard.md §2.2).
 *
 * `@caotang/storyboard` re-exports these. A name is `a_XXXXXXXXXX.<png|jpg|webp>`; the format is decided by the bytes, never by
 * the name, because a file renamed to `.png` is still whatever it is. Unknown files in `assets/` are ignored, not errors
 * (project-format §1).
 */

import { EXR_SIGNATURE, FTYP, PNG_SIGNATURE, PSD_SIGNATURE, RIFF_SIGNATURE, WEBP_SIGNATURE, ascii, startsWith } from './bytes.js';
import { isAssetId } from './ids.js';

/** The folder the pictures live in, project-root-relative. */
export const ASSETS_DIR = 'assets';

export type ImageFormat = 'png' | 'jpeg' | 'webp';

/** The MIME types a stored picture can be (pictures.md §2.1, `AssetRecord.mime`). */
export type PictureMime = 'image/png' | 'image/jpeg' | 'image/webp';

/** The stored extension of each format; JPEG is `jpg`, as the storyboard's image store has always written it. */
export type PictureExtension = 'png' | 'jpg' | 'webp';

/** The stored formats, with the extension each is stored under and the MIME type it serves as. */
export const IMAGE_FORMATS: Readonly<Record<ImageFormat, { readonly extension: PictureExtension; readonly mime: PictureMime }>> = {
  png: { extension: 'png', mime: 'image/png' },
  jpeg: { extension: 'jpg', mime: 'image/jpeg' },
  webp: { extension: 'webp', mime: 'image/webp' },
};

const EXTENSION_FORMATS: Readonly<Record<string, ImageFormat>> = { png: 'png', jpg: 'jpeg', webp: 'webp' };

const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];

/** The ISO-BMFF brands an iPhone's HEIC or HEIF photo carries in its `ftyp` box. */
const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1', 'heif']);

/** The stored format a file's leading bytes name, or `undefined` for anything else. */
export function sniffImage(bytes: Uint8Array): ImageFormat | undefined {
  if (startsWith(bytes, PNG_SIGNATURE)) return 'png';
  if (startsWith(bytes, JPEG_SIGNATURE)) return 'jpeg';
  if (startsWith(bytes, RIFF_SIGNATURE) && startsWith(bytes, WEBP_SIGNATURE, 8)) return 'webp';
  return undefined;
}

/** Whether the bytes are a HEIC or HEIF photo (an ISO-BMFF `ftyp` box with a HEIF brand), which the import decodes or refuses (§6.4). */
export function isHeif(bytes: Uint8Array): boolean {
  if (bytes.length < 12 || !startsWith(bytes, FTYP, 4)) return false;
  return HEIF_BRANDS.has(ascii(bytes, 8, 4));
}

/**
 * Whether the bytes look like an SVG drawing. SVG is refused (§6.1): it carries active content into EPUB and MCP. The check
 * reads the first kilobyte as text, past a byte-order mark, an XML declaration and comments, for an `<svg` element.
 */
export function isSvg(bytes: Uint8Array): boolean {
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 1024)).replace(/^\uFEFF/, '').trimStart();
  if (!head.startsWith('<')) return false;
  return /<svg[\s>]/i.test(head);
}

/**
 * A name for a format the store refuses, so the refusal can say what the file is. PSD and EXR are deferred (storyboard.md
 * §2.2); HEIC and SVG have their own refusals in the import pipeline, and are named here for the messages that list them.
 */
export function unsupportedFormatName(bytes: Uint8Array): string | undefined {
  if (startsWith(bytes, PSD_SIGNATURE)) return 'Photoshop (PSD)';
  if (startsWith(bytes, EXR_SIGNATURE)) return 'OpenEXR';
  if (isHeif(bytes)) return 'HEIC';
  if (isSvg(bytes)) return 'SVG';
  return undefined;
}

/** The file name of a picture, from its format or its MIME type (`a_….jpg` for `jpeg` and `image/jpeg` alike). */
export function assetFileName(assetId: string, format: ImageFormat | PictureMime): string {
  const known = format in IMAGE_FORMATS ? (format as ImageFormat) : (formatOfMime(format) ?? 'png');
  return `${assetId}.${IMAGE_FORMATS[known].extension}`;
}

/** An asset id and the format its file name carries, with that format's MIME type and stored extension. */
export interface AssetName {
  readonly assetId: string;
  readonly format: ImageFormat;
  readonly mime: PictureMime;
  readonly extension: PictureExtension;
}

/** The asset a file name names, or `undefined` for a name that is not `a_XXXXXXXXXX.<png|jpg|webp>`. */
export function parseAssetFileName(fileName: string): AssetName | undefined {
  const match = /^([^.]+)\.(png|jpg|webp)$/.exec(fileName);
  if (match === null) return undefined;
  const assetId = match[1];
  const extension = match[2];
  if (assetId === undefined || extension === undefined || !isAssetId(assetId)) return undefined;
  const format = EXTENSION_FORMATS[extension];
  return format === undefined ? undefined : { assetId, format, ...IMAGE_FORMATS[format] };
}

/** The format a MIME type names, or `undefined` for one the store does not keep. */
export function formatOfMime(mime: string): ImageFormat | undefined {
  return (Object.keys(IMAGE_FORMATS) as ImageFormat[]).find((format) => IMAGE_FORMATS[format].mime === mime);
}
