/**
 * A picture's pixel size, read from its header without decoding it (pictures.md §6.4, the pixel budget). The import reads
 * the size before anything decodes the picture, so a 100-megapixel photo is refused, or sent to a working copy, without a
 * full-size bitmap ever existing. The size is the one the file encodes; an EXIF Orientation that turns the picture on its
 * side does not swap it.
 */

import { ascii, u16, u24le, u32 } from './bytes.js';
import { sniffImage, type ImageFormat } from './files.js';
import { LARGE_PHOTO_BYTES, LARGE_PHOTO_PIXELS } from './limits.js';

export interface PixelSize {
  readonly width: number;
  readonly height: number;
}

/** The JPEG start-of-frame markers that carry the frame's size (every SOFn but DHT, JPG and DAC). */
function isStartOfFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function jpegSize(bytes: Uint8Array): PixelSize | undefined {
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return undefined;
    const length = u16(bytes, at + 2, false);
    if (length < 2) return undefined;
    if (isStartOfFrame(marker)) {
      if (at + 9 > bytes.length) return undefined;
      return { height: u16(bytes, at + 5, false), width: u16(bytes, at + 7, false) };
    }
    at += 2 + length;
  }
  return undefined;
}

function pngSize(bytes: Uint8Array): PixelSize | undefined {
  // The IHDR chunk is first: length (4), "IHDR" (4), width (4), height (4).
  if (bytes.length < 24 || ascii(bytes, 12, 4) !== 'IHDR') return undefined;
  return { width: u32(bytes, 16, false), height: u32(bytes, 20, false) };
}

function webpSize(bytes: Uint8Array): PixelSize | undefined {
  if (bytes.length < 30) return undefined;
  const chunk = ascii(bytes, 12, 4);
  if (chunk === 'VP8X') return { width: u24le(bytes, 24) + 1, height: u24le(bytes, 27) + 1 };
  if (chunk === 'VP8 ') {
    // The key frame's start code, then two 14-bit sizes.
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return undefined;
    return { width: u16(bytes, 26, true) & 0x3fff, height: u16(bytes, 28, true) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    if (bytes[20] !== 0x2f) return undefined;
    const b1 = bytes[21] ?? 0;
    const b2 = bytes[22] ?? 0;
    const b3 = bytes[23] ?? 0;
    const b4 = bytes[24] ?? 0;
    return { width: 1 + (((b2 & 0x3f) << 8) | b1), height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)) };
  }
  return undefined;
}

const SIZE_READERS: Readonly<Record<ImageFormat, (bytes: Uint8Array) => PixelSize | undefined>> = { png: pngSize, jpeg: jpegSize, webp: webpSize };

/** The pixel size a PNG, JPEG or WebP file's header states, or `undefined` when the header cannot be read. */
export function pixelSize(bytes: Uint8Array): PixelSize | undefined {
  const format = sniffImage(bytes);
  const size = format === undefined ? undefined : SIZE_READERS[format](bytes);
  if (size === undefined || size.width <= 0 || size.height <= 0) return undefined;
  return size;
}

/** Whether a picture is large enough for the working-copy question (above 24 MP or 8 MB). A size the header does not state counts by bytes only. */
export function isLargePhoto(bytes: Uint8Array): boolean {
  if (bytes.length > LARGE_PHOTO_BYTES) return true;
  const size = pixelSize(bytes);
  return size !== undefined && size.width * size.height > LARGE_PHOTO_PIXELS;
}
