/**
 * §4's projection map ([editor-engine.md] §4): body offset ↔ PM position, by bisection.
 *
 * - **The body is `serialize(doc)`**, not the concatenation of per-block serializations: two
 *   sibling lists serialize with an alternated marker (`- a\n\n* b`), and the concatenation would
 *   re-parse as one loose list. Each block's span is where its own text ends in that body.
 * - **A run per text leaf**, equally long on both sides, so the two conversions are inverses at
 *   every offset a caret can occupy. A leaf whose body spelling carries escapes (`a\*b`) is cut at
 *   them, one run per escape-free piece; the escape's backslash is a gap between runs.
 * - **Offsets with no PM counterpart** (block separators, a hard break's `  \n`, a list marker)
 *   clamp to the nearest text position, as §4 says; the anchor ladder verifies above them.
 *
 * Runs are located in the block's own slice of the body by three locators in order (`RunMatch`);
 * over the §13 corpus 72 of 76 runs resolve on the first, 4 on the second and none on the third,
 * which `test/seam.test.ts` asserts per leaf.
 */
import type { Node as PmNode } from '@tiptap/pm/model';
import { saveSideOwnTexts } from './dialect.js';
import { serialize } from './pipeline.js';
import { caotangSchema } from './schema.js';

/** §4's span: one top-level block, on both sides. */
export interface ProjectionBlock {
  /** `[bodyStart, bodyEnd)` in the body projection. */
  bodyStart: number;
  bodyEnd: number;
  /** `[pmFrom, pmTo)` in PM doc coordinates. */
  pmFrom: number;
  pmTo: number;
}

/** One located stretch of a text leaf. `bodyEnd - bodyStart === pmTo - pmFrom` always. */
export interface ProjectionRun extends ProjectionBlock {
  /** Which locator resolved this run, so a silent rescue by the fallback is visible per run. */
  matched: RunMatch;
}

export interface ProjectionMap {
  /** The body projection these offsets are measured against — `serialize(doc)`. */
  body: string;
  /** The doc's `nodeSize`, so a PM position can be clamped rather than trusted. */
  docSize: number;
  blocks: ProjectionBlock[];
  runs: ProjectionRun[];
  /** Indices into `blocks` whose text leaves could not all be located, so they convert at block granularity. */
  unlocated: number[];
}

/**
 * How a run was located: the leaf's own serialization (`standalone`), its raw text (`raw`, e.g. a
 * leaf ending in a space that remark writes `&#x20;`), or an escape-tolerant search (`escaped`).
 */
export type RunMatch = 'standalone' | 'raw' | 'escaped';

/** §5's escape character set, for the escape-tolerant locator. */
const ESCAPABLE_SET = new Set('\\`*_{}[]()#+-.!>~|');

/** Regex source for `ch` as a literal, so a locator's pattern never contains a live metacharacter. */
const literalOf = (ch: string): string => (/[\\^$.|?*+()[\]{}]/.test(ch) ? `\\${ch}` : ch);

/** `doc` as a `doc`-shaped node around `children`, for serializing a subset. */
const docOf = (children: readonly PmNode[]): PmNode =>
  caotangSchema.topNodeType.create(null, children.slice()) as PmNode;

/**
 * `text` as it may appear in a body: every escapable character may be preceded by §5's `\`. Built
 * character by character (a literal, optionally preceded by a literal backslash), so no input can
 * produce an invalid pattern.
 */
const escapeTolerant = (text: string): RegExp =>
  new RegExp(
    Array.from(text)
      .map((ch) => (ESCAPABLE_SET.has(ch) ? `\\\\?${literalOf(ch)}` : literalOf(ch)))
      .join(''),
  );

/**
 * Where `text` begins inside `standalone`, and the slice it occupies (the leaf's body spelling).
 * Walked rather than searched: a character matches a character and `\` matches the character it
 * escapes. `null` when no start consumes the whole text. The steps are budgeted against the
 * strings' lengths, because a failed alignment would otherwise cost O(L²); a search past the
 * budget was not about to succeed, and the leaf falls through to the other locators.
 */
