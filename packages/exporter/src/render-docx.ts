/**
 * The DOCX renderer — [exporter.md §2 and §3](../../../docs/architecture/exporter.md),
 * with the TOC recipe from §2 and the §7-E1 rubric.
 *
 * ## The contract this file has to meet (the publishing gate)
 *
 * exporter.md §3, A5: *"It has to be in docx format or it's not getting read"*. So
 * the v0.1 contract is fixed, whichever renderer is used, and
 * `test/docx.test.ts` unzips the output and asserts each clause:
 *
 * - paragraph styles `Title`, `Heading 1` (the chapter style) and `Normal`, and `Heading 2` for a `section` scene's title
 *   (exporter.md §2, Per-scene styling);
 * - parts (folders that hold chapters, project-format §2): a heading's level is its folder's depth, so in a book with parts a
 *   part is `Heading 1`, its chapters `Heading 2` and their section scenes `Heading 3`, and a chapter directly under the
 *   manuscript (a prologue) stays `Heading 1`. Levels stop at `Heading 6`. A book without parts is written exactly as before;
 * - a page break before each chapter and each part (`pageBreakBefore` on the heading), so a part heading has its page;
 * - a TOC **field** anchored on Heading 1, with `updateFields` in the settings so
 *   Word offers to refresh it on open. The setting is written only when the field is: a file with no fields must not make
 *   Word ask about fields at all;
 * - `cachedEntries` built from the binder's chapter list, and the section headings one level below their chapter, so the
 *   contents are visible in every viewer before anything is updated (the §2 TOC recipe) and agree with the field's range:
 *   `1-2` for a book without parts, and down to the deepest heading level for one with parts.
 *
 * ## Why `cachedEntries` and why the field is left dirty
 *
 * The TOC recipe rejects the two alternatives by name. `beginDirty: false` gives no prompt but
 * a stale table, because nothing ever refreshes it; a static table loses the field's
 * semantics, so Word can no longer regenerate it. A dirty field with cached content is
 * what a `.docx` needs, and this file leaves it that way on purpose.
 *
 * ## Why the field is written by hand
 *
 * `docx`'s `TableOfContents` wraps the field in a `w:sdt` block control and packs `fldChar begin`, the `instrText` and
 * `fldChar separate` into a single run. Word reads that shape, but LibreOffice flattens it: it shows the instruction as
 * text ahead of the first cached entry, imports nothing as a document index (Tools → Update indexes finds none), and
 * re-saves the file with the field instruction gone. The field is therefore emitted here as literal XML in the shape
 * Word writes — begin, instruction and separate each in their own run, one paragraph per cached entry, no `w:sdt`.
 * LibreOffice imports that shape as a real `ContentIndex` it can regenerate and re-save intact.
 *
 * The Heading styles carry `w:outlineLvl`, because a `\o` TOC field collects paragraphs by outline level and neither
 * Word nor LibreOffice regenerates entries for headings without one. The regenerated table in LibreOffice, and the
 * table Word rebuilds after the update prompt, keep their entries for that reason alone.
 *
 * ## Why the cached entries are not links
 *
 * `docx` 9.9.0 gives a cached entry a hyperlink only when the entry has an `href`, and ours have none, so they are plain
 * runs: no links and no dangling `_Toc` anchors. `hyperlink: true` only adds `\h` to the instruction, which makes the entries
 * Word regenerates clickable. No `_Toc` bookmarks are written, by decision (docs/decisions.md).
 *
 * ## Why the page numbers are absent
 *
 * The cached entries carry titles and no page numbers. Page numbers need a layout
 * this renderer does not do; Word fills them in when it updates the field. A viewer
 * that never updates a field shows the titles, which is the content the recipe requires.
 *
 * ## Notes
 *
 * A body's footnote marker (prose.ts `Run.noteId`) is a `w:footnoteReference` at the run's place, or a
 * `w:endnoteReference` when the recipe's `notes` option asks for endnotes; the note's own paragraphs are collected
 * into `footnotes`/`endnotes` on the Document, numbered in the order the markers are met. Word and LibreOffice put a
 * footnote's text at the page's foot and an endnote's at the document's end — the recipe's two placements are the
 * format's own (exporter.md §3).
 *
 * ## The pending review
 *
 * A document whose manifest entry still holds pending suggestions and comments (review.md) is written with Word's own
 * tracked changes and comments: an inserted fragment becomes an `InsertedTextRun` over the body text it already stands
 * in, a deleted one a `DeletedTextRun` where its words would come back, and a comment a `CommentRangeStart` /
 * `CommentRangeEnd` / `CommentReference` around the passage it is anchored to, with the comments part carrying what the
 * reviewer said. The walk that places them is `review-docx.ts`; an entry that no longer matches its body is re-anchored
 * there, never thrown, and a mark that cannot be written where the entry put it is left out and named in the compile log.
 * A document whose body the compile rewrote — its cross-references or citations resolved — carries no review at all, for
 * the same reason, and the log says so. A document with nothing pending is written exactly as it was, and so is every
 * other format.
 *
 * ## Text XML cannot carry
 *
 * Every run, chapter label, TOC entry and core property passes through
 * `stripXmlIllegal` first. `docx` escapes `& < > " '` itself, but it writes control
 * characters through unchanged, and a manuscript can contain them (`xml-text.ts`).
 *
 * ## Loaded lazily
 *
 * `docx` is imported with a dynamic `import()` inside the render function and
 * nowhere else. The editor bundle never pays for it (§3: "the editor bundle never
 * pays the 112 KB gzip"), and `test/docx.test.ts` reads this file to hold that line.
 */

import type * as Docx from 'docx';
import { chapterHeadings, contentsEntries, contentsHeading, hasTitlePage, headingsByBlock, outlineOf, titlePageLines, type RenderInput } from './render-input.js';
import { matterEntries, matterHeading, matterPrintsList, matterText, signatureLineText, type BackMatterBlock, type MatterBlock } from './matter.js';
import type { ReviewComment, ReviewEntry, ReviewSuggestion } from '@caotang/review';
import { isNumberedParagraph, markRun, parseProse, plainRuns, type ParsedProse, type ProseBlock, type Run } from './prose.js';
import { reviewWalk, type ReviewItem, type ReviewTally, type ReviewWalk } from './review-docx.js';
import { decodePlacementTitle, placementCaptionOf } from '@caotang/pictures';
import type { FigurePack, ResolvedFigure } from './figures.js';
import type { CrossRefEntry, CrossRefPlan } from './crossref.js';
import { DOCX_TEXT_WIDTH_TWIPS } from './picture-profile.js';
import { stripXmlIllegal } from './xml-text.js';

