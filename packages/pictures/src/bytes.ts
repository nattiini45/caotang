export { concatBytes, crc32 } from '@caotang/ids';

export const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46];
export const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50];
export const FTYP = [0x66, 0x74, 0x79, 0x70];
export const PSD_SIGNATURE = [0x38, 0x42, 0x50, 0x53];
export const EXR_SIGNATURE = [0x76, 0x2f, 0x31, 0x01];

export function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (offset < 0 || offset + signature.length > bytes.length) return false;
  for (let i = 0; i < signature.length; i += 1) {
    if (bytes[offset + i] !== signature[i]) return false;
  }
  return true;
}

export function u16(bytes: Uint8Array, at: number, little: boolean): number {
  const a = bytes[at] ?? 0;
  const b = bytes[at + 1] ?? 0;
  return little ? a | (b << 8) : (a << 8) | b;
}

export function u24le(bytes: Uint8Array, at: number): number {
  return (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8) | ((bytes[at + 2] ?? 0) << 16);
}

export function u32(bytes: Uint8Array, at: number, little: boolean): number {
  const a = bytes[at] ?? 0;
  const b = bytes[at + 1] ?? 0;
  const c = bytes[at + 2] ?? 0;
  const d = bytes[at + 3] ?? 0;
  return (little ? (a | (b << 8) | (c << 16) | (d << 24)) : ((a << 24) | (b << 16) | (c << 8) | d)) >>> 0;
}

export function writeU16(bytes: Uint8Array, at: number, value: number, little: boolean): void {
  const hi = (value >>> 8) & 0xff;
  const lo = value & 0xff;
  bytes[at] = little ? lo : hi;
  bytes[at + 1] = little ? hi : lo;
}

export function writeU32(bytes: Uint8Array, at: number, value: number, little: boolean): void {
  const b = [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
  if (little) b.reverse();
  for (let i = 0; i < 4; i += 1) bytes[at + i] = b[i] ?? 0;
}

export function ascii(bytes: Uint8Array, at: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(bytes[at + i] ?? 0);
  return out;
}

/** The bytes as Latin-1 text, in chunks so a large block never becomes one giant argument list. */
export function latin1(bytes: Uint8Array): string {
  let out = '';
  for (let at = 0; at < bytes.length; at += 8192) out += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return out;
}
