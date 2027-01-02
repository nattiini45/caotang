/**
 * The body as a small block model — the mdast stage the renderers share.
 *
 * [exporter.md §3a](../../../docs/architecture/exporter.md) builds the EPUB chapters
 * "from the mdast stage (remark mdast → XHTML … same AST the MD renderer consumes)",
 * and the DOCX and TXT renderers need the same structure. So the body is parsed once
 * with the parser the editor already pins (`unified` + `remark-parse`, CommonMark),
 * and this module reduces that tree to the handful of constructs a manuscript uses:
 * paragraphs, headings, thematic breaks, quotes, lists, code, and inline emphasis,
 * strong, code and links. Everything else keeps its text and loses its markup.
 *
 * GFM footnotes (editor-engine §3.4) are a construct of their own, not prose markup:
 * a `[^1]` marker parses to a `footnoteReference` node and becomes a run that carries
 * the note's identifier (`Run.noteId`), and each `[^1]: …` definition parses to a
 * `footnoteDefinition` whose blocks are collected beside the body's — `ParsedProse.notes`
 * — for the renderer to place where its format keeps notes. A marker nothing defines
 * is not a footnote in GFM, so it stays the text `[^1]`; a definition nothing marks is
 * not reachable as a note either, so it is written as the `[^1]: …` text it is, as it
 * was before footnotes were rendered. The parse is the same `remark-gfm` pin the
 * editor's loader uses, so an export reads a marker exactly as the editor wrote it.
 *
 * ## Two rules a renderer can rely on
 *
 * - **Raw HTML is text.** An `html` node becomes a run of literal text, so a
 *   manuscript that contains `<script>` is shown as that text and never as markup.
 * - **Only web and mail links survive.** A `javascript:` or relative target is
 *   dropped to its text, because a book is not a web page and an EPUB reader will
 *   not follow a relative link into a file that is not in the package.
 */

import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { Content, PhrasingContent, Root } from 'mdast';
import { placementCaptionOf } from '@caotang/pictures';
import { labelsOfBody } from '@caotang/coherence/crossref';

/**
 * A picture placed in the body, as the Markdown spelling carries it (pictures.md §3): the
 * destination as written, the alt slot and the title slot. The title slot may hold the
 * versioned placement suffix of pictures.md §2.2.1, which `decodePlacementTitle` reads.
 */
export interface ImageRef {
  readonly url: string;
  readonly alt: string;
  readonly title: string | null;
}

/** One run of text with the inline marks that apply to it. */
export interface Run {
  readonly text: string;
  readonly em?: boolean;
  readonly strong?: boolean;
  readonly code?: boolean;
  readonly href?: string;
  /** A hard line break; `text` is empty when this is set. */
  readonly br?: boolean;
  /** Set on the run an inline `image` node becomes; `blocksOf` lifts it out as a `figure` block. */
  readonly image?: ImageRef;
  /**
   * Set on the run a footnote marker (`[^1]`) becomes: the identifier of the note in `ParsedProse.notes`, which the
   * renderer replaces with its own marker (a `w:footnoteReference`, an `epub:type="noteref"` link, a `[1]`). A marker
   * whose note the body does not define stays literal text, so this is set only where a note exists.
   */
  readonly noteId?: string;
}

export type ProseBlock =
  // `label` is the cross-reference label a block carries (exporter.md §2): a figure's `fig:name`, or a table caption
  // paragraph's `tbl:name` (`Table: <caption> {#tbl:name}` directly above a GFM table). Absent on every unlabelled block.
  // `numbered: false` marks a paragraph-shaped block that is not a prose paragraph for a numbered template (`isNumberedParagraph`):
  // a table row, raw HTML, an unreferenced footnote definition, a table caption, or the continuation of a paragraph split
  // around an inline image.
  | { readonly kind: 'paragraph'; readonly runs: readonly Run[]; readonly label?: string; readonly numbered?: false }
  | { readonly kind: 'heading'; readonly depth: number; readonly runs: readonly Run[] }
  | { readonly kind: 'break' }
  | { readonly kind: 'quote'; readonly blocks: readonly ProseBlock[] }
  | { readonly kind: 'list'; readonly ordered: boolean; readonly items: readonly (readonly ProseBlock[])[] }
  | { readonly kind: 'code'; readonly text: string }
  // A picture of its own block: the paragraph held only the image, or the image sat inside a
  // sentence and is exported as a block figure (pictures.md §3).
  | { readonly kind: 'figure'; readonly image: ImageRef; readonly label?: string };

