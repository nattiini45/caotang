/**
 * Encoding detection for files whose bytes are not UTF-8 text, which the loader holds in place rather than decoding
 * lossily (read.ts `readUtf8`).
 *
 * {@link guessEncoding} names what the bytes probably are, for the load's `encodingIssues` report; {@link decodeForPreview}
 * is the best-effort decode a convert flow previews; {@link detectEncoding} scores the candidate encodings side by side,
 * and {@link decodeAs}/{@link decodeStrict} decode as the writer's pick. The guesses are deliberately coarse, `unknown` is
 * an honest answer, and every function is pure.
 */

import { decodeWindows1252 } from './windows-1252.js';

/** The encodings a guess can name; `'unknown'` is bytes that are not UTF-8 and match none of the shapes below. */
export type EncodingGuess = 'utf-16le' | 'utf-16be' | 'windows-1252' | 'unknown';

/** A guess, plus the `'utf-8'` an already-valid file resolves to on decode. */
export type DecodedEncoding = 'utf-8' | EncodingGuess;

/** What a reported file is to the project. `'unknown'` covers a file the layout does not name. */
export type EncodingIssueKind = 'document' | 'codex' | 'agent' | 'unknown';

/** One file the load found that is not UTF-8 text: the structured companion to its notice. The bytes stay on disk. */
export interface EncodingIssue {
  /** Project-relative path, e.g. `docs/n_XXXXXXXXXX.md`. */
  readonly path: string;
  readonly kind: EncodingIssueKind;
  /** File size in bytes. */
  readonly size: number;
  readonly encoding: EncodingGuess;
}

/** {@link decodeForPreview}'s and {@link decodeAs}'s result: the encoding the text was decoded as, and the text. */
export interface DecodedPreview {
  readonly encoding: DecodableEncoding | 'unknown';
  readonly text: string;
}

/** How many leading bytes a guess looks at. Detection is a first-block read, not a file scan. */
const GUESS_SAMPLE_BYTES = 4096;

/** The five values cp1252 leaves undefined — their presence rules the encoding out. */
const UNDEFINED_CP1252 = new Set([0x81, 0x8d, 0x8f, 0x90, 0x9d]);

/** The UTF-16 a byte-order mark names. */
function utf16Bom(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return undefined;
}

/**
 * UTF-16 without a BOM: NUL bytes concentrated on one byte parity (`48 00` per ASCII character little-endian, `00 48`
 * big-endian); NULs on both parities are binary. Sixteen pairs is the least evidence the test runs on.
 */
function utf16Parity(sample: Uint8Array): 'utf-16le' | 'utf-16be' | undefined {
  if (sample.length < 32) return undefined;
  const pairs = Math.floor(sample.length / 2);
  let evenNul = 0;
  let oddNul = 0;
  for (let i = 0; i < pairs; i += 1) {
    if (sample[i * 2] === 0x00) evenNul += 1;
    if (sample[i * 2 + 1] === 0x00) oddNul += 1;
  }
  if (oddNul / pairs > 0.4 && evenNul / pairs < 0.05) return 'utf-16le';
  if (evenNul / pairs > 0.4 && oddNul / pairs < 0.05) return 'utf-16be';
  return undefined;
}

/** The bytes as UTF-8 text (a leading BOM dropped), or `undefined` when they are not valid UTF-8. */
export function strictUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * A deterministic best guess at what a non-UTF-8 file's bytes are, from at most its first {@link GUESS_SAMPLE_BYTES}:
 * a BOM, then the UTF-16 parity test, then Windows-1252 when the bytes carry high bytes and nothing that cannot be text
 * (no NUL, no C0 control but tab/LF/CR, no DEL, no undefined cp1252 point). Anything else is `'unknown'`.
 */
export function guessEncoding(bytes: Uint8Array): EncodingGuess {
  const sample = bytes.length > GUESS_SAMPLE_BYTES ? bytes.subarray(0, GUESS_SAMPLE_BYTES) : bytes;
  const utf16 = utf16Bom(bytes) ?? utf16Parity(sample);
  if (utf16 !== undefined) return utf16;

  let high = 0;
  let notText = 0;
  for (const byte of sample) {
    if (byte >= 0x80) {
      if (UNDEFINED_CP1252.has(byte)) notText += 1;
      else high += 1;
    } else if (byte === 0x7f || (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d)) {
      notText += 1;
    }
  }
  if (notText > 0) return 'unknown';
  if (high > 0) return 'windows-1252';
  return 'unknown';
}