const escapeAwareSpelling = (
  standalone: string,
  text: string,
): { inner: number; spelling: string } | null => {
  const budget = standalone.length * 8 + text.length;
  let spent = 0;
  for (let inner = 0; inner <= standalone.length; inner += 1) {
    let i = inner;
    let j = 0;
    while (i < standalone.length && j < text.length) {
      if (spent >= budget) return null;
      spent += 1;
      if (standalone[i] === '\\' && standalone[i + 1] === text[j]) {
        i += 2;
        j += 1;
        continue;
      }
      if (standalone[i] !== text[j]) break;
      i += 1;
      j += 1;
    }
    if (j === text.length) return { inner, spelling: standalone.slice(inner, i) };
  }
  return null;
};

/** One maximal stretch of a body spelling that maps 1:1 onto the leaf's text. */
interface SpellingSegment {
  /** Offset within the spelling — which is an offset within the body. */
  bodyFrom: number;
  /** Offset within the leaf's text — which is an offset within the PM span. */
  pmFrom: number;
  /** The same count of body characters and of text characters, by construction. */
  length: number;
}

/**
 * A body spelling cut at its escapes into the pieces that map 1:1 onto the leaf's text, so every
 * run is equally long on both sides: ` and 2. c\*d` for ` and 2. c*d` is two runs and a
 * one-character gap, the backslash.
 */
const segmentsOf = (spelling: string, text: string): SpellingSegment[] => {
  const out: SpellingSegment[] = [];
  // A spelling that is the text consumed no escapes: a fence keeps its backslashes in both the
  // body and the text, and cutting there would shift every later run one character left.
  if (spelling === text) {
    return spelling.length === 0 ? out : [{ bodyFrom: 0, pmFrom: 0, length: spelling.length }];
  }
  let i = 0;
  let pm = 0;
  let start = 0;
  let pmStart = 0;
  while (i < spelling.length) {
    if (spelling[i] === '\\' && i + 1 < spelling.length) {
      if (i > start) out.push({ bodyFrom: start, pmFrom: pmStart, length: i - start });
      // The backslash is syntax and consumes no text character; the escaped character is text.
      i += 1;
      start = i;
      pmStart = pm;
      continue;
    }
    i += 1;
    pm += 1;
  }
  if (i > start) out.push({ bodyFrom: start, pmFrom: pmStart, length: i - start });
  return out;
};

/** Clamp rather than throw: §4 says offsets map to the nearest position. */
const clamp = (value: number, lo: number, hi: number): number =>
  value < lo ? lo : value > hi ? hi : value;

/** Index of the last entry with `start <= value` (the first entry when none is), or -1 for none. Bisection. */
const indexAt = <T>(entries: readonly T[], value: number, start: (e: T) => number): number => {
  if (entries.length === 0) return -1;
  let lo = 0;
  let hi = entries.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (start(entries[mid]!) <= value) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found < 0 ? 0 : found;
};

const runAtBody = (map: ProjectionMap, offset: number): number => indexAt(map.runs, offset, (r) => r.bodyStart);

const blockAtBody = (map: ProjectionMap, offset: number): ProjectionBlock | null =>
  map.blocks[indexAt(map.blocks, offset, (b) => b.bodyStart)] ?? null;

/**
 * Body offset → PM position. The identity with {@link bodyOffsetFromPmPos} on every offset inside
 * a run; in the gaps the pair is a retraction (applying it twice equals applying it once).
 */
export const pmFromBodyOffset = (map: ProjectionMap, offset: number): number => {
  const at = clamp(offset, 0, map.body.length);
  const index = runAtBody(map, at);
  if (index >= 0) {
    const run = map.runs[index]!;
    return run.pmFrom + clamp(at - run.bodyStart, 0, run.pmTo - run.pmFrom);
  }
  return blockAtBody(map, at)?.pmFrom ?? 0;
};

/**
 * Which run a PM position on a run boundary belongs to. `start` takes the later run (right for a
 * selection's start); `end` takes the earlier one, so a selection of `strong` in
 * `**strong** text` ends at the `g`, not after the closing `**`.
 */
export type PmAssoc = 'start' | 'end';

