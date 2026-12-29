/**
 * The manuscript's flow for the prose PDF (exporter.md §3): the grid (`PROSE_LAYOUT`), footnote numbering and
 * marker tokens, line wrapping of the parsed prose blocks, the footnote lines, and the line analysis the compile
 * log is built from. `render-prose-pdf.ts` paginates these flows, loads the fonts and hands the pages to
 * `@caotang/screenplay`'s `drawPdf`. Everything here is pure and synchronous, so the plan knows the page count
 * before a font is loaded.
 */

import {
  countMarks,
  emojiFontMaps,
  emojiPrint,
  fallbackCovers,
  firstCodePoint,
  hasRtlScript,
  indicFontMaps,
  indicFontPrints,
  isBidiControl,
  isEmojiCluster,
  rtlFontPrints,
  rtlScriptOf,
  isRtlMark,
  type RtlScript,
  type ShapedScript,
} from '@caotang/pdf-fonts';
import { paragraphDirection, type Direction } from '@caotang/pdf-fonts/bidi';
import {
  breakPieces,
  isPrintable,
  splitColumns,
  textColumns,
  textUnits,
  type LayoutLine,
} from '@caotang/screenplay';
import type { FlatBlock, LineTag } from '@caotang/screenplay';
import { placementCaptionOf } from '@caotang/pictures';

import { generatedChapterHeading } from './boilerplate.js';
import { isNumberedParagraph, parseProse, type ParsedProse, type ProseBlock, type Run } from './prose.js';
import { boilerplateOf, outlineOf, type RenderInput } from './render-input.js';
import { matterEntries, matterHeading, matterText, signatureLineText, type MatterBlock } from './matter.js';

/**
 * The manuscript grid. The text block is 468 points wide — Letter's page less its one-inch
 * margins, which on A4 leaves the right margin the geometry gives — at 7.2 points a column of
 * Courier; 27 rows at a 24-point double space; footnotes at the 12-point single space the
 * screenplay's lines take.
 */
export const PROSE_LAYOUT = Object.freeze({
  columns: 65,
  rows: 27,
  charWidth: 7.2,
  marginLeft: 72,
  marginTop: 72,
  leading: 24,
  noteLeading: 12,
  /** Baseline of the page number, half an inch from the top edge, as the screenplay PDF's is. */
  headerY: 54,
  /** A chapter's heading sits on row 6 — a third of the way down, the manuscript convention. */
  chapterRow: 6,
});

export const BODY_BASELINE = 10;

/** A wrapped line before it has a page: its columns, whether it is centred, and the notes it marks. */
export interface FlowLine {
  readonly kind: 'line';
  readonly text: string;
  /** The left column; a centred or right-aligned line carries 0 and takes its column from its text at draw. */
  readonly col: number;
  readonly centred?: true;
  /** The paragraph is right to left: the line is drawn from its right edge, as the screenplay's `rtl` lines are. */
  readonly rtl?: true;
  /** The footnote numbers this line's text marks, in order. */
  readonly notes: readonly number[];
  /** A footnote-area line, placed at the page's foot in the footnote pass — never a body row. */
  readonly foot?: true;
  /** The structure role the line takes when the file is written tagged (PDF/A). Absent: an artifact. */
  readonly tag?: LineTag;
}

export type Flow = FlowLine | { readonly kind: 'blank' } | { readonly kind: 'page' };

/** One word of a paragraph, with the footnote numbers glued to it, or a hard line break. */
interface Token {
  readonly text: string;
  readonly notes: readonly number[];
  readonly br?: true;
}

/**
 * The note calls a compile has numbered. A marker's number is fixed by the order it first
 * appears in the text, and `byId` scopes an identifier to the scene's own `notes` map — two
 * scenes may both write `[^1]`, as the plain-text export's `numbered` map allows.
 */
export interface NoteBook {
  readonly byId: Map<ParsedProse['notes'], Map<string, number>>;
  /** Number → the note, indexed by number - 1. `defs` is the scene's `notes` map the note's own markers read. */
  readonly bodies: { readonly blocks: readonly ProseBlock[]; readonly defs: ParsedProse['notes'] }[];
}

export interface NoteNumbers {
  readonly book: NoteBook;
  /** The marker's number, or undefined when the body defines no note for it (the marker stays literal text). */
  readonly number: (defs: ParsedProse['notes'], noteId: string) => number | undefined;
}

