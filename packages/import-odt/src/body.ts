/**
 * The OpenDocument reader's block layer (#298): reads automatic styles, ordered list styles and changed regions
 * from the content part, then walks the text body — paragraphs, headings, lists, quotes, tables as paragraphs, page
 * breaks, frames and text boxes — into import blocks with their signals. Calls inline.ts for the text and state.ts
 * for the walk state.
 */

import type { ImportBlock, Signals } from '@caotang/import-core';
import { escapeLineStarts } from '@caotang/import-core';
import { attr, childElements as kids, firstChild as kid, type XmlElement } from '@caotang/import-read/xml';

import { children, image, renderedText, textBox } from './inline.js';
import { countStyleDrops, type State } from './state.js';
import { collectListStyles, collectStyles, resolve } from './styles.js';
import { descendants, firstDescendant } from './tree.js';

/** Read the content part of an ODF document. */
export function readContent(root: XmlElement, state: State): void {
  collectStyles(root, state.styles);
  collectListStyles(root, state.orderedLists);
  for (const region of descendants(root, 'changed-region')) {
    const id = attr(region, 'id');
    if (id === undefined) continue;
    const insertion = kid(region, 'insertion');
    const deletion = kid(region, 'deletion');
    const kind = insertion !== undefined ? 'insertion' : deletion !== undefined ? 'deletion' : null;
    if (kind === null) continue;
    const body = insertion ?? deletion;
    const parts = body === undefined ? [] : kids(body, 'p').map((p) => renderedText(p, state));
    state.regions.set(id, {
      kind,
      text: parts.map((part) => part.text).join(' ').trim(),
      md: parts.map((part) => part.md).join(' ').trim(),
    });
  }

  const body = firstDescendant(root, 'text') ?? firstDescendant(root, 'body');
  if (body === undefined) return;

  let emptyRun = 0;
  const push = (block: ImportBlock): void => {
    state.blocks.push(block);
    emptyRun = 0;
  };
  const unitSrc = (): Signals => (state.options.unit === undefined ? {} : { sourceUnit: state.options.unit });

  const paragraph = (element: XmlElement, listPrefix: string | null): void => {
    const style = resolve(state.styles, attr(element, 'style-name'));
    if (style !== null) countStyleDrops(state, style, false);
    const before = state.blocks.length;
    const commentsBefore = state.comments.length;
    const deletionsBefore = state.deletions.length;
    state.annotation = { text: '' };
    const rendered = children(element, state, { bold: style?.bold === true, italic: style?.italic === true, strike: style?.strike === true, underline: style?.underline === true });
    const md = rendered.md.replace(/[ \t]+/g, ' ').trim();
    const visible = rendered.text.replace(/[ \t]+/g, ' ').trim();
    const anchored = state.annotation.text;
    state.annotation = null;
    // The annotation's own text is what it anchors; the paragraph's text without the note is close enough and is what the writer sees.
    if (anchored === '' && state.comments.length > 0 && state.comments[state.comments.length - 1]?.blockIndex === before && md !== '') {
      const last = state.comments[state.comments.length - 1];
      if (last !== undefined && !last.md.startsWith('>')) state.comments[state.comments.length - 1] = { ...last, md: `> “${md}”\n\n${last.md}` };
    }
    const outline = attr(element, 'outline-level');
    const heading = element.local === 'h' ? Math.min(6, Math.max(1, Number(outline ?? '1'))) : null;
    const pageBreak = style?.pageBreak === true || kid(element, 'soft-page-break') !== undefined;
    if (md === '') {
      emptyRun += 1;
      const previous = state.blocks[state.blocks.length - 1];
      if (previous !== undefined && (previous.kind === 'para' || previous.kind === 'heading')) {
        state.blocks[state.blocks.length - 1] = { ...previous, src: { ...(previous.src ?? {}), emptyAfter: emptyRun } };
      }
      if (pageBreak) push({ kind: 'pagebreak' });
      return;
    }
    const signals: Signals = {
      ...(style === null ? {} : { styleName: style.name }),
      ...(heading === null ? {} : { outlineLevel: heading }),
      ...(style?.align === null || style === null ? {} : { align: style.align }),
      ...(style?.bold === true ? { allBold: true } : {}),
      ...(style?.caps === true ? { allCaps: true } : {}),
      ...(pageBreak ? { pageBreakBefore: true } : {}),
      ...(state.options.unit === undefined ? {} : { sourceUnit: state.options.unit }),
      ...(emptyRun === 0 ? {} : { emptyBefore: emptyRun }),
    };
    if (pageBreak && state.blocks.length > 0) {
      push({ kind: 'pagebreak' });
      const here = state.blocks.length;
      for (let i = commentsBefore; i < state.comments.length; i++) {
        const note = state.comments[i];
        if (note !== undefined && note.blockIndex === here - 1) state.comments[i] = { ...note, blockIndex: here };
      }
      for (let i = deletionsBefore; i < state.deletions.length; i++) {
        const deletion = state.deletions[i];
        if (deletion !== undefined && deletion.blockIndex === here - 1) state.deletions[i] = { ...deletion, blockIndex: here };
      }
    }
    if (md.replace(/!\[[^\]]*\]\([^)]*\)/g, '').trim() === '' && state.assets.length > 0) {
      const images = [...md.matchAll(/!\[([^\]]*)\]\(([^)]*)\)/g)];
      if (images.length > 0) {
        for (const m of images) push({ kind: 'image', assetRef: m[2] ?? '', alt: m[1] ?? '' });
        return;
      }
    }
    if (heading !== null) {
      push({ kind: 'heading', level: heading, text: visible, md: `${'#'.repeat(heading)} ${md}`, src: signals });
      return;
    }
    const safe = escapeLineStarts(md);
    const text = listPrefix !== null ? `${listPrefix}${safe}` : style?.quote === true ? `> ${safe.replace(/\n/g, '\n> ')}` : safe;
    push({ kind: 'para', md: text, text: visible, src: signals });
  };

  const walk = (element: XmlElement, depth: number, ordered: boolean): void => {
    for (const child of element.children) {
      if (child.type !== 'element') continue;
      if (child.local === 'p' || child.local === 'h') {
        paragraph(child, null);
        continue;
      }
      if (child.local === 'list') {
        const named = attr(child, 'style-name');
        walk(child, depth + 1, named === undefined ? ordered : state.orderedLists.has(named));
        continue;
      }
      if (child.local === 'list-item') {
        const prefix = `${'  '.repeat(Math.max(0, depth - 1))}${ordered ? '1.' : '-'} `;
        for (const inner of child.children) {
          if (inner.type !== 'element') continue;
          if (inner.local === 'p' || inner.local === 'h') paragraph(inner, prefix);
          else if (inner.local === 'list') walk(inner, depth + 1, ordered);
        }
        continue;
      }
      if (child.local === 'table') {
        const rows = kids(child, 'table-row');
        state.losses.push({ code: 'table', message: `A table of ${rows.length} rows was read as paragraphs.`, blockIndex: state.blocks.length, count: rows.length });
        for (const row of rows) {
          const cells = kids(row, 'table-cell').map((cell) => kids(cell, 'p').map((p) => renderedText(p, state)));
          const joined = (pick: 'md' | 'text'): string[] => cells.map((parts) => parts.map((part) => part[pick]).filter((text) => text !== '').join(' ')).filter((cell) => cell !== '');
          const md = joined('md').join(' — ');
          const visible = joined('text').join(' — ');
          if (md !== '') push({ kind: 'para', md, text: visible, src: unitSrc() });
        }
        continue;
      }
      if (child.local === 'soft-page-break') {
        push({ kind: 'pagebreak' });
        continue;
      }
      if (child.local === 'frame' || child.local === 'image') {
        const box = firstDescendant(child, 'text-box');
        if (box !== undefined) {
          const boxed = textBox(box, state);
          if (boxed.md !== '') push({ kind: 'para', md: boxed.md, text: boxed.text, src: unitSrc() });
        } else {
          const md = image(child, state);
          if (md !== '') push({ kind: 'para', md, text: '', src: unitSrc() });
        }
        continue;
      }
      if (child.local === 'tracked-changes' || child.local === 'sequence-decls') continue;
      walk(child, depth, ordered);
    }
  };
  walk(body, 0, false);
}
