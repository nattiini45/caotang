/**
 * §5's Markdown pipeline ([editor-engine.md] §5): step 2, load (body projection → PM doc), and
 * step 4, save (PM doc → body projection). Step 1, the front-matter strip, is `@caotang/store`'s,
 * so the input here is always a body; step 3, the editing session, is the adapter in `src/tiptap/`.
 *
 * `remark-gfm` is on both chains: it registers the `delete` serializer, without which
 * remark-stringify throws `Cannot handle unknown node \`delete\`` and a strike is readable but not
 * writable (§2's finding F2; `test/pipeline.test.ts` pins both halves).
 */
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';
import { remarkProseMirror } from '@handlewithcare/remark-prosemirror';
import { Fragment, Slice } from '@tiptap/pm/model';
import type { Node as PmNode, Schema } from '@tiptap/pm/model';
import type { Root as MdastRoot } from 'mdast';
import { caotangSchema } from './schema.js';
import { SAVE_STRINGIFY_OPTIONS, compiledBlockSpan } from './handlers.js';
import type { LossWarning } from './handlers.js';
import { createParseHandlers, warnMergedInlineRuns } from './parse-handlers.js';
import { ProvenanceCapture, withProvenance } from './source-provenance.js';
import { toSaveTree } from './save-tree.js';
import { sniffDialect } from './dialect.js';
import type { DialectNotice } from './dialect.js';
import { canonicalizeFootnoteTree, footnoteKey } from './footnotes.js';

/**
 * The save chain, built once: a processor is immutable once built, and `serialize` is what every
 * keystroke calls (a fresh chain per call measured 17.5 % of its cost).
 */
const SAVE_CHAIN = unified()
  .use(remarkGfm)
  .use(remarkStringify, SAVE_STRINGIFY_OPTIONS)
  .freeze();

/**
 * §5 save. The list marker is deliberately not pinned: the library alternates it for a list that
 * directly follows another (`- a\n\n* b`), which is what keeps the two lists two lists on the next
 * load (`test/degrade.test.ts`).
 */
export const serialize = (pm: PmNode): string => {
  const text = String(SAVE_CHAIN.stringify(toSaveTree(pm)));
  // A document that opens with an empty paragraph writes nothing for it but the
  // separator after it. That is how a document that is only notes is held (§3.1
  // needs one leading block), and an empty first paragraph is never text a writer
  // saved, so the leading separator is not written, whatever follows it (#270).
  return text.startsWith('\n\n') && pm.firstChild?.type.name === 'paragraph' && pm.firstChild.childCount === 0
    ? text.slice(2)
    : text;
};

/**
 * What §5 load produces, and what §4's `onLoadDiagnostics` carries: the document, `warnings`
 * ("you lost something") and `dialect` ("nothing was lost, but a save re-spells this"). The two
 * lists are separate because a caller asking "what did I lose?" must read only the first.
 */
export interface ParseResult {
  doc: PmNode;
  warnings: LossWarning[];
  dialect: DialectNotice[];
}

/** A load chain over fresh handlers; the sink and the capture belong to one load. */
const loadChain = (warnings: LossWarning[], capture?: ProvenanceCapture) =>
  unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkProseMirror, {
      schema: caotangSchema,
      handlers: createParseHandlers(caotangSchema, warnings, capture) as never,
    });

/**
 * A body with no blocks, or with only link definitions (the schema has no node for one), compiles
 * to an empty `doc`, which §3.1's `block+` refuses. §5 says load cannot fail, so such a body loads
 * as one empty paragraph, which saves back as `''`; kept definitions live in the provenance.
 */
const compilesEmpty = (tree: MdastRoot): boolean => tree.children.every((child) => child.type === 'definition');

/**
 * §3.1's `doc` is `block+ footnote_definition*`, so a body that is only notes needs
 * one block before them: an empty paragraph, with no position, which the dialect
 * sniffer skips and `serialize` does not write.
 */
const leadNotesWithABlock = (tree: MdastRoot): void => {
  const first = tree.children[0];
  if (first !== undefined && first.type === 'footnoteDefinition') {
    tree.children.unshift({ type: 'paragraph', children: [] });
  }
};

/**
 * §5 load. `remarkProseMirror` installs a compiler, so the document comes from `stringify`, not
 * `run`. Both diagnostic arrays are created per load, so two loads of one body report the same
 * thing; the dialect sniff reads the same tree the compiler consumed.
 */
