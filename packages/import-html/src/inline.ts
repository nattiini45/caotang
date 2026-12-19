/**
 * Inline HTML content as Markdown (#299): escapes literal prose so the writer own words stay words, renders emphasis,
 * inline code, links and images, flattens a table cell to its plain text, and registers the picture refs an <img> names.
 */

import { isSafeLinkTarget } from '@caotang/import-core';
import { attr, type XmlElement, type XmlNode } from '@caotang/import-read/xml';

import { pushBlock, type WalkState } from './state.js';
import { DROP_TAGS } from './tags.js';

/**
 * Literal prose as Markdown text: the characters that would otherwise be read as markup are escaped, and a line that would start
 * a heading, a quote or a list is escaped too. The writer's own words come through as words, so `Use *literal* syntax` stays literal
 * and `[link](https://example.test)` stays text rather than becoming a link.
 */
export function escapeText(text: string): string {
  return text.replace(/[\\`*_[\]<]/g, (character) => `\\${character}`).replace(/^(\s*)([#>+-]|\d+[.)])/, '$1\\$2');
}

/**
 * A link destination that cannot change the Markdown around it. An href may contain `)` or a space, which would close the link
 * early and let the rest of the target be read as new markup — a second link the safe-href rule never saw. Those characters are
 * percent-encoded, which leaves the target the same URL.
 */
function linkDestination(href: string): string {
  return href.replace(/[\\()<>\s"'`[\]]/g, (character) => `%${(character.charCodeAt(0) ?? 0).toString(16).toUpperCase().padStart(2, '0')}`);
}

/** Whether an image target points off the file: any scheme but `data:`, or a protocol-relative `//host/path`. */
function isRemoteTarget(src: string): boolean {
  if (src.startsWith('//')) return true;
  return /^[a-z][a-z0-9+.-]*:/i.test(src) && !/^data:/i.test(src);
}

/** An element's EPUB semantic type (`epub:type`, or the equivalent ARIA `role`). */
export function semanticType(element: XmlElement): string {
  const typed =
    attr(element, 'type', 'http://www.idpf.org/2007/ops') ??
    element.attributes.find((a) => a.local === 'type' && a.prefix === 'epub')?.value ??
    attr(element, 'role');
  return (typed ?? '').trim();
}

/** An element's inline content as Markdown and as the writer's plain words, in one pass. */
export interface InlineRender {
  md: string;
  text: string;
}

/** Inline tags that wrap their content in one Markdown emphasis mark. */
const EMPHASIS: Readonly<Record<string, string>> = { strong: '**', b: '**', em: '*', i: '*' };

export function inlineText(element: XmlElement, state: WalkState): InlineRender {
  let md = '';
  let text = '';
  for (const child of element.children) {
    if (child.type === 'text') {
      const raw = child.text.replace(/\s+/g, ' ');
      md += escapeText(raw);
      text += raw;
      continue;
    }
    if (child.type !== 'element') continue;
    const tag = child.local.toLowerCase();
    if (DROP_TAGS.has(tag)) continue;
    if (tag === 'br') {
      md += '\n';
      text += '\n';
      continue;
    }
    if (tag === 'img') {
      md += imageMarkdown(child, state);
      text += attr(child, 'alt') ?? '';
      continue;
    }
    const mark = Object.hasOwn(EMPHASIS, tag) ? EMPHASIS[tag] : undefined;
    if (mark !== undefined) {
      const inner = inlineText(child, state);
      md += inner.md.trim() === '' ? '' : `${mark}${inner.md}${mark}`;
      text += inner.text;
      continue;
    }
    if (tag === 'code') {
      const inner = textContent(child);
      md += inner === '' ? '' : `\`${inner}\``;
      text += inner;
      continue;
    }
    if (tag === 'a') {
      const href = attr(child, 'href') ?? '';
      const inner = inlineText(child, state);
      const kind = semanticType(child).split(/\s+/);
      if (href.startsWith('#') && (kind.includes('noteref') || kind.includes('doc-noteref'))) {
        // An EPUB footnote reference becomes an inline [^n], the note itself kept apart (decision 3).
        const fragment = href.slice(1);
        let label = state.noteLabels.get(fragment);
        if (label === undefined) {
          label = String(state.firstNoteLabel + state.noteLabels.size);
          state.noteLabels.set(fragment, label);
        }
        state.noterefs.push({ fragment, label, blockIndex: state.blocks.length });
        md += `[^${label}]`;
        text += inner.text;
        continue;
      }
      if (href === '' || !isSafeLinkTarget(href)) {
        if (href !== '') state.dropped.unsafeLinks += 1;
        md += inner.md;
      } else {
        md += `[${inner.md}](${linkDestination(href)})`;
      }
      text += inner.text;
      continue;
    }
    const inner = inlineText(child, state);
    md += inner.md;
    text += inner.text;
  }
  return { md, text };
}

/** The plain text of an element, for code. Elements that must never show contribute nothing. */
export function textContent(element: XmlElement): string {
  let out = '';
  const stack: XmlNode[] = [...element.children];
  while (stack.length > 0) {
    const node = stack.shift();
    if (node === undefined) continue;
    if (node.type === 'text') out += node.text;
    else if (node.type === 'element' && !DROP_TAGS.has(node.local.toLowerCase())) stack.unshift(...node.children);
  }
  return out;
}

/**
 * The picture ref an <img> names: registered in the page's images table under the page's ref prefix, or nothing when the
 * src is empty or remote (a remote target is listed, not downloaded).
 */
function imageSource(element: XmlElement, state: WalkState): { ref: string; alt: string } | null {
  const src = attr(element, 'src') ?? '';
  const alt = attr(element, 'alt') ?? '';
  if (src === '') return null;
  if (isRemoteTarget(src)) {
    state.remoteImages.push(src);
    return null;
  }
  const ref = `${state.refPrefix}${state.images.size}`;
  state.images.set(ref, src);
  return { ref, alt };
}

function imageMarkdown(element: XmlElement, state: WalkState): string {
  const image = imageSource(element, state);
  if (image === null) return '';
  return `![${image.alt.replace(/[\\[\]]/g, (character) => `\\${character}`)}](${image.ref})`;
}

export function emitImage(element: XmlElement, state: WalkState): void {
  const image = imageSource(element, state);
  if (image === null) return;
  pushBlock(state, { kind: 'image', assetRef: image.ref, alt: image.alt });
}
