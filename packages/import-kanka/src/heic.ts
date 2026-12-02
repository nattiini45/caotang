/**
 * HEIC/HEIF bytes by their ISO BMFF brand. The pure reader can carry these; only the host knows whether it can decode them.
 */

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0): boolean =>
  signature.every((byte, index) => bytes[offset + index] === byte);

/** Whether these bytes state a HEIC/HEIF brand. */
export function isHeicBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 12 || !startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)) return false;
  const brand = String.fromCharCode(...bytes.subarray(8, 12)).toLowerCase();
  return ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1', 'heif'].includes(brand);
}
