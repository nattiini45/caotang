/**
 * The §3.3 mdast handler table's data and its serialize side ([editor-engine.md] §3.3 and §5):
 * the exact and degrade type lists, `LossWarning`, the stringify options a save runs, and the
 * serialize handlers. The parse handlers are in `parse-handlers.ts`.
 *
 * §3.3 classifies *every* mdast type. This module holds the shared data and the
 * **serialize** side; `parse-handlers.ts` holds the **parse** side. The product and
 * the audit keep **separate** tables — the audit registers the
 * exact class only so its measured diff would be a diff against the *library*,
 * and a degrade handler written there would replace the behaviour under test
 * with Caotang's intent, which measures nothing. The gap between the two tables
 * is what makes the audit's 59-construct result table evidence about the
 * product rather than a description of it, so `test/degrade.test.ts` asserts the
 * gap exists in both directions.
 *
 * ## The one shape the exported factories cannot express — in BOTH directions
 *
 * `toPmNode` / `toPmMark` build from `state.all(node)` (i.e. `children`), and
 * `fromPmNode` / `fromPmMark` emit `children`. The two mdast types that carry
 * **`value`** instead of `children` — `inlineCode` and `code` — therefore
 * cannot be expressed with any of the four factories. Measured consequence on
 * the serialize side: a table built with `fromPmMark('inlineCode')` produces
 * `` `` `` for the input `` `code` `` — the content is silently lost, because
 * remark-stringify reads `node.value`, finds it absent, and emits an empty
 * span. Both leaves are hand-written below. This is a property of the
 * library's API surface, not a Caotang workaround; `test/pipeline.test.ts` pins
 * it in this package too, on the two constructs it applies to.
 */
import type { Node as PmNode } from '@tiptap/pm/model';
import type { Heading, Nodes } from 'mdast';
import { fromPmMark, fromPmNode } from '@handlewithcare/remark-prosemirror';
import { cleanImageRaw } from './source-provenance.js';
import type { SourceProvenance } from './source-provenance.js';
import { footnoteIdentifier } from './footnotes.js';

/**
 * §3.3's `LossWarning`, verbatim — all five fields, and 0.1.5 emits no warning
 * of any kind, so every field here is Caotang-side.
 *
 * `position` is optional **because mdast's own `position` is optional** (a
 * synthesised node has none), and it is written only when the source node
 * carried a start: the two are the same fact, and a warning claiming a line
 * number the source did not have would be a warning about a location rather
 * than about a loss. The library's own `Position` also carries an `offset`,
 * which is dropped here — §3.3's shape is line and column, and an offset is
 * measured against a body projection the caller may not have.
 */
export interface LossWarning {
  code: 'unsupported-node' | 'lossy-attribute' | 'lossy-structure';
  mdastType: string;
  position?: { line: number; column: number };
  detail: string;
}

/**
 * §3.3's degrade rows this product implements, as data — the shape the parity
 * guard compares against the audit's table.
 *
 * It is a **subset** of §3.3's degrade rows, and deliberately so. Two of §3.3's
 * degrade rows are absent by a *different* reason than `listItem`, and the
 * difference is load-bearing:
 *
 * - `linkReference` **was** absent. 0.1.5 resolves a
 *   `linkReference` through its own default without throwing, so it is not one of
 *   the load-fatal constructs and nothing forced it to be written — but §3.3's row
 *   declares `lossy-attribute` for it, and the 08:0x decision settled the case. A
 *   handler that emits no warning where §3.3 declares one is not a smaller
 *   degrade, it is an undeclared one. It is registered here now, and
 *   `test/degrade.test.ts` asserts the subset relationship against §3.3 itself,
 *   so this list cannot quietly become a second spec.
 * - `listItem` is **not** a degrade type and is not here, even though it carries a
 *   warning. §3.3's exact-content row says a `listItem` is lossless, and for a
 *   plain list item it is: the *content* survives. What a GFM task item loses is
 *   the `checked` attribute, which §3.1's `list_item` has no attr slot for, and
 *   §3.3 carries a separate row for that (`listItem` (GFM task item) →
 *   `lossy-attribute`) rather than contradicting the exact-content row above it.
 *   The type is exact; the attribute is lost; the warning says so.
 * - `emphasis` / `strong` / `delete` are **not** degrade types and are not here,
 *   for the same reason under a **condition** rather than a type. §3.3's
 *   merged-inline-run row classifies them degrade, but only when one is nested
 *   inside another of the same mark — a single `_x_` is exact, and §3.3's
 *   exact-content row above still holds for it. **A per-type list cannot express
 *   "degrade only when nested in yourself", so putting these three in here would
 *   be worse than leaving them out twice over**: it would register no handler
 *   (§3.3's rows are per-type, and these three keep their exact-class factories),
 *   and `dialect.ts` reads this list as the *skip* set for its channel, so the
 *   emphasis blocks would go unreported for re-spelling as well. The condition is
 *   checked by `warnMergedInlineRuns` instead, and `test/degrade.test.ts` asserts
 *   the subset relationship in the direction that would catch it drifting.
 */
