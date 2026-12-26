/**
 * Cross-references, numbered captions and lists of figures and tables at compile — [exporter.md §2](../../../docs/architecture/exporter.md).
 *
 * The label and reference syntax is read by `@caotang/coherence/crossref`, the one scanner the coherence check
 * `reference.unresolved` reads too. This module is the compile's half: it numbers every label in document order
 * (figures and tables 1, 2, 3 …; a clause or section heading `<chapter>.<n>`, counting labelled headings inside a
 * chapter), rewrites every body once for the whole compile, and hands the renderers a plan to format captions with.
 *
 * Two rewrite shapes, by format:
 *
 * - **DOCX keeps the labels in the body.** `parseProse` strips the attribute and tags the figure or table caption with the
 *   label, and the DOCX renderer writes the number as a `SEQ` field and the lists as `TOC \\c` fields (Word's own
 *   numbering and index), so the numbers follow Word's rules rather than a frozen count.
 * - **Every other prose format resolves the label into the text.** A labelled figure's caption becomes
 *   `Figure 3: <caption>` in its placement title, a table's caption line becomes `Table 2: <caption>`, and the label
 *   attribute is removed, so the Markdown, plain text, EPUB and prose PDF renderers write the number without knowing
 *   the syntax exists.
 *
 * A reference is `@kind:name` and resolves to the label's display text in every format. A reference naming no label
 * is left as written and named in the compile log's notes — nothing here refuses a compile (the citations rule).
 */

import { decodePlacementTitle } from '@caotang/pictures';
import { labelsOfBody, referencesOfBody, type CrossRefKind } from '@caotang/coherence/crossref';

import type { Boilerplate } from './boilerplate.js';
import type { FlatBlock } from './types.js';

/** One label of a compile, numbered and ready to print. */
export interface CrossRefEntry {
  /** `kind:local`, e.g. `fig:map`. */
  readonly name: string;
  readonly kind: CrossRefKind;
  /** The word the caption or heading is numbered under: `Figure`, `Table`, `Clause`, `Section`, in the project language. */
  readonly word: string;
  /** The sequence number: a figure's or table's count, or a clause's ordinal inside its chapter (0 when it sits under no chapter). */
  readonly number: number;
  /** What a reference resolves to and a list line begins with: `Figure 3`, `Clause 14.2`. */
  readonly display: string;
  /** The figure's or table's caption, or the heading's title; empty when it has none. */
  readonly title: string;
}

/** One line of a list of figures or tables. */
export interface CrossRefListEntry {
  readonly display: string;
  readonly title: string;
}

/** A list of figures or of tables: its heading, the DOCX field identifier (the word the SEQ fields carry), and its lines. */
export interface CrossRefList {
  readonly heading: string;
  readonly field: string;
  readonly entries: readonly CrossRefListEntry[];
}

/** What this compile's cross-references produced: the labels by name, and the two lists. */
export interface CrossRefPlan {
  readonly items: ReadonlyMap<string, CrossRefEntry>;
  readonly figures: CrossRefList;
  readonly tables: CrossRefList;
}

export interface CrossRefRequest {
  readonly blocks: readonly FlatBlock[];
  readonly words: Boilerplate;
  /** True for DOCX, whose renderer numbers captions with SEQ fields from the labels the bodies keep. */
  readonly keepsLabels: boolean;
}

export interface CrossRefResult {
  /** Each rewritten scene body, by document id; a scene absent is written as it stands. */
  readonly bodies: ReadonlyMap<string, string>;
  readonly plan: CrossRefPlan;
  readonly notes: readonly string[];
  /** Whether the blocks wrote any label or reference at all. False means every body is byte for byte its own. */
  readonly used: boolean;
}

