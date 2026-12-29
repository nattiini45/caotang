/**
 * The XHTML content documents of the EPUB renderer (exporter.md §3a, epub-metadata.md): the book's input and cover types,
 * the note sink (`BookNotes`) and section shape, the file names, the one XHTML page wrapper, the XML escape every EPUB
 * sink uses, and the chapter, cover, title and endnotes files. `epub-package.ts` wraps `escapeXml` and `xhtmlPage` in
 * the package document and navigation, and `render-epub.ts` builds the sections and packs the ZIP.
 */

import { boilerplateOf, titlePageEntries, type Outline, type RenderInput } from './render-input.js';
import { matterEntries, matterText, signatureLineText } from './matter.js';
import { isNumberedParagraph, parseProse, type ParsedProse, type ProseBlock, type Run } from './prose.js';
import type { FlatBlock } from './types.js';
import { decodePlacementTitle, placementCaptionOf } from '@caotang/pictures';
import type { FigurePack, ResolvedFigure } from './figures.js';
import { stripXmlIllegal } from './xml-text.js';

/** A cover image the book carries (epub-metadata.md): its bytes, its file extension and its media type. */
export interface EpubCover {
  readonly extension: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface EpubInput extends RenderInput {
  /** BCP-47 language tag, the language subtag at least (`en`). */
  readonly language: string;
  /** `urn:uuid:…`, persistent across re-packs (epub-metadata.md, the floor's identifier). */
  readonly identifier: string;
  /**
   * `urn:isbn:` and thirteen digits: the optional second `dc:identifier`, refined with the ONIX code for ISBN-13
   * (epub-metadata.md). Omitted from the package document when absent, never written as a placeholder.
   */
  readonly isbn?: string;
  /** The cover image, when the project has one: a `cover-image` manifest item and the legacy `cover` meta. */
  readonly cover?: EpubCover;
  /** `YYYY-MM-DDTHH:MM:SSZ`, computed at pack time and never stored (epub-metadata.md). */
  readonly modified: string;
  /** The time every ZIP entry is stamped with, so a pack is reproducible for a given clock. */
  readonly mtime: Date;
}

/**
 * A body's note collected for its file: `id` and `num` are the anchor and the number it is emitted with (`fn-N` per
 * chapter file for footnotes, `en-N` for the book's endnotes file), `refCount` the markers that named it — the
 * backlink points at the first.
 */
interface EpubNote {
  readonly id: string;
  readonly num: number;
  readonly blocks: readonly ProseBlock[];
  /** The `notes` map of the body the note came from — a marker inside the note resolves against it. */
  readonly defs: ParsedProse['notes'];
  refCount: number;
  /** The file the first marker sits in — the backlink's target for an endnote, same file for a footnote. */
  refFile: string;
}

/**
 * The book's note sink. A marker resolves through `ref`, which numbers the note in its file's order (the section's
 * queue for footnotes, the book's list for endnotes) and remembers it for emission. Notes are keyed by their body's
 * `notes` map, so two scenes may both write `[^1]`.
 */
export class BookNotes {
  constructor(private readonly endnote: boolean) {}

  private readonly scoped = new WeakMap<ParsedProse['notes'], Map<string, EpubNote>>();
  /** The book's endnotes in the order their markers are met (endnote mode only). */
  readonly collected: EpubNote[] = [];

  get count(): number {
    return this.collected.length;
  }