export const DEGRADE_MDAST_TYPES = [
  'html',
  'table',
  'definition',
  'imageReference',
  'linkReference',
] as const;

/**
 * How many **top-level blocks** an mdast node compiles into — the one fact about
 * this table that the dialect sniffer cannot see for itself.
 *
 * The sniffer compares the *parse tree*'s blocks with the *compiled document*'s
 * blocks, and the two are not the same list: a degrade can turn one mdast block
 * into several compiled blocks or into none. Pairing the two by index alone is
 * what made a table shift every later block's comparison by the number of its
 * rows — a shift that is invisible, because the notice it produced was about a
 * block that had not changed at all.
 *
 * **The rule is this table's own behaviour, read back:**
 *
 * - `table` → §3.3's row-per-paragraph degrade. `rowAsParagraph` answers with a
 *   single paragraph per row, so the span is the row count.
 * - `footnoteDefinition` → one `footnote_definition` block (#270). The load moves
 *   every definition to the end of the tree before the compile
 *   (`canonicalizeFootnoteTree`), so the parse tree and the document stay in step.
 * - `definition` → the URL an `imageReference` resolves against, consumed by the
 *   reference rather than represented in the document: no compiled block at all.
 * - everything else → one block, which is what the exact-class handlers produce.
 *
 * `test/dialect.test.ts` asserts the rule against the corpus: a document whose
 * blocks do not add up to the compiled document's blocks is a document this
 * table has not been taught about, and the sniffer refuses it rather than
 * comparing misaligned pairs.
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
 * §5 step 2's stringify options — **as §5 writes them**.
 *
 * Kept verbatim, and asserted to throw, because two of the five values are not
 * legal inputs. `mdast-util-to-markdown` takes a single *character* for
 * `rule` (`*`, `-`, `_`) and for `fence` (`` ` ``, `~`) and expands it to the
 * three-character form itself: `rule: '*'` already serializes to `***`, and
 * `fence: '`'` already serializes to ` ``` `. Passing the *output* spelling
 * `'***'` / `'```'` throws. See `CANONICAL_STRINGIFY_OPTIONS` below for the
 * values the pipeline actually runs, and §2's findings F1.
 */
export const SPEC_STRINGIFY_OPTIONS = {
  bullet: '-',
  emphasis: '_',
  strong: '*',
  rule: '***',
  fence: '```',
  listItemIndent: 'one',
} as const;

/**
 * The options the pipeline runs: §5's *intent* — output spellings `-`, ` ``` `,
 * `***` — expressed as the single characters the library accepts.
 *
 * Every value is §5's own, with the three-character rule/fence spellings
 * reduced to the one character remark expands them from. `bullet`,
 * `emphasis`, `strong` and `listItemIndent` are already single tokens and are
 * byte-for-byte §5's..
 */
export const CANONICAL_STRINGIFY_OPTIONS = { ...SPEC_STRINGIFY_OPTIONS, rule: '*', fence: '`' } as const;