export function noteBookOf(): NoteNumbers {
  const byId: NoteBook['byId'] = new Map();
  const bodies: NoteBook['bodies'] = [];
  return {
    book: { byId, bodies },
    number: (defs, noteId) => {
      const scoped = byId.get(defs) ?? new Map<string, number>();
      byId.set(defs, scoped);
      const known = scoped.get(noteId);
      if (known !== undefined) return known;
      const blocks = defs.get(noteId);
      if (blocks === undefined) return undefined;
      const num = bodies.length + 1;
      bodies.push({ blocks, defs });
      scoped.set(noteId, num);
      return num;
    },
  };
}

/**
 * A paragraph's runs as the words the line breaker sees. A footnote marker glues `[n]` to the
 * word before it — the way the plain-text export prints it — so it never hangs off a line end.
 * A hard line break is its own token, and ends the current line.
 */
function tokensOf(runs: readonly Run[], number: (noteId: string) => number | undefined): Token[] {
  const tokens: Token[] = [];
  let text = '';
  let notes: number[] = [];
  const flush = (): void => {
    if (text !== '') tokens.push({ text, notes });
    text = '';
    notes = [];
  };
  for (const run of runs) {
    if (run.br === true) {
      flush();
      tokens.push({ text: '', notes: [], br: true });
      continue;
    }
    if (run.noteId !== undefined) {
      const num = number(run.noteId);
      if (num === undefined) continue;
      // The marker writes straight onto what precedes it: "word[3]", or "[3]" at a boundary.
      text += `[${num}]`;
      notes.push(num);
      continue;
    }
    for (const piece of run.text.split(/(\s+)/)) {
      if (piece === '') continue;
      if (/^\s+$/.test(piece)) flush();
      else text += piece;
    }
  }
  flush();
  return tokens;
}

interface WrappedLine {
  readonly text: string;
  readonly col: number;
  readonly notes: readonly number[];
}

/** Characters that may not open a wrapped line — the CJK stops and closers (kinsoku); they overhang the line before instead. */
const NO_LINE_START = /^[。、，．；：？！）］｝》」』〉—―〜…‥]/u;

/**
 * The lines a token stream wraps to at `width` columns, breaking at its spaces and, inside a
 * word longer than a line, between its units (`splitColumns`). `indents` is the left column of
 * each successive line — a first-line indent, then the hanging indent.
 */
function wrapTokens(tokens: readonly Token[], width: number, indents: readonly number[]): WrappedLine[] {
  const lines: { text: string; notes: number[] }[] = [];
  let current = '';
  let notes: number[] = [];
  let col = indents[0] ?? 0;
  const flush = (): void => {
    lines.push({ text: current, notes });
    current = '';
    notes = [];
    col = indents[Math.min(lines.length, indents.length - 1)] ?? 0;
  };
  for (const token of tokens) {
    if (token.br === true) {
      flush();
      continue;
    }
    let piece = token.text;
    let pieceNotes = token.notes;
    for (;;) {
      const space = current === '' ? 0 : 1;
      const fits = col + space + textColumns(piece) <= width;
      if (fits) {
        current += (space === 1 ? ' ' : '') + piece;
        notes.push(...pieceNotes);
        col += space + textColumns(piece);
        break;
      }
      const available = width - col - space;
      let head = '';
      for (const part of breakPieces(piece)) {
        if (textColumns(head + part) > available) break;
        head += part;
      }
      if (head === '' && current !== '') {
        flush();
        continue;
      }
      let rest = piece.slice(head.length);
      if (head === '') [head, rest] = splitColumns(piece, Math.max(1, available));
      // A CJK closer never opens a line: it overhangs this line's last column instead.
      if (NO_LINE_START.test(rest)) {
        const cp = String.fromCodePoint(rest.codePointAt(0) ?? 0);
        head += cp;
        rest = rest.slice(cp.length);
      }
      current += (space === 1 ? ' ' : '') + head;
      // The word's notes stay with the line its head broke on.
      notes.push(...pieceNotes);
      pieceNotes = [];
      flush();
      if (rest === '') break;
      piece = rest;
    }
  }
  if (current !== '' || lines.length === 0) flush();
  return lines.map((line, index) => ({ text: line.text, col: indents[Math.min(index, indents.length - 1)] ?? 0, notes: line.notes }));
}

/** "this character … it is" or "these N characters … they are", for the log. */
export function counted(list: readonly string[], one: string, many: string): { what: string; verb: string; shown: string } {
  return {
    what: list.length === 1 ? `this ${one}` : `these ${list.length} ${many}`,
    verb: list.length === 1 ? 'it is' : 'they are',
    shown: `${list.slice(0, 10).join(' ')}${list.length > 10 ? ' …' : ''}`,
  };
}

