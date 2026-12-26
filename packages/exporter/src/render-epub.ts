/**
 * The EPUB renderer — [exporter.md §3a](../../../docs/architecture/exporter.md) and
 * [epub-metadata.md](../../../docs/architecture/epub-metadata.md).
 *
 * ## Shape
 *
 * ```
 * mimetype                  stored, first entry, "application/epub+zip"
 * META-INF/container.xml    → OEBPS/content.opf
 * OEBPS/content.opf         metadata floor + manifest + spine
 * OEBPS/nav.xhtml           EPUB 3 contents, from the binder chapter list
 * OEBPS/toc.ncx             the same list, for EPUB 2 reading systems
 * OEBPS/titlepage.xhtml     the title page (added: see the report — §3a names the chapters only)
 * OEBPS/chapter-NNN.xhtml   one file per chapter, and one per part
 * ```
 *
 * A part (a folder that holds chapters, project-format §2) is a file of its own, `epub:type="part"`, holding its heading and any
 * scene filed directly in it. The contents nest: a part's chapters are a list inside its entry, in `nav.xhtml` and in `toc.ncx`.
 *
 * It is built from the same flat blocks the other renderers consume. The body text
 * goes through the shared prose model, so the XHTML is a function of the body and
 * nothing else, and an unknown construct keeps its text.
 *
 * ## Why this is hand-written and not a library
 *
 * §3a: no generation library is maintained for this. `epub-gen` is dead, `epub-gen-memory`
 * is dormant and takes HTML where the spec needs blocks, and `@smoores/epub` is a
 * reference for the design, not a dependency. The writer here is the part that is
 * ~200 lines of spec-shaped XML; the ZIP is `fflate`, the one dependency §3a names.
 *
 * ## Loaded lazily, from the browser build
 *
 * `fflate/browser` is imported with a dynamic `import()` at this module's edge, for
 * the reason `packages/store/src/zip.ts` measured: the bare `fflate` specifier
 * resolves to the Node build under the test environment, and the browser app bundles
 * the other one. `test/epub.test.ts` reads this file to hold both lines.
 *
 * The content documents and `escapeXml` live in `epub-xhtml.ts`; the container, package document and navigation in
 * `epub-package.ts`. This module builds the sections and packs the ZIP.
 */

import type { ZipOptions } from 'fflate/browser';
import { boilerplateOf, hasTitlePage, outlineOf, type Outline, type RenderInput } from './render-input.js';
import { matterHeading } from './matter.js';
import type { FlatBlock } from './types.js';

/** The MIME type an EPUB is served as, and the first entry of the container. */
import { EPUB_MIME } from './format-registry.js';
import {
  BookNotes,
  COVER_PAGE_FILE,
  ENDNOTES_FILE,
  NAV_FILE,
  NCX_FILE,
  TITLE_PAGE_FILE,
  coverPageXhtml,
  endnotesXhtml,
  sectionXhtml,
  titlePageXhtml,
  type EpubInput,
  type Section,
} from './epub-xhtml.js';
import { OPF_PATH, containerXml, coverPath, navXhtml, ncx, packageOpf } from './epub-package.js';

export { EPUB_MIME };
export { escapeXml } from './epub-xhtml.js';
export type { EpubCover, EpubInput } from './epub-xhtml.js';

