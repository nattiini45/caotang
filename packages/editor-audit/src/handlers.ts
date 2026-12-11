/**
 * The §3.3 mdast handler table, built for the Tiptap preflight.
 *
 * It registers handlers for the **exact class only** and leaves everything else to the library's defaults: the preflight
 * measures what remark-prosemirror 0.1.5 does, and a degrade handler here would replace the behaviour under test. The degrade
 * rows are declared expectations (`DEGRADE_CLASS`).
 *
 * `inlineCode` and `code` carry `value` instead of `children`, so none of the four factories can express them in either
 * direction (`fromPmMark('inlineCode')` writes an empty span); both are hand-written below, and `corpus.test.ts` pins it.
 */
import type { NodeType, Schema } from '@tiptap/pm/model';
import type { Code, Delete, Emphasis, Heading, Image, InlineCode, Link, List, Strong } from 'mdast';
import { fromPmMark, fromPmNode, toPmMark, toPmNode } from '@handlewithcare/remark-prosemirror';

/** §3.3's `LossWarning`, verbatim. */
export interface LossWarning {
  code: 'unsupported-node' | 'lossy-attribute' | 'lossy-structure';
  mdastType: string;
  position?: { line: number; column: number };
  detail: string;
}

/**
 * §5 step 2's stringify options **as §5 writes them**, kept verbatim and asserted to throw: `mdast-util-to-markdown` takes
 * one character for `rule` and `fence` and expands it itself, so the output spellings `'***'` and `'```'` are not legal
 * inputs (§2 finding F1).
 */
export const SPEC_STRINGIFY_OPTIONS = {
  bullet: '-',
  emphasis: '_',
  strong: '*',
  rule: '***',
  fence: '```',
  listItemIndent: 'one',
} as const;

/** The options the pipeline runs: §5's values, with the rule and fence reduced to the one character remark expands. */
export const CANONICAL_STRINGIFY_OPTIONS = {
  bullet: '-',
  emphasis: '_',
  strong: '*',
  rule: '*',
  fence: '`',
  listItemIndent: 'one',
} as const;

/** The exact-class mdast types §3.3 maps; the corpus asserts every one is registered. */
export const EXACT_CLASS_MDAST_TYPES = [
  'paragraph',
  'text',
  'blockquote',
  'heading',
  'list',
  'listItem',
  'emphasis',
  'strong',
  'inlineCode',
  'delete',
  'link',
  'image',
  'break',
  'thematicBreak',
  'code',
] as const;

/**
 * §3.3's degrade rows, as declared expectations rather than as handlers — the
 * diff between these and what 0.1.5 does is §2's result table.
 */
export const DEGRADE_CLASS: ReadonlyArray<{
  mdastType: string;
  specBehavior: string;
  warningCode: LossWarning['code'];
  /** What 0.1.5 actually does, measured 2026-10-01. See §2 finding F5. */
  measured: string;
}> = [
  {
    mdastType: 'html',
    specBehavior: 'literal text paragraph; warning unsupported-node',
    warningCode: 'unsupported-node',
    measured:
      'block-level HTML throws `Invalid content for node doc` — the default handler emits an inline text node where the doc requires block+',
  },
  {
    mdastType: 'table',
    specBehavior: 'each row serialized as one paragraph line; warning lossy-structure',
    warningCode: 'lossy-structure',
    measured: 'throws `unknown markdown node: table` — the library has no degrade path',
  },
  {
    mdastType: 'footnoteDefinition',
    specBehavior: 'definition appended as paragraph; warning unsupported-node',
    warningCode: 'unsupported-node',
    measured: 'silently dropped (`ignore`) — content lost with no warning',
  },
  {
    mdastType: 'footnoteReference',
    specBehavior: 'inline [^n] text kept; warning unsupported-node',
    warningCode: 'unsupported-node',
    measured: 'throws `unknown markdown node: footnoteReference`',
  },
  {
    mdastType: 'definition',
    specBehavior: 'expanded to direct link/image; warning lossy-attribute',
    warningCode: 'lossy-attribute',
    measured: 'silently dropped (`ignore`) — the definition itself; the reference resolves through the library default',
  },
  {
    mdastType: 'linkReference',
    specBehavior: 'expanded to direct link; warning lossy-attribute',
    warningCode: 'lossy-attribute',
    measured:
      'resolves to a real link via the library default, but emits no warning — the loss taxonomy is entirely Caotang-side',
  },
  {
    mdastType: 'imageReference',
    specBehavior: 'expanded to direct image; warning lossy-attribute',
    warningCode: 'lossy-attribute',
    measured: 'throws `unknown markdown node: imageReference`',
  },
];