/** What the pages hold that Courier Prime cannot print — the same analysis the screenplay PDF's layout makes. */
export interface Unprintable {
  readonly cjk: string[];
  readonly emoji: string[];
  readonly colour: string[];
  readonly partial: string[];
  readonly missing: string[];
  readonly scripts: ShapedScript[];
}

export function unprintable(lines: readonly LayoutLine[], colour?: (cluster: string) => boolean): Unprintable {
  const seen = new Set<string>();
  const found: Unprintable = { cjk: [], emoji: [], colour: [], partial: [], missing: [], scripts: [] };
  for (const line of lines) {
    for (const unit of textUnits(line.text)) {
      if (seen.has(unit)) continue;
      seen.add(unit);
      if ((unit.length > 1 || unit.charCodeAt(0) >= 0x231a) && isEmojiCluster(unit)) {
        if (colour?.(unit) === true) {
          found.colour.push(unit);
          continue;
        }
        const print = emojiPrint(unit);
        if (print === 'none') found.missing.push(unit);
        else found.emoji.push(unit);
        if (print === 'base') found.partial.push(unit);
        continue;
      }
      const base = firstCodePoint(unit);
      if (isPrintable(base)) continue;
      if (isBidiControl(base)) continue;
      const script = rtlFontPrints(base) ?? indicFontPrints(base);
      if (script !== undefined && script !== 'arabic' && script !== 'hebrew') {
        if (!found.scripts.includes(script)) found.scripts.push(script);
        for (const ch of unit) if (!indicFontMaps(script, ch) && !found.missing.includes(ch)) found.missing.push(ch);
      } else if (script !== undefined) {
        if (!found.scripts.includes(script)) found.scripts.push(script);
      } else if (fallbackCovers(base)) {
        if (!found.cjk.includes(base)) found.cjk.push(base);
      } else if (emojiFontMaps(base)) found.emoji.push(unit);
      else if (!found.missing.includes(base)) found.missing.push(base);
    }
  }
  return found;
}

/** The marks of Arabic and Hebrew the pages hold, by script: they are left out of the print (rtl-script.ts). */
export function marksOf(lines: readonly LayoutLine[]): Record<RtlScript, number> {
  const counts = { arabic: 0, hebrew: 0 };
  for (const line of lines) {
    if (!hasRtlScript(line.text) || countMarks(line.text) === 0) continue;
    for (const ch of line.text) if (isRtlMark(ch)) counts[rtlScriptOf(ch.codePointAt(0) ?? 0) ?? 'arabic'] += 1;
  }
  return counts;
}

/** Where in its column the line's text is drawn, given `centred`, `rtl` and the plain left column. */
export function lineX(line: FlowLine): number {
  if (line.centred === true) return PROSE_LAYOUT.marginLeft + Math.max(0, Math.floor((PROSE_LAYOUT.columns - textColumns(line.text)) / 2)) * PROSE_LAYOUT.charWidth;
  if (line.rtl === true) return PROSE_LAYOUT.marginLeft + Math.max(0, PROSE_LAYOUT.columns - textColumns(line.text)) * PROSE_LAYOUT.charWidth;
  return PROSE_LAYOUT.marginLeft + line.col * PROSE_LAYOUT.charWidth;
}

/** The page number line, on the right half an inch down — the manuscript page header. */
export function headerLine(number: number): LayoutLine {
  const text = String(number);
  return {
    kind: 'action',
    text,
    x: PROSE_LAYOUT.marginLeft + (PROSE_LAYOUT.columns - textColumns(text)) * PROSE_LAYOUT.charWidth,
    y: PROSE_LAYOUT.headerY,
    row: null,
    scene: null, source: null,
  };
}