/** 
 * A body's blocks beside its footnotes: `notes` maps a definition's identifier — the GFM-normalized label, which is
 * also what `Run.noteId` carries — to the blocks the note is written as. Only the definitions a marker names are here;
 * one nothing references was already written back into `blocks` as the text it is.
 */
export interface ParsedProse {
  readonly blocks: readonly ProseBlock[];
  readonly notes: ReadonlyMap<string, readonly ProseBlock[]>;
  /**
   * The source offsets of the top-level numbered paragraphs (`isNumberedParagraph`), in the same order as those blocks.
   * The Markdown renderer inserts each number at its paragraph's offset, so Markdown numbers the same paragraphs the
   * shared model numbers in every other format.
   */
  readonly paragraphStarts: readonly number[];
}

/** One `[^label]` token in a body: its normalised identifier and the raw span of the whole token. */
export interface NoteToken {
  readonly id: string;
  readonly from: number;
  readonly to: number;
}

/**
 * The end of a `[^label]` token that starts at `from`, past any escaped bracket or backslash: `[^a\]b]` is one token, so
 * a span that stopped at its first `]` would leave the rest of the label behind as text.
 */
function noteTokenEnd(body: string, from: number): number | undefined {
  if (!body.startsWith('[^', from)) return undefined;
  let at = from + 2;
  while (at < body.length) {
    const char = body[at];
    if (char === '\\') {
      at += 2;
      continue;
    }
    if (char === ']') return at + 1;
    if (char === '\n') return undefined;
    at += 1;
  }
  return undefined;
}

/**
 * Every footnote reference and definition of a body as raw token spans, so a renderer can give a note another label in
 * the source it writes. The spans come from the parse, so a `[^1]` inside a fenced block or a code span is never one, and
 * a `[^label with spaces]` the parse reads as a link reference is not a footnote here either — exactly as `parseProse`
 * reads them. A marker inside a note is a reference like any other, so it is reported too.
 */
export function noteTokensOf(body: string): { readonly references: readonly NoteToken[]; readonly definitions: readonly NoteToken[] } {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(body) as Root;
  const references: NoteToken[] = [];
  const definitions: NoteToken[] = [];
  const tokenOf = (node: { readonly position?: { readonly start?: { readonly offset?: number }; readonly end?: { readonly offset?: number } } | null; readonly identifier?: string }, definition: boolean): NoteToken | undefined => {
    const from = node.position?.start?.offset;
    if (typeof from !== 'number' || typeof node.identifier !== 'string') return undefined;
    // A reference's own position ends with its label; a definition's runs to the end of its text, so its label is measured.
    const parsedEnd = node.position?.end?.offset;
    const whole = !definition && typeof parsedEnd === 'number' && parsedEnd > from && body.startsWith('[^', from) && body[parsedEnd - 1] === ']';
    const to = whole ? parsedEnd : noteTokenEnd(body, from);
    return to === undefined ? undefined : { id: node.identifier, from, to };
  };
  const walk = (nodes: readonly Content[]): void => {
    for (const node of nodes) {
      if (node.type === 'footnoteReference') {
        const token = tokenOf(node as { position?: { start?: { offset?: number }; end?: { offset?: number } } | null; identifier?: string }, false);
        if (token !== undefined) references.push(token);
      } else if (node.type === 'footnoteDefinition') {
        const token = tokenOf(node as { position?: { start?: { offset?: number }; end?: { offset?: number } } | null; identifier?: string }, true);
        if (token !== undefined) definitions.push(token);
      }
      // Every node's children are read whatever the node is: a note may hold a marker of its own, and that marker moves
      // with the note it sits in.
      if ('children' in node) walk(node.children as readonly Content[]);
    }
  };
  walk(tree.children);
  return { references, definitions };
}

/**
 * The header row's cells of every GFM table in a body, taken from the same parse the prose model uses, so a one-column
 * table and an inline-marked cell read as they do in the body. Fenced code is code, never a table.
 */
export function tableHeadersOf(body: string): string[][] {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(body) as Root;
  const out: string[][] = [];
  const walk = (nodes: readonly Content[]): void => {
    for (const node of nodes) {
      if (node.type === 'table') {
        const header = (node as { children?: { children?: { children?: PhrasingContent[] }[] }[] }).children?.[0];
        if (header === undefined) continue;
        const cells = (header.children ?? []).map((cell) => phrasingText(cell.children ?? []).trim());
        if (cells.length > 0) out.push(cells);
      } else if ('children' in node) {
        walk(node.children as readonly Content[]);
      }
    }
  };
  walk(tree.children);
  return out;
}

