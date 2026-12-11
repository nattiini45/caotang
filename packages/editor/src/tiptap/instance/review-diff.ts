/**
 * The review layer's diff ([editor-engine.md] §15): the minimal hunks that turn the document on screen into the one the store holds,
 * block by block and then word by word inside a changed paragraph, with diff-match-patch over one-character token names. Part of the
 * lazily loaded review layer: only `suggestions.ts` imports it.
 */
import type { Node as PmNode, Slice } from '@tiptap/pm/model';

export type DiffOp = readonly [number, string];

/** The slice of diff-match-patch the diff uses. */
export interface DiffEngine {
  diff_main(a: string, b: string, checkLines?: boolean): DiffOp[];
  diff_cleanupSemantic(diffs: DiffOp[]): void;
}

/** One edit, in the coordinates of the document before it: replace `[from, to)` with `slice`. */
export interface Hunk {
  readonly from: number;
  readonly to: number;
  readonly slice: Slice;
}

/** First code unit of the token alphabet, in the CJK block: letters of that block are not word characters to the engine's clean-up. */
const ALPHABET_START = 0x4e00;
const ALPHABET_END = 0xd7ff;

class TokenTable {
  private readonly ids = new Map<string, string>();
  /** The one-character name of a token, or `null` when the table is full. */
  idOf(key: string): string | null {
    const known = this.ids.get(key);
    if (known !== undefined) return known;
    const code = ALPHABET_START + this.ids.size;
    if (code > ALPHABET_END) return null;
    const id = String.fromCharCode(code);
    this.ids.set(key, id);
    return id;
  }
}

const nodeKeys = new WeakMap<PmNode, string>();
const keyOfNode = (node: PmNode): string => {
  let key = nodeKeys.get(node);
  if (key === undefined) {
    key = JSON.stringify(node.toJSON());
    nodeKeys.set(node, key);
  }
  return key;
};

const marksKey = (node: PmNode): string => node.marks.map((mark) => `${mark.type.name}${JSON.stringify(mark.attrs)}`).join('|');

/** 0 for a space, 1 for a letter, a digit or an underscore, 2 for anything else. */
const charClass = (char: string): number => {
  if (/\s/u.test(char)) return 0;
  return /[\p{L}\p{N}_]/u.test(char) ? 1 : 2;
};

interface Token {
  readonly key: string;
  readonly from: number;
  readonly to: number;
  readonly space: boolean;
}

/** The keys as one string of token names, or `null` when the table is full. */
const encode = (table: TokenTable, keys: readonly string[]): string | null => {
  let text = '';
  for (const key of keys) {
    const id = table.idOf(key);
    if (id === null) return null;
    text += id;
  }
  return text;
};

/** A run of changes in a diff, as the ranges `[a0, a1)` and `[b0, b1)` of the two sequences. */
interface Region {
  a0: number;
  a1: number;
  b0: number;
  b1: number;
}

const changedRuns = (diffs: readonly DiffOp[]): Region[] => {
  const runs: Region[] = [];
  let i = 0;
  let j = 0;
  let open: Region | null = null;
  for (const [op, text] of diffs) {
    const n = text.length;
    if (op === 0) {
      open = null;
      i += n;
      j += n;
      continue;
    }
    if (open === null) {
      open = { a0: i, a1: i, b0: j, b1: j };
      runs.push(open);
    }
    if (op < 0) {
      i += n;
      open.a1 = i;
    } else {
      j += n;
      open.b1 = j;
    }
  }
  return runs;
};