/** The MIME type a `.docx` is served as. */
export { DOCX_MIME } from './format-registry.js';

/** The body font. A manuscript is set in a serif face by convention. */
const BODY_FONT = 'Times New Roman';
const MONO_FONT = 'Courier New';
/** Half-points: 12 pt body, the convention for a manuscript. */
const BODY_SIZE = 24;
/** Twentieths of a point, the unit `docx` spacing and indent take. */
const LIST_INDENT = 360;
const QUOTE_INDENT = 720;

/** EMUs per twip: 914400 per inch over 1440 twips. */
const EMU_PER_TWIP = 635;
/** The text width of the renderer's page — the `docx` library's default A4 with 1-inch margins — in EMUs (pictures.md §4, the DOCX row). */
const TEXT_WIDTH_EMU = DOCX_TEXT_WIDTH_TWIPS * EMU_PER_TWIP;
/** EMUs per pixel at the 300 ppi the DOCX extent is measured in: 914400 / 300. */
const EMU_PER_PX_AT_300 = 3048;

/**
 * The extent a figure's `ImageRun` carries (pictures.md §4): the width is the smaller of the text
 * width and the picture's natural width at 300 ppi, the height scaled to match. `docx` takes the
 * transformation in pixels at 96 dpi, so the extent is divided by 9525 EMUs per pixel.
 */
function extentOf(width: number, height: number): { readonly width: number; readonly height: number } {
  const widthEmu = Math.min(TEXT_WIDTH_EMU, Math.round(width * EMU_PER_PX_AT_300));
  const heightEmu = Math.max(1, Math.round((widthEmu * height) / Math.max(1, width)));
  return { width: Math.max(1, Math.round(widthEmu / 9525)), height: Math.max(1, Math.round(heightEmu / 9525)) };
}

type DocxModule = typeof Docx;
type Block = Docx.FileChild;