/** Renders the EPUB and returns the ZIP's bytes. */
export async function renderEpub(input: EpubInput): Promise<Uint8Array> {
  const { zipSync, strToU8 } = await import('fflate/browser');
  // One outline for the whole book: the sections read its headings, and every section file its section labels and
  // paragraph numbers, instead of recomputing (and re-parsing every scene for) the same maps once per section.
  const outline = outlineOf(input);
  const sections = buildSections(input, outline);
  const titlePage = hasTitlePage(input);
  const mtime = input.mtime;

  const endnotes = input.notes === 'endnote';
  const bookNotes = new BookNotes(endnotes);
  // The sections render before the package document: their noterefs are what fills `bookNotes`, whose count decides
  // whether the manifest and spine carry an endnotes file.
  const rendered = sections.map((section) => [section, sectionXhtml(input, section, bookNotes, outline)] as const);

  const files: Record<string, [Uint8Array, ZipOptions]> = {};
  // Insertion order is the archive order, and the spec's one hard ordering rule is
  // that `mimetype` is the first entry and is stored, not deflated (§3a).
  files['mimetype'] = [strToU8(EPUB_MIME), { level: 0, mtime }];
  files['META-INF/container.xml'] = [strToU8(containerXml()), { level: 9, mtime }];
  files[OPF_PATH] = [strToU8(packageOpf(input, sections, titlePage, bookNotes.count > 0)), { level: 9, mtime }];
  files[`OEBPS/${NAV_FILE}`] = [strToU8(navXhtml(input, sections)), { level: 9, mtime }];
  files[`OEBPS/${NCX_FILE}`] = [strToU8(ncx(input, sections)), { level: 9, mtime }];
  if (titlePage) {
    files[`OEBPS/${TITLE_PAGE_FILE}`] = [strToU8(titlePageXhtml(input)), { level: 9, mtime }];
  }
  // An image is already compressed, so it is stored rather than deflated: the archive is no smaller for the effort.
  if (input.cover !== undefined) {
    files[coverPath(input.cover)] = [input.cover.bytes, { level: 0, mtime }];
    files[`OEBPS/${COVER_PAGE_FILE}`] = [strToU8(coverPageXhtml(input)), { level: 9, mtime }];
  }
  // The figures' payloads ride at OEBPS/images/ (pictures.md §4: `OEBPS/images/<file>` manifest items).
  for (const image of input.figures?.images ?? []) {
    files[`OEBPS/images/${image.name}`] = [image.bytes, { level: 0, mtime }];
  }
  for (const [section, xhtml] of rendered) {
    files[`OEBPS/${section.file}`] = [strToU8(xhtml), { level: 9, mtime }];
  }
  // The endnotes the recipe placed at the book's end: a spine item of its own, reached through the noterefs.
  if (endnotes && bookNotes.count > 0) {
    files[`OEBPS/${ENDNOTES_FILE}`] = [strToU8(endnotesXhtml(input, bookNotes)), { level: 9, mtime }];
  }

  return zipSync(files, { level: 9, mtime });
}

/**
 * The sections the book is written as. A chapter block opens one. Scenes that come
 * before the first chapter (a prologue filed directly under the manuscript) open a
 * leading one, headed by the first such scene's title, so a loose scene is neither
 * dropped nor given the book's title as a heading it does not have.
 */
function buildSections(input: RenderInput, outline: Outline): Section[] {
  type Draft = { heading: string; headedBy?: string; level: number; part: boolean; backMatter?: boolean; blocks: FlatBlock[] };
  const sections: Draft[] = [];
  const headings = new Map(outline.headings.map((heading) => [heading.blockIndex, heading] as const));
  const words = boilerplateOf(input);
  const headingOf = (title: string): string => (title.trim() === '' ? words.untitled : title);
  let current: Draft | undefined;
  for (const [index, block] of input.blocks.entries()) {
    if (block.kind === 'frontmatter') {
      if (block.fmKind === 'titlepage') continue;
      sections.push({ heading: matterHeading(input, block) || input.title, level: 1, part: false, blocks: [block] });
      current = undefined;
      continue;
    }
    if (block.kind === 'backmatter') continue;
    if (block.kind === 'chapter') {
      current = { heading: headings.get(index)?.label ?? headingOf(block.title), level: block.level, part: block.part === true, blocks: [] };
      sections.push(current);
      continue;
    }
    if (current === undefined) {
      current =
        block.kind === 'scene'
          ? { heading: headingOf(block.title), headedBy: block.docId, level: 1, part: false, blocks: [] }
          : { heading: headingOf(input.title), level: 1, part: false, blocks: [] };
      sections.push(current);
    }
    current.blocks.push(block);
  }
  if (sections.length === 0) sections.push({ heading: headingOf(input.title), level: 1, part: false, blocks: [] });
  // The bibliography is a section of the book's end (csl.md §14): a file of its own after the last chapter, so a reading system's
  // navigation carries it and a reader can reach it from the contents list.
  if (input.bibliography !== undefined && input.bibliography.markdown.trim() !== '') {
    sections.push({
      heading: input.bibliography.heading,
      level: 1,
      part: false,
      blocks: [{ kind: 'bibliography', heading: input.bibliography.heading, markdown: input.bibliography.markdown }],
    });
  }
  // The back matter follows the bibliography, so the declaration is the book's last page (exporter.md §2).
  for (const block of input.blocks) {
    if (block.kind !== 'backmatter') continue;
    sections.push({ heading: matterHeading(input, block) || input.title, level: 1, part: false, backMatter: true, blocks: [block] });
  }

  return sections.map((section, index) => ({
    file: `chapter-${String(index + 1).padStart(3, '0')}.xhtml`,
    id: `chapter-${String(index + 1).padStart(3, '0')}`,
    heading: section.heading,
    ...(section.headedBy === undefined ? {} : { headedBy: section.headedBy }),
    level: section.level,
    part: section.part,
    ...(section.backMatter === true ? { backMatter: true } : {}),
    blocks: section.blocks,
  }));
}