function phrasingText(nodes: readonly PhrasingContent[]): string {
  return nodes
    .map((node) => {
      if ('value' in node && typeof (node as { value?: unknown }).value === 'string') return (node as unknown as { value: string }).value;
      if ('children' in node) return phrasingText((node as { children: PhrasingContent[] }).children);
      return '';
    })
    .join('');
}

/**
 * The label spans the scanner accepted in the raw body (crossref.ts), looked up by the raw offsets parseProse sees through
 * mdast positions: a `fig` label by where it starts, a trailing `tbl`, `clause` or `sec` label by where it ends. Attachment
 * is the scanner's decision, so the word and the code can never disagree about what a label is.
 */
interface ScannedLabels {
  readonly figs: ReadonlyMap<number, string>;
  readonly trailing: ReadonlyMap<number, { readonly name: string; readonly lineStart: number }>;
}

/** Raw body offsets of each text run's mdast node, so a run's marker can be matched to a scanned label's span. */
const runRaw = new WeakMap<Run, { readonly from: number; readonly to: number }>();

/**
 * The raw body offsets a run's text stands at, when the parse gave them and every slice since kept them: the run's text
 * is then the body's own characters, one for one, from `from` to `to`. `undefined` for anything else — a run that is not
 * the body's own text (inline code, a picture, a hard break, a footnote marker), one a later slice rebuilt without its
 * source, and one whose text is not as long as the span it came from. A renderer that must place something at an offset
 * of the body (the DOCX tracked changes) asks here, and writes the run as it stands when the answer is `undefined`.
 */
export function runSource(run: Run): { readonly from: number; readonly to: number } | undefined {
  const raw = runRaw.get(run);
  return raw !== undefined && raw.to - raw.from === run.text.length ? raw : undefined;
}

/** A copy of a run with its marks changed, keeping the body offsets its text stands at. */
export function markRun(run: Run, marks: Partial<Run>): Run {
  const copy = { ...run, ...marks };
  const raw = runRaw.get(run);
  if (raw !== undefined) runRaw.set(copy, raw);
  return copy;
}

function scannedLabelsOf(body: string): ScannedLabels {
  const figs = new Map<number, string>();
  const trailing = new Map<number, { readonly name: string; readonly lineStart: number }>();
  for (const label of labelsOfBody(body)) {
    if (label.kind === 'fig') figs.set(label.from, label.name);
    else trailing.set(label.to, { name: label.name, lineStart: body.lastIndexOf('\n', label.from - 1) + 1 });
  }
  return { figs, trailing };
}

/**
 * Parses one body (CommonMark + the GFM constructs the editor stores — front matter is the store's, already stripped)
 * into prose blocks and the body's footnotes.
 */
export function parseProse(body: string): ParsedProse {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(body) as Root;
  const definitions = definitionsOf(tree);
  const referenced = referencedNotesOf(tree);
  const notes = new Map<string, readonly ProseBlock[]>();
  const labels = scannedLabelsOf(body);
  const paragraphStarts: number[] = [];
  const blocks = blocksOf(tree.children, definitions, referenced, notes, labels, paragraphStarts);
  return { blocks, notes, paragraphStarts };
}

/** The identifiers every `footnoteReference` in the tree marks, so the definitions they name are collected as notes. */
function referencedNotesOf(tree: Root): ReadonlySet<string> {
  const found = new Set<string>();
  const definitions = new Map<string, readonly Content[]>();
  // A marker counts only where its text renders: the body, and each note the body reaches. A marker inside a
  // definition nothing marks stays literal with that definition, so the note it names stays literal too.
  const collect = (nodes: readonly Content[]): void => {
    for (const node of nodes) {
      if (node.type === 'footnoteReference') {
        found.add((node as { identifier: string }).identifier);
      } else if (node.type === 'footnoteDefinition') {
        const definition = node as { identifier: string; children: Content[] };
        definitions.set(definition.identifier, definition.children);
      } else if ('children' in node) {
        collect(node.children as readonly Content[]);
      }
    }
  };
  collect(tree.children);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [identifier, children] of definitions) {
      if (!found.has(identifier)) continue;
      const size = found.size;
      collect(children);
      if (found.size > size) grew = true;
    }
  }
  return found;
}

/** The reference definitions of a body by identifier: a reference-style picture takes its destination and title from one. */
type Definitions = ReadonlyMap<string, { readonly url: string; readonly title: string | null }>;

function definitionsOf(tree: Root): Definitions {
  const found = new Map<string, { url: string; title: string | null }>();
  const walk = (nodes: readonly Content[]): void => {
    for (const node of nodes) {
      if (node.type === 'definition') {
        // The first definition of a label wins, as CommonMark says.
        if (!found.has(node.identifier)) found.set(node.identifier, { url: node.url, title: node.title ?? null });
      } else if ('children' in node) {
        walk(node.children as readonly Content[]);
      }
    }
  };
  walk(tree.children);
  return found;
}

