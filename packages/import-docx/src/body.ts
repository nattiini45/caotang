/**
 * The Word reader's block layer (#279): walks a document body element by element — paragraphs, tables read as
 * paragraphs, content controls including a generated table of contents — and turns each paragraph's runs and
 * properties into import blocks, page breaks, empty-paragraph runs and relative font sizes. Calls runs.ts for the
 * inline text and reader.ts for the walker's state.
 */

import type { Align, ImportBlock, Signals } from '@caotang/import-core';
import { escapeLineStarts } from '@caotang/import-core';
import { attr, descendants, type XmlElement } from '@caotang/import-read/xml';

import { W, isOn, kid, kids, resolveStyle, valOf } from './parts.js';
import { PLAIN, renderRuns } from './runs.js';
import type { WalkState } from './state.js';

const HEADING_NAME = /^(heading|überschrift|titre|título|titolo|heading)\s*([1-9])$/i;
const TITLE_NAMES = new Set(['title', 'titel', 'titre', 'título', 'titolo', '标题']);
/** Paragraph-level `w:jc` values that name an alignment; anything else is left-aligned. */
const PARAGRAPH_ALIGN: Readonly<Record<string, Align>> = { both: 'justify', center: 'center', right: 'right' };

/** A paragraph's own properties: its style, its numbering, its breaks. */
function paragraphSignals(paragraph: XmlElement, state: WalkState, md: string): { signals: Signals; heading: number | null; list: string | null; quote: boolean; pageBreak: boolean; toc: boolean } {
  const pPr = kid(paragraph, 'pPr');
  const styleId = pPr === undefined ? undefined : valOf(pPr, 'pStyle');
  const style = resolveStyle(state.styles, styleId);
  const rPr = pPr === undefined ? undefined : kid(pPr, 'rPr');
  if (rPr !== undefined && (kid(rPr, 'ins') !== undefined || kid(rPr, 'del') !== undefined)) state.changes.paragraphMarks += 1;
  const outline = pPr === undefined ? undefined : valOf(pPr, 'outlineLvl');
  const jc = pPr === undefined ? undefined : valOf(pPr, 'jc');
  const align = jc === undefined ? (style?.align ?? null) : (Object.hasOwn(PARAGRAPH_ALIGN, jc) ? (PARAGRAPH_ALIGN[jc] ?? 'left') : 'left');
  const name = style?.name ?? '';
  const named = HEADING_NAME.exec(name.trim());
  const level = outline !== undefined ? Number(outline) + 1 : (style?.outlineLevel ?? (named === null ? null : Number(named[2])));
  const isTitle = TITLE_NAMES.has(name.trim().toLowerCase());
  const heading = level !== null && level >= 1 && level <= 6 ? level : isTitle ? 1 : null;

  const numPr = pPr === undefined ? undefined : kid(pPr, 'numPr');
  let list: string | null = null;
  if (numPr !== undefined) {
    const numId = valOf(numPr, 'numId') ?? '';
    const ilvl = Number(valOf(numPr, 'ilvl') ?? '0');
    const levels = state.numbering.get(numId) ?? [];
    const format = levels[ilvl]?.format ?? 'bullet';
    list = `${'  '.repeat(Math.max(0, ilvl))}${format === 'bullet' ? '-' : '1.'} `;
  }
  if (pPr !== undefined && kid(pPr, 'ind') !== undefined) state.dropped.indents += 1;
  const pageBreak = isOn(pPr, 'pageBreakBefore');
  const toc = state.tocDepth > 0 || [...descendants(paragraph, 'instrText')].some((field) => /\bTOC\b/i.test(field.children.map((child) => (child.type === 'text' ? child.text : '')).join('')));
  const signals: Signals = {
    ...(name === '' ? {} : { styleName: name }),
    ...(heading === null ? {} : { outlineLevel: heading }),
    ...(align === null ? {} : { align }),
    ...(style?.bold === true && md.trim() !== '' ? { allBold: true } : {}),
    ...(style?.caps === true ? { allCaps: true } : {}),
    ...(pageBreak ? { pageBreakBefore: true } : {}),
    ...(state.options.unit === undefined ? {} : { sourceUnit: state.options.unit }),
    ...(toc ? { toc: true } : {}),
  };
  return { signals, heading, list, quote: style?.quote === true, pageBreak, toc };
}