/** PM position → body offset: the mirror of {@link pmFromBodyOffset}; the direction an agent's anchor arrives in. */
export const bodyOffsetFromPmPos = (map: ProjectionMap, pmPos: number, assoc: PmAssoc = 'start'): number => {
  const at = clamp(pmPos, 0, map.docSize);
  let index = indexAt(map.runs, at, (r) => r.pmFrom);
  if (index > 0 && assoc === 'end' && map.runs[index]!.pmFrom === at && map.runs[index - 1]!.pmTo === at) {
    index -= 1;
  }
  if (index >= 0) {
    const run = map.runs[index]!;
    return run.bodyStart + clamp(at - run.pmFrom, 0, run.bodyEnd - run.bodyStart);
  }
  return map.blocks[indexAt(map.blocks, at, (b) => b.pmFrom)]?.bodyStart ?? 0;
};

/**
 * A PM position text can be inserted at, or `null` if the document holds none. §4's primitives
 * never throw for content, so an offset inside a hard break or a list marker walks to the nearest
 * position ProseMirror accepts. The empty document has no text leaf, so its only writable
 * position is the paragraph's content start.
 */
export const textPositionFor = (map: ProjectionMap, offset: number): number | null => {
  const at = clamp(offset, 0, map.body.length);
  const index = runAtBody(map, at);
  if (index >= 0) {
    const run = map.runs[index]!;
    // Before the first run the offset is in a block's leading syntax (`# `, a list marker, `> `,
    // `***`): the nearest text position is the start of that run, not a container position.
    if (at < run.bodyStart) return run.pmFrom;
    const within = at - run.bodyStart;
    // Inside this run's text or at its end; past it the offset belongs to whatever comes next.
    if (within <= run.pmTo - run.pmFrom) return run.pmFrom + within;
    return map.runs[index + 1]?.pmFrom ?? run.pmTo;
  }
  const block = blockAtBody(map, at);
  if (!block) return null;
  return block.pmFrom + 1;
};

/** A doc's top-level blocks with their absolute PM positions; a document's first child starts at 0. */
function topBlocks(doc: PmNode): Array<{ node: PmNode; from: number }> {
  const out: Array<{ node: PmNode; from: number }> = [];
  let pos = 0;
  doc.forEach((node) => {
    out.push({ node, from: pos });
    pos += node.nodeSize;
  });
  return out;
}

/** The blocks' spans, given where each one ends in the body; each starts where the one before it ended. */
const spansEndingAt = (nodes: readonly { node: PmNode; from: number }[], ends: readonly number[]): ProjectionBlock[] =>
  nodes.map(({ node, from }, i) => ({
    bodyStart: i === 0 ? 0 : ends[i - 1]!,
    bodyEnd: ends[i]!,
    pmFrom: from,
    pmTo: from + node.nodeSize,
  }));

/**
 * The prefix algorithm: each block ends at the length of `serialize` of the document truncated to
 * it. Exact by construction and quadratic (6.4 s for 400 paragraphs), so only the fallback and
 * the oracle `blockSpans` is checked against.
 */
export const prefixBlockSpans = (doc: PmNode, body: string): ProjectionBlock[] => {
  const nodes = topBlocks(doc);
  const ends = nodes.map((_, i) =>
    i === nodes.length - 1 ? body.length : serialize(docOf(nodes.slice(0, i + 1).map((b) => b.node))).length,
  );
  return spansEndingAt(nodes, ends);
};

/**
 * Where each block's span ends in `body`, from the blocks' own texts found in order: one past the
 * text (the first newline of the separator after it), and the body's end for the last block. An
 * empty block's span is empty. `null` when a text is not found in order, so the caller falls back
 * to the prefix algorithm rather than guess.
 */
const spanEnds = (body: string, texts: readonly string[]): number[] | null => {
  const ends: number[] = [];
  let cursor = 0;
  for (const [i, text] of texts.entries()) {
    let at = cursor;
    if (text.length > 0) {
      at = body.indexOf(text, cursor);
      if (at < 0) return null;
    }
    cursor = at + text.length;
    ends.push(i === texts.length - 1 ? body.length : cursor + 1);
  }
  return ends;
};