/** The words, spaces, marks and leaf nodes of a textblock, each with its position in the document. */
const tokensOf = (block: PmNode, contentStart: number): Token[] => {
  const out: Token[] = [];
  block.forEach((child, offset) => {
    const at = contentStart + offset;
    const marks = marksKey(child);
    if (!child.isText) {
      out.push({ key: `n:${child.type.name}:${JSON.stringify(child.attrs)}:${marks}`, from: at, to: at + child.nodeSize, space: false });
      return;
    }
    const text = child.text ?? '';
    let start = 0;
    while (start < text.length) {
      const klass = charClass(text.charAt(start));
      let end = start + 1;
      // A word and a space run on; any other character is a token of its own.
      while (klass !== 2 && end < text.length && charClass(text.charAt(end)) === klass) end += 1;
      out.push({ key: `t:${marks}:${text.slice(start, end)}`, from: at + start, to: at + end, space: klass === 0 });
      start = end;
    }
  });
  return out;
};

/** The edits that turn the textblock `oldBlock` into `newBlock`, as hunks of the old document. `null` when the token table is full. */
const inlineHunks = (
  engine: DiffEngine,
  table: TokenTable,
  oldBlock: PmNode,
  oldStart: number,
  newDoc: PmNode,
  newBlock: PmNode,
  newStart: number,
): Hunk[] | null => {
  const a = tokensOf(oldBlock, oldStart);
  const b = tokensOf(newBlock, newStart);
  const textA = encode(table, a.map((token) => token.key));
  const textB = textA === null ? null : encode(table, b.map((token) => token.key));
  if (textA === null || textB === null) return null;
  const diffs = engine.diff_main(textA, textB, false);
  engine.diff_cleanupSemantic(diffs);

  // Two changed regions with only a space or two between them are one, so a reworded phrase is one suggestion, not a scatter.
  const merged: Region[] = [];
  for (const region of changedRuns(diffs)) {
    const before = merged[merged.length - 1];
    if (before !== undefined && region.a0 - before.a1 <= 2 && a.slice(before.a1, region.a0).every((token) => token.space)) {
      before.a1 = region.a1;
      before.b1 = region.b1;
    } else {
      merged.push({ ...region });
    }
  }

  const oldEnd = oldStart + oldBlock.content.size;
  const newEnd = newStart + newBlock.content.size;
  return merged.map((region) => {
    const from = region.a0 < a.length ? a[region.a0]!.from : oldEnd;
    const to = region.a1 > region.a0 ? a[region.a1 - 1]!.to : from;
    const nFrom = region.b0 < b.length ? b[region.b0]!.from : newEnd;
    const nTo = region.b1 > region.b0 ? b[region.b1 - 1]!.to : nFrom;
    return { from, to, slice: newDoc.slice(nFrom, nTo) };
  });
};

const wordSet = (node: PmNode): Map<string, number> => {
  const words = new Map<string, number>();
  for (const word of node.textContent.toLowerCase().split(/\s+/u)) {
    if (word !== '') words.set(word, (words.get(word) ?? 0) + 1);
  }
  return words;
};

const countOf = (words: ReadonlyMap<string, number>): number => [...words.values()].reduce((sum, count) => sum + count, 0);

/** How much of the shorter of the two texts the other keeps, by word count. */
const similarity = (a: PmNode, b: PmNode): number => {
  const left = wordSet(a);
  const right = wordSet(b);
  let shared = 0;
  for (const [word, count] of left) shared += Math.min(count, right.get(word) ?? 0);
  const smaller = Math.min(countOf(left), countOf(right));
  return smaller === 0 ? 0 : shared / smaller;
};

const sameShape = (a: PmNode, b: PmNode): boolean => a.type === b.type && JSON.stringify(a.attrs) === JSON.stringify(b.attrs);

const SIMILAR = 0.4;

/** Whether the old block and the new one are the same paragraph, edited: the pairing that keeps unchanged and rewritten text apart. */
const pairable = (a: PmNode, b: PmNode): boolean => {
  if (a.type !== b.type) return false;
  // An empty paragraph is filled, not replaced: the words go into it.
  if (a.isTextblock) return a.content.size === 0 || b.content.size === 0 || similarity(a, b) >= SIMILAR;
  return !a.isLeaf;
};

