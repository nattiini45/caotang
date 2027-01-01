/**
 * The files the app may write out through a content URI (docs/architecture/mobile.md §4, §6.2). The name is what the
 * Files app and a share sheet show, so it is a plain file name and never a path.
 */

export type FileOutRefusal = 'invalid-name' | 'invalid-mime';

/** The longest name the platform's own picker takes without truncating it. */
export const FILE_OUT_NAME_LIMIT = 120;

/** The largest file one native call carries; a larger one is staged in chunks and written by id. */
export const INLINE_FILE_LIMIT = 8_388_608;

/**
 * The longest base64 `bytes` string that could still decode to a file within INLINE_FILE_LIMIT. A longer one is refused
 * on its length before anything is decoded; the Java plugin holds the same number (FileOutPlugin.java).
 */
export const INLINE_FILE_ENCODED_LIMIT = Math.floor((INLINE_FILE_LIMIT * 4) / 3) + 8;

/** Whether an inline body is over the limit judged by its encoded length alone, before it is decoded. */
export function inlineFileTooLong(encodedLength: number): boolean {
  return encodedLength > INLINE_FILE_ENCODED_LIMIT;
}

const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i;

/**
 * Whether a character may not appear in a file name. Written as a scan rather than a character class so the rule reads
 * as what it is — no control character, no separator — and no regex carries a control byte.
 */
function forbiddenInName(character: string): boolean {
  const code = character.codePointAt(0) ?? 0;
  return code < 0x20 || code === 0x7f || character === '/' || character === '\\';
}

export function checkFileOut(name: unknown, mime: unknown): { readonly ok: true; readonly name: string; readonly mime: string } | { readonly ok: false; readonly code: FileOutRefusal } {
  if (typeof name !== 'string' || name.length === 0 || name.length > FILE_OUT_NAME_LIMIT || name.trim() === '' || name.startsWith('.')) {
    return { ok: false, code: 'invalid-name' };
  }
  for (const character of name) {
    if (forbiddenInName(character)) return { ok: false, code: 'invalid-name' };
  }
  if (typeof mime !== 'string' || !MIME.test(mime)) return { ok: false, code: 'invalid-mime' };
  return { ok: true, name, mime };
}

/** The media type used when nothing else matches, and for a `.caotang` bundle (see mimeForName). */
const OCTET_STREAM = 'application/octet-stream';

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  html: 'text/html',
  htm: 'text/html',
  rtf: 'application/rtf',
  zip: 'application/zip',
  epub: 'application/epub+zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  svg: 'image/svg+xml',
  fountain: 'text/plain',
  ink: 'text/plain',
  fdx: 'text/plain',
};

/**
 * The media type the Files app and the share sheet see, from the file extension; octet-stream when unknown. Mirrors
 * mimeForName in FileOutPlugin.java. A `.caotang` bundle is octet-stream rather than application/zip: DocumentsUI
 * appends the media type's own extension to the name it is given when it does not recognise the one the name carries
 * (measured on API 36: a bundle named "X.caotang" with application/zip was saved as "X.caotang.zip"), and the app must
 * keep the name the desktop app writes.
 */
export function mimeForName(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return OCTET_STREAM;
  const extension = name.slice(dot + 1).toLowerCase();
  // An own-property lookup: an extension that is a name of Object.prototype (`constructor`, `toString`) is not a media type.
  const known = Object.hasOwn(MIME_BY_EXTENSION, extension) ? MIME_BY_EXTENSION[extension] : undefined;
  return known ?? OCTET_STREAM;
}

