/**
 * The HTML block walk (#299): walks a page body element by element and emits the import block list — headings, breaks,
 * lists, quotes, code, tables-as-prose and pictures — with the block style inherited from wrappers. Every dropped
 * script, iframe, form control, media player and event attribute is counted here, once over the whole document.
 */

import { attr, isElement, type XmlElement, type XmlNode } from '@caotang/import-read/xml';

import { blockStyle, signalsOf, type BlockStyle } from './css.js';
import { emitImage, escapeText, inlineText, semanticType, textContent, type InlineRender } from './inline.js';
import { pushBlock, skippedBy, type WalkState } from './state.js';
import { BLOCK_TAGS, DROP_TAGS, FORM_TAGS, HEADING_TAGS } from './tags.js';
import type { HtmlDropped } from './types.js';

/**
 * Every stylesheet the document carries: each `<style>` element and each `<link rel="stylesheet">`, in the head as well as the body.
 * The import keeps only what `classStyles` reads (alignment, bold, page breaks), so the rest is dropped and must be counted (#299).
 */
export function stylesheetsIn(root: XmlNode): number {
  let count = 0;
  const walk = (node: XmlNode): void => {
    if (node.type !== 'element') return;
    const tag = node.local.toLowerCase();
    if (tag === 'style') count += 1;
    else if (tag === 'link' && (attr(node, 'rel') ?? '').toLowerCase().split(/\s+/).includes('stylesheet')) count += 1;
    for (const child of node.children) walk(child);
  };
  walk(root);
  return count;
}

/** The dropped tags the report counts, by the counter each feeds; the form controls share one. */
const DROPPED_COUNTER: Readonly<Record<string, keyof Pick<HtmlDropped, 'scripts' | 'iframes' | 'forms' | 'media'>>> = {
  script: 'scripts',
  iframe: 'iframes',
  audio: 'media',
  video: 'media',
  ...Object.fromEntries([...FORM_TAGS].map((tag) => [tag, 'forms' as const])),
};

/**
 * Everything the document keeps out, counted once over the whole tree — the head as well as the body, and inside dropped elements
 * too. Counting during the body walk alone left a page's own `<script>` in the head unreported.
 */
export function countDropped(root: XmlNode, dropped: HtmlDropped): void {
  if (root.type !== 'element') return;
  const tag = root.local.toLowerCase();
  const counter = Object.hasOwn(DROPPED_COUNTER, tag) ? DROPPED_COUNTER[tag] : undefined;
  if (counter !== undefined) dropped[counter] += 1;
  for (const attribute of root.attributes) if (/^on/i.test(attribute.local)) dropped.eventAttrs += 1;
  for (const child of root.children) countDropped(child, dropped);
}