const parseWithDiagnosticsSync = (body: string, withDialect = true): ParseResult => {
  const warnings: LossWarning[] = [];
  const capture = new ProvenanceCapture(body);
  const processor = loadChain(warnings, capture);
  // Every transformer on this chain is synchronous; runSync keeps the import commit's canonicalization synchronous too.
  const tree = processor.runSync(processor.parse(body)) as MdastRoot;
  // #270: the notes go to the end and numeric labels re-flow before the compile, so the document
  // and the parse tree the sniffer reads agree on the order of their blocks.
  const footnotes = canonicalizeFootnoteTree(tree);
  leadNotesWithABlock(tree);
  if (compilesEmpty(tree)) {
    const empty = caotangSchema.topNodeType.createAndFill() as PmNode;
    return { doc: withProvenance(empty, capture.finish(tree, empty, compiledBlockSpan)), warnings, dialect: [] };
  }
  const compiled = processor.stringify(tree) as unknown as PmNode;
  const doc = withProvenance(compiled, capture.finish(tree, compiled, compiledBlockSpan));
  // After the compile, so the handlers own the order of the list and this row appends to it.
  warnMergedInlineRuns(tree, warnings);
  return { doc, warnings, dialect: withDialect ? sniffDialect(body, tree, doc, warnings, footnotes) : [] };
};

export const parseWithDiagnostics = async (body: string): Promise<ParseResult> => parseWithDiagnosticsSync(body);

/**
 * The body exactly as this editor's first save would write it, with the losses that spelling carries. Import commits use it so
 * opening an imported scene does not create a second, normalization-only write outside the import's one undo step.
 */
export const canonicalizeBodyWithWarnings = (body: string): { readonly body: string; readonly warnings: LossWarning[] } => {
  const parsed = parseWithDiagnosticsSync(body, false);
  return { body: serialize(parsed.doc), warnings: parsed.warnings };
};

export const canonicalizeBody = (body: string): string => canonicalizeBodyWithWarnings(body).body;

/** §5 load for callers with nowhere to put a warning: a projection of `parseWithDiagnostics`, so the two cannot drift. */
export const parse = async (body: string): Promise<PmNode> =>
  (await parseWithDiagnostics(body)).doc;

/** The text of a stub note `parseFragment` appends; a private-use sentinel no prose holds. */
const FRAGMENT_STUB_TEXT = '\uE000caotang-fragment-stub\uE000';

/** Every footnote definition in `tree`, at any depth, by its folded key. */
const visitFootnoteDefinitions = (node: { type: string; children?: unknown[] }, onKey: (key: string) => void): void => {
  if (node.type === 'footnoteDefinition') {
    const def = node as unknown as { label?: string; identifier: string };
    onKey(footnoteKey(def.label ?? def.identifier));
  }
  if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'html') return;
  for (const child of node.children ?? []) visitFootnoteDefinitions(child as { type: string; children?: unknown[] }, onKey);
};

/** Is `node` one of the stub notes `parseFragment` appended? */
const isFragmentStub = (node: MdastRoot['children'][number]): node is Extract<MdastRoot['children'][number], { type: 'footnoteDefinition' }> => {
  if (node.type !== 'footnoteDefinition' || node.children.length !== 1) return false;
  const para = node.children[0]!;
  if (para.type !== 'paragraph' || para.children.length !== 1) return false;
  const text = para.children[0]!;
  return text.type === 'text' && text.value === FRAGMENT_STUB_TEXT;
};

/**
 * `tree` without the trailing stub notes, or `null` when the trailing stubs are not
 * exactly the `stubs` that were appended, in order — the fragment swallowed some of
 * them, and the caller falls back to the fragment read on its own.
 */
const stripFragmentStubs = (tree: MdastRoot, stubs: readonly string[]): MdastRoot | null => {
  const { children } = tree;
  let start = children.length;
  while (start > 0 && isFragmentStub(children[start - 1]!)) start -= 1;
  const trailing = children.slice(start);
  if (trailing.length !== stubs.length) return null;
  for (let i = 0; i < stubs.length; i += 1) {
    const def = trailing[i] as { label?: string; identifier: string };
    if (footnoteKey(def.label ?? def.identifier) !== footnoteKey(stubs[i]!)) return null;
  }
  // A stub anywhere else (inside a list, a quote, a fence's text) also means the
  // appended source leaked into the fragment.
  if (JSON.stringify(children.slice(0, start)).includes(FRAGMENT_STUB_TEXT)) return null;
  return { ...tree, children: children.slice(0, start) };
};

/**
 * §5 load, synchronously and without diagnostics, for the §4 primitives (`replaceRange`,
 * `insertAtSelection`), which are synchronous by the seam's signature. A fragment that degrades
 * inserts its degraded form without a banner entry (a known gap, recorded in `tiptap/adapter.ts`).
 */
export const parseFragment = (text: string, footnoteLabels: readonly string[] = []): PmNode => {
  const processor = loadChain([]);
  // #270: `[^1]` is a footnote only where `[^1]:` is defined, so the labels the document already
  // defines are appended as stub definitions for the parse and taken out again; a label the
  // fragment defines itself is not stubbed. The fragment parsed on its own says which labels it
  // defines (a `[^1]:` inside a code block is code), and is the fallback when the stubs do not
  // come back out cleanly.
  const plain = processor.runSync(processor.parse(text)) as MdastRoot;
  const own = new Set<string>();
  visitFootnoteDefinitions(plain, (key) => own.add(key));
  const stubs: string[] = [];
  for (const label of footnoteLabels) {
    const key = footnoteKey(label);
    if (own.has(key)) continue;
    own.add(key);
    stubs.push(label);
  }
  let tree = plain;
  if (stubs.length > 0) {
    const source = `${text}\n\n${stubs.map((label) => `[^${label}]: ${FRAGMENT_STUB_TEXT}`).join('\n\n')}`;
    const stubbed = processor.runSync(processor.parse(source)) as MdastRoot;
    // The stubs are taken out by what they are, not by how many were appended: a fragment that
    // ends inside an open construct (an unclosed fence, a raw HTML block) swallows them, and the
    // fragment is then read without them, so a marker degrades to text and no block is dropped.
    const kept = stripFragmentStubs(stubbed, stubs);
    if (kept !== null) tree = kept;
  }
  leadNotesWithABlock(tree);
  if (compilesEmpty(tree)) {
    return caotangSchema.topNodeType.createAndFill() as PmNode;
  }
  return processor.stringify(tree) as unknown as PmNode;
};

