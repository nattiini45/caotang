/**
 * The Word reader's inline layer (#279): paragraph runs as Markdown beside their source prose — run styling, emphasis,
 * tracked insertions and deletions, hyperlinks, footnote and comment references — and the pictures and text boxes a
 * drawing carries. Reads from a WalkState (state.ts) and is called by body.ts for every paragraph and table cell.
 */

import { baseOf, isSafeLinkTarget } from '@caotang/import-core';
import { attr, descendants, textOf, type XmlElement } from '@caotang/import-read/xml';

import { R, W, escapeDocxInline, isOn, kid, kids, valOf } from './parts.js';
import type { WalkState } from './state.js';
import type { DocxDropped } from './types.js';

const PICTURE = /\.(png|jpe?g|gif|webp)$/i;

interface RunStyle {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  underline: boolean;
  caps: boolean;
  size: number | null;
}

export const PLAIN: RunStyle = { bold: false, italic: false, strike: false, underline: false, caps: false, size: null };

function runStyle(rPr: XmlElement | undefined, dropped: DocxDropped): RunStyle {
  if (rPr === undefined) return PLAIN;
  if (isOn(rPr, 'smallCaps')) dropped.smallCaps += 1;
  if (kid(rPr, 'rFonts') !== undefined) dropped.fonts += 1;
  if (kid(rPr, 'color') !== undefined) dropped.colours += 1;
  if (kid(rPr, 'highlight') !== undefined) dropped.highlighting += 1;
  const size = valOf(rPr, 'sz');
  return {
    bold: isOn(rPr, 'b'),
    italic: isOn(rPr, 'i'),
    strike: isOn(rPr, 'strike'),
    underline: isOn(rPr, 'u'),
    caps: isOn(rPr, 'caps'),
    size: size === undefined ? null : Number(size),
  };
}

/** Text wrapped in the Markdown its runs asked for. */
function emphasise(text: string, style: RunStyle, underlineAs: 'italic' | 'none'): string {
  if (text === '' || text.trim() === '') return text;
  const lead = /^\s*/.exec(text)?.[0] ?? '';
  const tail = /\s*$/.exec(text)?.[0] ?? '';
  let core = text.slice(lead.length, text.length - tail.length);
  if (style.strike) core = `~~${core}~~`;
  if (style.bold) core = `**${core}**`;
  if (style.italic || (style.underline && underlineAs === 'italic')) core = `*${core}*`;
  return `${lead}${core}${tail}`;
}

interface RenderedRuns {
  /** The generated Markdown. */
  md: string;
  /** The writer's source prose, before any Markdown escaping or generated link syntax. */
  text: string;
}

const emptyRendered = (): RenderedRuns => ({ md: '', text: '' });

function appendRendered(target: RenderedRuns, md: string, text: string): void {
  target.md += md;
  target.text += text;
}

function appendRuns(target: RenderedRuns, rendered: RenderedRuns): void {
  appendRendered(target, rendered.md, rendered.text);
}

/** The escaped Markdown and source prose of a text part. */
function escapedPart(part: XmlElement): RenderedRuns {
  const source = textOf(part);
  return { md: escapeDocxInline(source), text: source };
}

/** Run parts that carry plain text: its generated Markdown and its source prose. */
const RUN_PARTS: Readonly<Record<string, (part: XmlElement) => RenderedRuns>> = {
  t: escapedPart,
  delText: escapedPart,
  tab: () => ({ md: '\t', text: '\t' }),
  noBreakHyphen: () => ({ md: '-', text: '-' }),
  // No visible source text.
  softHyphen: () => emptyRendered(),
  instrText: () => emptyRendered(),
};

/** Run parts that carry nested content: a drawing's text boxes and pictures, or a text box on its own. */
const NESTED_RUNS: Readonly<
  Record<string, (part: XmlElement, state: WalkState, inherited: RunStyle, deleting: boolean) => RenderedRuns>
> = {
  drawing: drawingContent,
  pict: drawingContent,
  object: drawingContent,
  txbxContent: textBox,
};

/** Run-container children that carry no content of their own. */
const SKIPPED_RUN_TAGS = new Set(['commentRangeEnd', 'pPr', 'proofErr', 'bookmarkStart', 'bookmarkEnd']);

/** A comment reference closes its open range and, with comments on, lists the note against the quoted text. */
function commentReference(part: XmlElement, state: WalkState): void {
  const id = attr(part, 'id', W) ?? '';
  const note = state.comments.get(id);
  const open = state.openComments.get(id);
  if (note !== undefined && state.options.comments) {
    const anchored = open?.text ?? '';
    const who = [note.author, note.date.slice(0, 10)].filter((segment) => segment !== '').join(', ');
    const quote = anchored === '' ? '' : `> “${anchored}”\n\n`;
    state.commentList.push({ blockIndex: state.blocks.length, md: `${quote}${note.md}${who === '' ? '' : `\n\n— ${who}`}` });
  }
  state.openComments.delete(id);
}

