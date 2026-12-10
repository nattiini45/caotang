/**
 * §5's dialect contract ([editor-engine.md] §5): the `DialectNotice[]` for the blocks a save will
 * re-spell — `&amp;` decoded to `&`, `* item` written `- item`, a setext heading made ATX. A notice
 * says the document is intact and only its spelling is foreign; it is never a loss.
 *
 * ## The rule is a comparison, not a list
 *
 * For each top-level block, what a save writes for it is compared with the block's own source
 * slice; different means a save re-spells it. So a construct nobody listed (`&#x41;`, `\]`) is
 * caught the same way as `*em*`. The comparison is per top-level block, because canonical form is
 * a function of the subtree (one notice per changed block), and in document context, because a
 * list's marker depends on the list before it (`- a\n\n- b` saves as `- a\n\n* b`).
 *
 * ## What is compared is what a save writes
 *
 * Each block is rendered through the save path — the PM document, converted back by
 * `toSaveTree` and stringified with `SAVE_STRINGIFY_OPTIONS` — so a loose list (which a save
 * writes tight) is reported, and `cause` says which mechanism moved the bytes.
 *
 * ## One render, not one per block
 *
 * A block's own text is recorded from one render of the whole document by a `join` hook
 * (`recordRootBlocks`), which is O(n); rendering every growing prefix and subtracting is O(n²)
 * (1 586 ms against 55 ms on a 400-block document). The prefix algorithm stays as the fallback
 * and the oracle: the recorder refuses its own result unless it captured every block by identity,
 * and `OwnTexts.via` says which derivation answered, so `test/dialect.test.ts` can tell them apart.
 *
 * ## Losses are skipped
 *
 * A block that contains a degrade node, a task item, or any warning positioned inside it is left
 * to `LossWarning`, so one change is never reported in both vocabularies. An entity inside a block
 * that also degrades is therefore not counted.
 */
import { unified } from 'unified';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';
import type { Node as PmNode } from '@tiptap/pm/model';
import type { Nodes, Root, RootContent } from 'mdast';
import type { Root as MdastRoot } from 'mdast';
import { caotangSchema } from './schema.js';
import {
  DEGRADE_MDAST_TYPES,
  SAVE_STRINGIFY_OPTIONS,
  compiledBlockSpan,
} from './handlers.js';
import { toSaveTree } from './save-tree.js';
import type { LossWarning } from './handlers.js';
import type { TreeFootnoteResult } from './footnotes.js';

/**
 * Which mechanism moved the bytes — a `source`/`canonical` pair says what changed, not who did it.
 *
 * - `parse-side` — remark-parse normalised the source (`&amp;`, `* item`, a setext heading).
 * - `list-spread` — `fromPmNode('list')` pins `spread: false`, so a loose list saves tight.
 * - `list-item-spread` — `fromPmNode('listItem')` emits no `spread`, so a nested list gains a blank line.
 * - `save-side` — the round trip changed the bytes and no field in `SAVE_SIDE_CAUSES` accounts
 *   for it, so the change is visible rather than mislabelled.
 * - `footnote-layout` — the load put the footnotes in Caotang's spelling (#270): one notice per
 *   document, and a block whose only change is a re-numbered marker is counted in it.
 */
export type DialectCause = 'parse-side' | 'list-spread' | 'list-item-spread' | 'save-side' | 'footnote-layout';

/**
 * The mdast types whose PM round trip drops a field the parse tree carried: a property of this
 * repository's handler table, which `test/dialect.test.ts` reads to check these entries.
 */
const SAVE_SIDE_CAUSES: ReadonlyMap<string, Exclude<DialectCause, 'parse-side'>> = new Map([
  ['list', 'list-spread'],
  ['listItem', 'list-item-spread'],
]);

/** One block whose canonical spelling differs from its source spelling. */
export interface DialectNotice {
  /** The mdast type of the top-level block, e.g. `paragraph`, `list`. */
  mdastType: string;
  position?: { line: number; column: number };
  /** The block as the writer spelled it, sliced out of the body. */
  source: string;
  /** The block as a save will write it, in §5's canonical dialect. */
  canonical: string;
  /** Which mechanism produced `canonical` — see `DialectCause`. */
  cause: DialectCause;
  detail: string;
}

/** The save's own chain, built once (a processor is immutable once built). */
const SAVE_CHAIN = unified()
  .use(remarkGfm)
  .use(remarkStringify, SAVE_STRINGIFY_OPTIONS)
  .freeze();

