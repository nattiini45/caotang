/**
 * The prose PDF — a paginated print of the manuscript (exporter.md §3), for Study and
 * Professional Hall. It shares the screenplay PDF's engine (`packages/screenplay/pdf.ts`)
 * and fonts: Courier Prime embedded (A3), Cousine or the base-14 Courier by the `scriptFont`
 * recipe option, and the CJK, emoji, Arabic, Hebrew and Indic fallbacks loaded lazily
 * only for the text that needs them. A new manuscript format, not a second writer.
 *
 * The layout is the manuscript's: one-inch margins, 65 columns, 27 rows a page at a double
 * space, each new chapter a page of its own with a centred heading a third of the way down,
 * the page number on the right of every page but the first and the title page. A paragraph
 * takes a first-line indent of half an inch; a block quote indents five columns; a figure is
 * the `[Picture: caption]` line the plain-text export writes (the PDF does not draw pictures).
 *
 * The work is split like the screenplay's. {@link layoutProsePdf} is synchronous and pure — it
 * paginates, so the page count is known before anything is drawn and the plan can refuse a
 * compile that prints nothing without loading a font. {@link prepareProsePdf} loads the fonts
 * and the shapers the text needs, by a dynamic import, and lays out again with the measured
 * widths when Arabic, Hebrew or Indic text changes the line breaks. `drawPdf` of
 * `@caotang/screenplay` writes the file. The manuscript's flow — the grid, wrapping,
 * footnote numbering and line analysis — is `prose-flow.ts`.
 */

import { hasRtlScript, isEmojiCluster, type IndicScript } from '@caotang/pdf-fonts';
import { languageDirection, type Direction } from '@caotang/pdf-fonts/bidi';
import {
  drawPdf,
  loadCjkFallback,
  loadColourEmojiFallback,
  loadEmojiFallback,
  loadRtlFallback,
  loadRtlSupport,
  loadScriptFont,
  PAGE_GEOMETRY,
  splitColumns,
  textColumns,
  withMeasure,
  PDF_MIME,
  type LayoutLine,
  type LayoutPage,
  type MeasureRun,
  type PageSize,
  type PdfCidFont,
  type PdfColourEmojiFont,
  type PdfEmojiFont,
  type PdfFont,
  type PdfFontLoaders,
  type PdfLayout,
  type PdfRtlFonts,
  type RtlSupport,
  type ScriptFont,
} from '@caotang/screenplay';

import {
  BODY_BASELINE,
  PROSE_LAYOUT,
  counted,
  flowOf,
  footnoteLines,
  headerLine,
  lineX,
  marksOf,
  noteBookOf,
  noteLines,
  unprintable,
  type Flow,
  type FlowLine,
} from './prose-flow.js';
import { boilerplateOf, type RenderInput } from './render-input.js';
import type { TitlePageField } from './template.js';

export type ProsePdfOptions = {
  /** The project's language (a BCP 47 tag), as the screenplay PDF's `language` reads it. */
  readonly language?: string;
  /** The paper (default Letter). The grid — columns, rows, margins — is the same on both papers. */
  readonly pageSize?: PageSize;
  /** The Latin face (default Courier Prime). Only {@link prepareProsePdf} reads it, because it loads the font. */
  readonly scriptFont?: ScriptFont;
  /** Colour emoji: an emoji Noto Color Emoji has prints in colour. Absent is off, as for the screenplay PDF. */
  readonly colourEmoji?: boolean;
  /** Where a footnote's text goes: `footnote` (absent = this) at the page's foot, `endnote` on pages of their own at the book's end. */
  readonly notes?: 'footnote' | 'endnote';
  /** `pdfa-2u` writes the file as PDF/A-2u (exporter.md §3): metadata, output intent, Unicode maps and a structure tree. */
  readonly profile?: 'pdfa-2u';
};

/**
 * Paginates the manuscript. Pure and synchronous: the same input, options and measure always
 * give the same pages. `measure` is the width of a shaped word of Arabic, Hebrew or Indic text in columns,
 * as the screenplay's layout reads it; `colour` says which emoji the colour set prints.
 */
