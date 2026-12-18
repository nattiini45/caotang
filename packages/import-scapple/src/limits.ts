/**
 * The caps a Scapple board is held to (#295): its own byte size, a note's text and image size, the note count and the
 * connections one note may list. Shared by the reader and the note reader so each refusal names the same limit.
 */

export const TEXT_CHARS = 50_000;
export const BOARD_BYTES = 64 * 1024 * 1024;
export const IMAGE_BYTES = 20 * 1024 * 1024;
export const NOTE_COUNT = 2_000;
export const CONNECTIONS_PER_NOTE = 64;