/** The canonical spelling of the first `count` parse-tree blocks: the parse side's prefix render. */
const canonicalPrefix = (children: readonly RootContent[], count: number): string =>
  count === 0
    ? ''
    : SAVE_CHAIN.stringify({ type: 'root', children: children.slice(0, count) } as never);

/** The whole parse tree through the recording chain: the parse side's one full render. */
const canonicalWhole = (children: readonly RootContent[]): string =>
  children.length === 0
    ? ''
    : String(RECORDING_CHAIN.stringify({ type: 'root', children } as never));

/** One top-level block's own rendering, captured from the serializer as it emits it. */
interface CapturedBlock {
  node: unknown;
  text: string;
}

/**
 * The blocks captured by the render in flight, or `null`. Module-level because the serializer's
 * state is not reachable from outside `toMarkdown`; safe because a stringify is synchronous and
 * never re-enters, so only one render is ever in flight.
 */
let captured: CapturedBlock[] | null = null;

/** Marks a serializer state whose dispatcher is already wrapped. */
const RECORDER_INSTALLED = Symbol('caotang.dialect.blockRecorder');

/**
 * The members of `mdast-util-to-markdown`'s state this file touches, declared because that package
 * is `remark-stringify`'s dependency, not this one's.
 */
interface RecorderState {
  handle: unknown;
  [RECORDER_INSTALLED]?: boolean;
}

type RecorderDispatch = ((
  node: unknown,
  parent: unknown,
  state: RecorderState,
  info: unknown,
) => unknown) & { handlers: Record<string, unknown> };

/**
 * A `join` rule that changes no separator (it returns `undefined`, so `joinDefaults` decides) and,
 * on its first call — between blocks 0 and 1 — wraps the dispatcher to record every render whose
 * parent is the root. Block 0 is already rendered by then, which is why it is rendered separately.
 * The wrapper carries zwitch's own properties: `container-phrasing.js` reads
 * `state.handle.handlers` directly.
 */
const recordRootBlocks = (
  _left: unknown,
  _right: unknown,
  _parent: unknown,
  state: RecorderState,
): undefined => {
  if (state[RECORDER_INSTALLED] !== true) {
    state[RECORDER_INSTALLED] = true;
    const dispatch = state.handle as RecorderDispatch;
    const recording = (
      node: unknown,
      parent: unknown,
      inner: RecorderState,
      info: unknown,
    ): string => {
      const text = dispatch(node, parent, inner, info) as string;
      if (captured !== null && (parent as { type?: string } | null)?.type === 'root') {
        captured.push({ node, text });
      }
      return text;
    };
    Object.assign(recording, dispatch);
    state.handle = recording as RecorderDispatch;
  }
  return undefined;
};

/**
 * `SAVE_STRINGIFY_OPTIONS` plus the recorder's hook and nothing else (`test/dialect.test.ts`
 * asserts that key by key). Exported for those guards only; not part of `index.ts`.
 */
export const RECORDED_STRINGIFY_OPTIONS = {
  ...SAVE_STRINGIFY_OPTIONS,
  join: [recordRootBlocks],
};

const RECORDING_CHAIN = unified()
  .use(remarkGfm)
  .use(remarkStringify, RECORDED_STRINGIFY_OPTIONS)
  .freeze();

/** The bytes a save writes for one PM node through `chain`, and the mdast it came from. */
const renderWith = (chain: typeof SAVE_CHAIN, pm: PmNode): { text: string; tree: MdastRoot } => {
  const tree = toSaveTree(pm, { definitions: false }) as MdastRoot;
  return { text: String(chain.stringify(tree as never)), tree };
};

/** One full-document render with the recorder attached; exported so the test drives the real recorder. */
export const renderSaveRecorded = (pm: PmNode): { text: string; tree: MdastRoot } => renderWith(RECORDING_CHAIN, pm);

/** The PM offset at which each top-level block ends: where the save can be cut without re-parsing. */
const blockBoundaries = (doc: PmNode): number[] => {
  const boundaries: number[] = [];
  let offset = 0;
  doc.forEach((node) => {
    offset += node.nodeSize;
    boundaries.push(offset);
  });
  return boundaries;
};

/**
 * Whether this block already has a loss reported against it: a degrade node or task item inside
 * it (`DEGRADE_MDAST_TYPES` is read from the handler table, not copied), or any warning whose line
 * falls inside the block — a merged emphasis is a loss whose type is not a degrade type. A warning
 * with no position cannot be placed, so it suppresses nothing; the corpus sweep asserts none lacks one.
 */
