/**
 * The OpenDocument reader's inline layer (#298): paragraphs and spans as Markdown — emphasis from character
 * styles, links, notes, annotations, tracked-change markers, frames and pictures — with their dropped-feature
 * counts and plain-text flattening for note, annotation and table-cell bodies. Reads from a State (state.ts).
 */

import { baseOf, escapeInline, isSafeLinkTarget } from '@caotang/import-core';
import { attr, childElements as kids, firstChild as kid, textOf, type XmlElement, type XmlNode } from '@caotang/import-read/xml';

import { countStyleDrops, type State } from './state.js';
import { resolve } from './styles.js';
import { firstDescendant } from './tree.js';

const PICTURE = /\.(png|jpe?g|gif|webp)$/i;

/** Inline elements whose content is a fixed text replacement. */
const INLINE_TEXT: Readonly<Record<string, (node: XmlElement) => string>> = {
  s: (node) => ' '.repeat(Number(attr(node, 'c') ?? '1')),
  tab: () => '\t',
  'line-break': () => '\n',
};

/** Inline elements that carry no readable content of their own. */
const SKIPPED_INLINE = new Set(['soft-page-break', 'tracked-changes', 'sequence-decls', 'bookmark', 'bookmark-start', 'bookmark-end']);

function emphasise(text: string, style: { bold: boolean; italic: boolean; strike: boolean; underline: boolean }, underlineAs: 'italic' | 'none'): string {
  if (text.trim() === '') return text;
  const lead = /^\s*/.exec(text)?.[0] ?? '';
  const tail = /\s*$/.exec(text)?.[0] ?? '';
  let core = text.slice(lead.length, text.length - tail.length);
  if (style.strike) core = `~~${core}~~`;
  if (style.bold) core = `**${core}**`;
  if (style.italic || (style.underline && underlineAs === 'italic')) core = `*${core}*`;
  return `${lead}${core}${tail}`;
}

/** The inline content of a paragraph or a span, as Markdown. */
export function inline(node: XmlNode, state: State, inherited: { bold: boolean; italic: boolean; strike: boolean; underline: boolean }): string {
  if (node.type === 'text') {
    if (state.suppressed === 0 && state.inBody === 0 && state.annotation !== null) state.annotation.text += node.text;
    return state.suppressed > 0 ? '' : escapeInline(node.text);
  }
  const local = node.local;
  if (state.suppressed > 0 && local !== 'change-start' && local !== 'change-end') return '';
  if (local === 'span') {
    const style = resolve(state.styles, attr(node, 'style-name'));
    if (style !== null) countStyleDrops(state, style, true);
    const merged = {
      bold: style?.bold ?? inherited.bold,
      italic: style?.italic ?? inherited.italic,
      strike: style?.strike ?? inherited.strike,
      underline: style?.underline ?? inherited.underline,
    };
    const text = children(node, state, merged);
    return state.suppressed > 0 ? '' : emphasise(text, merged, state.options.underlineAs);
  }
  const literal = Object.hasOwn(INLINE_TEXT, local) ? INLINE_TEXT[local] : undefined;
  if (literal !== undefined) return literal(node);
  if (SKIPPED_INLINE.has(local)) return '';
  if (local === 'a') {
    const href = attr(node, 'href') ?? '';
    const text = children(node, state, inherited);
    if (!isSafeLinkTarget(href)) {
      state.dropped.unsafeLinks += 1;
      return text;
    }
    return text.trim() === '' ? text : `[${text}](${href})`;
  }
  if (local === 'note') {
    const body = kid(node, 'note-body');
    const md = body === undefined ? '' : kids(body, 'p').map((p) => plain(p, state)).filter((text) => text !== '').join('\n\n');
    state.noteIndex += 1;
    const label = String(state.noteIndex);
    state.notes.push({ blockIndex: state.blocks.length, label, md });
    return `[^${label}]`;
  }
  if (local === 'annotation') {
    const creator = firstDescendant(node, 'creator');
    const date = firstDescendant(node, 'date');
    const md = kids(node, 'p').map((p) => plain(p, state)).filter((text) => text !== '').join('\n\n');
    if (state.options.comments && md !== '') {
      const who = [creator === undefined ? '' : textOf(creator).trim(), date === undefined ? '' : textOf(date).trim().slice(0, 10)].filter((part) => part !== '').join(', ');
      const anchored = state.annotation?.text ?? '';
      state.comments.push({ blockIndex: state.blocks.length, md: `${anchored === '' ? '' : `> “${anchored}”\n\n`}${md}${who === '' ? '' : `\n\n— ${who}`}` });
    }
    return '';
  }
  if (local === 'change') {
    const region = state.regions.get(attr(node, 'change-id') ?? '');
    if (region === undefined) return '';
    if (region.kind === 'insertion') {
      state.changes.insertions += 1;
      return state.options.tracked === 'reject' ? '' : region.text;
    }
    state.changes.deletions += 1;
    if (state.options.tracked === 'reject') return region.text;
    if (state.options.tracked === 'keep' && region.text.trim() !== '') state.deletions.push({ blockIndex: state.blocks.length, text: region.text });
    return '';
  }
  if (local === 'change-start') {
    const region = state.regions.get(attr(node, 'change-id') ?? '');
    if (region?.kind === 'insertion') {
      state.changes.insertions += 1;
      if (state.options.tracked === 'reject') state.suppressed += 1;
    } else if (region?.kind === 'deletion') {
      state.changes.deletions += 1;
      if (state.options.tracked === 'keep' && region.text.trim() !== '') state.deletions.push({ blockIndex: state.blocks.length, text: region.text });
      if (state.options.tracked !== 'reject') state.suppressed += 1;
    }
    return '';
  }
  if (local === 'change-end') {
    if (state.suppressed > 0) state.suppressed -= 1;
    return '';
  }
  if (local === 'frame' || local === 'image') {
    const box = firstDescendant(node, 'text-box');
    return box === undefined ? image(node, state) : textBox(box, state);
  }
  if (local === 'text-box') return textBox(node, state);
  return children(node, state, inherited);
}