/** Renders the whole project as a `.docx` and returns the package bytes; `notes` collects what the compile log says. */
export async function renderDocx(input: RenderInput, notes: string[] = []): Promise<Uint8Array> {
  const docx: DocxModule = await import('docx');
  const children: Block[] = [];
  /** The comments the file carries, in the order their references are written. Empty for a compile with no review. */
  const comments: Docx.ICommentOptions[] = [];
  /** The `w:id`s the tracked changes and the comments draw from, document-wide: Word wants each of them unique. */
  const ids = { revision: 1, comment: 0 };
  /** What the review wrote, for the one line the compile log says about it. */
  const reviewed = { documents: 0, suggestions: 0, comments: 0 };
  const reviewContext: ReviewContext | undefined =
    input.review === undefined || input.review.size === 0 ? undefined : { docx, comments, ids, notes, reviewed };
  const backMatter: BackMatterBlock[] = [];
  /** Whether a front-matter page beyond the title page was emitted before the body began. */
  let sawMatter = false;
  /** Whether the first body block (a chapter, a scene or a separator) has been written. */
  let bodyStarted = false;
  /** Where the front matter ends and the body begins, for the roman-then-arabic page numbering. */
  let frontCount: number | undefined;

  if (hasTitlePage(input)) {
    children.push(new docx.Paragraph({ style: 'Title', children: [new docx.TextRun(stripXmlIllegal(input.title))] }));
    for (const line of titlePageLines(input)) children.push(centred(docx, line));
  }

  const hasContents = input.toc && chapterHeadings(input).length > 0;
  const entries = contentsEntries(input);
  // The deepest outline level the file uses: 2 for a book without parts (chapters and section scenes), more with parts.
  const deepest = Math.min(6, Math.max(2, ...entries.map((entry) => entry.level)));
  if (hasContents) {
    children.push(
      new docx.Paragraph({
        pageBreakBefore: true,
        children: [new docx.TextRun({ text: stripXmlIllegal(contentsHeading(input)), bold: true })],
      }),
    );
    children.push(...tocField(docx, entries, deepest));
  }

  const byBlock = headingsByBlock(input);
  // The compile's cross-references (exporter.md §2): a labelled caption's number is a SEQ field and a list of figures or
  // tables is a `TOC \c` field, so Word numbers and indexes them by its own rules.
  const xref = input.crossref;
  // The notes the document's markers name: a marker's id is document-wide within its own note part (footnotes.xml and
  // endnotes.xml number from 1 separately), so the scope is keyed by each body's own `notes` map — two scenes may both
  // write `[^1]`.
  const noteNumbers = new WeakMap<ParsedProse['notes'], Map<string, number>>();
  const footnotes = new Map<number, Docx.Paragraph[]>();
  const endnotes = new Map<number, Docx.Paragraph[]>();
  let nextFootnoteId = 1;
  let nextEndnoteId = 1;
  /** The `w:id` a marker in this body's `notes` refers to, assigning it and building the note's paragraphs on first ask. */
  const makeNoteIdOf =
    (asEndnote: boolean): NoteIdOf =>
    (defs: ParsedProse['notes']) =>
    (noteId: string): { readonly id: number; readonly endnote: boolean } | undefined => {
      const blocks = defs.get(noteId);
      if (blocks === undefined) return undefined;
      let scoped = noteNumbers.get(defs);
      if (scoped === undefined) noteNumbers.set(defs, (scoped = new Map()));
      let num = scoped.get(noteId);
      if (num === undefined) {
        num = asEndnote ? nextEndnoteId++ : nextFootnoteId++;
        scoped.set(noteId, num);
        // A note inside a note stays in the note part its own marker lives in (the declaration's notes are footnotes).
        const resolve = makeNoteIdOf(asEndnote)(defs);
        const content = blocks.flatMap((inner) => proseParagraphs(docx, inner, 0, input.figures, resolve, undefined, xref));
        (asEndnote ? endnotes : footnotes).set(num, content);
      }
      return { id: num, endnote: asEndnote };
    };
  const noteIdOf = makeNoteIdOf(input.notes === 'endnote');

  const outline = outlineOf(input);
  /** The level of the heading the text is under, so a `section` scene's heading sits one level below it. */
  let depth = 1;
  for (const [index, block] of input.blocks.entries()) {
    switch (block.kind) {
      case 'frontmatter':
        if (block.fmKind !== 'titlepage') {
          sawMatter = true;
          children.push(...matterParagraphs(docx, input, block, noteIdOf, reviewContext));
        }
        break;
      case 'chapter':
        frontCount ??= children.length;
        bodyStarted = true;
        depth = block.level;
        children.push(
          new docx.Paragraph({
            heading: headingLevel(docx, block.level),
            pageBreakBefore: true,
            children: [new docx.TextRun(stripXmlIllegal(byBlock.get(index)?.label ?? block.title))],
          }),
        );
        break;
      case 'scene': {
        frontCount ??= children.length;
        // A loose first scene after a front-matter page starts the body on a page of its own, unless the recipe's
        // roman-arabic page numbering already puts the body in a new section (exporter.md §2, Front and back matter).
        const breakBody = !bodyStarted && sawMatter && input.pageNumbering !== 'roman-arabic';
        bodyStarted = true;
        const section = outline.sections.get(block);
        if (section !== undefined) {
          children.push(
            new docx.Paragraph({
              heading: headingLevel(docx, depth + 1),
              ...(breakBody ? { pageBreakBefore: true } : {}),
              children: [new docx.TextRun(stripXmlIllegal(section.label))],
            }),
          );
        }
        const sceneStart = children.length;
        const parsed = parseProse(block.body);
        const review = bodyReviewOf(reviewContext, {
          entry: input.review?.get(block.docId),
          body: block.body,
          stored: input.reviewBodies?.get(block.docId) ?? block.body,
          parsed,
          title: block.title,
        });
        const numbers = input.template.paragraphNumbers ? outline.paragraphNumbers.get(block) : undefined;
        let ordinal = 0;
        for (const prose of parsed.blocks) {
          const number = isNumberedParagraph(prose) ? numbers?.[ordinal++] : undefined;
          const lead = number === undefined ? undefined : `${number} `;
          children.push(...proseParagraphs(docx, prose, 0, input.figures, noteIdOf(parsed.notes), lead, xref, review));
        }
        review?.close();
        if (breakBody && section === undefined && children.length > sceneStart) {
          const first = children[sceneStart] as Docx.Paragraph | undefined;
          if (first !== undefined) children[sceneStart] = new docx.Paragraph({ ...first.options, pageBreakBefore: true });
        }
        break;
      }
      case 'separator':
        frontCount ??= children.length;
        bodyStarted = true;
        children.push(centred(docx, input.template.separator.plain));
        break;
      case 'backmatter':
        backMatter.push(block);
        break;
    }
  }
  frontCount ??= children.length;

  // The lists of figures and of tables, each with a line for every labelled item (exporter.md §2): a `TOC \c` field over the
  // word its captions' SEQ fields carry, written in the contents field's multi-run shape, cached with the entries so a viewer
  // that never updates a field still reads them. A recipe whose front matter already prints a list keeps that page as the
  // book's list, so no second list of the same kind is appended here.
  if (xref !== undefined) {
    const lists = [
      { list: xref.figures, printed: matterPrintsList(input.blocks, 'list-of-figures') },
      { list: xref.tables, printed: matterPrintsList(input.blocks, 'list-of-tables') },
    ];
    for (const { list, printed } of lists) {
      if (list.entries.length === 0 || printed) continue;
      children.push(new docx.Paragraph({ pageBreakBefore: true, children: [new docx.TextRun({ text: stripXmlIllegal(list.heading), bold: true })] }));
      children.push(
        ...listField(
          docx,
          ` TOC \\h \\z \\c "${list.field}" `,
          list.entries.map((entry) => (entry.title === '' ? entry.display : `${entry.display}: ${entry.title}`)),
        ),
      );
    }
  }

  // The bibliography the compile's citations produced (csl.md §14): a Heading 1 of its own and the entries under it. Each entry is a
  // paragraph of Markdown, so it goes through the same prose model the bodies do and keeps its italics.
  if (input.bibliography !== undefined && input.bibliography.markdown.trim() !== '') {
    children.push(
      new docx.Paragraph({ heading: headingLevel(docx, 1), pageBreakBefore: true, children: [new docx.TextRun(stripXmlIllegal(input.bibliography.heading))] }),
    );
    for (const paragraph of input.bibliography.markdown.split(/\n{2,}/)) {
      const parsed = parseProse(paragraph);
      for (const prose of parsed.blocks) children.push(...proseParagraphs(docx, prose, 0, input.figures, undefined, undefined, xref));
    }
  }

  // The back matter follows the bibliography, so the declaration stays the book's last page (exporter.md §2). In endnote
  // mode the declaration is a section of its own after the sections whose endnotes print at their ends, and notes inside
  // the declaration's own wording are footnotes on its page, so no Word endnote can print after the signature.
  const declarationNoteIdOf = makeNoteIdOf(false);
  const declarationBlocks = backMatter.filter((block) => block.bmKind === 'declaration');
  for (const block of backMatter) {
    if (block.bmKind === 'declaration') continue;
    children.push(...matterParagraphs(docx, input, block, noteIdOf, reviewContext));
  }
  const declarationChildren: Block[] = declarationBlocks.flatMap((block) => matterParagraphs(docx, input, block, declarationNoteIdOf, reviewContext));
  const separateDeclaration = input.notes === 'endnote' && declarationChildren.length > 0;
  if (!separateDeclaration) children.push(...declarationChildren);

  const notesRecord = (record: Map<number, Docx.Paragraph[]>): Record<string, { readonly children: readonly Docx.Paragraph[] }> | undefined =>
    record.size === 0 ? undefined : Object.fromEntries([...record].map(([id, children]) => [String(id), { children }]));

  const size = input.pageSize === undefined ? undefined : DOCX_PAGE_SIZES[input.pageSize];
  const pageProps = size === undefined ? {} : { page: { size } };
  // Section-end endnotes with continuous numbering: every endnote referenced before the declaration prints at the end of
  // the section that holds it, ahead of the declaration section.
  const endnoteProperties = separateDeclaration
    ? { position: docx.EndnotePosition.SECTION_END, restart: docx.NoteNumberRestart.CONTINUOUS }
    : undefined;
  const endnoteProps = endnoteProperties === undefined ? {} : { endnoteProperties };
  const sections =
    input.pageNumbering === 'roman-arabic'
      ? [
          ...romanArabicSections(docx, input, children, frontCount, size, endnoteProperties),
          ...(separateDeclaration ? [{ properties: { ...pageProps }, children: declarationChildren }] : []),
        ]
      : separateDeclaration
        ? [
            { properties: { ...pageProps, ...endnoteProps }, children },
            { properties: { ...pageProps }, children: declarationChildren },
          ]
        : [{ properties: pageProps, children }];

  const document = new docx.Document({
    // The core properties are XML too (docProps/core.xml), so they get the same cleaning.
    creator: stripXmlIllegal(input.author === '' ? 'Caotang' : input.author),
    title: stripXmlIllegal(input.title),
    // §2: Word offers to update the fields once, on open, and then the cached entries are replaced by the real ones. Without
    // a field there is nothing to update, so no setting and no prompt.
    features: hasContents || (xref !== undefined && (xref.figures.entries.length > 0 || xref.tables.entries.length > 0)) ? { updateFields: true } : undefined,
    styles: styleDefinitions(docx, deepest),
    footnotes: notesRecord(footnotes),
    endnotes: notesRecord(endnotes),
    // The comments part is written only when a comment went out, so a file with no review carries the parts it always did.
    ...(comments.length === 0 ? {} : { comments: { children: comments } }),
    sections,
  });

  if (reviewed.documents > 0 || reviewed.comments > 0) {
    notes.push(
      `docx: tracked changes written for ${count(reviewed.documents, 'document')} (${count(reviewed.suggestions, 'suggestion')}) and ${count(reviewed.comments, 'comment')}`,
    );
  }

  return new Uint8Array(await docx.Packer.toArrayBuffer(document));
}