/** Read a document body into the walk state, in document order. */
export function readBody(root: XmlElement, state: WalkState): void {
  let emptyRun = 0;
  const push = (block: ImportBlock): void => {
    state.blocks.push(block);
    emptyRun = 0;
  };

  const paragraph = (element: XmlElement): void => {
    const sizeStart = state.sizes.length;
    const placementStart = state.imagePlacements.length;
    state.pageBreakInRuns = false;
    const rendered = renderRuns(element, state, PLAIN, false);
    const md = rendered.md.replace(/[ \t]+/g, ' ').trim();
    const plain = rendered.text.replace(/[ \t]+/g, ' ').trim();
    const own = state.sizes.slice(sizeStart).sort((a, b) => a - b);
    if (own.length > 0) state.paragraphSizes.set(state.blocks.length, own[Math.floor(own.length / 2)] ?? 0);
    const { signals, heading, list, quote, pageBreak, toc } = paragraphSignals(element, state, md);
    if (toc) state.dropped.toc += 1;
    if (md === '') {
      emptyRun += 1;
      const previous = state.blocks[state.blocks.length - 1];
      if (previous !== undefined && (previous.kind === 'para' || previous.kind === 'heading' || previous.kind === 'break')) {
        state.blocks[state.blocks.length - 1] = { ...previous, src: { ...(previous.src ?? {}), emptyAfter: emptyRun } };
      }
      if (pageBreak || state.pageBreakInRuns) push({ kind: 'pagebreak' });
      return;
    }
    const withEmpty: Signals = emptyRun === 0 ? signals : { ...signals, emptyBefore: emptyRun };
    if ((pageBreak || state.pageBreakInRuns) && state.blocks.length > 0) push({ kind: 'pagebreak' });
    const placements = state.imagePlacements.slice(placementStart);
    if (placements.length > 0 && md.replace(/!\[(?:\\.|[^\]\\])*\]\([^)]*\)/g, '').trim() === '') {
      for (const placement of placements) push({ kind: 'image', assetRef: placement.ref, alt: placement.alt });
      return;
    }
    if (heading !== null) {
      push({ kind: 'heading', level: heading, text: plain, md: `${'#'.repeat(heading)} ${md}`, src: withEmpty });
      return;
    }
    const safe = md.trim() === '#' ? md : escapeLineStarts(md);
    const body = list !== null ? `${list}${safe}` : quote ? `> ${safe}` : safe;
    push({ kind: 'para', md: body, text: plain, src: withEmpty });
  };

  const table = (element: XmlElement): void => {
    const rows = kids(element, 'tr');
    state.losses.push({ code: 'table', message: `A table of ${rows.length} rows was read as paragraphs.`, blockIndex: state.blocks.length, count: rows.length });
    for (const row of rows) {
      const cells = kids(row, 'tc').map((cell) => {
        const rendered = kids(cell, 'p').map((paragraph) => renderRuns(paragraph, state, PLAIN, false));
        return {
          md: rendered.map((part) => part.md.trim()).filter((text) => text !== '').join(' '),
          text: rendered.map((part) => part.text.trim()).filter((text) => text !== '').join(' '),
        };
      });
      const md = cells.map((cell) => cell.md).filter((cell) => cell !== '').join(' — ');
      if (md !== '') {
        const safe = escapeLineStarts(md);
        const plain = cells.map((cell) => cell.text).filter((cell) => cell !== '').join(' — ');
        push({ kind: 'para', md: safe, text: plain, src: { ...(state.options.unit === undefined ? {} : { sourceUnit: state.options.unit }) } });
      }
    }
  };

  /** Each paragraph or table of the body as one source element: the blocks it pushed, so the two walks of a review read line up. */
  const source = (read: () => void): void => {
    const from = state.blocks.length;
    read();
    state.sourceBlocks.push({ from, to: state.blocks.length });
  };

  const walk = (element: XmlElement): void => {
    for (const child of element.children) {
      if (child.type !== 'element' || child.ns !== W) continue;
      if (child.local === 'p') {
        source(() => paragraph(child));
        continue;
      }
      if (child.local === 'tbl') {
        source(() => table(child));
        continue;
      }
      if (child.local === 'sdt') {
        const gallery = [...descendants(child, 'docPartGallery')][0];
        const isToc = gallery !== undefined && (attr(gallery, 'val', W) ?? '') === 'TOC';
        if (isToc) state.tocDepth += 1;
        const content = kid(child, 'sdtContent');
        if (content !== undefined) walk(content);
        if (isToc) state.tocDepth -= 1;
        continue;
      }
      if (child.local === 'sectPr') continue;
      walk(child);
    }
  };
  walk(root);
}

/** The document's median run size, so a paragraph's relative size means something. */
export function applyRelativeSizes(state: WalkState): void {
  const sorted = [...state.sizes].sort((a, b) => a - b);
  const median = sorted.length === 0 ? 0 : (sorted[Math.floor(sorted.length / 2)] ?? 0);
  if (median > 0) {
    for (const [index, own] of state.paragraphSizes) {
      const block = state.blocks[index];
      if (block === undefined || (block.kind !== 'para' && block.kind !== 'heading')) continue;
      const ratio = Math.round((own / median) * 100) / 100;
      if (ratio === 1) continue;
      state.blocks[index] = { ...block, src: { ...(block.src ?? {}), fontSizeRel: ratio } };
    }
  }
}