export function findBody(element: XmlElement): XmlElement | undefined {
  if (element.local === 'body') return element;
  for (const child of element.children) {
    if (isElement(child)) {
      const found = findBody(child);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** Skip the elements that must never run or show. They are counted once over the whole document, before the walk. */
export function walkChildren(element: XmlElement, state: WalkState, inherited: BlockStyle): void {
  for (const child of element.children) walkNode(child, state, inherited);
}

function walkNode(node: XmlNode, state: WalkState, inherited: BlockStyle): void {
  if (node.type === 'text') {
    const text = node.text.replace(/\s+/g, ' ');
    if (text.trim() !== '') {
      emitPara(escapeText(text.trim()), text.trim(), state, { ...inherited });
      delete inherited.pageBreak;
    }
    return;
  }
  if (node.type !== 'element') return;
  const tag = node.local.toLowerCase();
  if (DROP_TAGS.has(tag)) return;
  const own: BlockStyle = { ...inherited, ...blockStyle(node, state) };
  // A wrapper's page break belongs to the first block it produces, so it is consumed from the shared style as well.
  const emit = (md: string, text: string, style: BlockStyle): void => {
    emitPara(md, text, state, style);
    delete inherited.pageBreak;
  };

  const id = attr(node, 'id');
  if (id !== undefined && id !== '') state.pendingAnchors.push(id);

  // A region the reader keeps apart (a page's own metadata, summary or notes) is not text: it is returned where it sat.
  const selector = skippedBy(node, state.skip);
  if (selector !== undefined) {
    state.skipped.push({ selector, blockIndex: state.blocks.length, element: node });
    // The place the region sat stays addressable by fragment: a nav entry may cut a chapter there.
    for (const pending of state.pendingAnchors) if (!state.anchors.has(pending)) state.anchors.set(pending, state.blocks.length);
    state.pendingAnchors.length = 0;
    return;
  }

  // A footnote aside is kept as a note, not as text: its reference in the prose points at it by fragment.
  const semantic = semanticType(node).split(/\s+/);
  if (semantic.includes('footnote') || semantic.includes('doc-footnote')) {
    const md = inlineText(node, state).md.replace(/\s+/g, ' ').trim();
    if (id !== undefined && md !== '') state.notes.push({ fragment: id, md, blockIndex: state.blocks.length });
    state.pendingAnchors.length = 0;
    return;
  }

  const level = Object.hasOwn(HEADING_TAGS, tag) ? HEADING_TAGS[tag] : undefined;
  if (level !== undefined) {
    const rendered = inlineText(node, state);
    const text = rendered.text.trim();
    if (text !== '') {
      const signals = signalsOf(own, state.unit);
      pushBlock(state, { kind: 'heading', level, text, md: `${'#'.repeat(level)} ${rendered.md.trim()}`, ...(signals === undefined ? {} : { src: signals }) });
      delete own.pageBreak;
      delete inherited.pageBreak;
    }
    return;
  }
  if (tag === 'hr') {
    pushBlock(state, { kind: 'break', marker: '***' });
    return;
  }
  if (tag === 'img') {
    emitImage(node, state);
    return;
  }
  if (tag === 'br') {
    return;
  }
  if (tag === 'ul' || tag === 'ol') {
    let index = 1;
    for (const item of node.children) {
      if (!isElement(item) || item.local.toLowerCase() !== 'li') continue;
      const marker = tag === 'ul' ? '- ' : `${index}. `;
      index += 1;
      const rendered = blockContainerText(item, state) ?? inlineText(item, state);
      if (rendered.md.trim() !== '') {
        const formatted = formatContainerPieces(rendered, marker, ' '.repeat(marker.length), '\n\n');
        emit(formatted.md, formatted.text, { ...own, ...blockStyle(item, state) });
        // The list's own page break belongs to the first item it produces, not to every item; an item's own style still applies.
        delete own.pageBreak;
      }
    }
    return;
  }
  if (tag === 'blockquote') {
    const rendered = blockContainerText(node, state) ?? inlineText(node, state);
    if (rendered.md.trim() !== '') {
      const formatted = formatContainerPieces(rendered, '> ', '> ', '\n>\n');
      emit(formatted.md, formatted.text, own);
    }
    return;
  }
  if (tag === 'pre') {
    const text = textContent(node).trim();
    if (text !== '') {
      // A fence longer than any run of backticks inside, so the code cannot close its own fence and spill into markup.
      const longest = (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
      const fence = '`'.repeat(Math.max(3, longest + 1));
      emit(`${fence}\n${text}\n${fence}`, text, own);
    }
    return;
  }
  if (tag === 'table') {
    const text = tableText(node);
    if (text !== '') {
      const md = text.split('\n').map((line) => escapeText(line)).join('\n');
      emit(md, text, own);
      state.losses.push({ code: 'table', message: 'A table was kept as prose.', detail: { kind: 'tables-as-prose' }, count: 1 });
    }
    return;
  }
  if (BLOCK_TAGS.has(tag)) {
    // A block with block children walks them, carrying its own alignment, weight and page break down to them.
    if (hasBlockChild(node)) {
      walkChildren(node, state, own);
      return;
    }
    const rendered = inlineText(node, state);
    if (rendered.md.trim() !== '') emit(rendered.md.trim(), rendered.text.trim(), own);
    return;
  }
  // An inline element at block level (a stray <span>, <a>, <strong>): render it as a paragraph.
  const rendered = inlineText(node, state);
  if (rendered.md.trim() !== '') emit(rendered.md.trim(), rendered.text.trim(), own);
}

function hasBlockChild(element: XmlElement): boolean {
  return element.children.some((child) => isElement(child) && (BLOCK_TAGS.has(child.local.toLowerCase()) || DROP_TAGS.has(child.local.toLowerCase())));
}

function emitPara(md: string, text: string, state: WalkState, style: BlockStyle): void {
  const signals = signalsOf(style, state.unit);
  pushBlock(state, { kind: 'para', md, text: text.replace(/\s+/g, ' ').trim(), ...(signals === undefined ? {} : { src: signals }) });
  // A page break belongs to the first block a wrapper produces, not to every block under it.
  delete style.pageBreak;
}

/**
 * The paragraphs inside a list item or blockquote as separate pieces. A `<p>` child is a boundary, while inline text and
 * inline elements still join the piece they belong to; the caller adds the quote or list indentation to every line.
 */
function blockContainerText(element: XmlElement, state: WalkState): InlineRender | undefined {
  const pieces: InlineRender[] = [];
  let sawBlock = false;
  for (const child of element.children) {
    if (child.type === 'text') {
      const raw = child.text.replace(/\s+/g, ' ');
      if (raw.trim() !== '') pieces.push({ md: escapeText(raw.trim()), text: raw.trim() });
      continue;
    }
    if (child.type !== 'element') continue;
    const tag = child.local.toLowerCase();
    if (DROP_TAGS.has(tag)) continue;
    if (BLOCK_TAGS.has(tag)) {
      sawBlock = true;
      const rendered = inlineText(child, state);
      if (rendered.md.trim() !== '') pieces.push({ md: rendered.md.trim(), text: rendered.text.trim() });
      continue;
    }
    const rendered = inlineText(child, state);
    if (rendered.md.trim() !== '') pieces.push({ md: rendered.md.trim(), text: rendered.text.trim() });
  }
  if (!sawBlock || pieces.length === 0) return undefined;
  return {
    md: pieces.map((piece) => piece.md).join('\n\n'),
    text: pieces.map((piece) => piece.text).join('\n\n'),
  };
}

/** Prefix every line of each piece, keeping a blank structural line between the paragraphs. */
function formatContainerPieces(rendered: InlineRender, firstPrefix: string, laterPrefix: string, separator: string): InlineRender {
  const pieces = rendered.md.split('\n\n').filter((piece) => piece.trim() !== '');
  const md = pieces
    .map((piece, index) => {
      const prefix = index === 0 ? firstPrefix : laterPrefix;
      return piece.split('\n').map((line) => `${prefix}${line}`).join('\n');
    })
    .join(separator);
  return { md, text: rendered.text };
}

/** A table as prose: a space between cells, a line between rows, so two names never run into one word. */
function tableText(element: XmlElement): string {
  const rows: string[] = [];
  const collectRows = (node: XmlElement): void => {
    for (const child of node.children) {
      if (!isElement(child)) continue;
      const tag = child.local.toLowerCase();
      if (DROP_TAGS.has(tag)) continue;
      if (tag === 'tr') {
        const cells: string[] = [];
        for (const cell of child.children) {
          if (!isElement(cell)) continue;
          const cellTag = cell.local.toLowerCase();
          if (cellTag !== 'td' && cellTag !== 'th') continue;
          const value = textContent(cell).replace(/\s+/g, ' ').trim();
          if (value !== '') cells.push(value);
        }
        if (cells.length > 0) rows.push(cells.join(' '));
        continue;
      }
      collectRows(child);
    }
  };
  collectRows(element);
  // A table with no rows at all still keeps its words, rather than losing them.
  if (rows.length === 0) return textContent(element).replace(/\s+/g, ' ').trim();
  return rows.join('\n');
}