/** A4 and US Letter in twips, the sizes a recipe's `pageSize` picks from. DOCX's own default is A4. */
const DOCX_PAGE_SIZES = {
  A4: { width: 11906, height: 16838 },
  Letter: { width: 12240, height: 15840 },
} as const;

/** The note resolver a body's parsed notes are given, as the DOCX main loop builds one per body. */
type NoteIdOf = (defs: ParsedProse['notes']) => NoteResolver;

/** A note's identifier to the `w:id` its marker refers to, or `undefined` when the body defines no such note. */
type NoteResolver = (noteId: string) => { readonly id: number; readonly endnote: boolean } | undefined;

/** One front- or back-matter page: its heading on a page of its own, the writer's prose, a list's entries, the signature line. */
function matterParagraphs(docx: DocxModule, input: RenderInput, block: MatterBlock, noteIdOf: NoteIdOf, context?: ReviewContext): Docx.Paragraph[] {
  const out: Docx.Paragraph[] = [];
  const heading = matterHeading(input, block);
  if (heading !== '') {
    out.push(new docx.Paragraph({ pageBreakBefore: true, children: [new docx.TextRun({ text: stripXmlIllegal(heading), bold: true })] }));
  }
  const text = matterText(block);
  if (text !== '') {
    // The whole field is one Markdown document: blank lines inside a code block or before a reference definition keep their meaning.
    const parsed = parseProse(text);
    const resolve = noteIdOf(parsed.notes);
    const review = bodyReviewOf(context, {
      entry: block.docId === undefined ? undefined : input.review?.get(block.docId),
      body: text,
      stored: text,
      parsed,
      title: matterHeading(input, block),
    });
    for (const prose of parsed.blocks) out.push(...proseParagraphs(docx, prose, 0, input.figures, resolve, undefined, undefined, review));
    review?.close();
  }
  for (const entry of matterEntries(block)) {
    out.push(new docx.Paragraph({ children: [new docx.TextRun(stripXmlIllegal(`• ${entry}`))] }));
  }
  if (block.kind === 'backmatter' && block.signatureLine === true) {
    out.push(new docx.Paragraph({ spacing: { before: 480 }, children: [new docx.TextRun(stripXmlIllegal(signatureLineText(input)))] }));
  }
  return out;
}

/** The footer every numbered page carries: the current page number, centred. */
function pageNumberFooter(docx: DocxModule): Docx.Footer {
  return new docx.Footer({
    children: [new docx.Paragraph({ alignment: docx.AlignmentType.CENTER, children: [new docx.TextRun({ children: [docx.PageNumber.CURRENT] })] })],
  });
}

/** The first page's footer: no page number shows on the title page. */
function emptyFooter(docx: DocxModule): Docx.Footer {
  return new docx.Footer({ children: [new docx.Paragraph({ children: [] })] });
}

/**
 * The recipe's `roman-arabic` page numbering (exporter.md §2, Front and back matter): the front matter (title page,
 * contents, abstract, lists, abbreviations) is lower roman from i, and the body is decimal from 1 again. Each section's
 * footer prints its current page number; the title page's own number is not printed.
 */
function romanArabicSections(
  docx: DocxModule,
  input: RenderInput,
  children: readonly Block[],
  frontCount: number,
  size: { readonly width: number; readonly height: number } | undefined,
  endnoteProperties: Docx.ISectionPropertiesOptions['endnoteProperties'],
): Docx.ISectionOptions[] {
  const front = children.slice(0, frontCount);
  const body = children.slice(frontCount);
  const sizeProps = size === undefined ? {} : { size };
  const endnoteProps = endnoteProperties === undefined ? {} : { endnoteProperties };
  const footer = pageNumberFooter(docx);
  const sections: Docx.ISectionOptions[] = [];
  if (front.length > 0) {
    const titled = hasTitlePage(input);
    sections.push({
      properties: {
        page: { ...sizeProps, pageNumbers: { start: 1, formatType: docx.NumberFormat.LOWER_ROMAN } },
        ...(titled ? { titlePage: true } : {}),
        ...endnoteProps,
      },
      footers: { default: footer, ...(titled ? { first: emptyFooter(docx) } : {}) },
      children: front,
    });
  }
  if (body.length > 0) {
    sections.push({
      properties: { page: { ...sizeProps, pageNumbers: { start: 1, formatType: docx.NumberFormat.DECIMAL } }, ...endnoteProps },
      footers: { default: footer },
      children: body,
    });
  }
  return sections.length > 0 ? sections : [{ properties: {}, children }];
}

