/**
 * The import's metadata strip (pictures.md §6.4 step 4, decision D2): the GPS location, the maker notes and the serial numbers
 * leave a picture **losslessly**, by rewriting its metadata segment, never by re-encoding the pixels. The Orientation tag and
 * the colour profile stay, so a phone photo still stands the right way up and keeps its colours.
 *
 * Where the metadata sits, per format:
 *
 * - JPEG: the `Exif` APP1 segment. An XMP APP1 segment that names a GPS property is dropped whole.
 * - PNG: the `eXIf` chunk (its CRC is recomputed). An XMP `iTXt` chunk that names a GPS property is dropped whole.
 * - WebP: the `EXIF` chunk. An `XMP ` chunk that names a GPS property is dropped, and the RIFF size and the VP8X flag follow.
 *
 * Inside the EXIF block (a TIFF structure) the GPS IFD's pointer is taken out of IFD0 and every byte of the GPS IFD and its
 * values is zeroed; the maker note and the serial-number tags are taken out of their IFD the same way, their values zeroed.
 * Offsets elsewhere in the block do not move, which is what keeps the rewrite safe for readers that follow them. An EXIF block
 * this code cannot walk is dropped whole: the location is the one thing that must not survive, and an unreadable block is
 * one no reader can take the Orientation from either.
 */

/** What the strip took out, in words the import's report can use. */
export type StrippedPart = 'location' | 'maker notes' | 'serial numbers' | 'unreadable metadata';

/** A container whose chunk layout cannot be walked safely (a WebP chunk length outside the file): the picture is refused. */
export class MalformedMetadata extends Error {
  override readonly name = 'MalformedMetadata';
}

export interface StripResult {
  readonly bytes: Uint8Array;
  readonly removed: readonly StrippedPart[];
}

import { concatBytes, crc32, latin1, startsWith, u16, u32, writeU16, writeU32 } from './bytes.js';
import { EXIF_HEADER, Malformed, TAG_BODY_SERIAL, TAG_CAMERA_SERIAL, TAG_EXIF_IFD, TAG_GPS_IFD, TAG_LENS_SERIAL, TAG_MAKER_NOTE, Tiff } from './tiff.js';

/** A TIFF block, edited in place. */
class TiffEditor extends Tiff {
  private zero(from: number, length: number): void {
    const start = Math.max(0, from);
    const end = Math.min(this.bytes.length, from + length);
    if (end > start) this.bytes.fill(0, start, end);
  }

  /** Zeroes an entry's value when it lives outside the entry, then takes the entry out of the IFD, shifting the rest left. */
  removeEntry(offset: number, tag: number): boolean {
    const entries = this.entries(offset);
    const index = entries.findIndex((entry) => entry.tag === tag);
    const entry = entries[index];
    if (entry === undefined) return false;
    if (entry.valueBytes > 4) this.zero(this.u32(entry.at + 8), entry.valueBytes);
    const count = entries.length;
    const tailStart = entry.at + 12;
    const tailEnd = offset + 2 + count * 12 + 4; // the following entries and the next-IFD offset
    this.bytes.copyWithin(entry.at, tailStart, tailEnd);
    this.zero(tailEnd - 12, 12);
    writeU16(this.bytes, offset, count - 1, this.little);
    return true;
  }

  /** Zeroes a whole IFD: its entries, its out-of-line values and its next-IFD offset. */
  zeroIfd(offset: number): void {
    const entries = this.entries(offset);
    for (const entry of entries) if (entry.valueBytes > 4) this.zero(this.u32(entry.at + 8), entry.valueBytes);
    this.zero(offset, 2 + entries.length * 12 + 4);
  }
}

/** Scrubs one TIFF block in place. Throws `Malformed` when the block cannot be walked. */
function scrubTiff(block: Uint8Array): StrippedPart[] {
  const tiff = new TiffEditor(block);
  const removed = new Set<StrippedPart>();
  const ifd0 = tiff.ifd0();
  const gps = tiff.pointer(ifd0, TAG_GPS_IFD);
  if (gps !== undefined) {
    // A pointer that leads nowhere readable is still removed; its target is zeroed only when it can be walked.
    try {
      tiff.zeroIfd(gps);
    } catch (error) {
      if (!(error instanceof Malformed)) throw error;
    }
    tiff.removeEntry(ifd0, TAG_GPS_IFD);
    removed.add('location');
  }
  if (tiff.removeEntry(ifd0, TAG_CAMERA_SERIAL)) removed.add('serial numbers');
  const exif = tiff.pointer(ifd0, TAG_EXIF_IFD);
  if (exif !== undefined) {
    if (tiff.removeEntry(exif, TAG_MAKER_NOTE)) removed.add('maker notes');
    if (tiff.removeEntry(exif, TAG_BODY_SERIAL)) removed.add('serial numbers');
    if (tiff.removeEntry(exif, TAG_LENS_SERIAL)) removed.add('serial numbers');
  }
  return [...removed];
}

const XMP_JPEG_HEADER = 'http://ns.adobe.com/xap/1.0/\0';

/** Whether an XMP packet names a GPS property (`exif:GPSLatitude` and its kin). */
function xmpHasLocation(bytes: Uint8Array): boolean {
  return /GPS(Latitude|Longitude|Altitude|Position|DestLatitude|DestLongitude|Coordinates)/i.test(latin1(bytes));
}

