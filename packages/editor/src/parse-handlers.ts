/**
 * The §3.3 parse handler table: the exact class and the degrade rows §3.3 assigns a code to
 * ([editor-engine.md] §3.3). The library's own defaults handle every other mdast type.
 *
 * The audit (`@caotang/editor-audit`) keeps a separate table with the exact class only, so its
 * measurements are about the library rather than about this product; `test/degrade.test.ts`
 * asserts the gap in both directions.
 *
 * Without a handler here, `table` and `imageReference` throw `unknown markdown node: <type>`, and
 * a block `html` fails the document's `check()` (the default returns a text node where `doc`
 * requires `block+`). `definition` does not throw, but a reference cannot be expanded while its
 * definition is silently dropped.
 */
import type { Node as PmNode, Schema } from '@tiptap/pm/model';
import type {
  Code,
  Definition,
  Delete,
  Emphasis,
  FootnoteDefinition,
  FootnoteReference,
  Heading,
  Html,
  Image,
  ImageReference,
  InlineCode,
  Link,
  LinkReference,
  List,
  ListItem,
  Strong,
  Table,
  TableCell,
  TableRow,
} from 'mdast';
import { toPmMark, toPmNode } from '@handlewithcare/remark-prosemirror';
import type { LossWarning } from './handlers.js';
import type { ProvenanceCapture, ReferenceForm } from './source-provenance.js';

/**
 * The handler signatures, spelled out: the library's `State` is not exported, so an inferred
 * return type would make this module's declarations unnamed (TS4023).
 */
export interface ParseHandlers {
  paragraph: (node: never, parent: never, state: never) => unknown;
  heading: (node: Heading, parent: never, state: never) => unknown;
  blockquote: (node: never, parent: never, state: never) => unknown;
  list: (node: List, parent: never, state: PmState) => unknown;
  listItem: (node: ListItem, parent: never, state: never) => unknown;
  image: (node: Image, parent: never, state: never) => unknown;
  break: (node: never, parent: never, state: never) => unknown;
  thematicBreak: (node: never, parent: never, state: never) => unknown;
  emphasis: (node: Emphasis, parent: never, state: never) => unknown;
  strong: (node: Strong, parent: never, state: never) => unknown;
  delete: (node: Delete, parent: never, state: never) => unknown;
  link: (node: Link, parent: never, state: never) => unknown;
  inlineCode: (node: InlineCode) => unknown;
  code: (node: Code) => unknown;
  footnoteReference: (node: FootnoteReference) => unknown;
  footnoteDefinition: (node: FootnoteDefinition, parent: MdastParent, state: PmState) => unknown;

  // The degrade class needs `parent` (a block `html` against an inline one) and `state` (to
  // resolve a reference against the definitions the library collects in `createState`).
  html: (node: Html, parent: MdastParent, state: PmState) => unknown;
  table: (node: Table, parent: MdastParent, state: PmState) => unknown;
  definition: (node: Definition, parent: MdastParent, state: PmState) => unknown;
  imageReference: (node: ImageReference, parent: MdastParent, state: PmState) => unknown;
  linkReference: (node: LinkReference, parent: MdastParent, state: PmState) => unknown;
}

/** The mdast container a handler is called with, as far as this file reads it. */
export interface MdastParent {
  type: string;
  children?: unknown[];
}

/**
 * The slice of the library's (unexported) `State` this file uses. `definitionById` is keyed by
 * the identifier upper-cased (`mdast-util-to-prosemirror.js:18-29`).
 */
export interface PmState {
  all: (parent: MdastParent) => unknown[];
  one: (node: unknown, parent: MdastParent) => PmNode | PmNode[] | null | undefined;
  definitionById: Map<string, { url: string; title?: string | null }>;
}

/** Appends one `LossWarning`; `position` is copied from the node's start only when it has one. */
const warn = (
  sink: LossWarning[],
  node: { type: string; position?: { start?: { line: number; column: number } } },
  code: LossWarning['code'],
  detail: string,
): void => {
  const start = node.position?.start;
  sink.push({
    code,
    mdastType: node.type,
    ...(start ? { position: { line: start.line, column: start.column } } : {}),
    detail,
  });
};