/**
 * The named styles the contract requires (`Heading 2` for a section scene included), and the one the field's entries
 * are formatted with. `docx` writes `TOC1` and `TOC2` only when they are defined, so they are.
 */
function styleDefinitions(docx: DocxModule, deepest: number): Docx.IStylesOptions {
  // Headings and contents styles below level 2 are defined only when the file reaches them (a book with parts), so a book
  // without parts carries the same styles part it always did.
  const deeper = [3, 4, 5, 6].filter((level) => level <= deepest);
  const deeperHeadings: Partial<Record<`heading${3 | 4 | 5 | 6}`, Docx.IBaseParagraphStyleOptions>> = {};
  for (const level of deeper) {
    deeperHeadings[`heading${level as 3 | 4 | 5 | 6}`] = {
      run: { font: BODY_FONT, size: Math.max(BODY_SIZE, 28 - (level - 2) * 2), bold: true },
      paragraph: { spacing: { before: 240, after: 240 }, outlineLevel: level - 1 },
    };
  }
  return {
    default: {
      document: {
        run: { font: BODY_FONT, size: BODY_SIZE },
        paragraph: { spacing: { line: 360 } },
      },
      title: {
        run: { font: BODY_FONT, size: 52, bold: true },
        paragraph: { alignment: docx.AlignmentType.CENTER, spacing: { before: 2400, after: 240 } },
      },
      heading1: {
        run: { font: BODY_FONT, size: 32, bold: true },
        paragraph: { spacing: { before: 240, after: 360 }, outlineLevel: 0 },
      },
      heading2: {
        run: { font: BODY_FONT, size: 28, bold: true },
        paragraph: { spacing: { before: 240, after: 240 }, outlineLevel: 1 },
      },
      ...deeperHeadings,
    },
    paragraphStyles: [
      {
        id: 'Normal',
        name: 'Normal',
        quickFormat: true,
        run: { font: BODY_FONT, size: BODY_SIZE },
        paragraph: { spacing: { line: 360, after: 160 } },
      },
      {
        id: 'TOC1',
        name: 'toc 1',
        basedOn: 'Normal',
        next: 'Normal',
        run: { font: BODY_FONT, size: BODY_SIZE },
        paragraph: { spacing: { after: 100 } },
      },
      {
        id: 'TOC2',
        name: 'toc 2',
        basedOn: 'Normal',
        next: 'Normal',
        run: { font: BODY_FONT, size: BODY_SIZE },
        paragraph: { spacing: { after: 100 }, indent: { left: 240 } },
      },
      ...deeper.map((level) => ({
        id: `TOC${level}`,
        name: `toc ${level}`,
        basedOn: 'Normal',
        next: 'Normal',
        run: { font: BODY_FONT, size: BODY_SIZE },
        paragraph: { spacing: { after: 100 }, indent: { left: 240 * (level - 1) } },
      })),
      {
        // A figure's caption (pictures.md §4, the DOCX row): the built-in Caption style, smaller and italic.
        id: 'Caption',
        name: 'Caption',
        basedOn: 'Normal',
        next: 'Normal',
        run: { font: BODY_FONT, size: 20, italics: true },
        paragraph: { alignment: docx.AlignmentType.CENTER, spacing: { after: 240 } },
      },
    ],
  };
}

/** Text for the literal XML the contents field is written as. */
const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/**
 * The contents field as literal XML paragraphs (see "Why the field is written by hand" above): a dirty complex field
 * (`fldChar begin` + `instrText` + `fldChar separate`) ahead of the first cached entry, one `toc N` paragraph per
 * entry, `fldChar end` on the last. The instruction `TOC \h \o "1-N"` reaches the deepest heading level the file
 * uses; `\h` makes the entries Word regenerates clickable (there are no `_Toc` bookmarks to link to in the cache).
 */
function tocField(docx: DocxModule, entries: readonly { readonly label: string; readonly level: number }[], deepest: number): Docx.FileChild[] {
  return fieldParagraphs(
    docx,
    ` TOC \\h \\o "1-${deepest}" `,
    entries.map((entry) => ({ text: entry.label, style: `TOC${Math.min(6, Math.max(1, entry.level))}` })),
  );
}

/** A list of figures or tables: a `TOC \\c` field over the identifier its captions' SEQ fields carry (exporter.md §2). */
function listField(docx: DocxModule, instruction: string, entries: readonly string[]): Docx.FileChild[] {
  return fieldParagraphs(docx, instruction, entries.map((text) => ({ text, style: 'TOC1' })));
}

/**
 * A Word index field as literal XML in the shape Word writes (see `tocField`): begin, instruction and separate each in their
 * own run ahead of the first cached entry, one paragraph per entry carrying `w:tab`, the end on the last. The instruction
 * is escaped here, so a quoted identifier such as `TOC \\c "Figure"` reaches the XML as `&quot;Figure&quot;`.
 */
function fieldParagraphs(docx: DocxModule, instruction: string, entries: readonly { readonly text: string; readonly style: string }[]): Docx.FileChild[] {
  const tabs = '<w:tabs><w:tab w:val="clear" w:pos="9026"/><w:tab w:val="right" w:pos="9025" w:leader="dot"/></w:tabs>';
  return entries.map((entry, index) => {
    const runs = [
      ...(index === 0
        ? [
            '<w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r>',
            `<w:r><w:instrText xml:space="preserve">${escapeXml(instruction)}</w:instrText></w:r>`,
            '<w:r><w:fldChar w:fldCharType="separate"/></w:r>',
          ]
        : []),
      `<w:r><w:t xml:space="default">${escapeXml(stripXmlIllegal(entry.text))}</w:t><w:tab/></w:r>`,
      ...(index === entries.length - 1 ? ['<w:r><w:fldChar w:fldCharType="end"/></w:r>'] : []),
    ];
    // One component per paragraph: fromXmlString writes the XML's single root element.
    return docx.ImportedXmlComponent.fromXmlString(`<w:p><w:pPr><w:pStyle w:val="${entry.style}"/>${tabs}</w:pPr>${runs.join('')}</w:p>`) as unknown as Docx.FileChild;
  });
}