export function children(element: XmlElement, state: State, inherited: { bold: boolean; italic: boolean; strike: boolean; underline: boolean }): string {
  let out = '';
  for (const child of element.children) out += inline(child, state, inherited);
  return out;
}

const PLAIN = { bold: false, italic: false, strike: false, underline: false };

/** A paragraph's text without its Markdown: for a note or an annotation. */
export function plain(paragraph: XmlElement, state: State): string {
  state.inBody += 1;
  const text = children(paragraph, state, PLAIN).replace(/[ \t]+/g, ' ').trim();
  state.inBody -= 1;
  return text;
}

/** A text box's paragraphs as flat text, counted and reported. */
export function textBox(element: XmlElement, state: State): string {
  state.dropped.textBoxes += 1;
  state.losses.push({ code: 'text-box', message: 'A text box was read as a paragraph.', blockIndex: state.blocks.length });
  return kids(element, 'p').map((p) => plain(p, state)).filter((text) => text !== '').join(' ');
}

/** A frame's picture: its ref, or nothing when it cannot come in. */
export function image(element: XmlElement, state: State): string {
  const drawImage = element.local === 'image' ? element : firstDescendant(element, 'image');
  if (drawImage === undefined) return '';
  const href = attr(drawImage, 'href') ?? '';
  const hasBinary = firstDescendant(element, 'binary-data') !== undefined;
  if (href === '' && !hasBinary) return '';
  const desc = firstDescendant(element, 'desc') ?? firstDescendant(element, 'title');
  const alt = desc === undefined ? '' : textOf(desc).trim();
  if (/^https?:/i.test(href)) {
    if (!state.remoteImages.includes(href)) state.remoteImages.push(href);
    return '';
  }
  if (/^data:/i.test(href)) return '';
  if (/\.svgz?$/i.test(href)) {
    state.dropped.svg += 1;
    state.losses.push({ code: 'image-unreadable', message: 'An SVG picture was refused, because it can carry script.', blockIndex: state.blocks.length });
    return '';
  }
  if (!PICTURE.test(href) && !hasBinary) {
    state.dropped.otherPictures += 1;
    state.losses.push({ code: 'image-unreadable', message: `A picture in a format Caotang does not keep (“${href}”) was left out.`, blockIndex: state.blocks.length });
    return '';
  }
  const ref = `${state.options.refPrefix}${(state.imageIndex += 1)}`;
  state.assets.push({ ref, name: href === '' ? `${ref}.png` : baseOf(href) });
  const binary = firstDescendant(element, 'binary-data');
  if (binary !== undefined) {
    const bytes = base64Bytes(textOf(binary));
    if (bytes !== null) state.inlineImages.set(ref, bytes);
  } else {
    state.imageTargets.set(ref, href);
  }
  return state.options.images ? `![${alt}](${ref})` : '';
}

/** A flat document's picture, kept as base64 inside the frame. */
function base64Bytes(text: string): Uint8Array | null {
  const clean = text.replace(/\s+/g, '');
  if (clean === '') return null;
  try {
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}
