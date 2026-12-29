/**
 * The two string renderers — Markdown and plain text — [exporter.md §3](../../../docs/architecture/exporter.md).
 *
 * Both are string assembly with no dependency (§3's table: "string assembly (no
 * deps)"), both are synchronous, and both are deterministic over their input, which
 * is what lets a test pin the whole output rather than a sample of it.
 *
 * - **Markdown** keeps each scene body as the author wrote it, because the body *is*
 *   Markdown, except the image construct, whose destination and title the export
 *   rewrites (pictures.md §4). A heading is one `#` more than its folder's depth, because the title
 *   page holds the `#`: a chapter of a book without parts is `##`, and in a book with
 *   parts a part is `##` and its chapters `###`. The contents list is an anchor list
 *   after the title page (§2's TOC policy, default on), a chapter indented under its part.
 *   The `professional` template (§2, Export templates) numbers its headings and prefixes each top-level paragraph with its number.
 * - **Plain text** reduces each body through the shared prose model, so emphasis
 *   markers are gone and a thematic break is the `* * *` the plain family uses. A
 *   figure is the `[Picture: caption]` line unless the recipe drops pictures.
 *   Chapters are uppercase lines, `CHAPTER 1. THE LANDING`, a part is its label in
 *   capitals (`PART ONE`), and there is no contents list (§3: "TXT = none"). A numbered
 *   template writes its heading labels in capitals instead of the house style, and numbers its paragraphs.
 *   A footnote marker prints `[1]` in the text, numbered by the chapter it sits in,
 *   and the notes print under a NOTES heading at the chapter's end — the recipe's
 *   `endnote` holds them to the book's end, numbered through it instead (§3).
 */

import { anchorOf } from './template.js';
import { generatedChapterHeading } from './boilerplate.js';
import { boilerplateOf, contentsHeading, hasTitlePage, outlineOf, titlePageLines, type RenderInput } from './render-input.js';
import { isMatterBlock, matterEntries, matterHeading, matterPrintsList, matterText, signatureLineText, type BackMatterBlock, type MatterBlock } from './matter.js';
import { noteTokensOf, parseProse, plainProse, type ParsedProse, type ProseBlock } from './prose.js';
import { rewriteMarkdownImages, type MarkdownPicturesMode } from './markdown-pictures.js';

/** A body with its leading blank lines dropped and its trailing whitespace trimmed: the Markdown a renderer works from. */
function strippedBody(body: string): string {
  return body.replace(/^\n+/, '').trimEnd();
}

/**
 * The writer's own bytes with only the image constructs rewritten (pictures.md §4). With no `pictures` mode set — a direct
 * renderer call without figures — the body is written exactly as it stands.
 */
function rewriteBody(input: RenderInput, body: string, notes: string[]): string {
  const mode = input.pictures;
  if (mode === undefined || mode === 'placeholder') return body;
  return rewriteMarkdownImages(body, mode as MarkdownPicturesMode, input.assetsDir, input.figures, notes);
}

/**
 * The body with each paragraph the shared prose model numbers prefixed by its number at the paragraph's own source
 * offset (`parseProse(...).paragraphStarts`), leaving the rest of the Markdown as written. Numbering runs before the picture
 * rewrite, so it reads the same parsed paragraphs the outline numbered: a picture paragraph — direct, reference-style or
 * linked — is a figure in that model and takes no number, even when the picture is later replaced by its alt text.
 */
function numberedParagraphs(body: string, numbers: readonly string[]): string {
  const starts = parseProse(body).paragraphStarts;
  let out = body;
  for (let i = starts.length - 1; i >= 0; i--) {
    const start = starts[i];
    const number = numbers[i];
    if (start === undefined || number === undefined) continue;
    out = `${out.slice(0, start)}${number} ${out.slice(start)}`;
  }
  return out;
}