interface Edit {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

/** The line an offset is on, without its newline. */
function lineRange(body: string, offset: number): { readonly start: number; readonly end: number } {
  const start = body.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
  const newline = body.indexOf('\n', offset);
  let end = newline < 0 ? body.length : newline;
  if (end > start && body[end - 1] === '\r') end -= 1;
  return { start, end };
}

/**
 * The label attribute's span, with the whitespace that separates it from the line's end when nothing follows it. `floor`
 * stops the backward sweep, so an edit that ends at the floor (a `Table:` marker rewritten in place) cannot overlap.
 */
function attributeSpan(body: string, from: number, to: number, floor = 0): { readonly from: number; readonly to: number } {
  const { start, end } = lineRange(body, from);
  let a = from;
  let b = to;
  if (body.slice(b, end).trim() === '') {
    b = end;
    while (a > Math.max(start, floor) && (body[a - 1] === ' ' || body[a - 1] === '\t')) a -= 1;
  }
  return { from: a, to: b };
}

function escapedAt(text: string, index: number): boolean {
  let slashes = 0;
  while (index - 1 - slashes >= 0 && text[index - 1 - slashes] === '\\') slashes += 1;
  return slashes % 2 === 1;
}

interface FigureShape {
  /** The `)` that closes the image construct, where a title-less caption is added. */
  readonly closeParen: number;
  readonly titleFrom?: number;
  readonly titleTo?: number;
  readonly caption: string;
}

/** The image construct a figure label follows on its line, or none when the label is not after an image. */
function figureShapeOf(body: string, labelFrom: number): FigureShape | undefined {
  const { start } = lineRange(body, labelFrom);
  const before = body.slice(start, labelFrom);
  const match = /!\[([^\]]*)\]\(([^)\s]+)(\s+"((?:[^"\\]|\\.)*)")?\)\s*$/.exec(before);
  if (match === null) return undefined;
  const closeParen = start + before.lastIndexOf(')');
  if (match[4] === undefined) return { closeParen, caption: (match[1] ?? '').trim() };
  // Every index here is into the body (absolute), not into the line, so it lines up with the label's offsets.
  const closingQuote = closeParen - 1;
  let open = closingQuote - 1;
  while (open >= start && !(body[open] === '"' && !escapedAt(body, open))) open -= 1;
  if (open < start) return undefined;
  const raw = body.slice(open + 1, closingQuote);
  const decoded = decodePlacementTitle(raw);
  return { closeParen, titleFrom: open + 1, titleTo: closingQuote, caption: decoded.kind === 'placement' ? decoded.caption : decoded.raw };
}

interface TableShape {
  /** Where the line's own whitespace ends, the start of `Table:`. */
  readonly start: number;
  /** Where the `Table:` marker and the whitespace after it end, the start of the caption text. */
  readonly prefixEnd: number;
  readonly caption: string;
}

/** The `Table: caption` line a table label closes, or none when the label is not on one. */
function tableShapeOf(body: string, labelFrom: number): TableShape | undefined {
  const { start } = lineRange(body, labelFrom);
  const before = body.slice(start, labelFrom);
  const match = /^(\s*)Table:([ \t]*)([\s\S]*?)\s*$/.exec(before);
  if (match === null) return undefined;
  const leading = match[1] ?? '';
  const spaces = match[2] ?? '';
  return {
    start: start + leading.length,
    prefixEnd: start + leading.length + 'Table:'.length + spaces.length,
    caption: match[3] ?? '',
  };
}

interface HeadingShape {
  /** Where the heading's title begins, after the `#`s and their whitespace. */
  readonly insertAt: number;
  readonly title: string;
}