/** The runs of a paragraph, as Markdown beside their source plain text, with the notes and pictures they carry. */
export function renderRuns(element: XmlElement, state: WalkState, inherited: RunStyle, deleting: boolean): RenderedRuns {
  const out = emptyRendered();
  for (const child of element.children) {
    if (child.type === 'text') {
      if (!deleting) appendRendered(out, escapeDocxInline(child.text), child.text);
      continue;
    }
    if (child.type !== 'element') continue;
    const local = child.ns === W ? child.local : '';
    if (local === 'r') {
      const rPr = kid(child, 'rPr');
      const style = runStyle(rPr, state.dropped);
      if (style.size !== null) state.sizes.push(style.size);
      if (style.underline) state.dropped.underline += 1;
      let text = '';
      let plain = '';
      for (const part of child.children) {
        if (part.type === 'text') {
          text += escapeDocxInline(part.text);
          plain += part.text;
          continue;
        }
        if (part.type !== 'element') continue;
        const name = part.ns === W ? part.local : '';
        const simple = Object.hasOwn(RUN_PARTS, name) ? RUN_PARTS[name] : undefined;
        if (simple !== undefined) {
          const rendered = simple(part);
          text += rendered.md;
          plain += rendered.text;
          continue;
        }
        if (name === 'br') {
          if (attr(part, 'type', W) === 'page') state.pageBreakInRuns = true;
          else {
            text += '\n';
            plain += '\n';
          }
          continue;
        }
        if (name === 'footnoteReference' || name === 'endnoteReference') {
          const id = attr(part, 'id', W) ?? '';
          const note = name === 'footnoteReference' ? state.footnotes.get(id) : state.endnotes.get(id);
          if (note !== undefined) {
            state.noteIndex += 1;
            const label = String(state.noteIndex);
            text += `[^${label}]`;
            plain += `[^${label}]`;
            state.notes.push({ blockIndex: state.blocks.length, label, md: note.md });
          }
          continue;
        }
        if (name === 'commentReference') {
          commentReference(part, state);
          continue;
        }
        const nested = Object.hasOwn(NESTED_RUNS, name) ? NESTED_RUNS[name] : undefined;
        if (nested !== undefined) {
          const rendered = nested(part, state, inherited, deleting);
          text += rendered.md;
          plain += rendered.text;
        }
      }
      if (!deleting) {
        appendRendered(out, emphasise(text, { ...style, bold: style.bold || inherited.bold, italic: style.italic || inherited.italic, caps: style.caps || inherited.caps }, state.options.underlineAs), plain);
      }
      for (const open of state.openComments.values()) open.text += text;
      continue;
    }
    if (local === 'ins' || local === 'moveTo') {
      state.changes.insertions += 1;
      if (local === 'moveTo') state.changes.moves += 1;
      if (state.options.tracked === 'reject') continue;
      appendRuns(out, renderRuns(child, state, inherited, deleting));
      continue;
    }
    if (local === 'del' || local === 'moveFrom') {
      state.changes.deletions += 1;
      if (local === 'moveFrom') state.changes.moves += 1;
      if (state.options.tracked === 'accept') continue;
      const placementStart = state.imagePlacements.length;
      const rendered = renderRuns(child, state, inherited, false);
      if (state.options.tracked === 'keep') {
        state.imagePlacements.length = placementStart;
        if (rendered.md.trim() !== '') {
          state.deletions.push({ blockIndex: state.blocks.length, text: rendered.md });
          // "Accept, and list what was deleted" means the scene's notes carry it: the comment list is the channel
          // the splitter already turns into the owning chunk's notes.
          state.commentList.push({ blockIndex: state.blocks.length, md: rendered.md });
        }
        continue;
      }
      appendRuns(out, rendered);
      continue;
    }
    if (local === 'hyperlink') {
      const id = attr(child, 'id', R);
      const rel = id === undefined ? undefined : state.rels.get(id);
      const rendered = renderRuns(child, state, inherited, deleting);
      if (rel === undefined || !isSafeLinkTarget(rel.target)) {
        if (rel !== undefined) state.dropped.unsafeLinks += 1;
        appendRuns(out, rendered);
        continue;
      }
      appendRendered(out, rendered.md.trim() === '' ? rendered.md : `[${rendered.md}](${rel.target})`, rendered.text);
      continue;
    }
    if (local === 'commentRangeStart') {
      const id = attr(child, 'id', W) ?? '';
      state.openComments.set(id, { start: state.blocks.length, text: '' });
      continue;
    }
    if (SKIPPED_RUN_TAGS.has(local)) continue;
    appendRuns(out, renderRuns(child, state, inherited, deleting));
  }
  return out;
}

