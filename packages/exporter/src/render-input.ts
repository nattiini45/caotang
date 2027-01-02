/**
 * What every renderer is handed — the flat blocks and the template variables —
 * and the helpers they all read from it: the title page's lines, the chapter and section headings in
 * order (the binder chapter list the contents lists are built from, exporter.md §3a: "the
 * **same binder chapter list** the MD/DOCX TOC renderers consume"), and the hierarchical
 * heading and paragraph numbers a template may print (exporter.md §2, Export templates).
 */

import type { ExportTemplate, TitlePageField } from './template.js';
import { chapterLabel, partLabel, sectionLabel, type EnclosingPart } from './template.js';
import { boilerplateFor, generatedChapterHeading, type Boilerplate } from './boilerplate.js';
import type { FlatBlock } from './types.js';
import type { FigurePack } from './figures.js';
import type { PictureExportMode } from './types.js';
import type { BibliographyBlock } from './citations.js';
import type { CrossRefPlan } from './crossref.js';
import type { ReviewEntry } from '@caotang/review';
import { isNumberedParagraph, parseProse } from './prose.js';

export interface RenderInput {
  readonly blocks: readonly FlatBlock[];
  readonly title: string;
  /** Empty when the project has no author on record. */
  readonly author: string;
  /** The academic template's title page lines (exporter.md §2); empty when the recipe gives none. */
  readonly institution?: string;
  readonly course?: string;
  readonly supervisor?: string;
  /** The academic Deckblatt's further lines (exporter.md §2, Front and back matter): Fachsemester, Modul, Semester, Matrikelnummer. */
  readonly subjectSemester?: string;
  readonly module?: string;
  readonly semester?: string;
  readonly matriculationNumber?: string;
  /** `YYYY-MM-DD`, the date the title page shows. */
  readonly date: string;
  readonly template: ExportTemplate;
  /** Whether the contents list is wanted for this format and recipe. */
  readonly toc: boolean;
  /** The contents heading in the project's language, or the recipe's own. Absent: "Contents". */
  readonly contentsLabel?: string;
  /** The page numbering a recipe asked for (exporter.md §2, Front and back matter). Absent: the format's own. Only DOCX reads it. */
  readonly pageNumbering?: 'roman-arabic';
  /** The paper, A4 or Letter (exporter.md §2). Absent: the format's own (A4 for DOCX and the prose PDF). */
  readonly pageSize?: 'A4' | 'Letter';
  /**
   * The words the renderer generates, in the project's language (i18n.md §7.1): the contents heading, a chapter heading for a
   * folder with no title, an empty title, and the landmark labels. The compile resolves it once for every format; a direct
   * renderer call without it reads English.
   */
  readonly boilerplate?: Boilerplate;
  /**
   * How this compile treats the pictures placed in the bodies (pictures.md §4): `copy` and `link`
   * are the Markdown modes, `placeholder` and `drop` the plain-text ones. Absent: the format's
   * default (Markdown `copy`, text `placeholder`), or no rewriting at all when there are no
   * figures to resolve.
   */
  readonly pictures?: PictureExportMode;
  /**
   * Where the prose formats put a footnote's text (exporter.md §3): `footnote` (absent = this) at the page's foot in
   * DOCX and at the chapter's end in EPUB and plain text; `endnote` at the document's end in DOCX and the book's end in
   * EPUB and plain text. The Markdown renderer never reads it — a body keeps `[^n]` as written.
   */
  readonly notes?: 'footnote' | 'endnote';
  /** The Markdown copy's assets folder beside the export: `<name>.assets`. Set for `copy` only. */
  readonly assetsDir?: string;
  /** The resolved figures of this compile, keyed by the destination as written. The renderers look placements up here. */
  readonly figures?: FigurePack;
  /**
   * The bibliography the compile's citations produced (csl.md §14): its heading, in the project's language, and its entries as
   * Markdown paragraphs, already in the style's order. Absent when the recipe names no citation style or no body cites anything,
   * which is every compile that shipped before citations.
   */
  readonly bibliography?: BibliographyBlock;
  /**
   * The compile's cross-references (exporter.md §2): every labelled figure, table and heading with its number, and the two
   * lists. Absent when no body writes a label or a reference, which is every compile that shipped before them.
   */
  readonly crossref?: CrossRefPlan;
  /**
   * Each document's pending review, by document id (review.md): the suggestions and comments a redline left, which a DOCX
   * compile writes as Word's tracked changes and comments. Absent for every other format — no other one has them — and
   * for a compile whose project holds nothing pending.
   */
  readonly review?: ReadonlyMap<string, ReviewEntry>;
  /**
   * The stored body each review entry's offsets are into, by document id (review.md): a compile may rewrite a body — its
   * cross-references or its citations resolved — and an entry's offsets are into the text the project holds, not into the
   * rewritten one. A document the map does not hold was not rewritten. Only the DOCX reads it.
   */
  readonly reviewBodies?: ReadonlyMap<string, string>;
}