/** The heading a clause or section label closes, or none when the label is not on a heading line. */
function headingShapeOf(body: string, labelFrom: number): HeadingShape | undefined {
  const { start } = lineRange(body, labelFrom);
  const before = body.slice(start, labelFrom);
  const match = /^(\s{0,3})(#{1,6})([ \t]+)/.exec(before);
  if (match === null) return undefined;
  return { insertAt: start + match[0].length, title: before.slice(match[0].length).trim() };
}

/**
 * Numbers every label of the compile and rewrites the bodies' references (and, when the format does not keep labels,
 * the captions). The two passes are separate so a reference resolves to a label written later in the book, like a
 * figure first mentioned in the introduction.
 */
export function resolveCrossReferences(request: CrossRefRequest): CrossRefResult {
  const { blocks, words, keepsLabels } = request;
  const items = new Map<string, CrossRefEntry>();
  const figureEntries: CrossRefListEntry[] = [];
  const tableEntries: CrossRefListEntry[] = [];
  const notes: string[] = [];
  const edits = new Map<string, Edit[]>();
  const scenes: { readonly docId: string; readonly title: string; readonly body: string }[] = [];
  const editList = (docId: string): Edit[] => {
    let list = edits.get(docId);
    if (list === undefined) edits.set(docId, (list = []));
    return list;
  };
  const register = (name: string, entry: CrossRefEntry): void => {
    if (items.has(name)) {
      notes.push(`cross-reference: the label {#${name}} is written more than once in this compile, so references to it use the first one`);
      return;
    }
    items.set(name, entry);
  };
  let used = false;
  let chapter = 0;
  let figures = 0;
  let tables = 0;
  let clauses = 0;
  /** A title-less figure's synthesised caption, held back until every label is known so its alt text's references resolve. */
  const pendingCaptions: { readonly docId: string; readonly at: number; readonly entry: CrossRefEntry }[] = [];

  for (const block of blocks) {
    if (block.kind === 'chapter') {
      // A part is not a chapter: a clause heading in a scene filed directly under it (or under the manuscript) takes
      // `0.n`, as exporter.md §2 says. A chapter resets the clause count and takes its own number.
      chapter = block.part === true ? 0 : block.number;
      clauses = 0;
      continue;
    }
    if (block.kind !== 'scene') continue;
    scenes.push({ docId: block.docId, title: block.title, body: block.body });
    const labels = labelsOfBody(block.body);
    if (labels.length > 0) used = true;
    for (const label of labels) {
      if (label.kind === 'fig') {
        figures += 1;
        const shape = figureShapeOf(block.body, label.from);
        const entry: CrossRefEntry = {
          name: label.name,
          kind: label.kind,
          word: words.figure,
          number: figures,
          display: `${words.figure} ${figures}`,
          title: shape?.caption ?? '',
        };
        register(label.name, entry);
        figureEntries.push({ display: entry.display, title: entry.title });
        if (!keepsLabels) {
          const span = attributeSpan(block.body, label.from, label.to);
          editList(block.docId).push({ from: span.from, to: span.to, text: '' });
          if (shape !== undefined) {
            if (shape.titleFrom !== undefined) {
              editList(block.docId).push({ from: shape.titleFrom, to: shape.titleFrom, text: `${entry.display}: ` });
            } else {
              // No title slot: the caption is the number and the alt text, the caption the list prints. It is spliced in
              // after the reference pass, so a reference written in the alt text resolves there too.
              pendingCaptions.push({ docId: block.docId, at: shape.closeParen, entry });
            }
          }
        }
      } else if (label.kind === 'tbl') {
        tables += 1;
        const shape = tableShapeOf(block.body, label.from);
        const entry: CrossRefEntry = {
          name: label.name,
          kind: label.kind,
          word: words.table,
          number: tables,
          display: `${words.table} ${tables}`,
          title: shape?.caption ?? '',
        };
        register(label.name, entry);
        tableEntries.push({ display: entry.display, title: entry.title });
        if (!keepsLabels) {
          const span = attributeSpan(block.body, label.from, label.to, shape?.prefixEnd ?? 0);
          if (shape !== undefined) {
            // Two edits that do not overlap: the `Table:` marker becomes `Table N:` (or `Table N` for an empty caption), the
            // trailing attribute goes, and the caption between them is left for the reference pass to rewrite in place.
            editList(block.docId).push({
              from: shape.start,
              to: shape.prefixEnd,
              text: shape.caption === '' ? entry.display : `${entry.display}: `,
            });
          }
          editList(block.docId).push({ from: span.from, to: span.to, text: '' });
        }
      } else {
        clauses += 1;
        const shape = headingShapeOf(block.body, label.from);
        const word = label.kind === 'clause' ? words.clause : words.section;
        const numberText = `${chapter}.${clauses}`;
        const entry: CrossRefEntry = {
          name: label.name,
          kind: label.kind,
          word,
          number: clauses,
          display: `${word} ${numberText}`,
          title: shape?.title ?? '',
        };
        register(label.name, entry);
        const span = attributeSpan(block.body, label.from, label.to);
        editList(block.docId).push({ from: span.from, to: span.to, text: '' });
        if (shape !== undefined) editList(block.docId).push({ from: shape.insertAt, to: shape.insertAt, text: `${numberText} ` });
      }
    }
  }

  for (const scene of scenes) {
    for (const reference of referencesOfBody(scene.body)) {
      if (!used) used = true;
      const entry = items.get(reference.name);
      if (entry === undefined) {
        notes.push(`cross-reference: "${reference.written}" in "${scene.title}" names no label in this compile, so it is written as it stands`);
        continue;
      }
      editList(scene.docId).push({ from: reference.from, to: reference.to, text: entry.display });
    }
  }

  // A caption or an alt text is prose too: a reference written inside one resolves to the same display text, after every
  // label of the compile is known — a caption may point at a label written later in the book.
  const titleWithReferences = (title: string): string => {
    const refs = referencesOfBody(title);
    if (refs.length === 0) return title;
    let out = title;
    for (const reference of [...refs].sort((a, b) => b.from - a.from)) {
      const entry = items.get(reference.name);
      if (entry !== undefined) out = out.slice(0, reference.from) + entry.display + out.slice(reference.to);
    }
    return out;
  };

  // A title-less figure's synthesised caption: the number and the alt text with its references resolved, as the list prints it.
  for (const pending of pendingCaptions) {
    const resolved = titleWithReferences(pending.entry.title);
    const caption = resolved === '' ? pending.entry.display : `${pending.entry.display}: ${resolved}`;
    editList(pending.docId).push({ from: pending.at, to: pending.at, text: ` "${caption.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` });
  }

  const bodies = new Map<string, string>();
  for (const [docId, list] of edits) {
    if (list.length === 0) continue;
    const scene = scenes.find((candidate) => candidate.docId === docId);
    if (scene === undefined) continue;
    let text = scene.body;
    let floor = text.length + 1;
    // The wider edit goes first when two start at the same offset: a reference at the very start of a caption or heading
    // title is replaced before the zero-width number or prefix insert beside it (the insert then lands ahead of it).
    for (const edit of [...list].sort((a, b) => b.from - a.from || b.to - a.to)) {
      // Two edits never overlap; one that would (a label inside another construct) is left out rather than corrupting the body.
      if (edit.to > floor) continue;
      text = text.slice(0, edit.from) + edit.text + text.slice(edit.to);
      floor = edit.from;
    }
    if (text !== scene.body) bodies.set(docId, text);
  }

  const resolvedItems = new Map<string, CrossRefEntry>();
  for (const [name, item] of items) resolvedItems.set(name, { ...item, title: titleWithReferences(item.title) });
  return {
    bodies,
    notes,
    used,
    plan: {
      items: resolvedItems,
      figures: {
        heading: words.listOfFigures,
        field: words.figure,
        entries: figureEntries.map((entry) => ({ ...entry, title: titleWithReferences(entry.title) })),
      },
      tables: {
        heading: words.listOfTables,
        field: words.table,
        entries: tableEntries.map((entry) => ({ ...entry, title: titleWithReferences(entry.title) })),
      },
    },
  };
}