function blocksOf(
  nodes: readonly Content[],
  definitions: Definitions,
  referenced: ReadonlySet<string>,
  notes: Map<string, readonly ProseBlock[]>,
  labels: ScannedLabels,
  starts?: number[],
): ProseBlock[] {
  const out: ProseBlock[] = [];
  for (const [nodeIndex, node] of nodes.entries()) {
    switch (node.type) {
      case 'paragraph': {
        const runs = runsOf(node.children, {}, definitions, referenced);
        // A `Table: caption {#tbl:name}` line directly above a GFM table is that table's labelled caption (exporter.md §2).
        // A caption that follows prose without a blank line shares the paragraph node: split its line off the prose.
        const tableFollows = nodes[nodeIndex + 1]?.type === 'table';
        // Try the validated caption-line split first: a paragraph that opens with `Table:` prose and holds a second
        // `Table: … {#tbl:name}` line directly above the table keeps the preliminary prose as its own paragraph, and
        // whole-paragraph matching only applies when no caption line splits off.
        const split = tableFollows ? splitTableCaptionLine(runs, labels) : undefined;
        const caption = split === undefined && tableFollows ? tableCaptionOf(runs, labels) : undefined;
        const produced =
          split !== undefined
            ? [...paragraphBlocks(split.before, labels), split.caption]
            : caption !== undefined
              ? [caption]
              : paragraphBlocks(runs, labels);
        out.push(...produced);
        // A top-level paragraph the shared model numbers contributes its source offset, for the Markdown renderer.
        if (starts !== undefined && produced.some(isNumberedParagraph)) {
          const offset = node.position?.start.offset;
          if (offset !== undefined) starts.push(offset);
        }
        break;
      }
      case 'heading':
        out.push({ kind: 'heading', depth: node.depth, runs: dropTrailingLabel(runsOf(node.children, {}, definitions, referenced), labels) });
        break;
      case 'thematicBreak':
        out.push({ kind: 'break' });
        break;
      case 'blockquote':
        out.push({ kind: 'quote', blocks: blocksOf(node.children, definitions, referenced, notes, labels) });
        break;
      case 'list':
        out.push({
          kind: 'list',
          ordered: node.ordered === true,
          items: node.children.map((item) => blocksOf(item.children, definitions, referenced, notes, labels)),
        });
        break;
      case 'code':
        out.push({ kind: 'code', text: node.value });
        break;
      case 'table': {
        // The prose model has no table block, but a manuscript's GFM table still keeps its words: one row a paragraph,
        // its cells beside each other as they were written, and a cell's marks still marks. A row is not a prose
        // paragraph, so a numbered template never numbers it.
        for (const row of (node as { children: { children: { children: PhrasingContent[] }[] }[] }).children) {
          const runs: Run[] = [];
          row.children.forEach((cell, cellIndex) => {
            if (cellIndex > 0) runs.push({ text: ' | ' });
            runs.push(...runsOf(cell.children, {}, definitions, referenced));
          });
          out.push(...paragraphBlocks(runs, labels, false));
        }
        break;
      }
      case 'html':
        out.push({ kind: 'paragraph', runs: [{ text: node.value }], numbered: false });
        break;
      case 'footnoteDefinition': {
        const definition = node as { identifier: string; label?: string | null; children: Content[] };
        if (referenced.has(definition.identifier)) {
          notes.set(definition.identifier, blocksOf(definition.children, definitions, referenced, notes, labels));
        } else {
          // A definition nothing marks cannot be a note — no marker links to it — so it is written as the
          // `[^1]: …` text it is, the same shape the model gave before footnotes rendered.
          out.push({ kind: 'paragraph', runs: [{ text: unmarkedNoteText(definition) }], numbered: false });
        }
        break;
      }
      case 'definition':
        // A footnote's note written on one word (`[^1]: Marta.`) is a link definition to the CommonMark parse, as it
        // was before the GFM plugin could see it: kept as the text it is so the word is not dropped. Other
        // definitions carry no prose.
        if (isFootnoteLabel(node.label)) out.push({ kind: 'paragraph', runs: [{ text: footnoteDefinitionText(node) }], numbered: false });
        break;
      default:
        // Anything else a manuscript does not use carries no prose.
        break;
    }
  }
  return out;
}

/**
 * One paragraph's runs as blocks: a picture run becomes a `figure` block of its own, and the
 * text around it stays paragraphs, so an image inside a sentence is tolerated and exported as a
 * block figure (pictures.md §3). A paragraph that held only the image yields the figure alone.
 */