/** A `list` is one mdast type and two PM nodes, so it needs a real handler. */
const listHandler =
  (schema: Schema) =>
  (node: List, _parent: never, state: PmState) => {
    const type: NodeType = node.ordered ? schema.nodes.ordered_list! : schema.nodes.bullet_list!;
    const attrs = node.ordered ? { start: node.start ?? 1 } : null;
    return type.createAndFill(attrs, state.all(node) as never);
  };

/**
 * Parse handlers, the exact class only, onto §3.1's node names (`bullet_list`, `hard_break`, `code_block`, …). The shape is
 * spelled out because the library's handler signature names a `State` type it does not export (TS4023).
 */
export interface ParseHandlers {
  paragraph: (node: never, parent: never, state: never) => unknown;
  heading: (node: Heading, parent: never, state: never) => unknown;
  blockquote: (node: never, parent: never, state: never) => unknown;
  list: (node: List, parent: never, state: PmState) => unknown;
  listItem: (node: never, parent: never, state: never) => unknown;
  image: (node: Image, parent: never, state: never) => unknown;
  break: (node: never, parent: never, state: never) => unknown;
  thematicBreak: (node: never, parent: never, state: never) => unknown;
  emphasis: (node: Emphasis, parent: never, state: never) => unknown;
  strong: (node: Strong, parent: never, state: never) => unknown;
  delete: (node: Delete, parent: never, state: never) => unknown;
  link: (node: Link, parent: never, state: never) => unknown;
  inlineCode: (node: InlineCode) => unknown;
  code: (node: Code) => unknown;
}

/** The slice of the library's unexported `State` the `list` handler calls. */
export interface PmState {
  all: (parent: List) => unknown[];
}

export const createParseHandlers = (schema: Schema): ParseHandlers => ({
  paragraph: toPmNode(schema.nodes.paragraph!),
  heading: toPmNode(schema.nodes.heading!, (node: Heading) => ({ level: node.depth })),
  blockquote: toPmNode(schema.nodes.blockquote!),
  list: listHandler(schema),
  listItem: toPmNode(schema.nodes.list_item!),
  image: toPmNode(schema.nodes.image!, (node: Image) => ({ src: node.url, alt: node.alt ?? null, title: node.title ?? null })),
  break: toPmNode(schema.nodes.hard_break!),
  thematicBreak: toPmNode(schema.nodes.horizontal_rule!),
  emphasis: toPmMark(schema.marks.em!),
  strong: toPmMark(schema.marks.strong!),
  delete: toPmMark(schema.marks.strike!),
  link: toPmMark(schema.marks.link!, (node: Link) => ({ href: node.url, title: node.title ?? null })),
  // §3.2 makes inline code a mark, so `inlineCode` is a text node carrying `code`.
  inlineCode: (node: InlineCode) => [schema.text(node.value, [schema.marks.code!.create()])],
  code: (node: Code) => schema.nodes.code_block!.create({ language: node.lang ?? null }, node.value ? schema.text(node.value) : undefined),
});

/** Serialize handlers, keyed on the same §3.1/§3.2 PM names; the serialize side only reads nodes, so it takes no schema. */
export const createSerializeHandlers = () => ({
  paragraph: fromPmNode('paragraph'),
  // remark-parse only produces depths 1–6, so §3.1's numeric `level` is cast at this boundary.
  heading: fromPmNode('heading', (node) => ({ depth: node.attrs.level as Heading['depth'] })),
  blockquote: fromPmNode('blockquote'),
  bullet_list: fromPmNode('list', () => ({ ordered: false, spread: false })),
  ordered_list: fromPmNode('list', (node) => ({ ordered: true, start: (node.attrs.start as number | null) ?? 1, spread: false })),
  list_item: fromPmNode('listItem'),
  horizontal_rule: fromPmNode('thematicBreak'),
  hard_break: fromPmNode('break'),
  image: fromPmNode('image', (node) => ({
    url: node.attrs.src as string,
    alt: (node.attrs.alt as string | null) ?? undefined,
    title: (node.attrs.title as string | null) ?? undefined,
  })),
  code_block: (node: { textContent: string; attrs: Record<string, unknown> }) => ({
    type: 'code' as const,
    value: node.textContent,
    lang: (node.attrs.language as string | null) ?? undefined,
  }),
  code: (_mark: unknown, _parent: unknown, children: Array<{ value?: string }>) => ({
    type: 'inlineCode' as const,
    value: children.map((child) => child.value ?? '').join(''),
  }),
  em: fromPmMark('emphasis'),
  strong: fromPmMark('strong'),
  strike: fromPmMark('delete'),
  link: fromPmMark('link', (mark) => ({ url: mark.attrs.href as string, title: (mark.attrs.title as string | null) ?? undefined })),
});