/**
 * A fragment's notes as their content (#270). An inserted text lands inside the
 * document, and a note can only be the document's tail, so a `[^n]: …` in an agent's
 * text is read as the note's text: the case that writes one is a rewrite of a note
 * whose range starts at its label, where the label already exists and the text is
 * what changes. The doc's `block+` start is kept: a fragment that was only a note
 * becomes its blocks.
 */
const unwrapNotes = (doc: PmNode): PmNode => {
  let any = false;
  const blocks: PmNode[] = [];
  doc.forEach((child) => {
    if (child.type.name === 'footnote_definition') {
      any = true;
      child.forEach((inner) => blocks.push(inner));
      return;
    }
    blocks.push(child);
  });
  if (!any) return doc;
  // A leading empty paragraph is §3.1's filler before a note, not the agent's text.
  const first = blocks[0];
  if (blocks.length > 1 && first !== undefined && first.type.name === 'paragraph' && first.childCount === 0) blocks.shift();
  return doc.type.create(doc.attrs, Fragment.fromArray(blocks));
};

/**
 * The content a §4 primitive inserts for `text`, read as **body Markdown**.
 *
 * - `text` is the body's own spelling: `*Howdy*` inserts emphasis, which saves as `_Howdy_`.
 * - **Edge whitespace is kept.** CommonMark strips a paragraph's leading and trailing
 *   spaces, so the parse runs on the trimmed text and the trimmed spaces go back in as plain text.
 * - One paragraph inserts its inline content. Several blocks, or one non-paragraph block, insert
 *   as blocks with open ends, so the first and last join the text around the range.
 * - Marks are the text's own; the replaced text's marks are not inherited.
 *
 * The result is built in `schema`, the live document's schema instance, which is not
 * `caotangSchema` (the adapter's decision 1).
 */
export const insertionOf = (text: string, schema: Schema, footnoteLabels: readonly string[] = []): Slice => {
  // Only spaces and tabs are the text's own edge whitespace. A newline at either end is a paragraph
  // boundary, and the parse must see it: kept as a character it saves as `&#xA;`.
  const leading = /^[ \t]*/.exec(text)![0];
  // Scanned from the end: `/[ \t]*$/` retries from every start in a run of tabs, which is quadratic.
  let trailingStart = text.length;
  while (trailingStart > 0 && (text[trailingStart - 1] === ' ' || text[trailingStart - 1] === '\t')) trailingStart--;
  const trailing = text.slice(trailingStart);
  const core = text.slice(leading.length, text.length - trailing.length);
  if (core.length === 0) return new Slice(Fragment.from(schema.text(text)), 0, 0);
  const parsed = unwrapNotes(schema.nodeFromJSON(parseFragment(core, footnoteLabels).toJSON()));
  /** A textblock with the edge whitespace added to its inline content, at the start or the end. */
  const withEdge = (block: PmNode, start: string, end: string): PmNode => {
    const inline: PmNode[] = [];
    if (start.length > 0) inline.push(schema.text(start));
    block.forEach((child) => inline.push(child));
    if (end.length > 0) inline.push(schema.text(end));
    return block.type.create(block.attrs, Fragment.fromArray(inline), block.marks);
  };

  const only = parsed.childCount === 1 ? parsed.firstChild : null;
  if (only !== null && only.type.name === 'paragraph') {
    return new Slice(withEdge(only, leading, trailing).content, 0, 0);
  }
  // The first and last blocks are open, so their inline content joins the text around the
  // range, and the edge whitespace belongs to them. A leaf cannot be opened, so an open end
  // on a leaf would be an invalid slice, and a container's whitespace is between its blocks.
  const blocks: PmNode[] = [];
  parsed.forEach((block) => blocks.push(block));
  const first = blocks[0]!;
  const last = blocks[blocks.length - 1]!;
  const edited = blocks.slice();
  if (first.isTextblock) edited[0] = withEdge(first, leading, blocks.length === 1 ? trailing : '');
  if (blocks.length > 1 && last.isTextblock) edited[blocks.length - 1] = withEdge(last, '', trailing);
  return new Slice(Fragment.fromArray(edited), first.isLeaf ? 0 : 1, last.isLeaf ? 0 : 1);
};