/**
 * Decode a file's bytes for preview, naming the encoding the text came out as: a BOM first, then strict UTF-8, then the
 * guess. Windows-1252 maps every byte, so an `'unknown'` guess still returns text: a preview to distrust, not a conversion.
 */
export function decodeForPreview(bytes: Uint8Array): DecodedPreview {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { encoding: 'utf-8', text: new TextDecoder('utf-8').decode(bytes) };
  }
  const bom = utf16Bom(bytes);
  if (bom !== undefined) return { encoding: bom, text: new TextDecoder(bom).decode(bytes) };
  const utf8 = strictUtf8(bytes);
  if (utf8 !== undefined) return { encoding: 'utf-8', text: utf8 };
  const guess = guessEncoding(bytes);
  if (guess === 'utf-16le' || guess === 'utf-16be') {
    return { encoding: guess, text: new TextDecoder(guess).decode(bytes) };
  }
  return { encoding: guess, text: decodeWindows1252(bytes) };
}

/**
 * Decodes as a named encoding, Windows-1252 through {@link decodeWindows1252} so the 0x80 to 0x9F block reads
 * the same on every runtime; every other encoding through `TextDecoder`.
 */
function decodeIn(bytes: Uint8Array, encoding: DecodableEncoding, fatal: boolean): string {
  if (encoding === 'windows-1252') return decodeWindows1252(bytes);
  return new TextDecoder(encoding, { fatal }).decode(bytes);
}

const ENCODING_NAMES: Record<Exclude<DecodableEncoding, 'utf-8'>, string> = {
  'utf-16le': 'UTF-16, little-endian',
  'utf-16be': 'UTF-16, big-endian',
  'windows-1252': 'Windows-1252',
  'iso-8859-15': 'ISO-8859-15',
  gb18030: 'GB18030',
  big5: 'Big5',
  shift_jis: 'Shift JIS',
  'euc-kr': 'EUC-KR',
};

/** The name an encoding is reported under, e.g. "its bytes look like Windows-1252". `'unknown'` has none. */
export function encodingName(encoding: Exclude<DecodableEncoding, 'utf-8'>): string {
  return ENCODING_NAMES[encoding];
}

/**
 * The encodings a held file can be previewed or converted as, beside UTF-16, in tie-break order: two readings that score
 * the same prefer the more common one.
 */
export type CandidateEncoding = 'windows-1252' | 'iso-8859-15' | 'gb18030' | 'big5' | 'shift_jis' | 'euc-kr';
export const ENCODING_CANDIDATES: readonly CandidateEncoding[] = [
  'windows-1252',
  'iso-8859-15',
  'gb18030',
  'big5',
  'shift_jis',
  'euc-kr',
];

/** Every encoding a held file can be decoded as for a preview or a conversion. */
export type DecodableEncoding = 'utf-8' | 'utf-16le' | 'utf-16be' | CandidateEncoding;

/** One encoding the file could plausibly be in, with how well the decoded text reads (see {@link scoreText}). */
export interface ScoredEncodingCandidate {
  readonly encoding: DecodableEncoding;
  readonly score: number;
}

/**
 * What {@link detectEncoding} found: the best reading (`'unknown'` when no candidate reads as credible text), whether a
 * BOM made it certain, and every candidate scored best-first for a side-by-side preview.
 */
export interface EncodingDetection {
  readonly best: DecodableEncoding | 'unknown';
  readonly certain: boolean;
  readonly candidates: readonly ScoredEncodingCandidate[];
}

/** A candidate needs at least this mean weight to be named as the best reading; below it the bytes stay `unknown`. */
const BEST_SCORE_FLOOR = 0.75;