/** Escapes the Markdown punctuation of generated list text (a caption or a table header), so it stays literal when rendered. */
function escapeMarkdownText(text: string): string {
  return text.replace(/[\\`*_[\]<>()!#~+-]/g, '\\$&');
}

/** A label no part of the export uses yet, so a moved note cannot land on another note's label. */
function freshNoteLabel(used: ReadonlySet<string>): string {
  for (let n = 1; ; n += 1) {
    const label = `matter-${n}`;
    if (!used.has(label)) return label;
  }
}

/**
 * The matter field's Markdown with its own notes given labels nothing else in the export uses. A Markdown export
 * writes every body and every matter field as the writer wrote it, so an abstract whose note is `[^1]` beside a
 * manuscript note `[^1]` would leave two definitions of one label and a reader would resolve a claim's marker by the
 * wrong one. Only a label the field defines itself is moved, and only when something written before it already uses it;
 * a marker that names another part's note is left as it stands, and a code example is never a note. `taken` grows by
 * the labels this field keeps, so two matter fields cannot claim one label either, and `reserved` holds every label the
 * matter fields name — a generated label never takes one another field already defines or points at, so a cross-field
 * marker still resolves to the note it was written for.
 */
function matterMarkdown(text: string, taken: Set<string>, reserved: ReadonlySet<string>): string {
  const { references, definitions } = noteTokensOf(text);
  const defined = new Set(definitions.map((token) => token.id));
  const used = new Set<string>([...taken, ...reserved, ...references.map((token) => token.id), ...defined]);
  const renamed = new Map<string, string>();
  const edits: { readonly from: number; readonly to: number; readonly label: string }[] = [];
  for (const token of [...references, ...definitions]) {
    if (!defined.has(token.id) || !taken.has(token.id)) continue;
    let label = renamed.get(token.id);
    if (label === undefined) {
      label = freshNoteLabel(used);
      renamed.set(token.id, label);
      used.add(label);
      taken.add(label);
    }
    edits.push({ from: token.from, to: token.to, label });
  }
  let out = text;
  for (const edit of [...edits].sort((a, b) => b.from - a.from)) {
    out = `${out.slice(0, edit.from)}[^${edit.label}]${out.slice(edit.to)}`;
  }
  for (const id of defined) taken.add(renamed.get(id) ?? id);
  return out;
}

/** One front- or back-matter page as Markdown: a bold heading, the writer's own words, a list's entries, the signature line. */
function writeMarkdownMatter(input: RenderInput, block: MatterBlock, lines: string[], notes: string[], taken: Set<string>, reserved: ReadonlySet<string>): void {
  const heading = matterHeading(input, block);
  if (heading !== '') lines.push(`**${heading}**`, '');
  const text = matterText(block);
  if (text !== '') lines.push(rewriteBody(input, matterMarkdown(text, taken, reserved), notes), '');
  const entries = matterEntries(block);
  if (entries.length > 0) {
    for (const entry of entries) lines.push(`- ${escapeMarkdownText(entry)}`);
    lines.push('');
  }
  if (block.kind === 'backmatter' && block.signatureLine === true) lines.push(signatureLineText(input), '');
}

/** One front- or back-matter page as plain text: an uppercase heading, the prose without marks, lists as `- ` lines. */
function writeTextMatter(input: RenderInput, block: MatterBlock, lines: string[], separator: string, pictures: 'drop' | 'placeholder', marks: (defs: ParsedProse['notes'], noteId: string) => string): void {
  const heading = matterHeading(input, block);
  if (heading !== '') lines.push(heading.toUpperCase(), '');
  const text = matterText(block);
  if (text !== '') {
    const parsed = parseProse(text);
    const rendered = plainProse(parsed.blocks, separator, pictures, (noteId) => marks(parsed.notes, noteId)).trim();
    if (rendered !== '') lines.push(rendered, '');
  }
  const entries = matterEntries(block);
  if (entries.length > 0) {
    for (const entry of entries) lines.push(`- ${entry}`);
    lines.push('');
  }
  if (block.kind === 'backmatter' && block.signatureLine === true) lines.push(signatureLineText(input), '');
}

export function renderMarkdown(input: RenderInput, notes: string[] = []): string {
  const lines: string[] = [];
  const backMatter: BackMatterBlock[] = [];
  const outline = outlineOf(input);
  // The footnote labels the manuscript and the bibliography already use, so a matter field's own note never takes one
  // over (exporter.md §2, Front and back matter). Read only when a matter field carries text, so a compile without
  // matter parses nothing extra.
  const matterTexts = input.blocks.filter(isMatterBlock).map(matterText).filter((text) => text !== '');
  const taken = new Set<string>();
  const reserved = new Set<string>();
  if (matterTexts.length > 0) {
    const bodies = [
      ...input.blocks.filter((block) => block.kind === 'scene').map((block) => block.body),
      ...(input.bibliography === undefined ? [] : [input.bibliography.markdown]),
    ];
    for (const body of bodies) {
      const tokens = noteTokensOf(body);
      for (const token of [...tokens.references, ...tokens.definitions]) taken.add(token.id);
    }
    // Every label the matter fields name, so a note moved out of the way never lands on a label another field defines or
    // a marker in another field points at.
    for (const text of matterTexts) {
      const tokens = noteTokensOf(text);
      for (const token of [...tokens.references, ...tokens.definitions]) reserved.add(token.id);
    }
  }
  const headings = outline.headings;
  let contentsWritten = false;

  const writeContents = (): void => {
    if (contentsWritten || !input.toc || headings.length === 0) return;
    contentsWritten = true;
    lines.push(`**${contentsHeading(input)}**`, '');
    for (const heading of headings) {
      lines.push(`${'  '.repeat(Math.max(0, heading.level - 1))}- [${heading.label}](#${anchorOf(heading.label)})`);
    }
    lines.push('');
  };

  if (!hasTitlePage(input)) writeContents();

  const byBlock = new Map(headings.map((heading) => [heading.blockIndex, heading] as const));
  /** The depth of the heading the text is under, so a `section` scene's heading sits one level below it. */
  let depth = 1;
  input.blocks.forEach((block, index) => {
    switch (block.kind) {
      case 'frontmatter':
        if (block.fmKind === 'titlepage') {
          lines.push(`# ${input.title}`, '');
          for (const line of titlePageLines(input)) lines.push(line, '');
          writeContents();
        } else {
          writeMarkdownMatter(input, block, lines, notes, taken, reserved);
        }
        break;
      case 'chapter': {
        const heading = byBlock.get(index);
        depth = block.level;
        lines.push(`${hashes(block.level + 1)} ${heading?.label ?? block.title}`, '');
        break;
      }
      case 'scene': {
        const section = outline.sections.get(block);
        if (section !== undefined) lines.push(`${hashes(depth + 2)} ${section.label}`, '');
        // The body *is* Markdown, so it is written as the author wrote it. Only the blank lines that would leave a gap
        // under the heading are dropped and the file's own trailing newlines are trimmed; the leading indentation of the
        // first line is kept, because it is what makes an indented code block a code block. The one thing the export
        // rewrites is the image construct (pictures.md §4): its destination and its title. A numbered template prefixes
        // each top-level paragraph with its number (exporter.md §2, Export templates).
        const stripped = strippedBody(block.body);
        const numbers = input.template.paragraphNumbers ? outline.paragraphNumbers.get(block) : undefined;
        const numbered = numbers === undefined ? stripped : numberedParagraphs(stripped, numbers);
        lines.push(rewriteBody(input, numbered, notes), '');
        break;
      }
      case 'separator':
        lines.push(input.template.separator.md, '');
        break;
      case 'backmatter':
        backMatter.push(block);
        break;
    }
  });
  // The lists of figures and of tables the compile's cross-references produced (exporter.md §2), at the book's end, each under
  // its own heading with one line per labelled item. A recipe whose front matter already prints a list keeps that page as the
  // book's list, so no second list of the same kind is appended here.
  if (input.crossref !== undefined) {
    const lists = [
      { list: input.crossref.figures, printed: matterPrintsList(input.blocks, 'list-of-figures') },
      { list: input.crossref.tables, printed: matterPrintsList(input.blocks, 'list-of-tables') },
    ];
    for (const { list, printed } of lists) {
      if (list.entries.length === 0 || printed) continue;
      lines.push(`# ${list.heading}`, '');
      for (const entry of list.entries) lines.push(`- ${entry.title === '' ? entry.display : `${entry.display}: ${entry.title}`}`);
      lines.push('');
    }
  }
  // The bibliography the compile's citations produced (csl.md §14), at the book's end under its own heading. Empty when the recipe
  // names no style or nothing was cited, which is every compile that shipped before citations. The back matter follows it, so the
  // declaration stays the book's last page (exporter.md §2, Front and back matter).
  if (input.bibliography !== undefined && input.bibliography.markdown.trim() !== '') {
    lines.push(`# ${input.bibliography.heading}`, '', input.bibliography.markdown, '');
  }
  for (const block of backMatter) writeMarkdownMatter(input, block, lines, notes, taken, reserved);
  return `${lines.join('\n').trimEnd()}\n`;
}

/** An ATX heading's marker: `level` hashes, from 1 to the six CommonMark has. */
function hashes(level: number): string {
  return '#'.repeat(Math.min(6, Math.max(1, level)));
}

export function renderText(input: RenderInput): string {
  const lines: string[] = [];
  const backMatter: BackMatterBlock[] = [];
  const separator = input.template.separator.plain;
  const outline = outlineOf(input);
  const byBlock = new Map(outline.headings.map((heading) => [heading.blockIndex, heading] as const));
  const words = boilerplateOf(input);
  const endnotes = input.notes === 'endnote';
  // The notes pending their section: footnotes flush before the next chapter (or at the end), endnotes at the end.
  // `numbered` keys each body's `notes` map, so two scenes may both write `[^1]`.
  const numbered = new Map<ParsedProse['notes'], Map<string, number>>();
  const pending: { num: number; blocks: readonly ProseBlock[]; defs: ParsedProse['notes'] }[] = [];
  const pictures = input.pictures === 'drop' ? 'drop' : 'placeholder';
  const mark = (defs: ParsedProse['notes'], noteId: string): string => {
    let scoped = numbered.get(defs);
    if (scoped === undefined) numbered.set(defs, (scoped = new Map()));
    let num = scoped.get(noteId);
    if (num === undefined) {
      const blocks = defs.get(noteId);
      if (blocks === undefined) return `[^${noteId}]`;
      num = pending.length + 1;
      scoped.set(noteId, num);
      pending.push({ num, blocks, defs });
    }
    return `[${num}]`;
  };
  const flushNotes = (): void => {
    // A marker inside a note queues its own note; the list drains until nothing new was named.
    if (pending.length === 0) return;
    lines.push('', words.notes.toUpperCase(), '');
    for (let i = 0; i < pending.length; i++) {
      const note = pending[i];
      if (note === undefined) continue;
      const text = plainProse(note.blocks, separator, pictures, (noteId) => mark(note.defs, noteId));
      text.split('\n').forEach((line, row) => lines.push(`${row === 0 ? `[${note.num}] ` : '    '}${line}`));
    }
    pending.length = 0;
    numbered.clear();
    lines.push('');
  };

  input.blocks.forEach((block, index) => {
    switch (block.kind) {
      case 'frontmatter':
        if (block.fmKind === 'titlepage') {
          lines.push(input.title, '');
          for (const line of titlePageLines(input)) lines.push(line, '');
        } else {
          writeTextMatter(input, block, lines, separator, pictures, mark);
        }
        break;
      case 'chapter': {
        // The house style is capitals, and the chapter word is the project language's (i18n.md §7.1): "KAPITEL 1", "1章".
        // A title the writer typed is only uppercased; a title left blank leaves the generated heading alone. A numbered
        // template prints its own heading label instead, so its numbers reach the plain-text file.
        if (!endnotes) flushNotes();
        if (block.part === true || input.template.numberedHeadings) {
          lines.push((byBlock.get(index)?.label ?? block.title).toUpperCase(), '');
          break;
        }
        const head = generatedChapterHeading(words, block.number).toUpperCase();
        const title = block.title.trim().toUpperCase();
        lines.push(title === '' ? head : `${head}. ${title}`, '');
        break;
      }
      case 'scene': {
        const section = outline.sections.get(block);
        if (section !== undefined) lines.push(section.label.toUpperCase(), '');
        // A figure is the `[Picture: caption]` line unless the recipe drops pictures (pictures.md §4).
        const parsed = parseProse(block.body);
        const numbers = input.template.paragraphNumbers ? outline.paragraphNumbers.get(block) : undefined;
        const lead = numbers === undefined ? undefined : (ordinal: number): string | undefined => numbers[ordinal - 1];
        const text = plainProse(parsed.blocks, separator, pictures, (noteId) => mark(parsed.notes, noteId), lead).trim();
        if (text !== '') lines.push(text, '');
        break;
      }
      case 'separator':
        lines.push(separator, '');
        break;
      case 'backmatter':
        backMatter.push(block);
        break;
    }
  });
  // The back matter is rendered into a buffer before the final note flush: its notes are drained into the notes section
  // above the bibliography, and the buffer follows the bibliography so the declaration and its signature stay last.
  const backLines: string[] = [];
  for (const block of backMatter) writeTextMatter(input, block, backLines, separator, pictures, mark);
  flushNotes();
  // The lists of figures and of tables the compile's cross-references produced (exporter.md §2), at the book's end. A recipe
  // whose front matter already prints a list keeps that page as the book's list, so no second list of the same kind is
  // appended here.
  if (input.crossref !== undefined) {
    const lists = [
      { list: input.crossref.figures, printed: matterPrintsList(input.blocks, 'list-of-figures') },
      { list: input.crossref.tables, printed: matterPrintsList(input.blocks, 'list-of-tables') },
    ];
    for (const { list, printed } of lists) {
      if (list.entries.length === 0 || printed) continue;
      lines.push(list.heading.toUpperCase(), '');
      for (const entry of list.entries) lines.push(entry.title === '' ? entry.display : `${entry.display}: ${entry.title}`, '');
    }
  }
  if (input.bibliography !== undefined && input.bibliography.markdown.trim() !== '') {
    lines.push(input.bibliography.heading.toUpperCase(), '');
    // A bibliography entry is a paragraph of Markdown, so it goes through the prose model, which drops the marks a plain-text file
    // has no way to carry and keeps the words.
    for (const paragraph of input.bibliography.markdown.split(/\n{2,}/)) {
      const parsed = parseProse(paragraph);
      const text = plainProse(parsed.blocks, separator, pictures, (noteId) => mark(parsed.notes, noteId)).trim();
      if (text !== '') lines.push(text, '');
    }
  }
  lines.push(...backLines);
  return `${lines.join('\n').trimEnd()}\n`;
}