/** Every block's span from one save-path render (dialect.ts's recorder) and one pass over the body. */
const blockSpans = (doc: PmNode, nodes: readonly { node: PmNode; from: number }[], body: string): ProjectionBlock[] => {
  const boundaries = nodes.map(({ node, from }) => from + node.nodeSize);
  const { own } = saveSideOwnTexts(doc, boundaries, nodes.length);
  const ends = spanEnds(body, own);
  return ends === null ? prefixBlockSpans(doc, body) : spansEndingAt(nodes, ends);
};

/** §4's map, built. */
export const buildProjectionMap = (doc: PmNode): ProjectionMap => {
  const body = serialize(doc);
  const nodes = topBlocks(doc);
  const blocks = blockSpans(doc, nodes, body);

  const runs: ProjectionRun[] = [];
  const unlocated: number[] = [];
  for (const [i, { node, from }] of nodes.entries()) {
    const slice = body.slice(blocks[i]!.bodyStart, blocks[i]!.bodyEnd);
    let cursor = 0;
    let complete = true;
    // `fenced` starts `false`: a top-level fence's leaf is serialized in a paragraph wrapper.
    walkTextLeaves(node, from, false, (leaf, pos, fenced) => {
      const text = leaf.text ?? '';
      if (text.length === 0) return;
      const hit = locate(slice, cursor, leaf, fenced);
      if (!hit) {
        complete = false;
        return;
      }
      // One run per escape-free segment, and the spelling (escapes included) advances the cursor.
      const base = blocks[i]!.bodyStart + hit.at;
      for (const segment of segmentsOf(hit.spelling, text)) {
        runs.push({
          bodyStart: base + segment.bodyFrom,
          bodyEnd: base + segment.bodyFrom + segment.length,
          pmFrom: pos + segment.pmFrom,
          pmTo: pos + segment.pmFrom + segment.length,
          matched: hit.matched,
        });
      }
      cursor = hit.at + hit.spelling.length;
    });
    if (!complete) unlocated.push(i);
  }

  return { body, docSize: doc.nodeSize, blocks, runs, unlocated };
};

/**
 * Every text leaf of a block, with its absolute PM position (`absolute(parent) + 1 + offset`;
 * `descendants` reports positions relative to the content start) and whether it is in a fence.
 */
const walkTextLeaves = (
  node: PmNode,
  base: number,
  fenced: boolean,
  onText: (leaf: PmNode, pos: number, fenced: boolean) => void,
): void => {
  node.forEach((child, offset) => {
    const pos = base + 1 + offset;
    if (child.isText) {
      onText(child, pos, fenced);
      return;
    }
    if (child.isLeaf) return;
    walkTextLeaves(child, pos, fenced || child.type.name === 'code_block', onText);
  });
};

/** Where a leaf's text starts in `slice` at or after `cursor`, its spelling there, and which locator found it. */
const locate = (
  slice: string,
  cursor: number,
  leaf: PmNode,
  fenced: boolean,
): { at: number; spelling: string; matched: RunMatch } | null => {
  const text = leaf.text ?? '';
  // 1. The leaf's own serialization, in the wrapper its parent gives it. The text's place inside
  //    the wrapper is walked, because a marked leaf's delimiters are not symmetric (`[text](url)`).
  const wrapped = docOf([
    fenced
      ? (caotangSchema.nodes.code_block!.create(null, [leaf]) as PmNode)
      : (caotangSchema.nodes.paragraph!.create(null, [leaf]) as PmNode),
  ]);
  const standalone = serialize(wrapped).replace(/\n$/, '');
  if (standalone.length > 0) {
    const at = slice.indexOf(standalone, cursor);
    if (at >= 0) {
      const aligned = escapeAwareSpelling(standalone, text);
      if (aligned) {
        return { at: at + aligned.inner, spelling: aligned.spelling, matched: 'standalone' };
      }
    }
  }
  // 2. The raw text.
  const raw = slice.indexOf(text, cursor);
  if (raw >= 0) return { at: raw, spelling: text, matched: 'raw' };
  // 3. Escape-tolerant; the match is the spelling, escapes and all, so the run can be cut at them.
  //    The corpus never reaches it; `seam.test.ts` drives it with a hand-built shape.
  const found = escapeTolerant(text).exec(slice.slice(cursor));
  return found ? { at: cursor + found.index, spelling: found[0], matched: 'escaped' } : null;
};
