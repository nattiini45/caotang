// The ambient `diff-match-patch` types travel with the module that imports it (see load-dmp.ts).
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./ambient.d.ts" />

/**
 * [editor-engine.md] §14.1–§14.2 — **Path A, the text-vs-text prose diff**.
 *
 * Word-granular DMP: both texts are tokenized, each distinct token is mapped to one
 * UTF-16 code unit (the `diff_linesToChars` recipe cloned for words), `diff_main`
 * runs on the compact forms, the result is re-inflated and `diff_cleanupSemantic`
 * always runs (§14.5 rule c), so edit boundaries snap to words rather than sitting
 * mid-word the way character mode leaves them.
 *
 * **Tokenization.** Whitespace runs are the token boundaries and the whitespace is
 * kept as its own token, so joins render exactly. Scripts without whitespace
 * (Han, kana, Hangul, Thai, Lao, Khmer, Myanmar) would make a whole paragraph one
 * "word", so a text containing them is segmented with `Intl.Segmenter` at word
 * granularity instead — built into every supported engine, no dependency. An emoji
 * ZWJ sequence, flag or keycap contains no whitespace and is one grapheme, so it
 * can never be split by tokenization; the post-pass below guarantees the cleanup
 * step cannot split one either.
 *
 * **Large texts.** Past {@link LARGE_TEXT_CHARACTERS} characters on either side the
 * paragraphs are aligned first at paragraph granularity (blank-line split) and only
 * the changed pairs are word-diffed, which keeps both the token alphabet and the
 * runtime bounded on a weak laptop.
 *
 * Sync and pure once loaded — call {@link loadProseDiff} first; it shares the
 * package's one lazy `diff-match-patch` edge with the anchor ladder.
 */

import { loadDmp, type DmpConstructor } from './load-dmp.js';

export interface ProseDiffChunk {
  readonly op: 'equal' | 'insert' | 'delete';
  readonly text: string;
}

export interface ProseDiffOptions {
  /** BCP 47 tag from the project; picks the `Intl.Segmenter` locale for word segmentation. */
  readonly locale?: string;
  /** Unchanged runs longer than this many words fold in the renderer. Default 40. */
  readonly foldEqualOver?: number;
}

/** Past this many characters on either side, paragraphs align first. */
export const LARGE_TEXT_CHARACTERS = 50_000;

let boundCtor: DmpConstructor | undefined;

/** Loads the library through the shared lazy edge. Idempotent; concurrent callers share one import. */
export const loadProseDiff = async (): Promise<void> => {
  boundCtor ??= await loadDmp();
};

/** For tests: whether the library is in memory. */
export const proseDiffLoaded = (): boolean => boundCtor !== undefined;

const WORDLESS_SCRIPT = /[぀-ヿ㐀-䶿一-鿿가-힯฀-๿຀-໿က-ၟៀ-៟]/u;

const whitespaceTokens = (text: string): string[] => {
  const tokens: string[] = [];
  const pattern = /\s+|\S+/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) tokens.push(match[0]);
  return tokens;
};

const segmentedTokens = (text: string, locale: string | undefined): string[] => {
  const segmenter = new Intl.Segmenter(locale, { granularity: 'word' });
  const tokens: string[] = [];
  for (const part of segmenter.segment(text)) tokens.push(part.segment);
  return tokens;
};

const tokenize = (text: string, locale: string | undefined): string[] =>
  WORDLESS_SCRIPT.test(text) ? segmentedTokens(text, locale) : whitespaceTokens(text);

/**
 * The compact-forms diff over an arbitrary token list. Each distinct token becomes
 * one UTF-16 code unit, so the diff is token-aligned by construction: no chunk
 * boundary can ever land inside a token.
 */
const diffTokenLists = (
  engine: InstanceType<DmpConstructor>,
  oldTokens: readonly string[],
  newTokens: readonly string[],
): [number, string][] => {
  const alphabet = new Map<string, string>();
  const encode = (tokens: readonly string[]): string => {
    let compact = '';
    for (const token of tokens) {
      let unit = alphabet.get(token);
      if (unit === undefined) {
        unit = String.fromCharCode(alphabet.size);
        alphabet.set(token, unit);
      }
      compact += unit;
    }
    return compact;
  };
  const compactOld = encode(oldTokens);
  const compactNew = encode(newTokens);
  const tokenArray: string[] = [];
  for (const [token] of alphabet) tokenArray.push(token);
  const diffs = engine.diff_main(compactOld, compactNew);
  // Re-inflation by hand: `diff_charsToLines` is the library's private `…_` surface
  // in the pinned build, and the mapping is one lookup per code unit either way.
  for (const diff of diffs) {
    let inflated = '';
    for (const unit of diff[1]) inflated += tokenArray[unit.charCodeAt(0)];
    diff[1] = inflated;
  }
  engine.diff_cleanupSemantic(diffs);
  return diffs;
};