/**
 * The mdast types that map to exactly one PM mark each, so nesting one inside another of the same
 * type adds nothing. `link` is absent because CommonMark does not let a link contain a link;
 * `inlineCode` because code spans cannot nest.
 */
const SINGLE_MARK_MDAST_TYPES: ReadonlySet<string> = new Set(['emphasis', 'strong', 'delete']);

/**
 * §3.3's merged inline run row: one `lossy-structure` per mark node an ancestor already marks
 * identically (`_a *b* c_`), attached to the inner node, whose boundary is the one lost. A
 * pre-compile walk rather than a handler, because the loss can sit two levels down
 * (`_a [b _c_ d](u) e_`) and mdast has no parent back-pointer.
 */
export const warnMergedInlineRuns = (tree: unknown, sink: LossWarning[]): void => {
  const walk = (node: { type: string; children?: unknown[] }, inherited: ReadonlySet<string>): void => {
    const isSingleMark = SINGLE_MARK_MDAST_TYPES.has(node.type);
    if (isSingleMark && inherited.has(node.type)) {
      warn(
        sink,
        node,
        'lossy-structure',
        `A nested ${node.type} run was merged into the ${node.type} around it; the inner run's boundary is not stored in v0.1.`,
      );
    }
    // The mark is in scope for the children, never for the node itself.
    const next = isSingleMark ? new Set([...inherited, node.type]) : inherited;
    for (const child of node.children ?? []) {
      walk(child as { type: string; children?: unknown[] }, next);
    }
  };
  walk(tree as { type: string; children?: unknown[] }, new Set());
};

/**
 * The parents whose children are phrasing content: a raw `html` node there stays inline text,
 * anywhere else it becomes a paragraph (a block `html` can sit in a quote or a list item).
 */
const PHRASING_CONTAINERS: ReadonlySet<string> = new Set([
  'paragraph',
  'heading',
  'emphasis',
  'strong',
  'delete',
  'link',
  'linkReference',
  'imageReference',
  'footnoteReference',
  'tableCell',
]);

/**
 * A link reference as literal text, in 0.1.5's own `revert` spelling
 * (`mdast-util-to-prosemirror.js:76-105`): `[docs]`, `[docs][]`, `[docs][label]`. Only the
 * unresolvable degrade uses it, which the parse chain never reaches (remark-parse leaves an
 * undefined reference as text), so the test calls the handler directly.
 */
const linkReferenceText = (node: {
  identifier: string;
  label?: string | null;
  referenceType?: string | null;
}): string => {
  const suffix =
    node.referenceType === 'collapsed'
      ? '][]'
      : node.referenceType === 'full'
        ? `][${node.label || node.identifier}]`
        : ']';
  return `[${node.identifier}${suffix}`;
};

/** The one separator §3.3 leaves open: a `|` join would leave the delimiter in the saved text (docs/decisions.md). */
const CELL_JOIN = ' ';

/**
 * One GFM table row as one paragraph. The cells go through the library (`state.one`), so marks
 * inside a cell survive; only the table's structure is lost.
 */
const rowAsParagraph = (schema: Schema, row: TableRow, state: PmState): PmNode => {
  const content: PmNode[] = [];
  row.children.forEach((cell: TableCell, index) => {
    if (index > 0) content.push(schema.text(CELL_JOIN));
    for (const child of cell.children) {
      const built = state.one(child, cell);
      if (!built) continue;
      // `state.one` answers a node or, for the mark factories, an array.
      if (Array.isArray(built)) content.push(...built);
      else content.push(built);
    }
  });
  return schema.nodes.paragraph!.create(null, content);
};

/** A task item keeps its content; `checked` has no slot in §3.1's `list_item`, so it is warned rather than dropped silently. */
const listItemHandler = (schema: Schema, sink: LossWarning[]) => {
  const build = toPmNode(schema.nodes.list_item!);
  return (node: ListItem, parent: never, state: never) => {
    if (node.checked !== null && node.checked !== undefined) {
      warn(
        sink,
        node,
        'lossy-attribute',
        'A task item was kept as a plain list item; v0.1 stores no task lists, so whether it was ticked is lost.',
      );
    }
    return build(node, parent, state);
  };
};

