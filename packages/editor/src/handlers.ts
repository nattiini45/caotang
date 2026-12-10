/**
 * The §3.3 mdast handler table's data and its serialize side ([editor-engine.md] §3.3 and §5):
 * the exact and degrade type lists, `LossWarning`, the stringify options a save runs, and the
 * serialize handlers. The parse handlers are in `parse-handlers.ts`.
 *
 * The factories build from `children`, so the two mdast types that carry `value` instead —
 * `inlineCode` and `code` — are hand-written in both directions: `fromPmMark('inlineCode')`
 * writes `` `` `` for `` `code` ``, because remark-stringify reads `node.value`.
 */
import type { Node as PmNode } from '@tiptap/pm/model';
import type { Heading, Nodes } from 'mdast';
import { fromPmMark, fromPmNode } from '@handlewithcare/remark-prosemirror';
import { cleanImageRaw } from './source-provenance.js';
import type { SourceProvenance } from './source-provenance.js';
import { footnoteKey } from './footnotes.js';

/** mdast's `identifier` for a label: its normalised key, lower-cased (remark-parse's own form). */
const footnoteIdentifier = (label: string): string => footnoteKey(label).toLowerCase();

/**
 * §3.3's `LossWarning`. `position` is written only when the source node had one; the library's
 * `offset` is dropped, because §3.3's shape is line and column.
 */
export interface LossWarning {
  code: 'unsupported-node' | 'lossy-attribute' | 'lossy-structure';
  mdastType: string;
  position?: { line: number; column: number };
  detail: string;
}

/**
 * §3.3's degrade rows this product implements, a subset of §3.3's (`test/degrade.test.ts`
 * asserts that against the spec). `listItem`, `emphasis`, `strong` and `delete` warn but are not
 * here: the type is exact and only an attribute (a task item's `checked`) or a nesting is lost,
 * and `dialect.ts` reads this list as its skip set.
 */
export const DEGRADE_MDAST_TYPES = [
  'html',
  'table',
  'definition',
  'imageReference',
  'linkReference',
] as const;

/**
 * How many top-level blocks an mdast node compiles into, read back from the handlers: a table is
 * one paragraph per row, a definition is consumed by its references, everything else is one block
 * (footnote definitions too, once the load has moved them to the end). The dialect sniffer pairs
 * the parse tree's blocks with the document's by this count, and refuses a document whose counts
 * do not add up.
 */
export const compiledBlockSpan = (node: Nodes): number => {
  switch (node.type) {
    case 'table':
      return node.children.length;
    case 'definition':
      return 0;
    default:
      return 1;
  }
};

/**
 * §5 step 2's stringify options as §5 writes them. Two are not legal inputs — the library takes
 * the single character for `rule` and `fence` and expands it — so the test asserts they throw.
 */
export const SPEC_STRINGIFY_OPTIONS = {
  bullet: '-',
  emphasis: '_',
  strong: '*',
  rule: '***',
  fence: '```',
  listItemIndent: 'one',
} as const;

/** §5's options as the library accepts them: the three-character rule and fence reduced to one. */
export const CANONICAL_STRINGIFY_OPTIONS = {
  bullet: '-',
  emphasis: '_',
  strong: '*',
  rule: '*',
  fence: '`',
  listItemIndent: 'one',
} as const;

/**
 * §3.3's `break` row's spelling. `mdast-util-to-markdown@2.1.3`'s `hardBreak` always writes a
 * backslash break and has no option to change it. The handler carries its own line ending,
 * because the paragraph join adds none between a text node and a `break`.
 */
export const TWO_SPACE_HARD_BREAK = '  \n';

/**
 * The mdast node a save uses for syntax it kept from the source (source-provenance.ts): its `value` is written verbatim. It is a
 * node of its own and not `html`, because the serializer's escaping of the text next to a node reads that node's first character
 * (`peek`), and an `html` node always answers `<`.
 */