/** The Word heading style for an outline level, from Heading 1 to Heading 6. */
function headingLevel(docx: DocxModule, level: number): (typeof docx.HeadingLevel)[keyof typeof docx.HeadingLevel] {
  const levels = [
    docx.HeadingLevel.HEADING_1,
    docx.HeadingLevel.HEADING_2,
    docx.HeadingLevel.HEADING_3,
    docx.HeadingLevel.HEADING_4,
    docx.HeadingLevel.HEADING_5,
    docx.HeadingLevel.HEADING_6,
  ] as const;
  return levels[Math.min(6, Math.max(1, level)) - 1] ?? docx.HeadingLevel.HEADING_1;
}

function centred(docx: DocxModule, text: string): Docx.Paragraph {
  return new docx.Paragraph({
    alignment: docx.AlignmentType.CENTER,
    children: [new docx.TextRun(stripXmlIllegal(text))],
  });
}

/**
 * One prose block as DOCX paragraphs. A heading inside a body is set as bold body
 * text rather than as Heading 1, so an author's own `#` line cannot add an entry to
 * the contents. A figure becomes an `ImageRun` paragraph followed by its caption in
 * the Caption style (pictures.md §4); a placement whose file is missing degrades to
 * its caption as a plain paragraph.
 */
function proseParagraphs(
  docx: DocxModule,
  block: ProseBlock,
  indent: number,
  figures: FigurePack | undefined,
  noteId?: NoteResolver,
  lead?: string,
  crossref?: CrossRefPlan,
  review?: BodyReview,
): Docx.Paragraph[] {
  switch (block.kind) {
    case 'paragraph': {
      // A labelled table caption (`Table: … {#tbl:name}`, exporter.md §2): the word, a SEQ field and the caption.
      if (block.label !== undefined && crossref?.items.has(block.label) === true) {
        return tableCaptionParagraph(docx, block, crossref, noteId, figures, review);
      }
      return [paragraph(docx, lead === undefined ? block.runs : [{ text: lead }, ...block.runs], indent, noteId, review)];
    }
    case 'heading':
      // `markRun` keeps the body offsets the runs stand at, so a pending change inside a heading can still be placed.
      return [paragraph(docx, block.runs.map((run) => markRun(run, { strong: true })), indent, noteId, review)];
    case 'break':
      return [centred(docx, '* * *')];
    case 'figure':
      return figureParagraphs(docx, block, figures, crossref);
    case 'quote':
      return block.blocks.flatMap((inner) => proseParagraphs(docx, inner, indent + QUOTE_INDENT, figures, noteId, undefined, crossref, review));
    case 'list':
      return block.items.flatMap((item, index) => {
        const marker = block.ordered ? `${index + 1}. ` : '• ';
        return item.flatMap((inner, position) =>
          proseParagraphs(docx, inner, indent + LIST_INDENT, figures, noteId, position === 0 ? marker : undefined, crossref, review),
        );
      });
    case 'code':
      return block.text.split('\n').map((line) =>
        paragraph(docx, [{ text: line, code: true }], indent, noteId, review),
      );
  }
}

/** The label's entry in the compile's plan, when it is one this compile numbered. */
function labelledEntry(crossref: CrossRefPlan | undefined, label: string | undefined): CrossRefEntry | undefined {
  return label === undefined ? undefined : crossref?.items.get(label);
}

/**
 * A numbered caption as Word writes one: the word, a `SEQ` field cached with the compile's number (so a viewer that never
 * updates a field still reads "Figure 1", and Word recounts it when it updates), then ": " and the caption's runs.
 */
function numberedCaption(docx: DocxModule, item: CrossRefEntry, caption: readonly Docx.ParagraphChild[]): Docx.Paragraph {
  return new docx.Paragraph({
    style: 'Caption',
    children: [
      new docx.TextRun(stripXmlIllegal(`${item.word} `)),
      new docx.SimpleField(`SEQ ${item.word} \\* ARABIC`, String(item.number)),
      ...(caption.length === 0 ? [] : [new docx.TextRun({ text: ': ' }), ...caption]),
    ],
  });
}

/** A labelled table's caption in the Caption style, its runs the caption's own marks and any picture it holds embedded. */
function tableCaptionParagraph(
  docx: DocxModule,
  block: Extract<ProseBlock, { kind: 'paragraph' }>,
  crossref: CrossRefPlan,
  noteId?: NoteResolver,
  figures?: FigurePack,
  review?: BodyReview,
): Docx.Paragraph[] {
  const item = labelledEntry(crossref, block.label);
  if (item === undefined) return [paragraph(docx, block.runs, 0, noteId, review)];
  const images = block.runs.filter((run) => run.image !== undefined);
  const captionChildren = (runs: readonly Run[]): Docx.ParagraphChild[] =>
    review === undefined ? runs.map((run) => textRun(docx, run, noteId)) : review.children(runs, noteId);
  if (images.length === 0) return [numberedCaption(docx, item, captionChildren(block.runs))];
  // A picture in the caption is a picture: route each image run through the figure renderer (so it embeds with its
  // alt text as the `docPr descr`), and keep the one numbered table caption beside it.
  const out: Docx.Paragraph[] = [];
  for (const run of images) {
    if (run.image !== undefined) out.push(...figureParagraphs(docx, { kind: 'figure', image: run.image }, figures, crossref));
  }
  const textRuns = block.runs.filter((run) => run.image === undefined);
  out.push(numberedCaption(docx, item, captionChildren(textRuns)));
  return out;
}