/**
 * Re-aligns chunk boundaries that `diff_cleanupSemantic` shifted into the middle of
 * a grapheme cluster. The cleanup works on characters and knows nothing of ZWJ
 * sequences, flags or keycaps; a boundary inside one would render broken glyphs, so
 * it is moved to the cluster's end. The moved characters change which chunk owns
 * them, which is a display detail; the alternative — a cut emoji — is a broken one.
 */
const repairGraphemeBoundaries = (diffs: [number, string][], locale: string | undefined): void => {
  const whole = diffs.map(([, text]) => text).join('');
  if (!/[\u0300-\u036f\u{10000}-\u{10ffff}]/u.test(whole) && !whole.includes('\u200d') && !whole.includes('\ufe0f')) return;
  const segmenter = new Intl.Segmenter(locale, { granularity: 'grapheme' });
  const boundaries = new Set<number>([0]);
  let offset = 0;
  for (const part of segmenter.segment(whole)) {
    offset += part.segment.length;
    boundaries.add(offset);
  }
  let position = 0;
  for (let index = 0; index < diffs.length - 1; index += 1) {
    const current = diffs[index];
    const following = diffs[index + 1];
    if (current === undefined || following === undefined) continue;
    position += current[1].length;
    if (boundaries.has(position)) continue;
    // Find the next grapheme boundary and shift this chunk boundary to it.
    let repair = position + 1;
    while (!boundaries.has(repair)) repair += 1;
    const moved = whole.slice(position, repair);
    current[1] = current[1].slice(0, current[1].length - moved.length);
    following[1] = moved + following[1];
    position = repair;
  }
};

const toChunks = (diffs: readonly [number, string][]): ProseDiffChunk[] => {
  const chunks: ProseDiffChunk[] = [];
  for (const [op, text] of diffs) {
    if (text.length === 0) continue;
    chunks.push({ op: op === -1 ? 'delete' : op === 1 ? 'insert' : 'equal', text });
  }
  return chunks;
};

/** Paragraphs with their trailing blank-line separators, so alignment reassembles exactly. */
const paragraphTokens = (text: string): string[] => {
  const tokens: string[] = [];
  const pattern = /(?:[^\n]|\n(?!\n))+(?:\n\n+|$)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) tokens.push(match[0]);
  return tokens;
};

const diffSmall = (
  engine: InstanceType<DmpConstructor>,
  oldText: string,
  newText: string,
  locale: string | undefined,
): [number, string][] => {
  const diffs = diffTokenLists(engine, tokenize(oldText, locale), tokenize(newText, locale));
  repairGraphemeBoundaries(diffs, locale);
  return diffs;
};

/**
 * Word-granular diff of two texts (§14.2). Sync; call `loadProseDiff()` first.
 * Throws when the library was never loaded — a silent character-mode fallback would
 * violate the section's word-mode rule.
 */
export function diffTexts(oldText: string, newText: string, options?: ProseDiffOptions): ProseDiffChunk[] {
  if (boundCtor === undefined) {
    throw new Error('diffTexts called before loadProseDiff(); the renderer must load the lazy library first.');
  }
  if (oldText === newText) {
    return oldText.length === 0 ? [] : [{ op: 'equal', text: oldText }];
  }
  const engine = new boundCtor();
  const locale = options?.locale;
  const large = oldText.length > LARGE_TEXT_CHARACTERS || newText.length > LARGE_TEXT_CHARACTERS;
  if (!large) return toChunks(diffSmall(engine, oldText, newText, locale));

  // Paragraph alignment first: unchanged paragraphs pass through as single equal
  // chunks, and only delete+insert pairs pay the word-level diff.
  const aligned = diffTokenLists(engine, paragraphTokens(oldText), paragraphTokens(newText));
  const out: ProseDiffChunk[] = [];
  for (let index = 0; index < aligned.length; index += 1) {
    const row = aligned[index];
    if (row === undefined) continue;
    const [op, text] = row;
    const next = aligned[index + 1];
    if (op === -1 && next !== undefined && next[0] === 1) {
      out.push(...toChunks(diffSmall(engine, text, next[1], locale)));
      index += 1;
      continue;
    }
    if (text.length === 0) continue;
    out.push({ op: op === -1 ? 'delete' : op === 1 ? 'insert' : 'equal', text });
  }
  return out;
}

/** Added and removed words across the chunks, counted on the same tokenization as the diff. */
export function diffStats(
  chunks: readonly ProseDiffChunk[],
  options?: ProseDiffOptions,
): { readonly added: number; readonly removed: number } {
  const count = (text: string): number =>
    tokenize(text, options?.locale).filter((token) => /\S/u.test(token)).length;
  let added = 0;
  let removed = 0;
  for (const chunk of chunks) {
    if (chunk.op === 'insert') added += count(chunk.text);
    if (chunk.op === 'delete') removed += count(chunk.text);
  }
  return { added, removed };
}
