/**
 * What every renderer is handed — the flat blocks and the template variables —
 * and the one helper they all need: the chapter headings in order, which is the
 * binder chapter list the contents lists are built from (exporter.md §3a: "the
 * **same binder chapter list** the MD/DOCX TOC renderers consume").
 */

import type { ExportTemplate } from './template.js';
import { chapterLabel, partLabel, type EnclosingPart } from './template.js';
import { boilerplateFor, generatedChapterHeading, type Boilerplate } from './boilerplate.js';
import type { FlatBlock } from './types.js';
import type { FigurePack } from './figures.js';
import type { PictureExportMode } from './types.js';
import type { BibliographyBlock } from './citations.js';
import type { CrossRefPlan } from './crossref.js';

export interface RenderInput {
  readonly blocks: readonly FlatBlock[];
  readonly title: string;
  /** Empty when the project has no author on record. */
  readonly author: string;
  /** `YYYY-MM-DD`, the date the title page shows. */
  readonly date: string;
  readonly template: ExportTemplate;
  /** Whether the contents list is wanted for this format and recipe. */
  readonly toc: boolean;
  /** The contents heading in the project's language, or the recipe's own. Absent: "Contents". */
  readonly contentsLabel?: string;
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
}

/** The heading the contents list carries. */
export function contentsHeading(input: RenderInput): string {
  return input.contentsLabel ?? boilerplateOf(input).contents;
}

/** The words this renderer generates, in the project's language; English when the caller gave none. */
export function boilerplateOf(input: RenderInput): Boilerplate {
  return input.boilerplate ?? boilerplateFor(undefined);
}

export interface ChapterHeading {
  /** The heading as it reads, `1. The Landing`, or a part's own label. */
  readonly label: string;
  readonly number: number;
  readonly title: string;
  /** The folder's depth under the section (the block's `level`): 1 at the top, 2 for a chapter inside a part. */
  readonly level: number;
  /** Whether this heading is a part's (a folder that holds chapters). */
  readonly part: boolean;
  /** The index of the heading's block in `input.blocks`. */
  readonly blockIndex: number;
}

/**
 * Every heading in document order, parts and chapters, with the label each renders under. A chapter's label is filled with the
 * part it sits in: the nearest part heading above it at a lower level, so a prologue after a part's last chapter is in no part.
 * A folder the writer left untitled is headed in the project language ("Chapter 1", "Kapitel 1"), never "1. ".
 */
export function chapterHeadings(input: RenderInput): ChapterHeading[] {
  const out: ChapterHeading[] = [];
  const words = boilerplateOf(input);
  const openParts: (EnclosingPart & { readonly level: number })[] = [];
  input.blocks.forEach((block, blockIndex) => {
    if (block.kind !== 'chapter') return;
    while (openParts.length > 0 && (openParts[openParts.length - 1]?.level ?? 0) >= block.level) openParts.pop();
    const part = block.part === true;
    const untitled = block.title.trim() === '';
    const label = untitled
      ? part
        ? words.untitled
        : generatedChapterHeading(words, block.number)
      : part
        ? partLabel(input.template, block.number, block.title)
        : chapterLabel(input.template, block.number, block.title, openParts[openParts.length - 1]);
    if (part) openParts.push({ number: block.number, title: block.title, level: block.level });
    out.push({ label, number: block.number, title: block.title, level: block.level, part, blockIndex });
  });
  return out;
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
 * The heading a `section` scene prints: its own title, or — when the writer left it blank — the project's word for an untitled
 * document, so the heading is never empty. `undefined` for any other scene, and for a blank title when the caller gave no word.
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
  const headings = headingsByBlock(input);
  const words = boilerplateOf(input);
  let depth = 1;
  input.blocks.forEach((block, index) => {
    const heading = headings.get(index);
    if (heading !== undefined) {
      depth = heading.level;
      out.push({ label: heading.label, level: heading.level });
    }
    const section = sectionTitle(block, words.untitled);
    if (section !== undefined) out.push({ label: section, level: depth + 1 });
  });
  return out;
}

export function hasTitlePage(input: RenderInput): boolean {
  return input.blocks.some((block) => block.kind === 'frontmatter' && block.fmKind === 'titlepage');
}