export interface RawSourceNode {
  type: 'caotangRaw';
  value: string;
}
export const rawSourceNode = (value: string): RawSourceNode => ({ type: 'caotangRaw', value });
const rawSource = Object.assign((node: RawSourceNode): string => node.value, { peek: (node: RawSourceNode): string => node.value.charAt(0) });

/** The members of `mdast-util-to-markdown`'s state the image writer uses (the package is `remark-stringify`'s, not a dependency here). */
interface WriterState {
  unsafe: Array<{ character: string; inConstruct?: unknown }>;
  enter(name: string): () => void;
  safe(value: string, config: Record<string, unknown>): string;
  createTracker(info: unknown): { move(text: string): string; current(): Record<string, unknown> };
}

/**
 * An image written the way the library writes one, except for one escape: `remark-gfm`'s footnote rule backslash-escapes every `[`
 * in the node's text, including inside a quoted title, where it is not syntax. A placement suffix (`[caotang-image v1;size=half]`,
 * pictures.md §2.2.1) would then be saved as `\[caotang-image …]`, which reads back as the same title but is not the file the spec
 * shows and is not what a hand-written one looks like. The rule is left off for the title alone; every other escape stays.
 */
const writeImage = (node: { url: string; title?: string | null; alt?: string | null }, _parent: unknown, state: WriterState, info: unknown): string => {
  const tracker = state.createTracker(info);
  let value = tracker.move('![');
  const exit = state.enter('image');
  let leave = state.enter('label');
  value += tracker.move(state.safe(node.alt ?? '', { before: value, after: ']', ...tracker.current() }));
  value += tracker.move('](');
  leave();
  const title = node.title ?? '';
  if ((node.url === '' && title !== '') || /[\0- \u007F]/.test(node.url)) {
    leave = state.enter('destinationLiteral');
    value += tracker.move('<');
    value += tracker.move(state.safe(node.url, { before: value, after: '>', ...tracker.current() }));
    value += tracker.move('>');
  } else {
    leave = state.enter('destinationRaw');
    value += tracker.move(state.safe(node.url, { before: value, after: title === '' ? ')' : ' ', ...tracker.current() }));
  }
  leave();
  if (title !== '') {
    leave = state.enter('titleQuote');
    value += tracker.move(' "');
    const kept = state.unsafe;
    state.unsafe = kept.filter(
      (pattern) => !(pattern.character === '[' && Array.isArray(pattern.inConstruct) && pattern.inConstruct.includes('reference')),
    );
    try {
      value += tracker.move(state.safe(title, { before: value, after: '"', ...tracker.current() }));
    } finally {
      state.unsafe = kept;
    }
    value += tracker.move('"');
    leave();
  }
  value += tracker.move(')');
  exit();
  return value;
};

const image = Object.assign(writeImage, { peek: (): string => '!' });

/**
 * The options a save runs, defined once: §5's values plus the handler overrides. The save and the
 * dialect sniffer must render with this one object, or the sniffer reports a canonical two-space
 * break as foreign; a source guard in `test/dialect.test.ts` holds both call sites to it.
 * `mdast-util-to-markdown` merges `handlers` into its defaults, so the other handlers stay.
 */
export const SAVE_STRINGIFY_OPTIONS = {
  ...CANONICAL_STRINGIFY_OPTIONS,
  // `Handle` is `mdast-util-to-markdown`'s type, and that package is `remark-stringify`'s, not a dependency here; the cast is only for it.
  handlers: { break: () => TWO_SPACE_HARD_BREAK, caotangRaw: rawSource, image: image as never },
} as const;

/**
 * The exact-class mdast types §3.3 maps. `test/pipeline.test.ts` reads §3.3's exact-class rows out
 * of the spec, asserts this is that set, and that every name is registered in both tables.
 */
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
  'footnoteReference',
  'footnoteDefinition',
] as const;

/**
 * Serialize handlers, keyed on §3.1/§3.2's PM names. The list factories pin `spread: false` and
 * `list_item` takes no options; `dialect.ts`'s `cause` values name both facts, and
 * `test/dialect.test.ts` reads them here.
 */