/**
 * The hunks that turn the children of `oldParent` into those of `newParent`. Children are aligned by diff-match-patch over whole-block
 * tokens. A run of changed children is paired in order where two blocks are the same kind and alike, and a pair is refined: a textblock by
 * words, a container (a list, a quote, a list item) by its children. What is not paired is one whole-block hunk.
 */
const childHunks = (
  engine: DiffEngine,
  table: TokenTable,
  oldParent: PmNode,
  oldBase: number,
  newDoc: PmNode,
  newParent: PmNode,
  newBase: number,
): Hunk[] | null => {
  const oldKids: Array<{ node: PmNode; pos: number }> = [];
  const newKids: Array<{ node: PmNode; pos: number }> = [];
  oldParent.forEach((node, offset) => oldKids.push({ node, pos: oldBase + offset }));
  newParent.forEach((node, offset) => newKids.push({ node, pos: newBase + offset }));
  const oldEnd = oldBase + oldParent.content.size;
  const newEnd = newBase + newParent.content.size;
  const startOld = (k: number): number => (k < oldKids.length ? oldKids[k]!.pos : oldEnd);
  const startNew = (k: number): number => (k < newKids.length ? newKids[k]!.pos : newEnd);

  const textA = encode(table, oldKids.map((kid) => keyOfNode(kid.node)));
  const textB = textA === null ? null : encode(table, newKids.map((kid) => keyOfNode(kid.node)));
  if (textA === null || textB === null) return null;
  const diffs = engine.diff_main(textA, textB, false);

  const hunks: Hunk[] = [];
  const settle = (o0: number, o1: number, n0: number, n1: number): boolean => {
    // Pair the changed children of one run, in order.
    const pairs: Array<[number, number]> = [];
    let cursor = n0;
    for (let o = o0; o < o1; o += 1) {
      const oldNode = oldKids[o]!.node;
      for (let n = cursor; n < n1; n += 1) {
        if (pairable(oldNode, newKids[n]!.node)) {
          pairs.push([o, n]);
          cursor = n + 1;
          break;
        }
      }
    }
    pairs.push([o1, n1]);
    let o = o0;
    let n = n0;
    for (const [po, pn] of pairs) {
      // A run of blocks added or removed together is one suggestion: the library resolves neighbouring block marks of one kind as a
      // single run (`findSuggestionMarkEnd`), so they are given one id and kept or put back together.
      if (o < po || n < pn) {
        hunks.push({ from: startOld(o), to: startOld(po), slice: newDoc.slice(startNew(n), startNew(pn)) });
      }
      if (po < o1) {
        const oldKid = oldKids[po]!;
        const newKid = newKids[pn]!;
        if (oldKid.node.isTextblock && sameShape(oldKid.node, newKid.node)) {
          const inner = inlineHunks(engine, table, oldKid.node, oldKid.pos + 1, newDoc, newKid.node, newKid.pos + 1);
          if (inner === null) return false;
          hunks.push(...inner);
        } else if (!oldKid.node.isTextblock && !oldKid.node.isLeaf && sameShape(oldKid.node, newKid.node)) {
          const inner = childHunks(engine, table, oldKid.node, oldKid.pos + 1, newDoc, newKid.node, newKid.pos + 1);
          if (inner === null) return false;
          hunks.push(...inner);
        } else {
          hunks.push({ from: oldKid.pos, to: oldKid.pos + oldKid.node.nodeSize, slice: newDoc.slice(newKid.pos, newKid.pos + newKid.node.nodeSize) });
        }
      }
      o = po + 1;
      n = pn + 1;
    }
    return true;
  };

  for (const run of changedRuns(diffs)) {
    if (!settle(run.a0, run.a1, run.b0, run.b1)) return null;
  }
  return hunks;
};

/** The hunks that turn `oldDoc` into `newDoc`, or `null` when the token table filled. */
export const diffHunks = (engine: DiffEngine, oldDoc: PmNode, newDoc: PmNode): Hunk[] | null =>
  childHunks(engine, new TokenTable(), oldDoc, 0, newDoc, newDoc, 0);
