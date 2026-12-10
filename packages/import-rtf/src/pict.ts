/**
 * Pictures: the hex digits or `\bin` bytes of a `\pict` group gathered into one growing buffer under the picture cap, an `.rtfd`
 * package's `\NeXTGraphic` attachments, and the assets they become. The formats a book can keep (PNG and JPEG, sniffed from the
 * bytes) are told apart from the ones it cannot, which are named in the loss.
 */

import type { ImportAsset, LossCode } from './model.js';
import type { RtfLimits, RtfReadOptions } from './rtf.js';

export interface Pict {
  kind: string;
  bytes: Uint8Array;
  length: number;
  /** The first hex digit of a byte whose second digit has not come yet, or -1. */
  half: number;
  tooBig: boolean;
}

export const newPict = (): Pict => ({ kind: 'unknown', bytes: new Uint8Array(0), length: 0, half: -1, tooBig: false });

/** The picture-type words; the rest of a `\pict` group's words are sizes and scaling, which a book does not keep. */
export const PICT_KINDS: ReadonlySet<string> = new Set(['pngblip', 'jpegblip', 'emfblip', 'wmetafile', 'macpict', 'pmmetafile', 'dibitmap', 'wbitmap']);

/** How the loss names the formats this import cannot read. */
export const PICT_NAMES: ReadonlyMap<string, string> = new Map([
  ['emfblip', 'Windows enhanced metafiles (EMF)'],
  ['wmetafile', 'Windows metafiles (WMF)'],
  ['pmmetafile', 'OS/2 metafiles'],
  ['macpict', 'Mac PICT drawings'],
  ['dibitmap', 'Windows bitmaps (DIB)'],
  ['wbitmap', 'Windows bitmaps'],
]);

export function hexValue(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x61 && c <= 0x66) return c - 0x57;
  if (c >= 0x41 && c <= 0x46) return c - 0x37;
  return -1;
}

/** One hex digit of the picture's data; anything that is not a hex digit (line breaks, spaces) is skipped. */
export function pictHex(pict: Pict, c: number, maxBytes: number): void {
  const v = hexValue(c);
  if (pict.tooBig || v < 0) return;
  if (pict.half < 0) {
    pict.half = v;
    return;
  }
  const byte = pict.half * 16 + v;
  pict.half = -1;
  pictPush(pict, byte, maxBytes);
}

export function pictPush(pict: Pict, byte: number, maxBytes: number): void {
  if (pict.length >= maxBytes) {
    pict.tooBig = true;
    return;
  }
  if (pict.length === pict.bytes.length) {
    const grown = new Uint8Array(Math.max(1024, pict.bytes.length * 2));
    grown.set(pict.bytes);
    pict.bytes = grown;
  }
  pict.bytes[pict.length] = byte;
  pict.length += 1;
}

export function sniffImage(bytes: Uint8Array): 'image/png' | 'image/jpeg' | undefined {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  return undefined;
}

/** A kept picture: its asset ref, its alt text, and the Markdown that shows it. */
export interface PlacedImage {
  readonly ref: string;
  readonly alt: string;
  readonly md: string;
}

/** The pictures of one file: the caps on them, and the assets they became. */
export class Pictures {
  readonly assets: ImportAsset[] = [];
  readonly data = new Map<string, Uint8Array>();
  private count = 0;

  constructor(
    private readonly limits: Pick<RtfLimits, 'maxImageBytes' | 'maxImages'>,
    private readonly options: Pick<RtfReadOptions, 'assetPrefix' | 'attachment'>,
    private readonly loss: (code: LossCode, message: string) => void,
  ) {}

  /** A finished `\pict` group, or undefined when it is not kept (the loss says why). */
  fromPict(pict: Pict): PlacedImage | undefined {
    if (pict.tooBig) return this.tooLarge();
    const bytes = pict.bytes.subarray(0, pict.length);
    const mime = sniffImage(bytes);
    if (mime !== undefined) return this.add(bytes.slice(), mime, '');
    this.loss('image-unreadable', `Pictures saved as ${PICT_NAMES.get(pict.kind) ?? 'a picture in a format this import cannot read'} are not imported.`);
    return undefined;
  }

  /** An attachment a `\NeXTGraphic` group names, or undefined when it is not kept (the loss says why). */
  fromAttachment(name: string): PlacedImage | undefined {
    const bytes = this.options.attachment?.(name);
    if (bytes === undefined) {
      this.loss('image-unreadable', `The attached file "${name}" is not in the package, so it is not imported.`);
      return undefined;
    }
    // The same cap as a picture inside the text: a larger attachment is never kept, whatever its format.
    if (bytes === 'too-large' || bytes.length > this.limits.maxImageBytes) return this.tooLarge();
    const mime = sniffImage(bytes);
    if (mime !== undefined) return this.add(bytes, mime, name);
    this.loss('embedded-object', `The attached file "${name}" is not a PNG or JPEG picture, so it is not imported.`);
    return undefined;
  }

  private tooLarge(): undefined {
    this.loss('image-unreadable', `A picture larger than ${Math.round(this.limits.maxImageBytes / (1024 * 1024))} MB is not imported.`);
    return undefined;
  }

  private add(bytes: Uint8Array, mime: 'image/png' | 'image/jpeg', name: string): PlacedImage | undefined {
    if (this.count >= this.limits.maxImages) {
      this.loss('image-unreadable', `Only the first ${this.limits.maxImages} pictures of a file are imported.`);
      return undefined;
    }
    this.count += 1;
    const ref = `${this.options.assetPrefix ?? 'rtf-image-'}${this.count}.${mime === 'image/png' ? 'png' : 'jpg'}`;
    this.assets.push(name.length > 0 ? { ref, name, mime, bytes: bytes.length } : { ref, mime, bytes: bytes.length });
    this.data.set(ref, bytes);
    const alt = name.replace(/\.[A-Za-z0-9]+$/, '');
    return { ref, alt, md: `![${alt.replace(/[\\[\]]/g, (ch) => `\\${ch}`)}](${ref})` };
  }
}