const carriesLoss = (
  node: Nodes,
  warnings: readonly LossWarning[],
  fromLine: number | undefined,
  toLine: number | undefined,
): boolean => {
  if (hasDegrade(node)) return true;
  if (fromLine === undefined || toLine === undefined) return false;
  return warnings.some(
    (warning) =>
      warning.position !== undefined &&
      warning.position.line >= fromLine &&
      warning.position.line <= toLine,
  );
};

const hasDegrade = (node: Nodes): boolean => {
  if ((DEGRADE_MDAST_TYPES as readonly string[]).includes(node.type)) return true;
  if (node.type === 'listItem' && node.checked !== null && node.checked !== undefined) return true;
  const children = 'children' in node ? (node.children as Nodes[]) : [];
  return children.some((child) => hasDegrade(child));
};

/**
 * Which construct's `spread` the round trip changed, found by comparing the field itself on the
 * parse tree and the save's tree, node by node — document order cannot tell a loose list from a
 * nested one. The walk gives up (`save-side`) where the two trees stop lining up, as when a
 * merged emphasis drops a node.
 */
const saveSideCause = (parseNode: Nodes, savedNode: unknown): DialectCause => {
  const saved = savedNode as
    | { type?: string; spread?: unknown; children?: unknown[] }
    | undefined;
  const declared = SAVE_SIDE_CAUSES.get(parseNode.type);
  if (declared !== undefined && saved?.type === parseNode.type) {
    if ((parseNode as { spread?: unknown }).spread !== saved.spread) return declared;
  }
  const parseChildren = 'children' in parseNode ? (parseNode.children as Nodes[]) : [];
  const savedChildren = saved?.children;
  if (!Array.isArray(savedChildren) || savedChildren.length !== parseChildren.length) {
    return 'save-side';
  }
  for (let i = 0; i < parseChildren.length; i++) {
    const found = saveSideCause(parseChildren[i]!, savedChildren[i]);
    if (found !== 'save-side') return found;
  }
  return 'save-side';
};

/** The sentence a banner shows for each cause: the only place `cause` becomes prose. */
const DETAIL: Readonly<Record<DialectCause, (type: string) => string>> = {
  'parse-side': (type) => `Saves will re-spell this ${type} in Caotang's canonical dialect.`,
  'list-spread': () => 'Caotang writes every list tight, so this loose list saves without its blank lines.',
  'list-item-spread': () => 'Caotang writes a blank line before a nested list, so this one saves with one.',
  'save-side': (type) => `Saves will re-spell this ${type}, and the change is not attributed to a named mechanism.`,
  'footnote-layout': () => 'Saves will number the footnotes in reading order and put every note at the end of the document.',
};

/**
 * `text` with every footnote label put back the way the writer spelled it, so a block
 * whose only change is a re-numbered marker compares equal to its source. The
 * replacement is simultaneous (one pass), so `1 → 2` and `2 → 1` do not undo each
 * other, and it reads only unescaped `[^label]`, which is how a save writes a marker.
 * A code span (or fence) is passed over whole: a `[^1]` inside one is literal text,
 * not a marker, and is never relabelled.
 */
const unrelabel = (text: string, relabelled: ReadonlyMap<string, string>): string => {
  if (relabelled.size === 0) return text;
  const back = new Map<string, string>();
  for (const [before, after] of relabelled) back.set(after, before);
  return text.replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|(?<!\\)\[\^([^\]\s]+)\]/g, (whole, code: string | undefined, label: string | undefined) => {
    if (code !== undefined || label === undefined) return whole;
    const before = back.get(label);
    return before === undefined ? whole : `[^${before}]`;
  });
};

/**
 * One block's own text without the separators its neighbours require: a source slice has none.
 * (A recorded block never carries them; the trim makes the two derivations equal by construction.)
 */
const blockOwnText = (throughThisBlock: string): string =>
  throughThisBlock.replace(/^\n+/, '').replace(/\n+$/, '');

/** What one render hands back: its text, and the blocks it rendered. */
export interface Rendered {
  text: string;
  children: readonly unknown[];
}

/**
 * Each block's own text (`own`) and the mdast the render produced for it (`saved`, for the cause
 * walk), and which derivation produced them (`via`): both give the same values, so only `via`
 * lets a guard tell the fast path from the fallback.
 */
export interface OwnTexts {
  own: string[];
  saved: unknown[];
  /** `'recorded'` — one render. `'prefix'` — the recorder declined. */
  via: 'recorded' | 'prefix';
}

/**
 * The recorded derivation: block 0 from a one-block render (it cannot depend on a preceding
 * sibling), blocks 1…n−1 from one full render. `null` unless the captures line up with the
 * rendered blocks by identity — a recorder that drifted must not answer.
 */