/**
 * §3.3's `break` row's spelling, as the two characters remark-stringify wants.
 *
 * The library cannot produce it. `mdast-util-to-markdown@2.1.3`'s `hardBreak`
 * returns the two-character string `"\\\n"` unconditionally, and this version has
 * **no** `hardBreakEscape` option to change it — so without an override every line
 * break Caotang writes came out as a backslash break, and the Tiptap preflight recorded
 * that spelling as the canonical dialect rather than as a divergence (§2.1's
 * result table, `hard-break-two-space` → *"byte-normalized to the canonical
 * dialect spelling"*). Measured: a two-space input came back as a backslash, and
 * a backslash input came back as a backslash, so the preflight's two rows were
 * the same row seen from both sides.
 *
 * The handler carries its own line ending for the same reason the default does:
 * the paragraph `join` does not add one between a text node and a `break` —
 * measured, returning the two spaces alone produced `line one  line two`, a
 * single run-on line. The override is one line because
 * `mdast-util-to-markdown` **merges** `options.handlers` into its defaults rather
 * than replacing them (`configure.js`, `case 'handlers': map(…)` → `Object.assign`),
 * so it adds the §3.3 spelling without touching the other **19** of the library's
 * **20** default handlers. Measured: `Object.keys(defaultHandlers)`
 * on 2.1.3 returns 20 — `blockquote, break, code, definition, emphasis, hardBreak,
 * heading, html, image, imageReference, inlineCode, link, linkReference, list, listItem,
 * paragraph, root, strong, text, thematicBreak`. The merge itself was also confirmed
 * end-to-end rather than by grep: with only `break` overridden, a heading, a break and
 * a list all still serialize (`"## H\n\none  \ntwo\n\n* item\n"`).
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
 * **The options a save actually runs**, and the single definition of them.
 *
 * `CANONICAL_STRINGIFY_OPTIONS` is §5's five values; this adds the one handler
 * override §3.3's `break` row requires. It lives here, beside the options, and
 * not in `pipeline.ts` because **two modules have to render with it and they must
 * not be able to disagree**: the save, and §5's dialect sniffer, which compares a
 * block's source spelling against what a save would write. A sniffer using the
 * five bare options while the save uses these reports a two-space line break as
 * foreign — measured, a *canonical* document produces one notice while its bytes
 * never change. A notice is a statement about this
 * product's dialect, so a second chain with different options is not a
 * simplification, it is a false positive waiting for a reader to act on.
 *
 * **What holds the coupling, measured — and it is not a test that reads either
 * call site.** `test/dialect.test.ts` asserts the *contents* of this object (that
 * it carries §5's five values and §3.3's `break` override), which every chain
 * passes whether it is handed this object or another one with the same values.
 * The disagreement itself is caught by four behavioural tests: pointing the sniffer's chain at the five bare
 * `CANONICAL_STRINGIFY_OPTIONS` fails **2** (§5's line-break test and the §13
 * sweep), and pointing the *save*'s chain at them fails **4** (those two plus
 * `pipeline.test.ts`'s two hard-break tests).
 *
 * **What is *not* held is the identity, and it cannot be: a copy with identical
 * contents leaves all 187 tests green** (measured — `{ ...SAVE_STRINGIFY_OPTIONS }`),
 * because a copy cannot disagree, which is the only disagreement this object
 * exists to prevent. So the reachability half — both call sites naming this one
 * constant rather than a second copy of its values — is a source guard in
 * `test/dialect.test.ts`, since it is a claim about the source that no behavioural
 * test can see.
 */
export const SAVE_STRINGIFY_OPTIONS = {
  ...CANONICAL_STRINGIFY_OPTIONS,
  // `Handle` is `mdast-util-to-markdown`'s type, and that package is `remark-stringify`'s, not a dependency here; the cast is only for it.
  handlers: { break: () => TWO_SPACE_HARD_BREAK, caotangRaw: rawSource, image: image as never },
} as const;

/**
 * The exact-class mdast types §3.3 maps, as data. `test/pipeline.test.ts`
 * reads §3.3's exact-class rows **out of the spec** and asserts this list is
 * exactly that set, and that every name here is registered in both handler
 * tables — so a type added to §3.3 and forgotten here is a red test rather
 * than a silent degrade.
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
 * Serialize handlers, keyed on the same §3.1/§3.2 PM names.
 *
 * Takes no schema, unlike `createParseHandlers` — the serialize side never
 * constructs a node, it only reads one, so a `schema` parameter here would be
 * an unused argument pretending to be a dependency.
 */
export const createSerializeHandlers = (provenance?: SourceProvenance) => ({
  paragraph: fromPmNode('paragraph'),
  heading: fromPmNode('heading', (node) => ({
    // mdast types `depth` as the literal union 1–6; §3.1's `level` attr is a
    // plain number. The cast is at the boundary between the two, not a blanket
    // `any`, and remark-parse only ever produces 1–6 from a `#`×N run.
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

  // The two `value`-carrying leaves again, on the way out. `fromPmMark` and
  // `fromPmNode` both emit `children`, which remark-stringify does not read for
  // these two types — it reads `value`.
  code_block: (node: { textContent: string; attrs: Record<string, unknown> }) => ({
    type: 'code' as const,
    value: node.textContent,
    lang: (node.attrs.language as string | null) ?? undefined,
  }),
  code: (_mark: unknown, _parent: unknown, children: Array<{ value?: string }>) => ({
    type: 'inlineCode' as const,
    value: children.map((child) => child.value ?? '').join(''),
  }),

  // --- footnotes (#270). The identifier is the label's case-folded key, as
  // remark-parse writes it. A reference is a leaf, so it carries no children.
  footnote_reference: (node: { attrs: Record<string, unknown> }) => ({
    type: 'footnoteReference' as const,
    identifier: footnoteIdentifier(node.attrs.label as string),
    label: node.attrs.label as string,
  }),
  // A note that is one empty paragraph is written `[^n]:`, the spelling an empty
  // definition loads from, so an empty note round-trips byte for byte.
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
