/**
 * The Kanka picture helpers (#293): decoding a `data:` URI's bytes, recognising an SVG path, naming whether a picture
 * is one the host must refuse (HEIC is the one non-store format the host may still convert), taking a file name and
 * removing a picture reference's Markdown from a page body. Pure and DOM-free.
 */

import type { PictureRefusal } from '@caotang/import-html';

import { isHeicBytes } from './heic.js';

/** The bytes of a `data:` picture, or null. */
export function dataUriBytes(target: string): Uint8Array | null {
  const match = /^data:[^;,]*;base64,(.*)$/i.exec(target);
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

export const isSvg = (path: string): boolean => /\.svgz?$/i.test(path);

/** HEIC is the one non-store format the host may still convert; every other refusal is final in the reader. */
export const unusablePicture = (bytes: Uint8Array, why: PictureRefusal | undefined): why is PictureRefusal => why !== undefined && !(why === 'format' && isHeicBytes(bytes));

export const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** Remove the Markdown image for a ref; its alt text may itself hold escaped brackets. */
export function withoutImageRef(body: string, imageRef: string): string {
  const ref = imageRef.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return body.replace(new RegExp(`!\\[(?:\\\\.|[^\\]\\\\])*\\]\\(${ref}\\)`, 'g'), '');
}
