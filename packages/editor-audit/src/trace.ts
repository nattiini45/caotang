/**
 * The preflight's measuring instrument: for one corpus entry, the mdast types the parse saw, the PM node and mark types it
 * produced, the round-trip bytes, and whether the outcome was stable. It reports what happened; the assertions live in the
 * test, where a deviation is a finding for §2.
 */
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';
import { fromProseMirror, remarkProseMirror } from '@handlewithcare/remark-prosemirror';
import type { Node as PmNode } from '@tiptap/pm/model';
import type { Nodes, Root as MdastRoot } from 'mdast';
import { caotangSchema } from './schema.js';
import { CANONICAL_STRINGIFY_OPTIONS, createParseHandlers, createSerializeHandlers } from './handlers.js';

/** §3.3's loss classes, in the order the spec states them. */
export type Class = 'exact' | 'degrade' | 'lost';

export interface ConstructResult {
  name: string;
  group: string;
  /** The mdast types remark-parse actually produced for this input. */
  mdastTypes: string[];
  /** The PM node type names the parse produced. */
  pmNodes: string[];
  /** The PM mark type names present anywhere in the resulting doc. */
  pmMarks: string[];
  /** `serialize(parse(input))`. */
  output: string;
  /** §3.3's bar, measured against the newline-terminated body projection. */
  byteIdentical: boolean;
  /** The same comparison without the trailing-newline allowance. */
  byteIdenticalRaw: boolean;
  /**
   * §3.3's real bar: same input → same bytes. `false` is a measured unstable round trip; `null` is no measurement at all
   * (the round trip threw, or the re-check could not be completed), a different fact the field keeps apart.
   */
  deterministic: boolean | null;
  /** The construct's fate, derived from the round-trip — not declared. */
  outcome: Class;
  /** A human-readable note for §2's table. Empty when nothing is notable. */
  note: string;
  /** The error the library threw, if it threw instead of degrading. */
  threw: string | null;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A minimal mdast walker: `unist-util-visit` is not in §2's pin table, and the preflight must not widen what it audits. */
const collectTypes = (node: unknown, into: Set<string>): void => {
  if (!node || typeof node !== 'object') return;
  const typed = node as { type?: unknown; children?: unknown };
  if (typeof typed.type === 'string') into.add(typed.type);
  if (Array.isArray(typed.children)) for (const child of typed.children) collectTypes(child, into);
};

const mdastTypesOf = (tree: MdastRoot): string[] => {
  const types = new Set<string>();
  collectTypes(tree, types);
  return [...types].sort();
};

const pmShapeOf = (pm: PmNode): { nodes: string[]; marks: string[] } => {
  const nodes = new Set<string>();
  const marks = new Set<string>();
  pm.descendants((node) => {
    nodes.add(node.type.name);
    for (const mark of node.marks) marks.add(mark.type.name);
  });
  return { nodes: [...nodes].sort(), marks: [...marks].sort() };
};

/** The raw mdast tree, from a processor of its own: the round trip's has `remarkProseMirror`, whose compiler returns PM. */
const readTree = (text: string): MdastRoot => unified().use(remarkParse).use(remarkGfm).parse(text) as MdastRoot;

/**
 * §5 **Save**: PM → mdast (`fromProseMirror`) → remark-stringify with §5's dialect options. `remarkGfm` is on this chain too
 * (§2 finding F2): without it remark-stringify cannot write the `delete` node §3.2's `strike` mark becomes.
 */
export const serialize = (pm: PmNode): string => {
  const handlers = createSerializeHandlers();
  const tree = fromProseMirror(pm, { schema: caotangSchema, nodeHandlers: handlers as never, markHandlers: handlers as never });
  return String(unified().use(remarkGfm).use(remarkStringify, { ...CANONICAL_STRINGIFY_OPTIONS }).stringify(tree));
};

/** §5 **Load**: remark-parse + remark-gfm + the §3.3 handler table → PM doc. */
export const parse = async (body: string): Promise<PmNode> => {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkProseMirror, { schema: caotangSchema, handlers: createParseHandlers(caotangSchema) as never });
  // `remarkProseMirror` installs a compiler, not a transformer, so the PM doc comes from `stringify()`; `run()` alone
  // returns the mdast tree unchanged. The cast is at that one boundary.
  const tree = (await processor.run(processor.parse(body))) as MdastRoot;
  return processor.stringify(tree) as unknown as PmNode;
};

/** Every real body is newline-terminated and remark-stringify always emits one, so the comparison allows for it. */
const newlineTerminated = (s: string): string => (s.endsWith('\n') ? s : `${s}\n`);

/**
 * One mdast node's entry in a tree's shape: its type with the attributes §3.1 declares folded in, so a task item that lost
 * `checked` or a heading that changed depth is a degrade, not an exact round trip. A fence's `meta` is folded in too,
 * because the loader keeps only `lang` and a round trip of `` ```js title=x `` deletes `title=x`.
 */
