/**
 * The Word reader's inline layer (#279): paragraph runs as Markdown beside their source prose — run styling, emphasis,
 * tracked insertions and deletions, hyperlinks, footnote and comment references — and the pictures and text boxes a
 * drawing carries. Reads from a WalkState (state.ts) and is called by body.ts for every paragraph and table cell.
 */

import { baseOf, isSafeLinkTarget } from '@caotang/import-core';
import { attr, descendants, textOf, type XmlElement } from '@caotang/import-read/xml';

import { R, W, escapeDocxInline, isOn, kid, kids, valOf } from './parts.js';
import type { WalkState } from './state.js';
import type { DocxDropped, DocxReviewChange } from './types.js';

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
    // In review mode the comment is remembered beside the note, so the export can write it back as a Word comment on
    // the passage it anchored (import-docx.md §4). The anchor is that passage as the block's Markdown holds it, which is
    // what the stored body the review is placed against holds too.
    if (state.options.tracked === 'review') {
      state.reviewComments.push({
        source: state.sourceBlocks.length,
        comment: {
          text: note.md,
          anchor: open?.md ?? '',
          ...(note.author === '' ? {} : { author: note.author }),
          ...(note.date === '' ? {} : { date: note.date }),
        },
      });
    }
  }
  state.openComments.delete(id);
}

/**
 * A tracked change as the file wrote it: its fragment, its author and its date. Only a fragment that rendered to nothing
 * is left out: a space is text the two walks differ by, and a change that is not recorded cannot be put back or taken out.
 */
function reviewChange(element: XmlElement, kind: DocxReviewChange['kind'], text: string): DocxReviewChange | null {
  if (text === '') return null;
  const author = attr(element, 'author', W) ?? '';
  const date = attr(element, 'date', W) ?? '';
  return { kind, text, ...(author === '' ? {} : { author }), ...(date === '' ? {} : { date }) };
}

/**
 * Renders a fragment the document will not hold, without letting it touch the document: the pictures, notes, comments,
 * review records and assets it would register are taken back, the run sizes and the page-break flag it would set are put
 * back, and a comment range open around it is restored by value, so a deletion is recorded and nothing else changes.
 *
 * `keepNoteNumbering` is the review read's (#439): a note reference inside a tracked change still counts, because the
 * other walk of the same file holds that fragment as live text and numbers its notes the same way. Without it the two
 * walks' later note labels would disagree, and the pair would differ in more than the words a change touches.
 */
function renderDiscarded(element: XmlElement, state: WalkState, inherited: RunStyle, keepNoteNumbering = false): RenderedRuns {
  const placements = state.imagePlacements.length;
  const notes = state.notes.length;
  const comments = state.commentList.length;
  const assets = state.assets.length;
  const reviewChanges = state.reviewChanges.length;
  const reviewComments = state.reviewComments.length;
  // Each open range is copied, so the fragment's runs are appended to the copies: a live range — the anchor a comment
  // records and the passage its note quotes — never takes in words the document will not hold.
  const openComments = new Map([...state.openComments].map(([id, open]) => [id, { ...open }] as const));
  const targets = new Set(state.imageTargets.keys());
  const sizes = state.sizes.length;
  const pageBreakInRuns = state.pageBreakInRuns;
  const noteIndex = state.noteIndex;
  const imageIndex = state.imageIndex;
  const rendered = renderRuns(element, state, inherited, false);
  state.imagePlacements.length = placements;
  state.notes.length = notes;
  state.commentList.length = comments;
  state.assets.length = assets;
  state.reviewChanges.length = reviewChanges;
  state.reviewComments.length = reviewComments;
  // A comment range open around the fragment keeps the text it had anchored before it; one the fragment opened goes.
  state.openComments.clear();
  for (const [id, open] of openComments) state.openComments.set(id, open);
  for (const ref of [...state.imageTargets.keys()]) if (!targets.has(ref)) state.imageTargets.delete(ref);
  // A discarded run's size is not the paragraph's own, and a discarded page break is not a break of the document's.
  state.sizes.length = sizes;
  state.pageBreakInRuns = pageBreakInRuns;
  state.imageIndex = imageIndex;
  if (!keepNoteNumbering) state.noteIndex = noteIndex;
  return rendered;
}

/**
 * A tracked change's fragment in a review read (#439): its words, with the pictures in it refused. A review holds words
 * only, and the two walks of the file must differ in nothing but those words, so a picture inside a tracked change is
 * left out of both — and the walk the import stores says so, once.
 */
function renderChange(element: XmlElement, state: WalkState, inherited: RunStyle, deleting: boolean, discard: boolean): RenderedRuns {
  const was = state.inChange;
  state.inChange = true;
  const rendered = discard ? renderDiscarded(element, state, inherited, true) : renderRuns(element, state, inherited, deleting);
  state.inChange = was;
  return rendered;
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
        const md = emphasise(text, { ...style, bold: style.bold || inherited.bold, italic: style.italic || inherited.italic, caps: style.caps || inherited.caps }, state.options.underlineAs);
        appendRendered(out, md, plain);
        // A comment range open over this run anchors the Markdown the block will hold, so the review finds the passage again.
        for (const open of state.openComments.values()) open.md += md;
      }
      for (const open of state.openComments.values()) open.text += text;
      continue;
    }
    if (local === 'ins' || local === 'moveTo') {
      state.changes.insertions += 1;
      if (local === 'moveTo') state.changes.moves += 1;
      if (state.options.tracked === 'reject') {
        // The rejected walk of a review read still walks an insertion, so the note labels after it keep the numbers the
        // accepted walk gave them; nothing it renders reaches the text.
        if (state.reviewWalk) renderDiscarded(child, state, inherited, true);
        continue;
      }
      const rendered = state.options.tracked === 'review' ? renderChange(child, state, inherited, deleting, false) : renderRuns(child, state, inherited, deleting);
      if (state.options.tracked === 'review') {
        const change = reviewChange(child, 'insert', rendered.md);
        if (change !== null) state.reviewChanges.push({ source: state.sourceBlocks.length, change });
      }
      appendRuns(out, rendered);
      continue;
    }
    if (local === 'del' || local === 'moveFrom') {
      state.changes.deletions += 1;
      if (local === 'moveFrom') state.changes.moves += 1;
      if (state.options.tracked === 'accept') continue;
      if (state.options.tracked === 'review') {
        // The accepted document does not hold these words; the review records them so a reader can put them back.
        const change = reviewChange(child, 'delete', renderChange(child, state, inherited, false, true).md);
        if (change !== null) state.reviewChanges.push({ source: state.sourceBlocks.length, change });
        continue;
      }
      const placementStart = state.imagePlacements.length;
      const rendered = state.reviewWalk ? renderChange(child, state, inherited, false, false) : renderRuns(child, state, inherited, false);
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
      state.openComments.set(id, { start: state.blocks.length, text: '', md: '' });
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
  if (state.inChange) {
    // A review holds words only (#439): a picture inside a tracked change is left out of both walks of the file, so the
    // two texts differ in nothing but the words a change touches. The walk the import stores says so, once.
    if (state.options.tracked === 'review') {
      state.losses.push({ code: 'tracked-change', message: 'A picture inside a tracked change was left out, because a review holds words only.', blockIndex: state.blocks.length });
    }
    return '';
  }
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