export function layoutProsePdf(input: RenderInput, opts: ProsePdfOptions, measure?: MeasureRun, colour?: (cluster: string) => boolean): PdfLayout {
  return withMeasure(measure, () => paginateProsePdf(input, opts, colour));
}

function paginateProsePdf(input: RenderInput, opts: ProsePdfOptions, colour?: (cluster: string) => boolean): PdfLayout {
  const allText = [
    ...input.blocks.map((block) => (block.kind === 'scene' ? block.body : block.kind === 'chapter' ? block.title : '')),
    ...(input.bibliography === undefined ? [] : [input.bibliography.markdown]),
  ].join('\n');
  const holdsRtl = hasRtlScript(allText);
  const neutral: Direction = holdsRtl ? languageDirection(opts.language) : 'ltr';
  const { book, number: noteNumber } = noteBookOf();
  const { flows, backMatterFlows, bodyLines } = flowOf(input, neutral, noteNumber);
  const pageSize = opts.pageSize ?? 'Letter';
  const geometry = PAGE_GEOMETRY[pageSize];
  const pageHeight = geometry.pageHeight;
  const footRoom = (rows: number): number => pageHeight - geometry.marginBottom - PROSE_LAYOUT.marginTop - rows * PROSE_LAYOUT.leading;

  // The flow into pages: a 'page' marker starts a new page, a 'blank' a skipped row, a line a row of the 27. A page a
  // 'page' marker opened is hard: footnote reflow never moves a row or carried note across it.
  type FlowPage = { rows: FlowLine[]; hard?: boolean };
  const pagesOf = (flowList: readonly Flow[]): FlowPage[] => {
    const pages: FlowPage[] = [];
    const open = (hard: boolean): FlowPage => {
      const page: FlowPage = hard ? { rows: [], hard: true } : { rows: [] };
      pages.push(page);
      return page;
    };
    let current = open(true);
    for (const flow of flowList) {
      if (flow.kind === 'page') {
        current = open(true);
        continue;
      }
      if (flow.kind === 'blank') {
        if (current.rows.length < PROSE_LAYOUT.rows) current.rows.push({ kind: 'line', text: '', col: 0, notes: [] });
        continue;
      }
      if (current.rows.length >= PROSE_LAYOUT.rows) current = open(false);
      current.rows.push(flow);
    }
    return pages;
  };

  // The footnote pass: a page's notes sit at its foot, single-spaced under a short rule. A note
  // that does not fit pushes the last body rows down to the next page — which may carry the
  // marker's own note with it — and what still does not fit on a page of notes alone continues
  // at the next page's foot. Each hard page break starts its own group: rows and carried notes
  // never cross a forced break, so a full abstract or appendix cannot spill onto the page a forced
  // break reserved for the scene or declaration after it.
  const placeFootnotes = (pages: FlowPage[]): void => {
    if ((opts.notes ?? 'footnote') !== 'footnote') return;
    const groups: FlowPage[][] = [];
    for (const page of pages) {
      if (page.hard === true || groups.length === 0) groups.push([]);
      groups[groups.length - 1]?.push(page);
    }
    for (const group of groups) {
      const carried = new Map<number, FlowLine[]>();
      // Rows pushed past a page's row limit move on to the page that follows in this group, so no page is drawn
      // with more rows than it has. A continuation page is made inside the group when it is needed.
      const openPage = (): FlowPage => {
        const page: FlowPage = { rows: [] };
        group.push(page);
        return page;
      };
      const pushForward = (index: number): void => {
        const over = group[index];
        if (over === undefined || over.rows.length <= PROSE_LAYOUT.rows) return;
        const spill = over.rows.splice(PROSE_LAYOUT.rows);
        const next = index + 1 < group.length ? (group[index + 1] ?? openPage()) : openPage();
        next.rows.unshift(...spill);
        pushForward(index + 1);
      };
      for (let i = 0; i < group.length; i++) {
        const page = group[i] ?? { rows: [] };
        let lines = footnoteLines(page.rows, carried.get(i) ?? [], book, noteNumber, input.template.separator.plain, input.pictures === 'drop' ? 'drop' : 'placeholder', neutral);
        const need = (): number => (lines.length === 0 ? 0 : lines.length * PROSE_LAYOUT.noteLeading + PROSE_LAYOUT.leading);
        // A row that marks no note is movable to the next page. A marker row is movable only while
        // the page's notes still fit beside that marker row on an otherwise-empty page: moving it
        // would only help if the note fits next to it there. A note that needs more than that is
        // split (the marker stays, the note continues at the next pages' feet) rather than its
        // marker pushed to a new page again and again, which never ends. While a marker has to
        // stay, only rows after the last marker may move, so no moved suffix carries it along.
        const fitsMarker = need() <= footRoom(1);
        while (need() > footRoom(page.rows.length)) {
          const lastMarker = fitsMarker ? -1 : page.rows.findLastIndex((row) => row.foot !== true && row.notes.length > 0);
          const last = page.rows.findLastIndex(
            (row, index) => row.foot !== true && row.text !== '' && (fitsMarker || (row.notes.length === 0 && index > lastMarker)),
          );
          if (last === -1) break;
          const moved = page.rows.splice(last);
          const next = i + 1 < group.length ? (group[i + 1] ?? openPage()) : openPage();
          next.rows.unshift(...moved);
          pushForward(i + 1);
          lines = footnoteLines(page.rows, carried.get(i) ?? [], book, noteNumber, input.template.separator.plain, input.pictures === 'drop' ? 'drop' : 'placeholder', neutral);
        }
        const room = Math.max(0, Math.floor((footRoom(page.rows.length) - PROSE_LAYOUT.leading) / PROSE_LAYOUT.noteLeading));
        const placed = lines.slice(0, room).map((row) => ({ ...row, foot: true as const }));
        const rest = lines.slice(room);
        if (rest.length > 0) {
          if (i + 1 >= group.length) openPage();
          carried.set(i + 1, [...rest, ...(carried.get(i + 1) ?? [])]);
        }
        page.rows.push(...placed);
      }
    }
    pages.splice(0, pages.length, ...groups.flat());
  };

  // The drawn pages: the title page, then the script pages with their headers and footnotes.
  const layoutPages: LayoutPage[] = [];
  if (input.blocks.some((block) => block.kind === 'frontmatter' && block.fmKind === 'titlepage')) {
    const values: Readonly<Record<TitlePageField, string>> = {
      author: input.author,
      institution: input.institution ?? '',
      course: input.course ?? '',
      supervisor: input.supervisor ?? '',
      subjectSemester: input.subjectSemester ?? '',
      module: input.module ?? '',
      semester: input.semester ?? '',
      matriculationNumber: input.matriculationNumber ?? '',
      date: input.date,
    };
    const titleLine = (text: string, row: number, tag: 'Title' | 'P') => ({
      kind: 'action' as const,
      text,
      x: PROSE_LAYOUT.marginLeft + Math.max(0, Math.floor((PROSE_LAYOUT.columns - textColumns(text)) / 2)) * PROSE_LAYOUT.charWidth,
      y: PROSE_LAYOUT.marginTop + row * PROSE_LAYOUT.leading + BODY_BASELINE,
      row: null,
      scene: null, source: null,
      tag,
    });
    const legacyPositions =
      input.template.titlePageFields.length === 2 &&
      input.template.titlePageFields[0] === 'author' &&
      input.template.titlePageFields[1] === 'date';
    if (legacyPositions) {
      // The default and professional templates keep the rows they always had: each field has its own row, so the rows
      // left for the title above it are the same as before templates (an empty author always took row 11).
      const rowsByField: Readonly<Record<TitlePageField, number>> = { author: 11, institution: 12, course: 13, supervisor: 14, subjectSemester: 16, module: 17, semester: 18, matriculationNumber: 19, date: 15 };
      const fields: readonly { row: number; text: string }[] = [
        { row: 9, text: input.title },
        ...input.template.titlePageFields.map((field) => ({ row: rowsByField[field], text: values[field] })),
      ];
      const rows: { row: number; text: string }[] = fields.flatMap((field, i) => {
        const room = (fields[i + 1]?.row ?? 25) - field.row;
        const wrapped: string[] = [];
        let rest = field.text;
        while (rest !== '' && wrapped.length < room) {
          const [head, tail] = splitColumns(rest, PROSE_LAYOUT.columns);
          wrapped.push(head);
          rest = tail;
        }
        return wrapped.map((text, j) => ({ row: field.row + j, text }));
      });
      layoutPages.push({
        number: 0,
        kind: 'title',
        lines: rows.filter((row) => row.text !== '').map((row) => titleLine(row.text, row.row, row.row < 11 ? 'Title' : 'P')),
      });
    } else {
      // The academic title page wraps each field in full and advances the next field by its actual height. Its rows
      // are the traditional title 9, author 11, then institution, course, supervisor and date on consecutive rows when
      // each fits; a field that wraps takes the rows it needs, and fields that run past the page continue on another
      // title page rather than being cut off silently.
      const TOP = 9;
      const BOTTOM = 25;
      const pages: { row: number; text: string }[][] = [];
      let page: { row: number; text: string }[] = [];
      let row = TOP;
      const wrap = (text: string): string[] => {
        const lines: string[] = [];
        let rest = text;
        while (rest !== '') {
          const [head, tail] = splitColumns(rest, PROSE_LAYOUT.columns);
          lines.push(head);
          rest = tail;
        }
        return lines;
      };
      const place = (text: string): void => {
        for (const line of wrap(text)) {
          if (row >= BOTTOM) {
            pages.push(page);
            page = [];
            row = TOP;
          }
          page.push({ row, text: line });
          row += 1;
        }
      };
      place(input.title);
      row = row === TOP ? TOP : Math.max(11, row);
      for (const field of input.template.titlePageFields) {
        if (values[field] !== '') place(values[field]);
      }
      if (page.length > 0) pages.push(page);
      for (const [pageIndex, pageRows] of pages.entries()) {
        layoutPages.push({
          number: 0,
          kind: 'title',
          lines: pageRows.map(({ row: at, text }) => titleLine(text, at, pageIndex === 0 && at < 11 ? 'Title' : 'P')),
        });
      }
    }
  }
  let pageNum = 0;
  const drawPages = (pages: readonly { rows: FlowLine[] }[]): void => {
    for (const page of pages) {
    const body = page.rows.filter((row) => row.foot !== true);
    const foot = page.rows.filter((row) => row.foot === true);
    if (body.length === 0 && foot.length === 0) continue;
    pageNum += 1;
    const drawn: LayoutLine[] = body.map((row, rowIndex) => ({
      kind: 'action',
      text: row.text,
      x: lineX(row),
      y: PROSE_LAYOUT.marginTop + rowIndex * PROSE_LAYOUT.leading + BODY_BASELINE,
      row: rowIndex,
      scene: null, source: null,
      ...(row.rtl === true ? { rtl: true as const } : {}),
      ...(row.tag === undefined ? {} : { tag: row.tag }),
    }));
    if (foot.length > 0) {
      const firstY = pageHeight - geometry.marginBottom - foot.length * PROSE_LAYOUT.noteLeading;
      drawn.push({ kind: 'action', text: '—'.repeat(20), x: PROSE_LAYOUT.marginLeft, y: firstY - 2, row: null, scene: null, source: null });
      foot.forEach((row, i) => {
        drawn.push({ kind: 'action', text: row.text, x: lineX(row), y: firstY + i * PROSE_LAYOUT.noteLeading + BODY_BASELINE - 2, row: null, scene: null, source: null, tag: 'Note', ...(row.rtl === true ? { rtl: true as const } : {}) });
      });
    }
    layoutPages.push({ number: pageNum, kind: 'script', lines: pageNum >= 2 ? [headerLine(pageNum), ...drawn] : drawn });
    }
  };
  const mainPages = pagesOf(flows);
  placeFootnotes(mainPages);
  drawPages(mainPages);

  // Endnotes: pages of their own at the book's end, headed NOTES in the project's language.
  if (opts.notes === 'endnote' && book.bodies.length > 0) {
    const discovered: number[] = [];
    const endLines: FlowLine[] = [{ kind: 'line', text: wordsOf(input).toUpperCase(), col: 0, centred: true, notes: [], tag: 'H1' }];
    for (let i = 0; i < book.bodies.length; i++) {
      const body = book.bodies[i];
      if (body === undefined) continue;
      endLines.push(...noteLines(i + 1, body.blocks, body.defs, noteNumber, input.template.separator.plain, input.pictures === 'drop' ? 'drop' : 'placeholder', neutral, discovered));
      endLines.push({ kind: 'line', text: '', col: 0, notes: [] });
    }
    // A note can mark a note of its own: those are appended at the end, numbered in turn.
    const endDone = new Set<number>(book.bodies.map((_, i) => i + 1));
    for (let i = 0; i < discovered.length; i++) {
      const num = discovered[i] ?? 0;
      if (endDone.has(num)) continue;
      endDone.add(num);
      const body = book.bodies[num - 1];
      if (body === undefined) continue;
      endLines.push(...noteLines(num, body.blocks, body.defs, noteNumber, input.template.separator.plain, input.pictures === 'drop' ? 'drop' : 'placeholder', neutral, discovered));
      endLines.push({ kind: 'line', text: '', col: 0, notes: [] });
    }
    for (let start = 0; start < endLines.length; start += PROSE_LAYOUT.rows) {
      pageNum += 1;
      const drawn = endLines.slice(start, start + PROSE_LAYOUT.rows).map((row, rowIndex) => ({
        kind: 'action' as const,
        text: row.text,
        x: lineX(row),
        y: PROSE_LAYOUT.marginTop + rowIndex * PROSE_LAYOUT.leading + BODY_BASELINE,
        row: rowIndex,
        scene: null, source: null,
        ...(row.rtl === true ? { rtl: true as const } : {}),
        ...(row.tag === undefined ? {} : { tag: row.tag }),
      }));
      layoutPages.push({ number: pageNum, kind: 'script', lines: pageNum >= 2 ? [headerLine(pageNum), ...drawn] : drawn });
    }
  }

  // The back-matter pages come after the endnotes, so the declaration stays the book's last page (exporter.md §2).
  const backPages = pagesOf(backMatterFlows);
  placeFootnotes(backPages);
  drawPages(backPages);

  const allLines = layoutPages.flatMap((page) => page.lines);
  const outside = unprintable(allLines, colour);
  const notes: string[] = [];
  if (outside.missing.length > 0) {
    const { what, verb, shown } = counted(outside.missing, 'character', 'characters');
    notes.push(`pdf: neither Courier Prime nor the CJK or emoji fallback font can print ${what}, so ${verb} printed as "?": ${shown}`);
  }
  if (outside.partial.length > 0) {
    const { what, verb, shown } = counted(outside.partial, 'emoji sequence', 'emoji sequences');
    notes.push(`pdf: the emoji font has no glyph for ${what}, so ${verb} printed as ${outside.partial.length === 1 ? 'its' : 'their'} first emoji: ${shown}`);
  }
  const colourNotes: string[] = [];
  if (colour !== undefined && outside.emoji.length > 0) {
    const plain = outside.emoji.filter((unit) => isEmojiCluster(unit));
    if (plain.length > 0) {
      const { what, verb, shown } = counted(plain, 'emoji', 'emoji');
      colourNotes.push(`pdf: Noto Color Emoji has no picture for ${what}, so ${verb} printed in black and white: ${shown}`);
    }
  }
  const marks = outside.scripts.length === 0 ? { arabic: 0, hebrew: 0 } : marksOf(allLines);
  if (marks.hebrew > 0) {
    const n = marks.hebrew;
    notes.push(`pdf: ${n} Hebrew ${n === 1 ? 'point or cantillation mark is' : 'points and cantillation marks are'} left out of the print, because the font's placement of marks cannot be checked; the text of the file still holds ${n === 1 ? 'it' : 'them'}`);
  }
  if (marks.arabic > 0) {
    const n = marks.arabic;
    notes.push(`pdf: ${n} Arabic ${n === 1 ? 'mark (a haraka, shadda or the like) is' : 'marks (harakat, shadda and the like) are'} left out of the print, because the font's placement of marks cannot be checked; the text of the file still holds ${n === 1 ? 'it' : 'them'}`);
  }

  return {
    pages: layoutPages,
    pageSize,
    scriptPageCount: bodyLines === 0 ? 0 : layoutPages.filter((page) => page.kind === 'script').length,
    title: input.title,
    ...(input.author === '' ? {} : { author: input.author }),
    notes,
    fallbackCharacters: outside.cjk,
    emojiCharacters: outside.emoji,
    colourCharacters: outside.colour,
    colourNotes,
    shapedScripts: outside.scripts,
  };
}