const shapeEntry = (node: Nodes): string => {
  switch (node.type) {
    case 'heading': return `heading:${node.depth}`;
    case 'list': return `list:${node.ordered ? 'ordered' : 'bullet'}:${node.start ?? 1}`;
    case 'listItem': return `listItem:${node.checked === null || node.checked === undefined ? '' : String(node.checked)}`;
    case 'link': return `link:${node.url}:${node.title ?? ''}`;
    case 'image': return `image:${node.url}:${node.alt ?? ''}:${node.title ?? ''}`;
    case 'code': return `code:${node.lang ?? ''}:${node.meta ?? ''}`;
    case 'html': return `html:${node.value}`;
    default: return node.type;
  }
};

/**
 * What a round trip must not change: the nodes in document order (a lost or invented mark is a missing or extra entry) and
 * the text in document order (dropped characters). The bytes may change — §5 says a re-spelling is not a loss.
 */
interface TreeShape {
  readonly entries: string[];
  readonly text: string;
}

const treeShape = (tree: MdastRoot): TreeShape => {
  const entries: string[] = [];
  const text: string[] = [];
  const walk = (node: Nodes): void => {
    entries.push(shapeEntry(node));
    // A soft break in a text node is whitespace in CommonMark; a hard break is a `break` node, and a code value's newline
    // is content, so only text nodes fold it.
    if (node.type === 'text') text.push(node.value.replace(/\n/g, ' '));
    else if (node.type === 'inlineCode' || node.type === 'code' || node.type === 'html') text.push(node.value);
    if ('children' in node) for (const child of node.children) walk(child as Nodes);
  };
  for (const child of tree.children) walk(child);
  return { entries, text: text.join('') };
};

const sameStructure = (left: TreeShape, right: TreeShape): boolean =>
  left.entries.length === right.entries.length && left.entries.every((entry, at) => entry === right.entries[at]);

interface Readings {
  readonly threw: string | null;
  readonly unreadable: string | null;
  readonly input: TreeShape;
  readonly output: TreeShape | null;
  readonly byteIdentical: boolean;
}

/** The class and note a round trip earns, measured on the construct's shape rather than its letters. */
const classify = ({ threw, unreadable, input, output, byteIdentical }: Readings): { outcome: Class; note: string } => {
  if (threw !== null) return { outcome: 'lost', note: 'library threw instead of degrading' };
  // The round trip succeeded; what failed is reading back the bytes a save would write.
  if (unreadable !== null) return { outcome: 'lost', note: `the round-trip output could not be read back: ${unreadable}` };
  // Emptiness is measured on the text itself, so a sentence in a non-Latin script is not "no content".
  if (output !== null && output.text.trim() === '' && input.text.trim() !== '') return { outcome: 'lost', note: 'round-trip produced no content' };
  if (output !== null && sameStructure(input, output) && input.text === output.text) {
    return { outcome: 'exact', note: byteIdentical ? '' : 'byte-normalized to the canonical dialect spelling' };
  }
  const note = output !== null && !sameStructure(input, output) ? 'the round-trip changed the construct’s structure' : 'content changed across the round-trip';
  return { outcome: 'degrade', note };
};

/**
 * Round-trip one corpus entry and report what happened. `outcome` is derived, never declared by the fixture, so a
 * handler-table bug surfaces as a downgrade in the result table.
 */
export const measure = async (entry: { name: string; group: string; input: string }): Promise<ConstructResult> => {
  const tree = readTree(entry.input);
  let pm: PmNode | null = null;
  let threw: string | null = null;
  let determinismFailed: string | null = null;
  let unreadable: string | null = null;
  let output = '';
  let deterministic: boolean | null = null;
  let outputShape: TreeShape | null = null;
  // Three tries, because their failures are different facts: only the first is the library throwing; an unreadable output
  // changes the class; a determinism re-check that could not be completed only adds a note.
  try {
    pm = await parse(entry.input);
    output = serialize(pm);
  } catch (error) {
    threw = messageOf(error);
  }
  if (threw === null) {
    try {
      deterministic = output === serialize(await parse(entry.input));
    } catch (error) {
      determinismFailed = messageOf(error);
    }
    try {
      outputShape = treeShape(readTree(output));
    } catch (error) {
      unreadable = messageOf(error);
    }
  }

  const shape = pm ? pmShapeOf(pm) : { nodes: [], marks: [] };
  const byteIdentical = threw === null && output === newlineTerminated(entry.input);
  const { outcome, note } = classify({ threw, unreadable, input: treeShape(tree), output: outputShape, byteIdentical });
  const recheck = determinismFailed === null ? '' : `the determinism re-check could not be completed: ${determinismFailed}`;
  return {
    name: entry.name,
    group: entry.group,
    mdastTypes: mdastTypesOf(tree),
    pmNodes: shape.nodes,
    pmMarks: shape.marks,
    output,
    byteIdentical,
    byteIdenticalRaw: threw === null && output === entry.input,
    deterministic,
    outcome,
    note: recheck === '' ? note : note === '' ? recheck : `${note}; ${recheck}`,
    threw,
  };
};