export const createSerializeHandlers = (provenance?: SourceProvenance) => ({
  paragraph: fromPmNode('paragraph'),
  heading: fromPmNode('heading', (node) => ({
    // remark-parse only produces depths 1–6 from a `#`×N run.
    depth: node.attrs.level as Heading['depth'],
  })),
  blockquote: fromPmNode('blockquote'),
  bullet_list: fromPmNode('list', () => ({ ordered: false, spread: false })),
  ordered_list: fromPmNode('list', (node) => ({
    ordered: true,
    start: (node.attrs.start as number | null) ?? 1,
    spread: false,
  })),
  list_item: fromPmNode('listItem'),
  horizontal_rule: fromPmNode('thematicBreak'),
  hard_break: fromPmNode('break'),
  image: withRawImage(
    fromPmNode('image', (node) => ({
      url: node.attrs.src as string,
      alt: (node.attrs.alt as string | null) ?? undefined,
      title: (node.attrs.title as string | null) ?? undefined,
    })),
    provenance,
  ),

  // The two `value`-carrying leaves, on the way out.
  code_block: (node: { textContent: string; attrs: Record<string, unknown> }) => ({
    type: 'code' as const,
    value: node.textContent,
    lang: (node.attrs.language as string | null) ?? undefined,
  }),
  code: (_mark: unknown, _parent: unknown, children: Array<{ value?: string }>) => ({
    type: 'inlineCode' as const,
    value: children.map((child) => child.value ?? '').join(''),
  }),

  // Footnotes (#270). A reference is a leaf, so it carries no children.
  footnote_reference: (node: { attrs: Record<string, unknown> }) => ({
    type: 'footnoteReference' as const,
    identifier: footnoteIdentifier(node.attrs.label as string),
    label: node.attrs.label as string,
  }),
  // A note that is one empty paragraph is written `[^n]:`, the spelling an empty definition loads from.
  footnote_definition: (node: PmNode, _parent: unknown, state: { all: (node: PmNode) => unknown[] }) => ({
    type: 'footnoteDefinition' as const,
    identifier: footnoteIdentifier(node.attrs.label as string),
    label: node.attrs.label as string,
    children:
      node.childCount === 1 && node.firstChild!.type.name === 'paragraph' && node.firstChild!.childCount === 0
        ? []
        : state.all(node),
  }),

  em: fromPmMark('emphasis'),
  strong: fromPmMark('strong'),
  strike: fromPmMark('delete'),
  link: withRawLink(
    fromPmMark('link', (mark) => ({
      url: mark.attrs.href as string,
      title: (mark.attrs.title as string | null) ?? undefined,
    })),
    provenance,
  ),
});

type ImageHandler = ReturnType<typeof fromPmNode>;
type LinkHandler = ReturnType<typeof fromPmMark>;

/** An image that is still what the parse captured is written as the source spelled it (source-provenance.ts). */
const withRawImage = (direct: ImageHandler, provenance: SourceProvenance | undefined): ImageHandler =>
  provenance === undefined
    ? direct
    : (node, parent, state) => {
        const raw = cleanImageRaw(provenance, node.attrs['prov'], node.attrs);
        return raw === null ? direct(node, parent, state) : (rawSourceNode(raw) as never);
      };

/**
 * A link run that `resolveReferenceRuns` kept carries its provenance id, and its one text child is the raw reference. Every other
 * run had the id removed before this runs, so the id is what says "write the child as it is".
 */
const withRawLink = (direct: LinkHandler, provenance: SourceProvenance | undefined): LinkHandler =>
  provenance === undefined
    ? direct
    : (mark, parent, children, state) =>
        typeof mark.attrs['prov'] === 'string'
          ? (rawSourceNode(children.map((child) => (child as { value?: string }).value ?? '').join('')) as never)
          : direct(mark, parent, children, state);

export type SerializeHandlers = ReturnType<typeof createSerializeHandlers>;