function paragraphBlocks(runs: readonly Run[], labels: ScannedLabels, numbered = true): ProseBlock[] {
  const out: ProseBlock[] = [];
  let paragraph: Run[] = [];
  let first = true;
  const flush = (): void => {
    if (paragraph.length > 0) {
      out.push({ kind: 'paragraph', runs: paragraph, ...(numbered && first ? {} : { numbered: false as const }) });
      first = false;
    }
    paragraph = [];
  };
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index];
    if (run === undefined) continue;
    if (run.image !== undefined) {
      flush();
      // A label written directly after the image (`{#fig:map}`) belongs to the figure and is not printed — when the
      // scanner accepted it there. One followed by prose (`{#fig:map} for details`, `{#fig:map}。`) gives the figure
      // its label and leaves the prose.
      const next = runs[index + 1];
      const label = figureLabelOf(next, labels);
      let remainder: Run | undefined;
      if (label !== undefined && next !== undefined) {
        remainder = afterFigureLabel(next);
        index += 1;
      }
      out.push({ kind: 'figure', image: run.image, ...(label === undefined ? {} : { label }) });
      if (remainder !== undefined) paragraph.push(remainder);
    } else {
      paragraph.push(run);
    }
  }
  flush();
  return out;
}

/** The figure label that opens the run directly after an image, when the scanner accepted that raw span as one. */
function figureLabelOf(run: Run | undefined, labels: ScannedLabels): string | undefined {
  if (run === undefined || run.code === true || run.br === true || run.noteId !== undefined || run.image !== undefined) return undefined;
  const match = /^(\s*)\{#(fig:[A-Za-z0-9][A-Za-z0-9_-]*)\}/.exec(run.text);
  if (match === null) return undefined;
  const raw = runRaw.get(run);
  if (raw === undefined) return undefined;
  return labels.figs.get(raw.from + (match[1]?.length ?? 0)) === match[2] ? match[2] : undefined;
}

/** What is left of a run after the figure label that opened it: the prose that followed the label, or nothing. */
function afterFigureLabel(run: Run): Run | undefined {
  const match = /^\s*\{#fig:[A-Za-z0-9][A-Za-z0-9_-]*\}/.exec(run.text);
  if (match === null) return undefined;
  const rest = run.text.slice(match[0].length).replace(/^\s+/, '');
  return rest === '' ? undefined : { ...run, text: rest };
}

/** The scanner label whose raw span ends at the marker ending inside this run, or undefined. */
function scannedTrailingLabel(run: Run, markerEndInRun: number, labels: ScannedLabels): string | undefined {
  const raw = runRaw.get(run);
  if (raw === undefined) return undefined;
  return labels.trailing.get(raw.to - (run.text.length - markerEndInRun))?.name;
}

/**
 * A heading's runs without the label attribute that closes them, when the scanner accepted that raw span as a `clause` or
 * `sec` label. Code and escaped literal examples stay as they were written.
 */
function dropTrailingLabel(runs: readonly Run[], labels: ScannedLabels): Run[] {
  const out = [...runs];
  for (let index = out.length - 1; index >= 0; index -= 1) {
    const run = out[index];
    if (run === undefined) continue;
    if (run.code === true) return out;
    const match = /^(.*?)\s*(\{#((?:clause|sec):[A-Za-z0-9][A-Za-z0-9_-]*)\})\s*$/.exec(run.text);
    if (match !== null) {
      const markerStart = run.text.lastIndexOf('{#');
      const markerEnd = run.text.indexOf('}', markerStart) + 1;
      if (scannedTrailingLabel(run, markerEnd, labels) !== match[3]) return out;
      const text = (match[1] ?? '').trimEnd();
      if (text === '') out.splice(index, 1);
      else out[index] = { ...run, text };
      return out;
    }
    if (run.text.trim() !== '' || run.br === true || run.image !== undefined || run.noteId !== undefined) return out;
  }
  return out;
}

/**
 * The table-caption paragraph `Table: caption {#tbl:name}`: its runs are the caption alone, its `label` is the name. The
 * scanner must have accepted that raw span as a `tbl` label, so a code or escaped example leaves the paragraph as it was.
 * A footnote marker or hard break anywhere in the caption or its trailing whitespace stays.
 */
function tableCaptionOf(runs: readonly Run[], labels: ScannedLabels): ProseBlock | undefined {
  const plain = runs.map((run) => run.text).join('');
  const match = /^(\s*Table:[ \t]*)([\s\S]*?)\s*\{#(tbl:[A-Za-z0-9][A-Za-z0-9_-]*)\}\s*$/.exec(plain);
  if (match === null) return undefined;
  const prefix = match[1] ?? '';
  const caption = match[2] ?? '';
  const label = match[3] ?? '';
  const attrStart = plain.lastIndexOf('{#');
  const attrEnd = attrStart + `{#${label}}`.length;
  let walk = 0;
  let markerRun: Run | undefined;
  let markerEndInRun = 0;
  for (const run of runs) {
    const start = walk;
    const end = start + run.text.length;
    walk = end;
    if (end > attrStart && start < attrEnd && run.code === true) return undefined;
    if (markerRun === undefined && run.text.length > 0 && attrEnd >= start && attrEnd <= end) {
      markerRun = run;
      markerEndInRun = attrEnd - start;
    }
  }
  if (markerRun === undefined || scannedTrailingLabel(markerRun, markerEndInRun, labels) !== label) return undefined;
  const captionStart = prefix.length;
  const captionEnd = captionStart + caption.length;
  const captionFloor = prefix.trimEnd().length;
  const out: Run[] = [];
  let at = 0;
  for (const run of runs) {
    const len = run.text.length;
    if (len === 0) {
      // A zero-width run with meaning (a footnote marker, a hard break, an image) inside the caption or its trailing
      // whitespace before the attribute stays.
      if ((run.br === true || run.noteId !== undefined || run.image !== undefined) && at >= captionFloor && at <= attrStart) {
        out.push({ ...run, text: '' });
      }
      continue;
    }
    const start = Math.max(captionStart, at);
    const end = Math.min(captionEnd, at + len);
    if (end > start) out.push({ ...run, text: run.text.slice(start - at, end - at) });
    at += len;
  }
  return { kind: 'paragraph', runs: out, label, numbered: false };
}


/**
 * A table caption written directly under prose without a blank line shares the prose's paragraph node. When the scanner
 * accepted a trailing `tbl` label on a later line of that paragraph, split the runs at the start of the label's source
 * line: the runs before it are ordinary prose, the runs from its line are the caption the table above it numbers.
 */
function splitTableCaptionLine(
  runs: readonly Run[],
  labels: ScannedLabels,
): { readonly before: Run[]; readonly caption: ProseBlock } | undefined {
  for (const [runIndex, run] of runs.entries()) {
    const len = run.text.length;
    if (len > 0) {
      const marker = /\{#(tbl:[A-Za-z0-9][A-Za-z0-9_-]*)\}/g;
      for (let match = marker.exec(run.text); match !== null; match = marker.exec(run.text)) {
        if (scannedTrailingLabel(run, match.index + match[0].length, labels) !== match[1]) continue;
        // The nearest separator before the marker starts the caption line: a newline inside a text run (a soft break)
        // or a zero-width `break` run (a hard break, which carries no newline in its text).
        let beforeEnd = -1;
        let captionStart = -1;
        let breakIndex = -1;
        let cursor = 0;
        for (let index = 0; index <= runIndex; index += 1) {
          const item = runs[index];
          if (item === undefined) continue;
          if (item.br === true) {
            beforeEnd = cursor;
            captionStart = cursor;
            breakIndex = index;
            continue;
          }
          const limit = index === runIndex ? Math.min(item.text.length, match.index) : item.text.length;
          const newline = item.text.slice(0, limit).lastIndexOf('\n');
          if (newline >= 0) {
            beforeEnd = cursor + newline;
            captionStart = cursor + newline + 1;
            breakIndex = -1;
          }
          cursor += item.text.length;
        }
        if (captionStart < 0) continue;
        const before: Run[] = [];
        const captionRuns: Run[] = [];
        cursor = 0;
        for (const [index, item] of runs.entries()) {
          const itemLen = item.text.length;
          const itemStart = cursor;
          const itemEnd = cursor + itemLen;
          cursor = itemEnd;
          if (index === breakIndex) continue;
          if (itemLen === 0) {
            // A zero-width run before the separator (a footnote marker closing the prose line) stays with the prose; one
            // at or after it (a marker inside the caption) belongs to the caption.
            const inProse = breakIndex >= 0 ? index < breakIndex : itemStart < captionStart;
            if (inProse) before.push(item);
            else captionRuns.push(item);
            continue;
          }
          if (itemStart < beforeEnd) {
            const piece = item.text.slice(0, Math.min(itemEnd, beforeEnd) - itemStart);
            if (piece.length > 0) {
              const beforeRun: Run = { ...item, text: piece };
              const raw = runRaw.get(item);
              if (raw !== undefined) runRaw.set(beforeRun, { from: raw.from, to: raw.from + piece.length });
              before.push(beforeRun);
            }
          }
          if (itemEnd > captionStart) {
            const sliceStart = Math.max(itemStart, captionStart);
            const piece = item.text.slice(sliceStart - itemStart);
            if (piece.length > 0) {
              const captionRun: Run = { ...item, text: piece };
              const raw = runRaw.get(item);
              if (raw !== undefined) runRaw.set(captionRun, { from: raw.from + (sliceStart - itemStart), to: raw.to });
              captionRuns.push(captionRun);
            }
          }
        }
        const caption = tableCaptionOf(captionRuns, labels);
        if (caption === undefined) continue;
        return { before, caption };
      }
    }
  }
  return undefined;
}

/**
 * The one definition of a numbered paragraph every format shares (exporter.md §2, Export templates): a top-level prose
 * paragraph of a scene body. A table row, raw HTML, an unreferenced footnote definition, a footnote's own text and the
 * piece of a paragraph split around an inline image keep their text as paragraphs but are not numbered and do not
 * advance the count.
 */
export function isNumberedParagraph(block: ProseBlock): block is Extract<ProseBlock, { kind: 'paragraph' }> {
  return block.kind === 'paragraph' && block.numbered !== false;
}

/** A label written `^…`: GFM's footnote spelling, which CommonMark reads as a link label. */
function isFootnoteLabel(label: string | null | undefined): boolean {
  return typeof label === 'string' && label.startsWith('^');
}

/**
 * A footnote note CommonMark read as a link definition, rebuilt as a `[label]: url "title"` line from what the parse kept:
 * the note's words, though not necessarily the exact spacing or quoting it was written with.
 */
function footnoteDefinitionText(node: { label?: string | null; url: string; title?: string | null }): string {
  const title = node.title === null || node.title === undefined ? '' : ` "${node.title}"`;
  return `[${node.label ?? ''}]: ${node.url}${title}`;
}

/** An unmarked note as its written line, `[^label]: the note` — multi-paragraph notes keep their words, one space apart. */
function unmarkedNoteText(definition: { label?: string | null; children: readonly Content[] }): string {
  const text = definition.children.map((block) => plainBlocks([block])).join(' ');
  return `[^${definition.label ?? ''}]:${text === '' ? '' : ` ${text}`}`;
}

/** The plain text of a small block list — words only, for rebuilding an unmarked note's line. */
function plainBlocks(blocks: readonly Content[]): string {
  const walk = (nodes: readonly { type: string; value?: string; children?: readonly unknown[] }[]): string[] =>
    nodes.flatMap((node) => {
      if (node.type === 'text' || node.type === 'inlineCode') return [node.value ?? ''];
      if (node.type === 'footnoteReference') return [`[^${(node as { label?: string }).label ?? ''}]`];
      if (node.type === 'image') {
        // The note's words include the picture's: `![alt](url "title")`, as the definition was written.
        const image = node as { alt?: string | null; url?: string; title?: string | null };
        return [`![${image.alt ?? ''}](${image.url ?? ''}${image.title === null || image.title === undefined || image.title === '' ? '' : ` "${image.title}"`})`];
      }
      if (node.type === 'imageReference') {
        const image = node as { alt?: string | null; label?: string | null; identifier?: string };
        return [`![${image.alt ?? ''}][${image.label ?? image.identifier ?? ''}]`];
      }
      return walk((node.children ?? []) as readonly { type: string; value?: string; children?: readonly unknown[] }[]);
    });
  return walk(blocks as readonly { type: string; value?: string; children?: readonly unknown[] }[]).join('');
}

interface Marks {
  readonly em?: boolean;
  readonly strong?: boolean;
  readonly href?: string;
}

function runsOf(nodes: readonly PhrasingContent[], marks: Marks, definitions: Definitions, referenced: ReadonlySet<string>): Run[] {
  const out: Run[] = [];
  for (const node of nodes) {
    switch (node.type) {
      case 'text': {
        const run: Run = { text: node.value, ...marks };
        const position = node.position;
        if (position?.start.offset !== undefined && position.end.offset !== undefined) {
          runRaw.set(run, { from: position.start.offset, to: position.end.offset });
        }
        out.push(run);
        break;
      }
      case 'emphasis':
        out.push(...runsOf(node.children, { ...marks, em: true }, definitions, referenced));
        break;
      case 'strong':
        out.push(...runsOf(node.children, { ...marks, strong: true }, definitions, referenced));
        break;
      case 'delete':
        // GFM's strikethrough is a mark the prose model does not carry; its words are still prose.
        out.push(...runsOf(node.children, marks, definitions, referenced));
        break;
      case 'inlineCode':
        out.push({ text: node.value, ...marks, code: true });
        break;
      case 'break':
        out.push({ text: '', br: true });
        break;
      case 'link':
        out.push(...runsOf(node.children, { ...marks, href: safeHref(node.url) }, definitions, referenced));
        break;
      case 'image':
        out.push({ text: node.alt ?? '', image: { url: node.url, alt: node.alt ?? '', title: node.title ?? null }, ...marks });
        break;
      case 'imageReference': {
        const target = definitions.get(node.identifier);
        const alt = node.alt ?? '';
        out.push(
          target === undefined
            ? { text: alt, ...marks }
            : { text: alt, image: { url: target.url, alt, title: target.title }, ...marks },
        );
        break;
      }
      case 'footnoteReference': {
        const marker = node as { identifier: string; label?: string | null };
        if (referenced.has(marker.identifier)) {
          out.push({ text: '', noteId: marker.identifier, ...marks });
        } else {
          // A marker no definition names is not a footnote in GFM: it stays the text it is.
          out.push({ text: `[${marker.label ?? `^${marker.identifier}`}]`, ...marks });
        }
        break;
      }
      case 'html':
        out.push({ text: node.value, ...marks });
        break;
      case 'linkReference':
        // A footnote marker (`[^1]`) that CommonMark read as a link reference — one-word notes parse as link
        // definitions, not footnoteDefinitions: always kept as its text, whatever it resolves to (see `definition`).
        if (isFootnoteLabel(node.label)) {
          out.push({ text: '[', ...marks }, ...runsOf(node.children, marks, definitions, referenced), { text: ']', ...marks });
        }
        break;
      default:
        break;
    }
  }
  return out;
}

/** A link target a book may carry: http(s) and mailto only. Anything else keeps its text and loses its target. */
export function safeHref(url: string): string | undefined {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url.trim());
  if (scheme === null) return undefined;
  return /^(https?|mailto)$/i.test(scheme[1] ?? '') ? url : undefined;
}

/**
 * The marker a run's `noteId` is written as in plain text — `[1]` for the first note met, as TXT needs. The renderer
 * keeps the numbering: it hands in a function that answers each identifier with its marker, so a paragraph's marker
 * and the note it names agree.
 */
export type NoteMarker = (noteId: string) => string;

/** The plain text of a run list: marks dropped, hard breaks as newlines, note markers through `marker` when given. */
export function plainRuns(runs: readonly Run[], marker?: NoteMarker): string {
  return runs.map((run) => (run.br === true ? '\n' : run.noteId !== undefined ? (marker?.(run.noteId) ?? '') : run.text)).join('');
}

/**
 * Plain text for the TXT renderer: paragraphs separated by a blank line, a
 * thematic break as `separator`, lists as `- ` or `1. ` lines, code as written.
 * Emphasis markers are gone; the words are what a plain-text reader needs.
 *
 * A figure becomes the `[Picture: caption]` line when `pictures` is `placeholder`
 * (the default), and nothing when it is `drop` (pictures.md §4): the caption is the
 * decoded placement caption, or the alt text when the placement has no caption.
 */
export function plainProse(
  blocks: readonly ProseBlock[],
  separator: string,
  pictures: 'placeholder' | 'drop' = 'placeholder',
  marker?: NoteMarker,
  lead?: (ordinal: number) => string | undefined,
): string {
  const paragraphs: string[] = [];
  let ordinal = 0;
  for (const block of blocks) {
    switch (block.kind) {
      case 'paragraph': {
        const text = plainRuns(block.runs, marker);
        const number = lead !== undefined && isNumberedParagraph(block) ? lead(++ordinal) : undefined;
        paragraphs.push(number === undefined ? text : `${number} ${text}`);
        break;
      }
      case 'heading':
        paragraphs.push(plainRuns(block.runs, marker));
        break;
      case 'break':
        paragraphs.push(separator);
        break;
      case 'figure': {
        if (pictures === 'placeholder') {
          const caption = placementCaptionOf(block.image.title);
          paragraphs.push(`[Picture: ${caption !== '' ? caption : block.image.alt}]`);
        }
        break;
      }
      case 'quote':
        paragraphs.push(plainProse(block.blocks, separator, pictures, marker));
        break;
      case 'list':
        paragraphs.push(
          block.items
            .map((item, index) => `${block.ordered ? `${index + 1}.` : '-'} ${plainProse(item, separator, pictures, marker)}`)
            .join('\n'),
        );
        break;
      case 'code':
        paragraphs.push(block.text);
        break;
    }
  }
  return paragraphs.filter((paragraph) => paragraph.length > 0).join('\n\n');
}