/** A text box flattened into the prose where its shape sits. */
function textBox(element: XmlElement, state: WalkState, inherited: RunStyle, deleting: boolean): RenderedRuns {
  state.dropped.textBoxes += 1;
  state.losses.push({ code: 'text-box', message: 'A text box was read as a paragraph.', blockIndex: state.blocks.length });
  const rendered = kids(element, 'p').map((paragraph) => renderRuns(paragraph, state, inherited, deleting));
  return {
    md: rendered.map((part) => part.md).join('\n\n'),
    text: rendered.map((part) => part.text).join('\n\n'),
  };
}

/** The parent of every element below a drawing, so a picture can take the label of its own shape. */
function parentMap(element: XmlElement): Map<XmlElement, XmlElement> {
  const parents = new Map<XmlElement, XmlElement>();
  const walk = (current: XmlElement): void => {
    for (const child of current.children) {
      if (child.type !== 'element') continue;
      parents.set(child, current);
      walk(child);
    }
  };
  walk(element);
  return parents;
}

/** The first picture element below a shape, in document order. */
function firstImage(element: XmlElement): XmlElement | undefined {
  for (const child of element.children) {
    if (child.type !== 'element') continue;
    if (child.local === 'blip' || child.local === 'imagedata') return child;
    const found = firstImage(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The alt text the shape owning this picture gives it, or an empty string. */
function imageAlt(image: XmlElement, parents: ReadonlyMap<XmlElement, XmlElement>): string {
  let current = image;
  let parent = parents.get(current);
  while (parent !== undefined) {
    if (firstImage(parent) === image) {
      const labelled = [...descendants(parent, 'docPr')][0] ?? [...descendants(parent, 'cNvPr')][0];
      const alt = labelled === undefined ? '' : (attr(labelled, 'descr') ?? attr(labelled, 'title') ?? '');
      if (alt !== '') return alt;
    }
    current = parent;
    parent = parents.get(current);
  }
  return '';
}

/** Pictures refused by extension, and the loss each one leaves. */
const REFUSED_PICTURES: ReadonlyArray<{ pattern: RegExp; kind: 'svg' | 'emf'; message: string }> = [
  { pattern: /\.svgz?$/i, kind: 'svg', message: 'An SVG picture was refused, because it can carry script.' },
  { pattern: /\.(emf|wmf)$/i, kind: 'emf', message: 'A Windows metafile picture (EMF or WMF) was left out.' },
];

/** A picture element: its ref, or nothing when it cannot come in. */
function imageOf(image: XmlElement, state: WalkState, parents: ReadonlyMap<XmlElement, XmlElement>): string {
  const id = attr(image, 'embed', R) ?? attr(image, 'id', R);
  const rel = id === undefined ? undefined : state.rels.get(id);
  if (rel === undefined) return '';
  const alt = imageAlt(image, parents);
  if (/^https?:/i.test(rel.target)) {
    if (!state.remoteImages.includes(rel.target)) state.remoteImages.push(rel.target);
    return '';
  }
  for (const refusal of REFUSED_PICTURES) {
    if (!refusal.pattern.test(rel.target)) continue;
    state.dropped[refusal.kind] += 1;
    state.losses.push({ code: 'image-unreadable', message: refusal.message, blockIndex: state.blocks.length });
    return '';
  }
  if (!PICTURE.test(rel.target)) return '';
  const ref = `${state.options.refPrefix}${(state.imageIndex += 1)}`;
  state.assets.push({ ref, name: baseOf(rel.target) });
  state.imageTargets.set(ref, rel.target);
  if (!state.options.images) return '';
  state.imagePlacements.push({ ref, alt });
  const safeAlt = alt.replace(/[\\[\]]/g, (character) => `\\${character}`);
  return `![${safeAlt}](${ref})`;
}

/** A drawing's text boxes and pictures walked once in document order; a fallback representation is not a second placement. */
function drawingContent(element: XmlElement, state: WalkState, inherited: RunStyle, deleting: boolean): RenderedRuns {
  const parents = parentMap(element);
  const out = emptyRendered();
  let lastTextBox = false;
  const walk = (current: XmlElement): void => {
    for (const child of current.children) {
      if (child.type !== 'element') continue;
      if (child.local === 'Fallback') continue;
      if (child.local === 'txbxContent') {
        if (lastTextBox) appendRendered(out, '\n\n', '\n\n');
        appendRuns(out, textBox(child, state, inherited, deleting));
        lastTextBox = true;
        continue;
      }
      if (child.local === 'blip' || child.local === 'imagedata') {
        appendRendered(out, imageOf(child, state, parents), '');
        lastTextBox = false;
        continue;
      }
      walk(child);
    }
  };
  walk(element);
  return out;
}