export const ownTextsRecorded = (
  count: number,
  renderFirst: () => Rendered,
  renderWhole: () => Rendered,
): OwnTexts | null => {
  const own: string[] = new Array<string>(count);
  const saved: unknown[] = new Array<unknown>(count);
  if (count === 0) return { own, saved, via: 'recorded' };
  const first = renderFirst();
  own[0] = blockOwnText(first.text);
  saved[0] = first.children[0];
  if (count === 1) return { own, saved, via: 'recorded' };
  captured = [];
  let whole: Rendered;
  try {
    whole = renderWhole();
  } catch (error) {
    captured = null;
    throw error;
  }
  const seen = captured;
  captured = null;
  if (seen === null || seen.length !== count - 1) {
    return null;
  }
  for (let i = 0; i < seen.length; i++) {
    // Identity against the blocks this render stringified (on the save side, the save's tree).
    if (seen[i]!.node !== whole.children[i + 1]) return null;
    own[i + 1] = blockOwnText(seen[i]!.text);
    saved[i + 1] = seen[i]!.node;
  }
  return { own, saved, via: 'recorded' };
};

/** The prefix derivation, O(n²): the fallback when the recorder declines, and the test's oracle. */
export const ownTextsByPrefix = (
  count: number,
  renderPrefix: (blocks: number) => Rendered,
): OwnTexts => {
  const own: string[] = new Array<string>(count);
  const saved: unknown[] = new Array<unknown>(count);
  let previous = '';
  for (let index = 0; index < count; index++) {
    const throughThisBlock = renderPrefix(index + 1);
    own[index] = blockOwnText(throughThisBlock.text.slice(previous.length));
    saved[index] = throughThisBlock.children[index];
    previous = throughThisBlock.text;
  }
  return { own, saved, via: 'prefix' };
};

/**
 * The one notice for a document whose footnotes the load re-spelled (#270): the notes
 * as the writer had them, in source order, against the notes as a save writes them.
 */
const footnoteNotice = (
  body: string,
  blocks: readonly RootContent[],
  spans: readonly number[],
  own: readonly string[],
): DialectNotice => {
  const sources: Array<{ offset: number; text: string; line?: number; column?: number }> = [];
  const canonical: string[] = [];
  let compiled = 0;
  blocks.forEach((node, index) => {
    if (node.type === 'footnoteDefinition') {
      canonical.push(own[compiled] ?? '');
      const start = node.position?.start;
      const end = node.position?.end;
      if (start?.offset !== undefined && end?.offset !== undefined) {
        sources.push({ offset: start.offset, text: body.slice(start.offset, end.offset), line: start.line, column: start.column });
      }
    }
    compiled += spans[index] ?? 1;
  });
  sources.sort((a, b) => a.offset - b.offset);
  const first = sources[0];
  return {
    mdastType: 'footnoteDefinition',
    ...(first?.line !== undefined ? { position: { line: first.line, column: first.column ?? 1 } } : {}),
    source: sources.map((entry) => entry.text).join('\n\n'),
    canonical: canonical.join('\n\n'),
    cause: 'footnote-layout',
    detail: DETAIL['footnote-layout']('footnoteDefinition'),
  };
};

/**
 * Pairs the parse tree's blocks with the compiled document's by each block's compiled span (a
 * table compiles to a paragraph per row, a definition to none). The spans must add up to the
 * document's blocks, and a zero span is only safe for a degrade type the comparison skips;
 * otherwise every later pairing would compare a block with a neighbour's bytes, so the document is
 * refused (nothing reported, and the refusal is warned). Two offsetting non-zero errors are not
 * caught. `null` when refused.
 */
const pairedSpans = (blocks: readonly RootContent[], compiledBlocks: number): number[] | null => {
  const spans: number[] = [];
  let spanTotal = 0;
  let untaughtZeroSpan: string | null = null;
  for (const node of blocks) {
    const span = compiledBlockSpan(node);
    if (span === 0 && !(DEGRADE_MDAST_TYPES as readonly string[]).includes(node.type)) {
      untaughtZeroSpan ??= node.type;
    }
    spans.push(span);
    spanTotal += span;
  }
  if (spanTotal === compiledBlocks && untaughtZeroSpan === null) return spans;
  console.warn(
    untaughtZeroSpan !== null
      ? `dialect sniffer refused the document: ${untaughtZeroSpan} compiles to zero blocks but is not a degrade type the comparison skips`
      : `dialect sniffer refused the document: the parse blocks claim ${spanTotal} compiled blocks and the document has ${compiledBlocks}, so the handler table has not been taught a construct this document contains`,
  );
  return null;
};