/** The wrapped lines of one note: `[n] ` then its blocks' text, hanging four columns. */
export function noteLines(
  num: number,
  blocks: readonly ProseBlock[],
  defs: ParsedProse['notes'],
  number: (defs: ParsedProse['notes'], noteId: string) => number | undefined,
  separator: string,
  pictures: 'placeholder' | 'drop',
  neutral: Direction,
  discovered: number[],
): FlowLine[] {
  const mark = (noteId: string): number | undefined => {
    const n = number(defs, noteId);
    if (n !== undefined) discovered.push(n);
    return n;
  };
  const out: FlowLine[] = [];
  let first = true;
  /** The `[n]` prefix of the note's first line — gone once a line has printed, and unused inside a quote. */
  const numPrefix = (indents: readonly number[]): string => (first && (indents[0] ?? 0) === 0 ? `[${num}] ` : '');
  const paragraph = (runs: readonly Run[], indents: readonly number[], prefix?: string): void => {
    let tokens = tokensOf(runs, mark);
    if (prefix !== undefined && tokens.length > 0) {
      const [head, ...rest] = tokens;
      if (head !== undefined && head.br !== true) tokens = [{ text: `${prefix}${head.text}`, notes: head.notes }, ...rest];
    }
    const dir = paragraphDirection(tokens.map((token) => token.text).join(' '), neutral);
    for (const wrapped of wrapTokens(tokens, PROSE_LAYOUT.columns, indents)) {
      out.push({ kind: 'line', text: wrapped.text, col: wrapped.col, notes: wrapped.notes, foot: true, tag: 'Note', ...(dir === 'rtl' ? { rtl: true as const } : {}) });
    }
    first = false;
  };
  const blocksFlow = (items: readonly ProseBlock[], indents: readonly number[]): void => {
    for (const block of items) {
      const before = out.length;
      const prefix = numPrefix(indents);
      switch (block.kind) {
        case 'paragraph':
        case 'heading':
          paragraph(block.runs, indents, prefix !== '' ? prefix : undefined);
          break;
        case 'break':
          out.push({ kind: 'line', text: `${prefix}${separator}`, col: 0, centred: true, notes: [], foot: true, tag: 'Note' });
          break;
        case 'quote':
          blocksFlow(block.blocks, indents.map((n) => n + 4));
          break;
        case 'list':
          block.items.forEach((item, i) => {
            const marker = `${i === 0 ? prefix : ''}${block.ordered ? `${i + 1}.` : '•'}`;
            for (const sub of item) {
              if (sub.kind === 'paragraph') {
                const tokens = [{ text: marker, notes: [] }, ...tokensOf(sub.runs, mark)];
                const dir = paragraphDirection(tokens.map((token) => token.text).join(' '), neutral);
                for (const wrapped of wrapTokens(tokens, PROSE_LAYOUT.columns, indents.map((n) => n + 4))) {
                  out.push({ kind: 'line', text: wrapped.text, col: wrapped.col, notes: wrapped.notes, foot: true, tag: 'Note', ...(dir === 'rtl' ? { rtl: true as const } : {}) });
                }
              }
            }
          });
          break;
        case 'code':
          for (const [index, row] of block.text.split('\n').entries()) {
            let rest = `${index === 0 ? prefix : ''}${row}`;
            while (rest !== '') {
              const [head, tail] = splitColumns(rest, PROSE_LAYOUT.columns - (indents[0] ?? 0) - 4);
              out.push({ kind: 'line', text: head, col: (indents[0] ?? 0) + 4, notes: [], foot: true, tag: 'Note' });
              rest = tail;
            }
          }
          break;
        case 'figure':
          if (pictures === 'placeholder') {
            const caption = placementCaptionOf(block.image.title);
            out.push({ kind: 'line', text: `${prefix}[Picture: ${caption !== '' ? caption : block.image.alt}]`, col: (indents[0] ?? 0) + 4, notes: [], foot: true, tag: 'Note' });
          }
          break;
      }
      if (out.length > before) first = false;
    }
  };
  blocksFlow(blocks, [0, 4]);
  return out;
}

/**
 * The manuscript's flow: the flattened blocks as wrapped lines, page and blank-line markers.
 * The walk is the plain-text export's (`render-text.ts`): a chapter is a centred heading on a
 * page of its own, a `section`-styled scene keeps its heading, a separator is the template's
 * line centred, and a paragraph takes a half-inch first-line indent. Emphasis marks are
 * dropped, as plain text drops them; a figure is the `[Picture: caption]` placeholder
 * (pictures.md §4) unless the recipe drops pictures.
 */