  /** The note a marker in `file` refers to, queueing it in `sink` (footnotes) or the book (endnotes) on first use. */
  ref(defs: ParsedProse['notes'], noteId: string, sink: EpubNote[], file: string): EpubNote | undefined {
    const blocks = defs.get(noteId);
    if (blocks === undefined) return undefined;
    let numbered = this.scoped.get(defs);
    if (numbered === undefined) this.scoped.set(defs, (numbered = new Map()));
    let note = numbered.get(noteId);
    if (note === undefined) {
      const queue = this.endnote ? this.collected : sink;
      note = {
        id: `${this.endnote ? 'en' : 'fn'}-${queue.length + 1}`,
        num: queue.length + 1,
        blocks,
        defs,
        refCount: 0,
        refFile: file,
      };
      numbered.set(noteId, note);
      queue.push(note);
    }
    note.refCount += 1;
    return note;
  }
}

/** One XHTML file: a chapter, the leading material before any chapter, or the title page. */
export interface Section {
  readonly file: string;
  readonly id: string;
  readonly heading: string;
  /** Set when the section's heading is a scene's own title (a loose lead scene), so a `section` style does not print it twice. */
  readonly headedBy?: string;
  /** The heading's folder depth (1 at the top), which places its entry in the nested contents. */
  readonly level: number;
  /** Whether the section is a part's, written as `epub:type="part"`. */
  readonly part: boolean;
  /** Whether the section is a back-matter page (the endnotes' file sits before it in the spine). */
  readonly backMatter?: boolean;
  readonly blocks: readonly FlatBlock[];
}

export const TITLE_PAGE_FILE = 'titlepage.xhtml';
export const COVER_PAGE_FILE = 'cover.xhtml';
export const NAV_FILE = 'nav.xhtml';
export const NCX_FILE = 'toc.ncx';
export const ENDNOTES_FILE = 'endnotes.xhtml';

/** The cover's href from the navigation document, which sits beside it at the top of the content folder. */
export function coverHref(cover: EpubCover): string {
  return `cover.${cover.extension}`;
}

// -- content --------------------------------------------------------------------

/**
 * The cover page (exporter.md §3a): a content document of its own showing the cover image. The `cover` landmark has to point at a
 * content document rather than the image itself (EPUBCheck RSC-010), and a reader opens the book on its cover.
 */
export function coverPageXhtml(input: EpubInput): string {
  const cover = input.cover;
  if (cover === undefined) throw new Error('a cover page was asked for with no cover');
  const words = boilerplateOf(input);
  const title = input.title.trim() === '' ? words.cover : input.title;
  return xhtmlPage(input, title, [
    '<section class="cover" epub:type="cover">',
    `  <img src="${escapeXml(coverHref(cover))}" alt="${escapeXml(title)}"/>`,
    '</section>',
  ]);
}

export function titlePageXhtml(input: EpubInput): string {
  const lines = [`  <h1 class="title">${escapeXml(input.title)}</h1>`];
  for (const entry of titlePageEntries(input)) {
    const cls = entry.field === 'author' ? 'author' : entry.field === 'date' ? 'date' : entry.field;
    lines.push(`  <p class="${cls}">${escapeXml(entry.value)}</p>`);
  }
  return xhtmlPage(input, input.title, ['<section class="titlepage">', ...lines, '</section>']);
}

export function sectionXhtml(input: EpubInput, section: Section, bookNotes: BookNotes, outline: Outline): string {
  const body: string[] = [`  <h1>${escapeXml(section.heading)}</h1>`];
  // This file's footnotes in the order their markers are met; a nested marker adds its note while the asides drain.
  const sectionNotes: EpubNote[] = [];
  const noteref = (defs: ParsedProse['notes'], noteId: string): string | undefined =>
    noterefXhtml(bookNotes.ref(defs, noteId, sectionNotes, section.file));
  for (const block of section.blocks) {
    switch (block.kind) {
      case 'bibliography': {
        // The bibliography the compile's citations produced (csl.md §14): a heading and its entries, each a paragraph of Markdown
        // through the same prose model the bodies take.
        body.push(`  <h2>${escapeXml(block.heading)}</h2>`);
        for (const paragraph of block.markdown.split(/\n{2,}/)) {
          const parsed = parseProse(paragraph);
          for (const prose of parsed.blocks) body.push(...indent(proseXhtml(prose, input.template.separator.plain, input.figures)));
        }
        break;
      }
      case 'scene': {
        const title = block.docId === section.headedBy ? undefined : outline.sections.get(block)?.label;
        if (title !== undefined) body.push(`  <h2>${escapeXml(title)}</h2>`);
        const parsed = parseProse(block.body);
        const numbers = input.template.paragraphNumbers ? outline.paragraphNumbers.get(block) : undefined;
        let ordinal = 0;
        for (const prose of parsed.blocks) {
          const number = isNumberedParagraph(prose) ? numbers?.[ordinal++] : undefined;
          const lead = number === undefined ? undefined : `${number} `;
          body.push(...indent(proseXhtml(prose, input.template.separator.plain, input.figures, (noteId) => noteref(parsed.notes, noteId), lead)));
        }
        break;
      }
      case 'separator':
        body.push(`  <p class="scene-break">${escapeXml(input.template.separator.plain)}</p>`);
        break;
      case 'frontmatter':
      case 'backmatter': {
        // A front- or back-matter page of its own (exporter.md §2): the section's heading is its own h1; the writer's
        // wording, a list's entries and the signature line print under it.
        const text = matterText(block);
        if (text !== '') {
          const parsed = parseProse(text);
          const resolve = (noteId: string): string | undefined => noteref(parsed.notes, noteId);
          for (const prose of parsed.blocks) body.push(...indent(proseXhtml(prose, input.template.separator.plain, input.figures, resolve)));
        }
        const entries = matterEntries(block);
        if (entries.length > 0) {
          body.push('  <ul>');
          for (const entry of entries) body.push(`    <li>${escapeXml(entry)}</li>`);
          body.push('  </ul>');
        }
        if (block.kind === 'backmatter' && block.signatureLine === true) {
          body.push(`  <p class="signature">${escapeXml(signatureLineText(input))}</p>`);
        }
        break;
      }
      default:
        break;
    }
  }
  // The chapter-end footnotes (the recipe's default): each an `epub:type="footnote"` aside carrying a backlink.
  for (let i = 0; i < sectionNotes.length; i++) {
    const note = sectionNotes[i];
    if (note === undefined) continue;
    body.push(...noteAsideXhtml(note, input, noteref));
  }
  const type = section.part ? 'part' : 'chapter';
  return xhtmlPage(input, section.heading, [`<section id="${section.id}" epub:type="${type}">`, ...body, '</section>']);
}

/** The `epub:type="noteref"` link a marker is written as, with the anchor the note's backlink returns to. */
function noterefXhtml(note: EpubNote | undefined): string | undefined {
  if (note === undefined) return undefined;
  const href = note.id.startsWith('en-') ? `${ENDNOTES_FILE}#${note.id}` : `#${note.id}`;
  return `<a epub:type="noteref" id="${note.id}-r${note.refCount}" href="${href}"><sup>${note.num}</sup></a>`;
}

/**
 * One note as its aside — `epub:type="footnote"` in the chapter file, `epub:type="rearnote"` in the endnotes file —
 * opening with the backlink to its first marker (the EPUB 3 accessible pattern). A nested marker resolves inside it.
 */
function noteAsideXhtml(note: EpubNote, input: EpubInput, noteref: (defs: ParsedProse['notes'], noteId: string) => string | undefined): string[] {
  const backHref = note.id.startsWith('en-') ? `${note.refFile}#${note.id}-r1` : `#${note.id}-r1`;
  const backlink = `<a epub:type="backlink" href="${backHref}">${note.num}</a>`;
  const inner: string[] = [];
  const lines = note.blocks.flatMap((block) =>
    proseXhtml(block, input.template.separator.plain, input.figures, (noteId) => noteref(note.defs, noteId)),
  );
  const first = lines.findIndex((line) => line.startsWith('<p>'));
  if (first === -1) inner.push(`<p>${backlink}</p>`);
  for (const [index, line] of lines.entries()) inner.push(index === first ? line.replace('<p>', `<p>${backlink} `) : line);
  return [`<aside epub:type="${note.id.startsWith('en-') ? 'rearnote' : 'footnote'}" id="${note.id}">`, ...inner.map((line) => `  ${line}`), '</aside>'];
}

/** The book's endnotes file (the recipe's `notes: endnote`): one `endnotes` section after the last chapter. */
export function endnotesXhtml(input: EpubInput, bookNotes: BookNotes): string {
  const words = boilerplateOf(input);
  const body: string[] = [];
  // A marker inside an endnote queues its own note; the list drains until nothing new was named.
  for (let i = 0; i < bookNotes.collected.length; i++) {
    const note = bookNotes.collected[i];
    if (note === undefined) continue;
    body.push(...noteAsideXhtml(note, input, (defs, noteId) => noterefXhtml(bookNotes.ref(defs, noteId, [], ENDNOTES_FILE))));
  }
  return xhtmlPage(input, words.notes, [
    `<section id="endnotes" epub:type="endnotes">`,
    `  <h1>${escapeXml(words.notes)}</h1>`,
    ...body.map((line) => `  ${line}`),
    '</section>',
  ]);
}

function indent(lines: readonly string[]): string[] {
  return lines.map((line) => `  ${line}`);
}

/** One prose block as XHTML lines. Every line here is a complete element, so the output is well-formed by construction. */
function proseXhtml(
  block: ProseBlock,
  separator: string,
  figures: FigurePack | undefined,
  noteref?: (noteId: string) => string | undefined,
  lead?: string,
): string[] {
  switch (block.kind) {
    case 'paragraph': {
      const inner = runsXhtml(block.runs, noteref);
      return inner === '' ? [] : [`<p>${lead === undefined ? '' : escapeXml(lead)}${inner}</p>`];
    }
    case 'heading': {
      const inner = runsXhtml(block.runs, noteref);
      return inner === '' ? [] : [`<p class="heading"><strong>${inner}</strong></p>`];
    }
    case 'break':
      return [`<p class="scene-break">${escapeXml(separator)}</p>`];
    case 'figure':
      return figureXhtml(block, figures);
    case 'quote':
      return ['<blockquote>', ...block.blocks.flatMap((inner) => proseXhtml(inner, separator, figures, noteref)).map((line) => `  ${line}`), '</blockquote>'];
    case 'list': {
      const tag = block.ordered ? 'ol' : 'ul';
      const items = block.items.flatMap((item) => [
        '<li>',
        ...item.flatMap((inner) => proseXhtml(inner, separator, figures, noteref)).map((line) => `  ${line}`),
        '</li>',
      ]);
      return [`<${tag}>`, ...items.map((line) => `  ${line}`), `</${tag}>`];
    }
    case 'code':
      return [`<pre><code>${escapeXml(block.text)}</code></pre>`];
  }
}

/**
 * A figure as `<figure><img alt/><figcaption>` (pictures.md §4). The image sits at `images/<file>` beside
 * the chapter file, both under `OEBPS/`; a decorative picture writes `alt=""`; a placement whose file is
 * missing, or whose payload the host could not prepare, degrades to its caption as a paragraph — never a
 * broken embed.
 */
function figureXhtml(block: Extract<ProseBlock, { kind: 'figure' }>, figures: FigurePack | undefined): string[] {
  const figure: ResolvedFigure | undefined = figures?.figures.get(block.image.url);
  // The placement's own title first, then the registry record's caption: never another placement's, since the pack keeps
  // one entry per asset and url.
  const placement = placementCaptionOf(block.image.title);
  const captionText = placement !== '' ? placement : (figure?.recordCaption ?? '');
  if (figure === undefined || figure.image === undefined) {
    const text = captionText !== '' ? captionText : block.image.alt;
    return text === '' ? [] : [`<p>${escapeXml(text)}</p>`];
  }
  const altText = block.image.alt !== '' ? block.image.alt : figure.recordAlt !== '' ? figure.recordAlt : captionText;
  // Decorative is this placement's own flag combined with the registry record's default, never another placement's.
  const decoded = decodePlacementTitle(block.image.title);
  const decorative = (decoded.kind === 'placement' && decoded.decorative) || figure.recordDecorative;
  const alt = decorative ? '' : altText;
  const img = `<img src="images/${escapeXml(figure.image.name)}" alt="${escapeXml(alt)}"/>`;
  const caption = captionText === '' ? '' : `<figcaption>${escapeXml(captionText)}</figcaption>`;
  return [`<figure>${img}${caption}</figure>`];
}

function runsXhtml(runs: readonly Run[], noteref?: (noteId: string) => string | undefined): string {
  return runs
    .map((run) => {
      if (run.br === true) return '<br/>';
      if (run.noteId !== undefined) return noteref?.(run.noteId) ?? escapeXml(`[^${run.noteId}]`);
      let out = escapeXml(run.text);
      if (run.code === true) out = `<code>${out}</code>`;
      if (run.em === true) out = `<em>${out}</em>`;
      if (run.strong === true) out = `<strong>${out}</strong>`;
      if (run.href !== undefined) out = `<a href="${escapeXml(run.href)}">${out}</a>`;
      return out;
    })
    .join('');
}

/** The one XHTML page wrapper every file uses. */
export function xhtmlPage(input: EpubInput, title: string, bodyLines: readonly string[]): string {
  const lang = escapeXml(input.language);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE html>',
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">`,
    '<head>',
    '  <meta charset="utf-8"/>',
    `  <title>${escapeXml(title)}</title>`,
    '</head>',
    '<body>',
    ...bodyLines.map((line) => `  ${line}`),
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

/**
 * The five characters XML cannot carry bare, and the control characters it cannot
 * carry at all (`stripXmlIllegal`). Attribute values and text get the same treatment,
 * and every text sink in this file goes through here, so no part can carry either.
 */
export function escapeXml(text: string): string {
  return stripXmlIllegal(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
