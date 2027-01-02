/**
 * The page's side of the host's wire rules (docs/architecture/mobile.md §4). The native plugins hold the same numbers in
 * `mobile/src`, and `mobile/test/drift.test.ts` fails when the two disagree, so a change on one side cannot pass alone.
 *
 * A body or a file crosses the bridge as base64 in a JSON string, so a large one is staged in chunks and sent by id; the
 * sizes below are the largest one call carries.
 */

/** The largest request body one native call carries. */
export const INLINE_BODY_LIMIT = 1_048_576;
/** The largest file one native call carries. */
export const INLINE_FILE_LIMIT = 8_388_608;
/** The size of one staged chunk. */
export const STAGE_CHUNK_BYTES = 1_048_576;
/**
 * The longest base64 `chunk` string that can decode to a staged chunk within STAGE_CHUNK_BYTES. A longer one is refused
 * on its length before anything is decoded; the Java plugin holds the same number (FileOutPlugin.java).
 */
export const STAGE_CHUNK_ENCODED_LIMIT = Math.floor((STAGE_CHUNK_BYTES * 4) / 3) + 8;

/**
 * How many bytes one `String.fromCharCode` call takes. A chunk is a megabyte, and spreading a megabyte of arguments
 * overflows the call stack, so the spread is cut far below it.
 */
const BASE64_STEP = 0x8000;

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += BASE64_STEP) {
    binary += String.fromCharCode(...bytes.subarray(at, at + BASE64_STEP));
  }
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at);
  return bytes;
}

/** The pieces a payload is staged in, in order. An empty payload has none. */
export function chunksOf(bytes: Uint8Array, size: number = STAGE_CHUNK_BYTES): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += size) chunks.push(bytes.subarray(at, at + size));
  return chunks;
}