/** The heading the contents list carries. */
export function contentsHeading(input: RenderInput): string {
  return input.contentsLabel ?? boilerplateOf(input).contents;
}

/** The words this renderer generates, in the project's language; English when the caller gave none. */
export function boilerplateOf(input: RenderInput): Boilerplate {
  return input.boilerplate ?? boilerplateFor(undefined);
}

/** One title-page line under the title, with the field it came from. */
export interface TitlePageEntry {
  readonly field: TitlePageField;
  readonly value: string;
}

/**
 * The title page's lines under the title, in the order the template lists them (exporter.md §2). A field with no value
 * prints nothing; `date` is always set. The default template lists `author` and `date`, which is the title page every
 * compile wrote before templates; the academic template adds `institution`, `course` and `supervisor`.
 */
export function titlePageEntries(input: RenderInput): TitlePageEntry[] {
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
  return input.template.titlePageFields.flatMap((field) => {
    const value = values[field];
    return value === '' ? [] : [{ field, value }];
  });
}

/** The title page's lines under the title as plain strings, for a renderer that prints every line the same way. */
export function titlePageLines(input: RenderInput): string[] {
  return titlePageEntries(input).map((entry) => entry.value);
}

export interface ChapterHeading {
  /** The heading as it reads, `1. The Landing`, or a part's own label. */
  readonly label: string;
  readonly number: number;
  /** The heading's hierarchical number in the outline: `1`, `1.1`, `1.1.1` (exporter.md §2). */
  readonly headingNumber: string;
  readonly title: string;
  /** The folder's depth under the section (the block's `level`): 1 at the top, 2 for a chapter inside a part. */
  readonly level: number;
  /** Whether this heading is a part's (a folder that holds chapters). */
  readonly part: boolean;
  /** The index of the heading's block in `input.blocks`. */
  readonly blockIndex: number;
}

/** A `section` scene's numbered heading, by the block it heads. */
export interface SectionHeading {
  readonly label: string;
  readonly headingNumber: string;
}

/**
 * The heading and paragraph numbering of one render input, computed in one walk: the chapter and part headings with
 * their labels, each `section` scene's labelled heading, and the numbers of each scene's numbered paragraphs.
 */
export interface Outline {
  readonly headings: readonly ChapterHeading[];
  readonly sections: ReadonlyMap<FlatBlock, SectionHeading>;
  /** A scene's numbered paragraphs' numbers, in order; absent when its paragraphs are unnumbered. */
  readonly paragraphNumbers: ReadonlyMap<FlatBlock, readonly string[]>;
}

/** The deepest number has one segment per heading level Word's styles carry; deeper headings clamp to the sixth. */
const MAX_NUMBER_DEPTH = 6;

/**
 * Every heading in document order, parts and chapters, with the label each renders under, and the one numbering
 * sequence a numbered template prints (exporter.md §2, Export templates). A chapter's label is filled with the part it
 * sits in: the nearest part heading above it at a lower level, so a prologue after a part's last chapter is in no part.
 * A folder the writer left untitled is headed in the project language ("Chapter 1", "Kapitel 1"), never "1. ".
 *
 * Numbering begins at the first chapter or part heading; a scene before it is unnumbered, and a `section` scene there
 * prints its title alone. From there one counter serves every numbered item: a chapter or part heading sits at its
 * folder depth, a `section` scene heading or a paragraph directly in a chapter sits one level below the chapter, and a
 * paragraph inside a `section` scene sits one level below that heading. Items at the same depth share that counter, so a
 * section heading after two paragraphs is `1.3` and never repeats `1.1`; a new item at a shallower or equal depth resets
 * the deeper counters. The depth is capped at six segments, matching the deepest heading style, so a section or
 * paragraph under a level-6 heading continues the sixth segment.
 */