/**
 * Count the blocks a save will re-spell. `body` produced `tree` (whose offsets index into it),
 * `doc` is the compiled document the save renders from, and `warnings` is this load's loss channel.
 * A block with no offsets is skipped: there is no source spelling to compare.
 *
 * The save side is rendered for every block, because it decides what is reported; the parse side
 * only attributes the reported blocks, so it is rendered once, and only when there is a notice.
 */
export const sniffDialect = (
  body: string,
  tree: Root,
  doc: PmNode,
  warnings: readonly LossWarning[],
  footnotes: TreeFootnoteResult = { changed: false, relabelled: new Map() },
): DialectNotice[] => {
  const notices: DialectNotice[] = [];
  const blocks = tree.children;
  const boundaries = blockBoundaries(doc);
  const spans = pairedSpans(blocks, boundaries.length);
  if (spans === null) return notices;
  const { own, saved } = saveSideOwnTexts(doc, boundaries, boundaries.length);

  // Pass one: the comparison, which is §5's rule and nothing else.
  const reported: Array<{
    index: number;
    compiled: number;
    node: Nodes;
    start: { line: number | undefined; column: number | undefined };
    source: string;
    canonical: string;
  }> = [];
  let compiled = 0;
  for (let index = 0; index < blocks.length; index++) {
    const node = blocks[index] as Nodes;
    const span = spans[index]!;
    const at = compiled;
    compiled += span;
    const start = node.position?.start;
    const end = node.position?.end;
    if (start?.offset === undefined || end?.offset === undefined) continue;
    if (carriesLoss(node, warnings, start.line, end.line)) continue;
    const source = body.slice(start.offset, end.offset);
    // A block that compiled into several blocks has all of their texts as its canonical form.
    const canonical = own.slice(at, at + span).join('\n\n');
    // A block whose only change is a footnote label the load re-numbered is the footnote notice's (#270).
    if (source === canonical || (footnotes.changed && source === unrelabel(canonical, footnotes.relabelled))) continue;
    reported.push({ index, compiled: at, node, start, source, canonical });
  }

  // Pass two: attribution. If the parse tree re-serialises back to the source, the parse kept the
  // writer's spelling and Caotang's own round trip changed it; otherwise remark-parse did.
  if (reported.length > 0) {
    const parseOwn = parseSideOwnTexts(blocks.length, blocks).own;
    for (const { index, compiled: compiledIndex, node, start, source, canonical } of reported) {
      const cause: DialectCause =
        source === parseOwn[index] ? saveSideCause(node, saved[compiledIndex]) : 'parse-side';
      notices.push({
        mdastType: node.type,
        ...(start.line !== undefined
          ? { position: { line: start.line, column: start.column as number } }
          : {}),
        source,
        canonical,
        cause,
        detail: DETAIL[cause](node.type),
      });
    }
  }
  if (footnotes.changed) notices.push(footnoteNotice(body, blocks, spans, own));
  return notices;
};

/**
 * The save side's per-block text and mdast. Both sides are named functions that `sniffDialect`
 * and the test's guard call alike, so the wiring under test is the wiring asserted about.
 */
export const saveSideOwnTexts = (
  doc: PmNode,
  boundaries: readonly number[],
  count: number,
): OwnTexts => {
  const saveTree = (upTo: number): Rendered => {
    const { text, tree: savedTree } = renderWith(
      SAVE_CHAIN,
      caotangSchema.topNodeType.create(doc.attrs, doc.content.cut(0, boundaries[upTo - 1]!)) as PmNode,
    );
    return { text, children: savedTree.children };
  };
  return (
    ownTextsRecorded(count, () => saveTree(1), () => {
      const { text, tree: savedTree } = renderSaveRecorded(doc);
      return { text, children: savedTree.children };
    }) ?? ownTextsByPrefix(count, saveTree)
  );
};

/**
 * The parse side's per-block text, over the parse tree's own block objects (which the recorder's
 * identity check compares against).
 */
export const parseSideOwnTexts = (count: number, children: readonly RootContent[]): OwnTexts => {
  const parseTree = (upTo: number): Rendered => ({
    text: canonicalPrefix(children, upTo),
    children: children.slice(0, upTo),
  });
  return (
    ownTextsRecorded(count, () => parseTree(1), () => ({
      text: canonicalWhole(children),
      children,
    })) ?? ownTextsByPrefix(count, parseTree)
  );
};