/** A figure as an `ImageRun` sized by extent, then its caption in the Caption style; the alt text is the `docPr descr`. */
function figureParagraphs(docx: DocxModule, block: Extract<ProseBlock, { kind: 'figure' }>, figures: FigurePack | undefined, crossref?: CrossRefPlan): Docx.Paragraph[] {
  const figure: ResolvedFigure | undefined = figures?.figures.get(block.image.url);
  const item = labelledEntry(crossref, block.label);
  // The caption is this placement's own title, then the registry record's caption: never another placement's, since the
  // pack keeps one entry per asset and url.
  const placement = placementCaptionOf(block.image.title);
  const captionText = placement !== '' ? placement : (figure?.recordCaption ?? '');
  const altText = block.image.alt !== '' ? block.image.alt : figure === undefined ? '' : figure.recordAlt !== '' ? figure.recordAlt : captionText;
  // Decorative is this placement's own flag combined with the registry record's default, never another placement's.
  const decoded = decodePlacementTitle(block.image.title);
  const decorative = (decoded.kind === 'placement' && decoded.decorative) || (figure?.recordDecorative ?? false);
  if (figure === undefined || figure.image === undefined) {
    const text = captionText !== '' ? captionText : altText !== '' ? altText : (item?.title ?? '');
    if (item !== undefined) {
      // A labelled picture that cannot be embedded keeps its numbered caption, so Word's SEQ fields count every figure
      // of the compile and the ones after it keep the numbers the plan gave them (exporter.md §2).
      return [numberedCaption(docx, item, text === '' ? [] : [new docx.TextRun(stripXmlIllegal(text))])];
    }
    return text === '' ? [] : [paragraph(docx, [{ text }], 0)];
  }
  const { width, height } = extentOf(figure.image.width, figure.image.height);
  const run = new docx.ImageRun({
    type: figure.image.name.endsWith('.jpg') ? 'jpg' : 'png',
    data: figure.image.bytes,
    transformation: { width, height },
    altText: {
      name: `picture ${figure.image.name}`,
      description: decorative ? '' : altText,
      ...(captionText === '' ? {} : { title: captionText }),
    },
  });
  const out = [new docx.Paragraph({ alignment: docx.AlignmentType.CENTER, children: [run] })];
  if (item !== undefined) {
    // A placement with no caption title prints the plan's title (the alt text), the caption the list of figures carries.
    const text = captionText === '' ? item.title : captionText;
    const caption = text === '' ? [] : [new docx.TextRun(stripXmlIllegal(text))];
    out.push(numberedCaption(docx, item, caption));
  } else if (captionText !== '') {
    out.push(new docx.Paragraph({ style: 'Caption', children: [new docx.TextRun(stripXmlIllegal(captionText))] }));
  }
  return out;
}

function paragraph(
  docx: DocxModule,
  runs: readonly Run[],
  indent: number,
  noteId?: NoteResolver,
  review?: BodyReview,
): Docx.Paragraph {
  return new docx.Paragraph({
    indent: indent > 0 ? { left: indent } : undefined,
    children: review === undefined ? runs.map((run) => textRun(docx, run, noteId)) : review.children(runs, noteId),
  });
}

function textRun(
  docx: DocxModule,
  run: Run,
  noteId?: (noteId: string) => { readonly id: number; readonly endnote: boolean } | undefined,
): Docx.ParagraphChild {
  if (run.br === true) return new docx.TextRun({ break: 1 });
  if (run.noteId !== undefined) {
    // The marker becomes the format's own reference; a note the resolver cannot place stays its written text.
    const note = noteId?.(run.noteId);
    if (note !== undefined) return note.endnote ? new docx.EndnoteReferenceRun(note.id) : new docx.FootnoteReferenceRun(note.id);
    return new docx.TextRun({ text: stripXmlIllegal(`[^${run.noteId}]`), ...runMarks(run) });
  }
  return new docx.TextRun({ text: stripXmlIllegal(plainRuns([run])), ...runMarks(run) });
}

function runMarks(run: Run): { readonly bold?: true; readonly italics?: true; readonly font?: string } {
  return {
    bold: run.strong === true ? true : undefined,
    italics: run.em === true ? true : undefined,
    font: run.code === true ? MONO_FONT : undefined,
  };
}

/**
 * What a compile's review needs document-wide: the comments part, the ids Word wants unique, the compile log's notes
 * and the counts its one line about the review names.
 */
interface ReviewContext {
  readonly docx: DocxModule;
  readonly comments: Docx.ICommentOptions[];
  readonly ids: { revision: number; comment: number };
  readonly notes: string[];
  readonly reviewed: { documents: number; suggestions: number; comments: number };
}

/** One document's pending review as the renderer writes it. */
interface BodyReview {
  /** The paragraph children one run list becomes, with the document's pending changes written into them. */
  children(runs: readonly Run[], noteId?: NoteResolver): Docx.ParagraphChild[];
  /** What the walk wrote and what it left out, said in the compile log. */
  close(): void;
}

/**
 * One document's review as the renderer asks for it: the entry, the body it is written into, the body its offsets are
 * into, that body's parse and the title the compile log names it by.
 */
interface ReviewRequest {
  readonly entry: ReviewEntry | undefined;
  /** The body the renderer writes. */
  readonly body: string;
  /** The body the entry's offsets are into: the stored body, which a compile may have rewritten. */
  readonly stored: string;
  /** The parse of `body`, which tells the walk which offsets the file writes as the body's own characters. */
  readonly parsed: ParsedProse;
  readonly title: string;
}

/** The options a tracked-change run takes. `docx` declares `date` required; a change the entry dates no time for writes none. */
type TrackedRunOptions = ConstructorParameters<DocxModule['InsertedTextRun']>[0];

/**
 * The value a comment with no date is given. `docx` writes the clock's own `new Date()` for a comment handed none,
 * which would stamp a reviewer's comment with the compile's time; a value whose `toISOString` is undefined leaves the
 * attribute out, as an entry that names no time asks.
 */
const NO_COMMENT_DATE = { toISOString: () => undefined } as unknown as Date;

/** A number with the word it counts, in the singular or the plural. */
const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * One document's pending review, walked and written: `undefined` when the project holds no entry for the document, so a
 * document with nothing pending is written exactly as it was, and when the compile rewrote the body the entry's offsets
 * are into — which is named in the log rather than written at an offset into another text.
 */
