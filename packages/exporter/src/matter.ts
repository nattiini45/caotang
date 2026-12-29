/**
 * Front and back matter — the pages a recipe's options add around the manuscript (exporter.md §2, Front and back matter).
 *
 * The pages are blocks the flatten emits: a recipe names the text, the list or the declaration page, and the renderers give
 * each its heading (the project language's word unless the recipe named one), the writer's own wording and, for the
 * declaration, a signature line. Nothing here writes a legal statement: the declaration's wording is the writer's own
 * option value. Numbered captions, cross-references and SEQ lists belong to #440; these lists name what the scenes hold.
 */

import { placementCaptionOf } from '@caotang/pictures';

import { matterWordsFor } from './boilerplate.js';
import { parseProse, tableHeadersOf, type ProseBlock } from './prose.js';
import { boilerplateOf, type RenderInput } from './render-input.js';
import type { FlatBlock } from './types.js';

/** The rule the declaration page signs. */
export const SIGNATURE_LINE = '________________________________________';

export type FrontMatterBlock = Extract<FlatBlock, { kind: 'frontmatter' }>;
export type BackMatterBlock = Extract<FlatBlock, { kind: 'backmatter' }>;
export type MatterBlock = FrontMatterBlock | BackMatterBlock;

/** Whether the block is a front- or back-matter page (the title page included). */
export function isMatterBlock(block: FlatBlock): block is MatterBlock {
  return block.kind === 'frontmatter' || block.kind === 'backmatter';
}

/** The heading a matter page prints: the recipe's own when it named one, else the project language's word. */
export function matterHeading(input: RenderInput, block: MatterBlock): string {
  const named = block.heading?.trim() ?? '';
  if (named !== '') return named;
  const words = boilerplateOf(input).matter ?? matterWordsFor(undefined);
  if (block.kind === 'frontmatter') {
    switch (block.fmKind) {
      case 'titlepage':
        return input.title;
      case 'abstract':
        return words.abstract;
      case 'list-of-figures':
        return words.listOfFigures;
      case 'list-of-tables':
        return words.listOfTables;
      case 'abbreviations':
        return words.abbreviations;
      default:
        return '';
    }
  }
  switch (block.bmKind) {
    case 'appendix':
      return words.appendix;
    case 'declaration':
      return words.declaration;
    default:
      return '';
  }
}

/** The writer's own wording for a matter page, or empty. */
export function matterText(block: MatterBlock): string {
  return block.text?.trim() ?? '';
}

/**
 * Whether the recipe's own front matter already prints this list, so the compile does not append a second one at the book's
 * end (exporter.md §2): the front-matter page is the book's list of figures or of tables. Only a page that lists something
 * counts, so a recipe whose scenes hold no picture still gets the generated list when its labels name one.
 */
export function matterPrintsList(blocks: readonly FlatBlock[], kind: 'list-of-figures' | 'list-of-tables'): boolean {
  return blocks.some((block) => block.kind === 'frontmatter' && block.fmKind === kind && (block.entries ?? []).length > 0);
}

/** A list's entries, in reading order. */
export function matterEntries(block: MatterBlock): readonly string[] {
  return block.kind === 'frontmatter' ? (block.entries ?? []) : [];
}

/** The signature line a declaration page prints: the language's word for it beside the rule. */
export function signatureLineText(input: RenderInput): string {
  const words = boilerplateOf(input).matter ?? matterWordsFor(undefined);
  return `${words.signature}: ${SIGNATURE_LINE}`;
}

function walkProse(blocks: readonly ProseBlock[], visit: (block: ProseBlock) => void): void {
  for (const block of blocks) {
    visit(block);
    if (block.kind === 'quote') walkProse(block.blocks, visit);
    else if (block.kind === 'list') for (const item of block.items) walkProse(item, visit);
  }
}

/** Every picture placed in the compiled scenes, by its caption (the placement caption, else the alt text, else its address). */
export function figureEntriesOf(blocks: readonly FlatBlock[]): string[] {
  const entries: string[] = [];
  const visit = (inner: ProseBlock): void => {
    if (inner.kind !== 'figure') return;
    const caption = placementCaptionOf(inner.image.title);
    const text = (caption !== '' ? caption : inner.image.alt !== '' ? inner.image.alt : inner.image.url).trim();
    if (text !== '') entries.push(text);
  };
  for (const block of blocks) {
    if (block.kind !== 'scene') continue;
    // Each scene is parsed once: a picture in the scene's body and one in a referenced note are both in the scene.
    const parsed = parseProse(block.body);
    walkProse(parsed.blocks, visit);
    for (const note of parsed.notes.values()) walkProse(note, visit);
  }
  return entries;
}

/** Every GFM table in the compiled scenes, by its header row's cells, read from the shared GFM parse (one-column tables too). */
export function tableEntriesOf(blocks: readonly FlatBlock[]): string[] {
  const entries: string[] = [];
  for (const block of blocks) {
    if (block.kind !== 'scene') continue;
    for (const cells of tableHeadersOf(block.body)) entries.push(cells.join(' | '));
  }
  return entries;
}
