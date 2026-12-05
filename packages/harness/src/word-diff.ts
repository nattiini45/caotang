/**
 * The word-by-word diff a plan card and an external session's changeset share (agent-harness §8). The words both texts share
 * at the start and the end are kept, and the middle is matched by a longest common subsequence. A middle too large to match
 * shows as the old words taken out and the new words added, which is true and only less fine.
 */

/** A run of a text diff: kept as it is, added, or taken out. */
export interface NotesDiffSegment {
  readonly kind: 'same' | 'added' | 'removed';
  readonly text: string;
}

function isSpace(char: string): boolean {
  return char.trim() === '';
}

/** The text as words and the whitespace between them, so a diff of the tokens joins back to the text. */
function wordTokens(text: string): string[] {
  const tokens: string[] = [];
  let start = 0;
  for (let at = 1; at <= text.length; at += 1) {
    if (at === text.length || isSpace(text.charAt(at)) !== isSpace(text.charAt(at - 1))) {
      tokens.push(text.slice(start, at));
      start = at;
    }
  }
  return text.length === 0 ? [] : tokens;
}

/** The product of two token counts above which the longest-common-subsequence table is not built (about 4 million cells). */
const DIFF_CELLS_MAX = 4_000_000;

/**
 * The difference between two texts, word by word. The words both texts share at the start and the end are kept, and the middle is
 * matched by a longest common subsequence. A middle too large to match shows as the old words taken out and the new words added,
 * which is true and only less fine.
 */
export function wordDiff(before: string, after: string): NotesDiffSegment[] {
  const a = wordTokens(before);
  const b = wordTokens(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const middleA = a.slice(head, a.length - tail);
  const middleB = b.slice(head, b.length - tail);

  const out: NotesDiffSegment[] = [];
  const push = (kind: NotesDiffSegment['kind'], text: string): void => {
    if (text === '') return;
    const last = out[out.length - 1];
    if (last !== undefined && last.kind === kind) out[out.length - 1] = { kind, text: last.text + text };
    else out.push({ kind, text });
  };

  push('same', a.slice(0, head).join(''));
  if (middleA.length * middleB.length > DIFF_CELLS_MAX) {
    push('removed', middleA.join(''));
    push('added', middleB.join(''));
  } else {
    // lengths[i][j] is the longest common run of middleA from i and middleB from j.
    const lengths: Uint32Array[] = Array.from({ length: middleA.length + 1 }, () => new Uint32Array(middleB.length + 1));
    for (let i = middleA.length - 1; i >= 0; i -= 1) {
      for (let j = middleB.length - 1; j >= 0; j -= 1) {
        const row = lengths[i] as Uint32Array;
        row[j] = middleA[i] === middleB[j] ? ((lengths[i + 1] as Uint32Array)[j + 1] as number) + 1 : Math.max((lengths[i + 1] as Uint32Array)[j] as number, row[j + 1] as number);
      }
    }
    let i = 0;
    let j = 0;
    while (i < middleA.length || j < middleB.length) {
      if (i < middleA.length && j < middleB.length && middleA[i] === middleB[j]) {
        push('same', middleA[i] as string);
        i += 1;
        j += 1;
      } else if (i < middleA.length && (j === middleB.length || ((lengths[i + 1] as Uint32Array)[j] as number) >= ((lengths[i] as Uint32Array)[j + 1] as number))) {
        // The old words come out before the new ones go in, so a replaced run reads old, then new.
        push('removed', middleA[i] as string);
        i += 1;
      } else {
        push('added', middleB[j] as string);
        j += 1;
      }
    }
  }
  push('same', a.slice(a.length - tail).join(''));
  return out;
}