/** A `list` is one mdast type and two PM nodes. */
const listHandler = (schema: Schema) => (node: List, _parent: never, state: PmState) => {
  const type = node.ordered ? schema.nodes.ordered_list! : schema.nodes.bullet_list!;
  const attrs = node.ordered ? { start: node.start ?? 1 } : null;
  return type.createAndFill(attrs, state.all(node) as never);
};

/** What a writer is told about a reference that was expanded, or that could not be resolved. */
const REFERENCE_DETAIL = {
  image: {
    expanded: 'An image reference was expanded to a direct image; the reference form is not kept in v0.1.',
    unresolved: 'An image reference could not be resolved, so it was kept as literal text.',
  },
  link: {
    expanded: 'A link reference was expanded to a direct link; the reference form is not kept in v0.1.',
    unresolved: 'A link reference could not be resolved, so it was kept as literal text.',
  },
} as const;

type Resolved = { url: string; title?: string | null };

/**
 * §3.3's degrade rows. Each `detail` is the sentence a load banner shows, so it says what was kept
 * and what was not.
 */
const createDegradeHandlers = (schema: Schema, sink: LossWarning[], capture: ProvenanceCapture | undefined) => {
  /** The definition a reference names, and its one-line source spelling when the capture can keep it. */
  const resolveReference = (node: ImageReference | LinkReference, state: PmState) => {
    const definition = state.definitionById.get(String(node.identifier).toUpperCase());
    const raw = definition === undefined ? null : capture?.rawOf(node) ?? null;
    return { definition, raw: raw !== null && !raw.includes('\n') ? raw : null };
  };
  /** Records a kept reference spelling (source-provenance.ts) and returns its id. */
  const keep = (kind: 'image' | 'link', node: ImageReference | LinkReference, raw: string, text: string, definition: Resolved): string =>
    capture!.add({
      kind,
      form: (node.referenceType ?? 'shortcut') as ReferenceForm,
      raw,
      identifier: node.identifier,
      text,
      url: definition.url,
      title: definition.title ?? null,
    });
  const warnReference = (node: ImageReference | LinkReference, kind: 'image' | 'link', definition: Resolved | undefined): void =>
    warn(sink, node, 'lossy-attribute', REFERENCE_DETAIL[kind][definition ? 'expanded' : 'unresolved']);

  return {
    // The whole raw value, tags included; the library's default keeps only the text inside the tags.
    html: (node: Html, parent: MdastParent) => {
      warn(
        sink,
        node,
        'unsupported-node',
        'Raw HTML is kept as literal text; v0.1 stores no HTML nodes, so it will be saved escaped.',
      );
      const text = schema.text(node.value);
      return PHRASING_CONTAINERS.has(parent?.type ?? '') ? text : schema.nodes.paragraph!.create(null, text);
    },

    // One node into several: the library flattens an array answer into the parent.
    table: (node: Table, _parent: MdastParent, state: PmState) => {
      warn(
        sink,
        node,
        'lossy-structure',
        'A GFM table was flattened to one paragraph per row; the table structure is not stored in v0.1.',
      );
      return node.children.map((row: TableRow) => rowAsParagraph(schema, row, state));
    },

    // Consumed by the references, never represented in the document. With a capture it is kept and
    // a save writes it back, so only one nested in a quote or a list (which moves to the top level)
    // is reported.
    definition: (node: Definition, parent: MdastParent) => {
      if (capture === undefined) {
        warn(
          sink,
          node,
          'lossy-attribute',
          'A link/image definition was expanded into its reference; the definition is not kept in v0.1.',
        );
      } else if (parent?.type !== 'root') {
        warn(sink, node, 'lossy-attribute', 'A link definition inside a quote or a list is kept, and a save writes it at the top level.');
      }
      return undefined;
    },

    // An unresolvable reference degrades to literal text rather than throwing.
    imageReference: (node: ImageReference, _parent: MdastParent, state: PmState) => {
      const { definition, raw } = resolveReference(node, state);
      if (definition !== undefined && raw !== null) {
        const prov = keep('image', node, raw, node.alt ?? '', definition);
        return schema.nodes.image!.create({ src: definition.url, alt: node.alt ?? null, title: definition.title ?? null, prov });
      }
      warnReference(node, 'image', definition);
      if (!definition) return [schema.text(`![${node.alt ?? ''}]`)];
      return schema.nodes.image!.create({
        src: definition.url,
        alt: node.alt ?? null,
        title: definition.title ?? null,
      });
    },

    // 0.1.5 resolves a link reference on its own and says nothing; this handler adds the warning.
    // The link mark goes last (the order the serializer reads), and a child already carrying a
    // link mark is not marked twice.
    linkReference: (node: LinkReference, _parent: MdastParent, state: PmState) => {
      const { definition, raw } = resolveReference(node, state);
      if (definition !== undefined && raw !== null) {
        const children = state.all(node) as PmNode[];
        // Only a run of plain text can be written back as the reference: marks inside it would be marks around it too, once saved.
        if (children.length > 0 && children.every((child) => child.isText && child.marks.length === 0)) {
          const prov = keep('link', node, raw, children.map((child) => child.text).join(''), definition);
          const kept = schema.marks.link!.create({ href: definition.url, title: definition.title ?? null, prov });
          return children.map((child) => child.mark([kept]));
        }
      }
      warnReference(node, 'link', definition);
      if (!definition) return [schema.text(linkReferenceText(node))];
      const link = schema.marks.link!.create({
        href: definition.url,
        title: definition.title ?? null,
      });
      return state.all(node).map((child) => {
        const built = child as PmNode;
        return built.marks.some((mark) => mark.type.name === 'link')
          ? built
          : built.mark([...built.marks, link]);
      });
    },
  };
};

