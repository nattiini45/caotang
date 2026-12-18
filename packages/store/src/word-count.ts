/**
 * editor-engine.md [§9](docs/architecture/editor-engine.md)'s counting rule, in exactly one place: words are block text
 * split on whitespace, except that a token in an unspaced script is counted by word segmentation; chars are the body
 * projection's length. The live producer (`setBody`) and the loader's rebuild both call it, and it lives in the store
 * because the loader has no editor to ask. A blockquote's `>` counts as a word (docs/decisions.md).
 */

/** §9's two numbers for one body. */
export interface BodyCount {
  /** block text split on whitespace; an unspaced-script token is segmented */
  readonly words: number;
  /** body-projection length */
  readonly chars: number;
}

/** The words rule a cache was counted with (`derived.ruleVersion`, absent = 1): 1 splits on whitespace, 2 adds segmentation. */
export const WORD_RULE_VERSION = 2;

/** Scripts written without spaces between words; `scx` for the CJK scripts so their own punctuation (`。`, `ー`) matches too. */
const UNSPACED = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

let cached: { readonly ctor: unknown; readonly instance: Intl.Segmenter | undefined } | undefined;

/**
 * One word segmenter for the process, with a fixed locale so the browser and Node count alike. Rebuilt only if
 * `Intl.Segmenter` is replaced; `undefined` where the engine has none.
 */
function segmenter(): Intl.Segmenter | undefined {
  const ctor: unknown = typeof Intl === 'undefined' ? undefined : (Intl as { Segmenter?: unknown }).Segmenter;
  if (cached !== undefined && cached.ctor === ctor) return cached.instance;
  let instance: Intl.Segmenter | undefined;
  if (typeof ctor === 'function') {
    try {
      instance = new Intl.Segmenter('und', { granularity: 'word' });
    } catch {
      instance = undefined;
    }
  }
  cached = { ctor, instance };
  return instance;
}

/** The rule this engine counts with: 2 when `Intl.Segmenter` is available, else 1. */
export function wordRuleInUse(): 1 | 2 {
  return segmenter() === undefined ? 1 : 2;
}

/** Words in one whitespace-free token that contains an unspaced-script character. */
function segmentedWords(token: string, seg: Intl.Segmenter | undefined): number {
  let n = 0;
  if (seg !== undefined) {
    for (const part of seg.segment(token)) if (part.isWordLike) n++;
    return n;
  }
  // No segmenter: each unspaced character is a word, and so is each run of the rest.
  let inRun = false;
  for (const ch of token) {
    if (UNSPACED.test(ch)) {
      n++;
      inRun = false;
    } else if (!inRun) {
      n++;
      inRun = true;
    }
  }
  return n;
}

/**
 * §9's rule over one body projection. A body of only whitespace is 0 words (`''.split(/\s+/)` is `['']`). Every token
 * counts 1 unless it holds an unspaced-script character, which goes through the segmenter (approximate: engines'
 * dictionaries differ).
 */
export function countBody(body: string): BodyCount {
  const trimmed = body.trim();
  if (trimmed.length === 0) return { words: 0, chars: body.length };
  const tokens = trimmed.split(/\s+/);
  if (!UNSPACED.test(trimmed)) return { words: tokens.length, chars: body.length };
  const seg = segmenter();
  let words = 0;
  for (const token of tokens) words += UNSPACED.test(token) ? segmentedWords(token, seg) : 1;
  return { words, chars: body.length };
}