export function flowOf(input: RenderInput, neutral: Direction, number: NoteNumbers['number']): { flows: Flow[]; backMatterFlows: Flow[]; bodyLines: number } {
  const flows: Flow[] = [];
  /** The back-matter pages, kept apart so the PDF draws the endnotes before them (exporter.md §2). */
  const backMatterFlows: Flow[] = [];
  let bodyLines = 0;
  const line = (flow: FlowLine): void => {
    flows.push(flow);
    bodyLines += 1;
  };
  const blank = (): void => {
    flows.push({ kind: 'blank' });
  };
  const page = (): void => {
    flows.push({ kind: 'page' });
  };
  const pictures = input.pictures === 'drop' ? 'drop' : 'placeholder';
  const separator = input.template.separator.plain;
  const columns = PROSE_LAYOUT.columns;

  const para = (runs: readonly Run[], defs: ParsedProse['notes'], indents: readonly number[], centred = false, tag?: LineTag, lead?: string): void => {
    const baseTokens = tokensOf(runs, (noteId) => number(defs, noteId));
    const tokens = lead === undefined ? baseTokens : [{ text: lead, notes: [] }, ...baseTokens];
    const text = tokens.map((token) => token.text).join(' ');
    const dir = paragraphDirection(text, neutral);
    for (const wrapped of wrapTokens(tokens, columns, indents)) {
      line({ kind: 'line', text: wrapped.text, col: wrapped.col, ...(centred ? { centred: true as const } : {}), ...(dir === 'rtl' ? { rtl: true as const } : {}), ...(tag === undefined ? {} : { tag }), notes: wrapped.notes });
    }
  };

  const blocksFlow = (blocks: readonly ProseBlock[], defs: ParsedProse['notes'], indent: number, tag?: LineTag, numbers?: readonly string[]): void => {
    let ordinal = 0;
    for (const block of blocks) {
      switch (block.kind) {
        case 'paragraph': {
          const number = isNumberedParagraph(block) ? numbers?.[ordinal++] : undefined;
          para(block.runs, defs, [indent + 5, indent], false, tag ?? 'P', number);
          break;
        }
        case 'heading':
          blank();
          para(block.runs, defs, [0], true, 'H2');
          blank();
          break;
        case 'break':
          line({ kind: 'line', text: separator, col: 0, centred: true, notes: [] });
          break;
        case 'quote':
          blocksFlow(block.blocks, defs, indent + 5, 'Quote');
          break;
        case 'list':
          block.items.forEach((item, index) => {
            const marker = block.ordered ? `${index + 1}.` : '•';
            let markerOn = true;
            for (const sub of item) {
              if (sub.kind === 'paragraph') {
                const tokens = [{ text: markerOn ? `${marker} ` : '', notes: [] }, ...tokensOf(sub.runs, (noteId) => number(defs, noteId))].filter((t) => t.text !== '');
                for (const wrapped of wrapTokens(tokens, columns, [indent + 4, indent + 4])) {
                  const dir = paragraphDirection(wrapped.text, neutral);
                  line({ kind: 'line', text: wrapped.text, col: wrapped.col, ...(dir === 'rtl' ? { rtl: true as const } : {}), tag: 'LI', notes: wrapped.notes });
                }
                markerOn = false;
              } else {
                blocksFlow([sub], defs, indent + 4);
              }
            }
          });
          break;
        case 'code':
          for (const row of block.text.split('\n')) {
            let rest = row;
            if (rest === '') {
              line({ kind: 'line', text: '', col: indent + 5, notes: [] });
              continue;
            }
            while (rest !== '') {
              const [head, tail] = splitColumns(rest, columns - indent - 5);
              line({ kind: 'line', text: head, col: indent + 5, tag: 'Code', notes: [] });
              rest = tail;
            }
          }
          break;
        case 'figure':
          if (pictures === 'placeholder') {
            const caption = placementCaptionOf(block.image.title);
            line({ kind: 'line', text: `[Picture: ${caption !== '' ? caption : block.image.alt}]`, col: 0, centred: true, tag: 'Figure', notes: [] });
          }
          break;
      }
    }
  };

  const words = boilerplateOf(input);
  const outline = outlineOf(input);
  const headingOfBlock = new Map(outline.headings.map((heading) => [input.blocks[heading.blockIndex], heading] as const));
  // The bibliography is the book's last page before the back matter (csl.md §14), and the back matter follows it so the
  // declaration stays the book's last page (exporter.md §2).
  const bibliographyBlock: FlatBlock | undefined =
    input.bibliography !== undefined && input.bibliography.markdown.trim() !== ''
      ? { kind: 'bibliography', heading: input.bibliography.heading, markdown: input.bibliography.markdown }
      : undefined;
  const blocks: readonly FlatBlock[] = [
    ...input.blocks.filter((block) => block.kind !== 'backmatter'),
    ...(bibliographyBlock === undefined ? [] : [bibliographyBlock]),
    ...input.blocks.filter((block) => block.kind === 'backmatter'),
  ];

  let sawFrontMatter = false;
  let bodyStarted = false;

  /** One front- or back-matter page: a page of its own with an uppercase heading, the writer's prose, a list and the signature line. */
  const matterPage = (block: MatterBlock): void => {
    page();
    const heading = matterHeading(input, block);
    if (heading !== '') {
      for (let i = 0; i < PROSE_LAYOUT.chapterRow; i++) blank();
      para([{ text: heading.toUpperCase() }], new Map(), [0], true, 'H1');
      blank();
    }
    const text = matterText(block);
    if (text !== '') {
      // The whole field is one Markdown document, so blank lines inside code blocks and reference definitions keep their meaning.
      const parsed = parseProse(text);
      blocksFlow(parsed.blocks, parsed.notes, 0);
      blank();
    }
    for (const entry of matterEntries(block)) para([{ text: `- ${entry}` }], new Map(), [0], false, 'LI');
    if (block.kind === 'backmatter' && block.signatureLine === true) {
      blank();
      para([{ text: signatureLineText(input) }], new Map(), [0]);
    }
  };

  blocks.forEach((block) => {
    switch (block.kind) {
      case 'frontmatter':
        if (block.fmKind !== 'titlepage') {
          sawFrontMatter = true;
          matterPage(block);
        }
        break;
      case 'backmatter': {
        const start = flows.length;
        matterPage(block);
        backMatterFlows.push(...flows.splice(start));
        break;
      }
      case 'chapter': {
        page();
        bodyStarted = true;
        for (let i = 0; i < PROSE_LAYOUT.chapterRow; i++) blank();
        const heading = headingOfBlock.get(block)?.label ?? block.title;
        const text = input.template.numberedHeadings || block.part === true || block.title.trim() === ''
          ? heading.toUpperCase()
          : `${generatedChapterHeading(words, block.number)}. ${block.title.trim()}`.toUpperCase();
        para([{ text }], new Map(), [0], true, 'H1');
        blank();
        break;
      }
      case 'scene': {
        // A loose first scene after a front-matter page starts the body on a page of its own; a chapter already starts one.
        if (!bodyStarted) {
          if (sawFrontMatter) page();
          bodyStarted = true;
        }
        const section = outline.sections.get(block);
        if (section !== undefined) {
          blank();
          para([{ text: section.label.toUpperCase() }], new Map(), [0], true, 'H2');
          blank();
        }
        const parsed = parseProse(block.body);
        const numbers = input.template.paragraphNumbers ? outline.paragraphNumbers.get(block) : undefined;
        blocksFlow(parsed.blocks, parsed.notes, 0, undefined, numbers);
        blank();
        break;
      }
      case 'separator':
        line({ kind: 'line', text: separator, col: 0, centred: true, notes: [] });
        break;
      case 'bibliography': {
        // The compile's bibliography (csl.md §14): a page of its own, a chapter-style heading and the entries as body paragraphs. Each
        // entry is Markdown, so it takes the same flow the bodies do and keeps its italics.
        page();
        for (let i = 0; i < PROSE_LAYOUT.chapterRow; i++) blank();
        para([{ text: block.heading.toUpperCase() }], new Map(), [0], true, 'H1');
        blank();
        for (const paragraph of block.markdown.split(/\n{2,}/)) {
          const parsed = parseProse(paragraph);
          blocksFlow(parsed.blocks, parsed.notes, 0);
          blank();
        }
        break;
      }
    }
  });
  return { flows, backMatterFlows, bodyLines };
}

/** The wrapped lines of every note a page's body calls, carried continuations first. */
export function footnoteLines(
  pageRows: readonly FlowLine[],
  carried: readonly FlowLine[],
  book: NoteBook,
  number: NoteNumbers['number'],
  separator: string,
  pictures: 'placeholder' | 'drop',
  neutral: Direction,
): FlowLine[] {
  const lines = [...carried];
  const nums = [...new Set(pageRows.flatMap((row) => row.notes))];
  const emitted = new Set<number>();
  const queue = [...nums];
  while (queue.length > 0) {
    const num = queue.shift();
    if (num === undefined || emitted.has(num)) continue;
    emitted.add(num);
    const body = book.bodies[num - 1];
    if (body === undefined) continue;
    const discovered: number[] = [];
    lines.push(...noteLines(num, body.blocks, body.defs, number, separator, pictures, neutral, discovered));
    for (const next of discovered) if (!emitted.has(next)) queue.push(next);
  }
  return lines;
}