function bodyReviewOf(context: ReviewContext | undefined, request: ReviewRequest): BodyReview | undefined {
  if (context === undefined || request.entry === undefined) return undefined;
  const { entry, body, stored, parsed, title } = request;
  if (stored !== body) {
    context.notes.push(
      `docx: the review of "${title}" was left out because this compile rewrote its body (${count(entry.suggestions.length, 'suggestion')} and ${count(entry.comments.length, 'comment')})`,
    );
    return undefined;
  }
  const { docx } = context;
  const walk: ReviewWalk = reviewWalk(body, entry, parsed);
  /** This document's comments, by the id the entry gives them — local to the entry — to the `w:id` their range carries. */
  const commentIds = new Map<string, number>();
  const written = new Set<string>();
  const commentIdOf = (comment: ReviewComment): number => {
    const held = commentIds.get(comment.id);
    if (held !== undefined) return held;
    const id = context.ids.comment;
    context.ids.comment += 1;
    commentIds.set(comment.id, id);
    return id;
  };
  const write = (items: readonly ReviewItem[], noteId?: NoteResolver): Docx.ParagraphChild[] => {
    const out: Docx.ParagraphChild[] = [];
    for (const item of items) {
      switch (item.kind) {
        case 'text':
          out.push(
            item.inserted === undefined
              ? textRun(docx, { ...item.run, text: item.text }, noteId)
              : insertedRun(docx, context, item.run, item.text, item.inserted),
          );
          break;
        case 'delete':
          out.push(deletedRun(docx, context, item.suggestion));
          break;
        case 'comment-start':
          out.push(new docx.CommentRangeStart(commentIdOf(item.comment)));
          break;
        case 'comment-end':
          out.push(new docx.CommentRangeEnd(commentIdOf(item.comment)));
          break;
        case 'comment-reference': {
          const id = commentIdOf(item.comment);
          // The comments part carries each comment once, written when its reference is: a comment nothing points at is not one.
          if (!written.has(item.comment.id)) {
            written.add(item.comment.id);
            context.comments.push(commentOptions(docx, id, item.comment));
          }
          // Word writes a comment's reference inside a run of its own; `docx` hands it over as a bare paragraph child.
          out.push(new docx.TextRun({ children: [new docx.CommentReference(id)] }));
          break;
        }
      }
    }
    return out;
  };
  return {
    children: (runs, noteId) => write(walk.items(runs), noteId),
    close() {
      settleReview(context, title, walk.tally);
    },
  };
}

/** A piece of the body an insertion covers, as Word's own inserted run. */
function insertedRun(docx: DocxModule, context: ReviewContext, run: Run, text: string, suggestion: ReviewSuggestion): Docx.ParagraphChild {
  return new docx.InsertedTextRun(trackedOptions(context, suggestion, { text: stripXmlIllegal(text), ...runMarks(run) }));
}

/**
 * A deleted fragment as the deleted run Word shows. The fragment is written as the review holds it — markup, spaces and
 * line breaks included — because it is the text that would come back, and a reader that reads the file back has to find
 * the fragment that was written. Its words are not parsed into marks: a tracked deletion carries no formatting of its
 * own. The walk leaves out a fragment that spans a paragraph break, which one deleted run cannot carry.
 */
function deletedRun(docx: DocxModule, context: ReviewContext, suggestion: ReviewSuggestion): Docx.ParagraphChild {
  return new docx.DeletedTextRun(trackedOptions(context, suggestion, { text: stripXmlIllegal(suggestion.text) }));
}

/** A tracked-change run's options: the change's own author — Caotang when it names none — and its date only when it has one. */
function trackedOptions(
  context: ReviewContext,
  suggestion: ReviewSuggestion,
  rest: { readonly text: string } & ReturnType<typeof runMarks>,
): TrackedRunOptions {
  const id = context.ids.revision;
  context.ids.revision += 1;
  return {
    id,
    author: suggestion.author ?? 'Caotang',
    ...(suggestion.date === undefined ? {} : { date: suggestion.date }),
    ...rest,
  } as TrackedRunOptions;
}

/** One comment as the comments part carries it: the reviewer's words, name and date — and no date when the entry names none. */
function commentOptions(docx: DocxModule, id: number, comment: ReviewComment): Docx.ICommentOptions {
  const parsed = comment.date === undefined ? Number.NaN : Date.parse(comment.date);
  return {
    id,
    author: comment.author ?? 'Caotang',
    date: Number.isFinite(parsed) ? new Date(parsed) : NO_COMMENT_DATE,
    children: [new docx.Paragraph({ children: [new docx.TextRun(stripXmlIllegal(comment.text))] })],
  };
}

/** What one document's review wrote, counted for the compile log, with a note for what the walk could not write. */
function settleReview(context: ReviewContext, title: string, tally: ReviewTally): void {
  const { notes, reviewed } = context;
  if (tally.dropped > 0) {
    notes.push(
      `docx: ${count(tally.dropped, 'suggestion')} in "${title}" no longer ${tally.dropped === 1 ? 'matches' : 'match'} the text and ${tally.dropped === 1 ? 'was' : 'were'} dropped`,
    );
  }
  if (tally.unplaced > 0) {
    notes.push(
      `docx: ${count(tally.unplaced, 'suggestion')} in "${title}" ${tally.unplaced === 1 ? 'stands' : 'stand'} in no text this file writes, so ${tally.unplaced === 1 ? 'it was' : 'they were'} left out`,
    );
  }
  if (tally.partial > 0) {
    notes.push(
      `docx: ${count(tally.partial, 'suggestion')} in "${title}" ${tally.partial === 1 ? 'covers' : 'cover'} words this file writes as markup, so only part of the change could be marked`,
    );
  }
  if (tally.spanning > 0) {
    notes.push(
      `docx: ${count(tally.spanning, 'suggestion')} in "${title}" ${tally.spanning === 1 ? 'spans' : 'span'} a paragraph break, which this file cannot mark as a deletion, so ${tally.spanning === 1 ? 'it was' : 'they were'} left out`,
    );
  }
  if (tally.commentsDropped > 0) {
    notes.push(
      `docx: ${count(tally.commentsDropped, 'comment')} in "${title}" no longer ${tally.commentsDropped === 1 ? 'matches' : 'match'} the text it ${tally.commentsDropped === 1 ? 'was' : 'were'} anchored to and ${tally.commentsDropped === 1 ? 'was' : 'were'} dropped`,
    );
  }
  if (tally.commentsUnplaced > 0) {
    notes.push(
      `docx: ${count(tally.commentsUnplaced, 'comment')} in "${title}" ${tally.commentsUnplaced === 1 ? 'stands' : 'stand'} in text this file does not write, so ${tally.commentsUnplaced === 1 ? 'it was' : 'they were'} left out`,
    );
  }
  reviewed.suggestions += tally.suggestions;
  reviewed.comments += tally.comments;
  if (tally.suggestions > 0) reviewed.documents += 1;
}