export function outlineOf(input: RenderInput): Outline {
  const headings: ChapterHeading[] = [];
  const sections = new Map<FlatBlock, SectionHeading>();
  const paragraphNumbers = new Map<FlatBlock, readonly string[]>();
  const words = boilerplateOf(input);
  const openParts: (EnclosingPart & { readonly level: number })[] = [];
  /** The count at each depth of the one numbering sequence; `counters[0]` is the top level. */
  const counters: number[] = [];
  let started = false;
  let headingDepth = 0;

  /** Takes the next number at `depth`, resetting deeper counters, and returns its path (`1.2.1`). */
  const takeNumber = (depth: number): string => {
    const at = Math.min(MAX_NUMBER_DEPTH, Math.max(1, depth));
    while (counters.length < at) counters.push(0);
    counters.length = at;
    counters[at - 1] = (counters[at - 1] ?? 0) + 1;
    // An ancestor with no item of its own reads as 1, so a jump in depth never prints a zero segment.
    return counters.map((count) => (count === 0 ? 1 : count)).join('.');
  };

  input.blocks.forEach((block, blockIndex) => {
    if (block.kind === 'chapter') {
      started = true;
      // Headings past level 6 are capped as the renderers cap their style, and a missing level reads as the top one.
      const rawLevel = Number.isFinite(block.level) ? block.level : 1;
      headingDepth = Math.min(MAX_NUMBER_DEPTH, Math.max(1, rawLevel));
      const headingNumber = takeNumber(headingDepth);

      while (openParts.length > 0 && (openParts[openParts.length - 1]?.level ?? 0) >= block.level) openParts.pop();
      const part = block.part === true;
      const untitled = block.title.trim() === '';
      const fallback = part ? words.untitled : generatedChapterHeading(words, block.number);
      // A numbered template (the professional layout) numbers an untitled heading through its label too, so the
      // localized fallback reads "1.1 Chapter 1" rather than a bare "Chapter 1" beside paragraph 1.1.1. The default
      // and academic templates keep the bare fallback.
      const label = untitled
        ? input.template.numberedHeadings
          ? part
            ? partLabel(input.template, block.number, fallback, headingNumber)
            : chapterLabel(input.template, block.number, fallback, openParts[openParts.length - 1], headingNumber)
          : fallback
        : part
          ? partLabel(input.template, block.number, block.title, headingNumber)
          : chapterLabel(input.template, block.number, block.title, openParts[openParts.length - 1], headingNumber);
      if (part) openParts.push({ number: block.number, title: block.title, level: block.level });
      headings.push({ label, number: block.number, headingNumber, title: block.title, level: block.level, part, blockIndex });
      return;
    }
    if (block.kind !== 'scene') return;

    const title = sectionTitle(block, words.untitled);
    if (!started) {
      // Before the first chapter or part heading nothing is numbered; a section heading prints its title alone.
      if (title !== undefined) sections.set(block, { label: title, headingNumber: '' });
      return;
    }

    let paragraphDepth: number;
    if (title !== undefined) {
      const headingNumber = takeNumber(headingDepth + 1);
      sections.set(block, { label: sectionLabel(input.template, headingNumber, title), headingNumber });
      paragraphDepth = headingDepth + 2;
    } else {
      paragraphDepth = headingDepth + 1;
    }
    if (!input.template.paragraphNumbers) return;
    const numbers: string[] = [];
    for (const prose of parseProse(block.body).blocks) {
      if (isNumberedParagraph(prose)) numbers.push(takeNumber(paragraphDepth));
    }
    paragraphNumbers.set(block, numbers);
  });

  return { headings, sections, paragraphNumbers };
}

/** Every chapter and part heading in document order, with the label and number each renders under. */
export function chapterHeadings(input: RenderInput): ChapterHeading[] {
  return [...outlineOf(input).headings];
}

/** The headings by the index of their block, for a renderer that walks `input.blocks` and needs each heading's label. */
export function headingsByBlock(input: RenderInput): Map<number, ChapterHeading> {
  return new Map(chapterHeadings(input).map((heading) => [heading.blockIndex, heading] as const));
}

/** Whether the compile has a part heading, which moves every chapter heading one level down in Word. */
export function hasParts(input: RenderInput): boolean {
  return input.blocks.some((block) => block.kind === 'chapter' && block.part === true);
}

/**
 * The heading a `section` scene prints before numbering: its own title, or — when the writer left it blank — the project's
 * word for an untitled document, so the heading is never empty. `undefined` for any other scene, and for a blank title when
 * the caller gave no word.
 */
export function sectionTitle(block: FlatBlock, untitled?: string): string | undefined {
  if (block.kind !== 'scene' || block.style !== 'section') return undefined;
  const title = block.title.trim();
  if (title !== '') return title;
  return untitled;
}

export interface ContentsEntry {
  readonly label: string;
  /**
   * The entry's outline level: a part or a chapter at its folder depth (1 for a chapter of a book without parts), and a `section`
   * scene's heading one below the heading it follows.
   */
  readonly level: number;
}

/** The Word contents list's entries in document order: each part and chapter heading, and each section heading under it. */
export function contentsEntries(input: RenderInput): ContentsEntry[] {
  const out: ContentsEntry[] = [];
  const { headings, sections } = outlineOf(input);
  const byBlock = new Map(headings.map((heading) => [heading.blockIndex, heading] as const));
  let depth = 1;
  input.blocks.forEach((block, index) => {
    const heading = byBlock.get(index);
    if (heading !== undefined) {
      depth = heading.level;
      out.push({ label: heading.label, level: heading.level });
    }
    const section = sections.get(block);
    if (section !== undefined) out.push({ label: section.label, level: depth + 1 });
  });
  return out;
}

export function hasTitlePage(input: RenderInput): boolean {
  return input.blocks.some((block) => block.kind === 'frontmatter' && block.fmKind === 'titlepage');
}