/** A container being rebuilt from the parts it keeps, and what the strip took out of the rest. */
class Rebuild {
  readonly parts: Uint8Array[];
  readonly removed = new Set<StrippedPart>();

  constructor(head: Uint8Array) {
    this.parts = [head];
  }

  /** Scrubs an EXIF payload (with or without its `Exif\0\0` header) in place; `undefined` when it cannot be walked and is dropped. */
  scrub(payload: Uint8Array): StrippedPart[] | undefined {
    const start = startsWith(payload, EXIF_HEADER) ? EXIF_HEADER.length : 0;
    try {
      const stripped = scrubTiff(payload.subarray(start));
      for (const part of stripped) this.removed.add(part);
      return stripped;
    } catch (error) {
      if (!(error instanceof Malformed)) throw error;
      this.removed.add('unreadable metadata');
      return undefined;
    }
  }

  /** The input itself when nothing was removed, so the caller can tell nothing changed. */
  result(input: Uint8Array, tail: Uint8Array): StripResult {
    if (this.removed.size === 0) return { bytes: input, removed: [] };
    return { bytes: concatBytes([...this.parts, tail]), removed: [...this.removed] };
  }
}

function stripJpeg(input: Uint8Array): StripResult {
  const bytes = input.slice();
  const out = new Rebuild(bytes.subarray(0, 2));
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) break;
    const marker = bytes[at + 1] ?? 0;
    // Start of scan or end of image: everything after is image data, copied as is.
    if (marker === 0xda || marker === 0xd9) break;
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0xff) {
      out.parts.push(bytes.subarray(at, at + 2));
      at += 2;
      continue;
    }
    const length = u16(bytes, at + 2, false);
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) break;
    const segment = bytes.subarray(at, end);
    const payload = bytes.subarray(at + 4, end);
    if (marker === 0xe1 && startsWith(payload, EXIF_HEADER)) {
      if (out.scrub(payload) !== undefined) out.parts.push(segment);
    } else if (marker === 0xe1 && latin1(payload.subarray(0, XMP_JPEG_HEADER.length)) === XMP_JPEG_HEADER && xmpHasLocation(payload)) {
      out.removed.add('location');
    } else {
      out.parts.push(segment);
    }
    at = end;
  }
  return out.result(input, bytes.subarray(at));
}

function stripPng(input: Uint8Array): StripResult {
  const bytes = input.slice();
  const out = new Rebuild(bytes.subarray(0, 8));
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = u32(bytes, at, false);
    const end = at + 12 + length;
    if (end > bytes.length) break;
    const type = latin1(bytes.subarray(at + 4, at + 8));
    const chunk = bytes.subarray(at, end);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'eXIf') {
      const stripped = out.scrub(data);
      if (stripped !== undefined && stripped.length > 0) writeU32(bytes, at + 8 + length, crc32(bytes.subarray(at + 4, at + 8 + length)), false);
      if (stripped !== undefined) out.parts.push(chunk);
    } else if (type === 'iTXt' && latin1(data.subarray(0, 17)) === 'XML:com.adobe.xmp' && xmpHasLocation(data)) {
      out.removed.add('location');
    } else {
      out.parts.push(chunk);
    }
    at = end;
    if (type === 'IEND') break;
  }
  return out.result(input, bytes.subarray(at));
}

function stripWebp(input: Uint8Array): StripResult {
  const bytes = input.slice();
  const out = new Rebuild(bytes.subarray(0, 12));
  let vp8xFlagsAt: number | undefined;
  // A dropped chunk clears its VP8X flag (EXIF 0x08, XMP 0x04), and the RIFF size is written again.
  const drop = (flag: number): void => {
    if (vp8xFlagsAt !== undefined) bytes[vp8xFlagsAt] = (bytes[vp8xFlagsAt] ?? 0) & ~flag;
  };
  let dropped = false;
  let at = 12;
  while (at + 8 <= bytes.length) {
    const type = latin1(bytes.subarray(at, at + 4));
    const length = u32(bytes, at + 4, true);
    if (length > bytes.length - at - 8) throw new MalformedMetadata('chunk length runs past the end of the file');
    const end = Math.min(bytes.length, at + 8 + length + (length % 2));
    const chunk = bytes.subarray(at, end);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'VP8X') vp8xFlagsAt = at + 8;
    if (type === 'EXIF') {
      if (out.scrub(data) !== undefined) out.parts.push(chunk);
      else {
        drop(0x08);
        dropped = true;
      }
    } else if (type === 'XMP ' && xmpHasLocation(data)) {
      out.removed.add('location');
      drop(0x04);
      dropped = true;
    } else {
      out.parts.push(chunk);
    }
    at = end;
  }
  const result = out.result(input, new Uint8Array(0));
  if (dropped) writeU32(result.bytes, 4, result.bytes.length - 8, true);
  return result;
}

/**
 * Takes the GPS location, the maker notes and the serial numbers out of a PNG, JPEG or WebP file, losslessly. A file with
 * none of them comes back as the same bytes (the same array), so the caller can tell nothing changed.
 */
export function stripPrivateMetadata(bytes: Uint8Array, format: 'png' | 'jpeg' | 'webp'): StripResult {
  if (format === 'jpeg') return stripJpeg(bytes);
  if (format === 'png') return stripPng(bytes);
  return stripWebp(bytes);
}