/** The word the endnotes page is headed with, in the project's language. */
function wordsOf(input: RenderInput): string {
  return boilerplateOf(input).notes;
}

/**
 * Lays the manuscript out, loads the fonts the layout needs, and lays it out again when the
 * Arabic, Hebrew or Indic fonts change the widths — the screenplay's `preparePdf` for the
 * prose input. A document without any is laid out once, with no shaper and no such font loaded.
 */
export async function prepareProsePdf(
  input: RenderInput,
  opts: ProsePdfOptions,
  loaders: PdfFontLoaders = {},
): Promise<{
  readonly layout: PdfLayout;
  /** The options the layout was made with, for {@link drawProsePdf}'s profile and language. */
  readonly opts: ProsePdfOptions;
  readonly font?: PdfFont;
  readonly cjk?: PdfCidFont;
  readonly emoji?: PdfEmojiFont;
  readonly rtl?: PdfRtlFonts;
  readonly colour?: PdfColourEmojiFont;
  readonly colourNotes: readonly string[];
}> {
  // Colour emoji need the colour set's coverage before the first layout: it decides which emoji the monochrome font is asked for.
  const colourOn = opts.colourEmoji === true && loaders.colourEmoji !== undefined;
  const colourCovers = colourOn ? (await import('@caotang/pdf-fonts/colour')).colourEmojiCovers : undefined;
  let layout = layoutProsePdf(input, opts, undefined, colourCovers);
  let support: RtlSupport | undefined;
  if (layout.shapedScripts.length > 0 && (loaders.arabic !== undefined || loaders.hebrew !== undefined || layout.shapedScripts.some((script) => loaders.indic?.[script as IndicScript] !== undefined))) {
    support = await loadRtlSupport(layout.shapedScripts, loaders, undefined, opts.language === undefined ? {} : { language: opts.language });
    layout = layoutProsePdf(input, opts, support.measure, colourCovers);
  }
  const colourNotes = [...layout.colourNotes];
  let colour: PdfColourEmojiFont | undefined;
  if (colourCovers !== undefined && layout.colourCharacters.length > 0 && loaders.colourEmoji !== undefined) {
    try {
      colour = await loadColourEmojiFallback(layout, loaders.colourEmoji);
    } catch (error) {
      // The whole file falls back to the monochrome font, and says so.
      layout = layoutProsePdf(input, opts, support?.measure);
      colourNotes.splice(0, colourNotes.length, `pdf: the colour emoji could not be read (${error instanceof Error ? error.message : String(error)}), so the emoji are printed in black and white`);
    }
  }
  const [font, cjk, emoji, rtl] = await Promise.all([
    loadScriptFont(opts.scriptFont),
    loadCjkFallback(layout, loaders.cjk, opts.language),
    loadEmojiFallback(layout, loaders.emoji),
    loadRtlFallback(layout, support),
  ]);
  return { layout, opts, ...(font === undefined ? {} : { font }), ...(cjk === undefined ? {} : { cjk }), ...(emoji === undefined ? {} : { emoji }), ...(rtl === undefined ? {} : { rtl }), ...(colour === undefined ? {} : { colour }), colourNotes };
}

/** Writes a prepared layout as a PDF, the way the screenplay's `drawPdf` writes its own — PDF/A-2u, tagged, when `profile` asks. */
export function drawProsePdf(prepared: Awaited<ReturnType<typeof prepareProsePdf>>): Uint8Array<ArrayBuffer> {
  const profile = prepared.opts.profile;
  return drawPdf(prepared.layout, prepared.font, prepared.cjk, prepared.emoji, prepared.rtl, prepared.colour, profile === undefined ? undefined : { profile, ...(prepared.opts.language === undefined ? {} : { lang: prepared.opts.language }) });
}

export { PDF_MIME };