/** The weight one decoded code point adds toward an encoding reading these bytes as text. */
function charWeight(codePoint: number, char: string): number {
  if (codePoint === 0xfffd) return -6;
  if (codePoint < 0x20) return codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d ? 1 : -6;
  if (codePoint === 0x7f || (codePoint >= 0x80 && codePoint <= 0x9f)) return -6;
  if (codePoint >= 0xe000 && codePoint <= 0xf8ff) return -3;
  if (codePoint === 0xfeff) return -3;
  if (codePoint === 0x20) return 1.5;
  if (codePoint >= 0x30 && codePoint <= 0x39) return 1.5;
  if ((codePoint >= 0x41 && codePoint <= 0x5a) || (codePoint >= 0x61 && codePoint <= 0x7a)) return 2;
  if (
    (codePoint >= 0x1100 && codePoint <= 0x11ff) ||
    (codePoint >= 0x2e80 && codePoint <= 0x9fff) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7af) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0x20000 && codePoint <= 0x2a6df)
  ) {
    return 2.5;
  }
  if (codePoint >= 0x3000 && codePoint <= 0x303f) return 1.5;
  if (codePoint >= 0x00c0 && codePoint <= 0x024f) return 1.2;
  if (codePoint >= 0xff00 && codePoint <= 0xff65) return 1.2;
  if (/^\p{L}$/u.test(char)) return 1.5;
  if (/^[\p{P}\p{Z}\p{N}\p{M}]$/u.test(char)) return 1;
  return 0.3;
}

/**
 * How well `text` reads as prose: the mean weight over its first {@link GUESS_SAMPLE_BYTES} code points. U+FFFD, controls
 * and private-use characters score low; letters, spaces and punctuation of any script score high.
 */
function scoreText(text: string): number {
  let weight = 0;
  let count = 0;
  for (const char of text) {
    if (count >= GUESS_SAMPLE_BYTES) break;
    weight += charWeight(char.codePointAt(0)!, char);
    count += 1;
  }
  return count === 0 ? 0 : weight / count;
}

/** Every candidate's score on the same sampled head of the bytes, best first. */
function scoredCandidates(bytes: Uint8Array): ScoredEncodingCandidate[] {
  const head = bytes.subarray(0, GUESS_SAMPLE_BYTES * 4);
  return ENCODING_CANDIDATES.map((encoding) => ({ encoding, score: scoreText(decodeIn(head, encoding, false)) })).sort(
    (a, b) => b.score - a.score,
  );
}

/**
 * Which of several plausible encodings these bytes decode best as, scored side by side. A UTF-16 BOM is certain and
 * stands alone; valid UTF-8 answers `'utf-8'` with no candidates; a NUL-byte parity puts UTF-16 ahead of the ranked
 * candidates; otherwise the top score is `best` when it clears {@link BEST_SCORE_FLOOR}.
 */
export function detectEncoding(bytes: Uint8Array): EncodingDetection {
  if (bytes.length === 0) return { best: 'utf-8', certain: true, candidates: [] };
  const bom = utf16Bom(bytes);
  if (bom !== undefined) return { best: bom, certain: true, candidates: [{ encoding: bom, score: 1 }] };
  if (strictUtf8(bytes) !== undefined) return { best: 'utf-8', certain: true, candidates: [] };

  const scored = scoredCandidates(bytes);
  const parity = utf16Parity(bytes.subarray(0, GUESS_SAMPLE_BYTES));
  if (parity !== undefined) {
    return { best: parity, certain: false, candidates: [{ encoding: parity, score: 0.95 }, ...scored] };
  }
  const best = scored[0];
  return {
    best: best !== undefined && best.score >= BEST_SCORE_FLOOR ? best.encoding : 'unknown',
    certain: false,
    candidates: scored,
  };
}

/**
 * Decodes the bytes as the writer's chosen encoding, forgivingly: a malformed sequence becomes U+FFFD, so a wrong pick
 * previews as the mojibake it would save.
 */
export function decodeAs(bytes: Uint8Array, encoding: DecodableEncoding): DecodedPreview {
  return { encoding, text: decodeIn(bytes, encoding, false) };
}

/** The strict form of {@link decodeAs}, for a conversion: a malformed sequence throws, so nothing is written. */
export function decodeStrict(bytes: Uint8Array, encoding: DecodableEncoding): string {
  return decodeIn(bytes, encoding, true);
}