/**
 * The parse handler table. Node names are §3.1's (`bullet_list`, `hard_break`, …); the mdast side
 * keeps its own vocabulary. The warnings go to a `sink` the caller owns and the handlers hold no
 * state, so two loads of one body return the same warnings in the same order.
 */
export const createParseHandlers = (schema: Schema, sink: LossWarning[], capture?: ProvenanceCapture): ParseHandlers => ({
  paragraph: toPmNode(schema.nodes.paragraph!),
  heading: toPmNode(schema.nodes.heading!, (node: Heading) => ({ level: node.depth })),
  blockquote: toPmNode(schema.nodes.blockquote!),
  list: listHandler(schema),
  listItem: listItemHandler(schema, sink),
  image: toPmNode(schema.nodes.image!, (node: Image) => ({
    src: node.url,
    alt: node.alt ?? null,
    title: node.title ?? null,
  })),
  break: toPmNode(schema.nodes.hard_break!),
  thematicBreak: toPmNode(schema.nodes.horizontal_rule!),

  emphasis: toPmMark(schema.marks.em!),
  strong: toPmMark(schema.marks.strong!),
  delete: toPmMark(schema.marks.strike!),
  link: toPmMark(schema.marks.link!, (node: Link) => ({
    href: node.url,
    title: node.title ?? null,
  })),

  // The two `value`-carrying leaves: the factories build from `children`, so they are hand-written.
  // Inline code is a text node with the `code` mark (§3.2).
  inlineCode: (node: InlineCode) => [schema.text(node.value, [schema.marks.code!.create()])],
  // §3.1's `code_block` keeps the language and has no slot for the rest of the info string, which is warned.
  code: (node: Code) => {
    if (node.meta) {
      warn(
        sink,
        node,
        'lossy-attribute',
        "A fenced code block's info string carried more than its language; v0.1 stores no info-string meta, so that part of the fence is lost.",
      );
    }
    return schema.nodes.code_block!.create(
      { language: node.lang ?? null },
      node.value ? schema.text(node.value) : undefined,
    );
  },

  // Footnotes (#270): the label is the writer's spelling, falling back to the case-folded identifier.
  footnoteReference: (node: FootnoteReference) =>
    schema.nodes.footnote_reference!.create({ label: node.label ?? node.identifier }),
  // An empty definition (`[^1]:`) is filled with one empty paragraph, which saves back as `[^1]:`.
  footnoteDefinition: (node: FootnoteDefinition, _parent: MdastParent, state: PmState) =>
    schema.nodes.footnote_definition!.createAndFill(
      { label: node.label ?? node.identifier },
      state.all(node) as never,
    ),

  ...createDegradeHandlers(schema, sink, capture),
});
