/**
 * Reading an FDX document's script paragraphs. `fdx-xml.ts` builds the tree; this module turns it into typed
 * paragraphs with their runs and anchored notes, places the listed and unanchored notes by `Range`, resolves the
 * `SceneProperties Length` dialect, reads the title page best effort and gathers the production counts. `fdx.ts`
 * re-exports `parseFdxParagraphs`, `parseFdxTitlePage` and `lengthInEighths` from here; `fdx/importer.ts` turns the
 * paragraphs into Fountain elements.
 */

import { arcBeatsWithText, fdxColour, isBlankSceneColour } from '../fdx-extras.js';
import { childElements, ownText, readXml, type XmlElement } from '../fdx-xml.js';
import type { FdxParagraph, FdxSegment } from './types.js';
import { oneLine } from './text.js';
import { CREDIT_LINES, SCRIPT_CONTAINERS } from './vocabulary.js';

/** The style tokens of a run: `Bold+Underline+AllCaps` → `['Bold', 'Underline', 'AllCaps']`. */
function styleTokens(style: string | undefined): string[] {
  if (style === undefined || style === '') return [];
  return style.split('+').map((token) => token.trim()).filter((token) => token !== '');
}

/** The text of every `<Text>` run directly inside `paragraph`, joined, styles ignored. */
function runsText(paragraph: XmlElement): string {
  return childElements(paragraph, 'Text')
    .map((run) => ownText(run))
    .join('');
}

/** A block of paragraphs (a note body, a summary) as one line of text. */
function blockText(container: XmlElement): string {
  return oneLine(
    childElements(container, 'Paragraph')
      .map((p) => runsText(p))
      .join(' '),
  );
}

/** A script note's text: its title, when it has one, then its body. */
function noteText(note: XmlElement): string {
  const body = blockText(note);
  const title = oneLine(note.attrs.Name ?? note.attrs.Title ?? '');
  if (title === '' || title === body) return body;
  return body === '' ? title : `${title}: ${body}`;
}

/**
 * `SceneProperties Length` in eighths of a page. Final Draft writes eighths as a fraction (`2/8`) and a long scene as
 * whole pages and a fraction (`1 3/8`). `wholeIsPage` is false only for Caotang's pre-verification export,
 * whose bare numbers counted eighths (`8`); Final Draft's bare numbers count whole pages (`1`).
 */
export function lengthInEighths(value: string, wholeIsPage: boolean): number | null {
  const text = value.trim();
  const whole = /^(\d+)$/.exec(text);
  if (whole !== null) return Number(whole[1]) * (wholeIsPage ? 8 : 1);
  const mixed = /^(?:(\d+)\s+)?(\d+)\s*\/\s*(\d+)$/.exec(text);
  if (mixed === null) return null;
  const denominator = Number(mixed[3]);
  if (denominator === 0) return null;
  return Number(mixed[1] ?? '0') * 8 + Math.round((Number(mixed[2]) * 8) / denominator);
}

/** True for the header only Caotang's pre-verification writer emitted; its lengths counted eighths in a bare number. */
function usesLegacyLengthDialect(root: XmlElement): boolean {
  const pending: XmlElement[] = [root];
  while (pending.length > 0) {
    const el = pending.pop() as XmlElement;
    if (el.name === 'HeaderAndFooter' && el.attrs.FirstPage !== undefined) return true;
    if (el.name === 'DynamicLabel' && el.attrs.Type === 'Page') return true;
    for (const child of el.children) if (typeof child !== 'string') pending.push(child);
  }
  return false;
}

/** A paragraph being read, before the file-wide parts (the Length dialect, the notes list) are known. */
interface DraftParagraph {
  readonly type: string;
  readonly alignment: string | null;
  readonly number: string | null;
  readonly container: number | null;
  readonly segments: FdxSegment[];
  readonly summary: string | null;
  readonly length: string | null;
  readonly sceneTitle: string | null;
  readonly sceneColor: string | null;
  /** The revision id of each run marked with one (`RevisionID` other than 0). */
  readonly revisionIds: string[];
  /** Runs carrying a Tagger tag number. */
  readonly taggedRuns: number;
  /** Character arc beats with text in the scene's properties. */
  readonly arcBeats: number;
}

/** A listed note: its text and the offset `Range` gives, or null when it gives none. */
interface ListedNote {
  readonly text: string;
  readonly offset: number | null;
}

interface FdxDocument {
  readonly paragraphs: FdxParagraph[];
  /** Notes with no place in the script. */
  readonly unanchored: string[];
  /** Notes placed from the `ScriptNotes` list. */
  readonly listed: number;
  /** Runs per revision id. */
  readonly revisions: Map<string, number>;
  readonly taggedRuns: number;
  readonly arcBeats: number;
}

function readParagraph(el: XmlElement, container: number | null, nested: XmlElement[]): DraftParagraph {
  const segments: FdxSegment[] = [];
  let summary: string | null = null;
  let length: string | null = null;
  let sceneTitle: string | null = null;
  let sceneColor: string | null = null;
  const revisionIds: string[] = [];
  let taggedRuns = 0;
  let arcBeats = 0;
  for (const child of el.children) {
    if (typeof child === 'string') continue;
    switch (child.name) {
      case 'Text': {
        const text = ownText(child);
        segments.push({ kind: 'text', text, style: styleTokens(child.attrs.Style) });
        const revision = (child.attrs.RevisionID ?? '').trim();
        if (revision !== '' && revision !== '0' && text !== '') revisionIds.push(revision);
        if ((child.attrs.TagNumber ?? '').trim() !== '' && text !== '') taggedRuns += 1;
        break;
      }
      case 'ScriptNote': {
        const text = noteText(child);
        if (text !== '') segments.push({ kind: 'note', text });
        break;
      }
      case 'SceneProperties': {
        length = child.attrs.Length ?? null;
        sceneTitle = child.attrs.Title ?? null;
        sceneColor = child.attrs.Color ?? null;
        arcBeats += arcBeatsWithText(child);
        const summaries = childElements(child, 'Summary')
          .map((s) => blockText(s))
          .filter((s) => s !== '');
        if (summaries.length > 0) summary = summaries.join(' ');
        break;
      }
      case 'DualDialogue':
        nested.push(child);
        break;
      default:
        break;
    }
  }
  const number = (el.attrs.Number ?? '').trim();
  return {
    type: el.attrs.Type ?? 'Action',
    alignment: el.attrs.Alignment ?? null,
    number: number === '' ? null : number,
    container,
    segments,
    summary,
    length,
    sceneTitle,
    sceneColor,
    revisionIds,
    taggedRuns,
    arcBeats,
  };
}

function hasContent(p: DraftParagraph): boolean {
  return p.summary !== null || p.segments.some((s) => s.kind === 'note' || s.text !== '');
}

/**
 * Reads the script paragraphs of a document, its listed and unanchored notes, and places each listed note at the end
 * of the paragraph its `Range` starts in. `Range` is taken as a character offset into the script's text with one
 * character between paragraphs; that reading is not confirmed against Final Draft, and a note it cannot place goes to
 * the end with the unanchored ones.
 */
export function readDocument(root: XmlElement): FdxDocument {
  const drafts: DraftParagraph[] = [];
  const listed: ListedNote[] = [];
  const unanchored: string[] = [];
  // The older `UnanchoredScriptNotes` come after the listed notes that find no place, as the file orders the two lists.
  const legacy: string[] = [];
  let containers = 0;
  const readContainer = (dual: XmlElement): void => {
    const index = containers;
    containers += 1;
    for (const p of childElements(dual, 'Paragraph')) {
      if (p.selfClosing) continue;
      // A paragraph inside the pair is read as one; a pair nested inside it again is not a pair Fountain can hold.
      drafts.push(readParagraph(p, index, []));
    }
  };
  // An explicit stack, so a file that nests `<Content>` deep cannot run the call stack out.
  const pending: XmlElement[] = [root];
  while (pending.length > 0) {
    const container = pending.pop() as XmlElement;
    const inner: XmlElement[] = [];
    for (const child of container.children) {
      if (typeof child === 'string') continue;
      if (child.name === 'Paragraph') {
        if (child.selfClosing) continue;
        const nested: XmlElement[] = [];
        const paragraph = readParagraph(child, null, nested);
        // A wrapper paragraph around a dual-dialogue pair carries no text of its own as a rule; keep it when it does.
        if (nested.length === 0 || hasContent(paragraph)) drafts.push(paragraph);
        for (const dual of nested) readContainer(dual);
      } else if (child.name === 'DualDialogue') {
        readContainer(child);
      } else if (child.name === 'ScriptNotes') {
        for (const note of childElements(child, 'ScriptNote')) {
          const text = noteText(note);
          if (text === '') continue;
          const start = /^\s*(\d+)/.exec(note.attrs.Range ?? '');
          listed.push({ text, offset: start === null ? null : Number(start[1]) });
        }
      } else if (child.name === 'UnanchoredScriptNotes') {
        for (const note of childElements(child, 'ScriptNote')) {
          const text = noteText(note);
          if (text !== '') legacy.push(text);
        }
      } else if (SCRIPT_CONTAINERS.has(child.name)) {
        inner.push(child);
      }
    }
    // Children are read in order: the stack takes the last pushed first, so they go on in reverse.
    for (let i = inner.length - 1; i >= 0; i -= 1) pending.push(inner[i] as XmlElement);
  }
  // A container is read whole before the next one starts, so a nested Content is read after its siblings. FDX has one
  // Content; a fragment has none. Either way the order of paragraphs inside a container is the file's.

  const wholeIsPage = !usesLegacyLengthDialect(root);
  // Offsets of each paragraph's first character, counting every run (hidden ones too) and one character between paragraphs.
  const starts: number[] = [];
  let offset = 0;
  for (const d of drafts) {
    starts.push(offset);
    for (const s of d.segments) if (s.kind === 'text') offset += s.text.length;
    offset += 1;
  }
  let placed = 0;
  for (const note of listed) {
    if (note.offset === null || drafts.length === 0 || note.offset >= offset) {
      unanchored.push(note.text);
      continue;
    }
    // The last paragraph starting at or before the offset. Binary search keeps a long notes list linear-ish.
    let lo = 0;
    let hi = drafts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] ?? 0) <= note.offset) lo = mid;
      else hi = mid - 1;
    }
    drafts[lo]?.segments.push({ kind: 'note', text: note.text });
    placed += 1;
  }

  const revisions = new Map<string, number>();
  let taggedRuns = 0;
  let arcBeats = 0;
  for (const d of drafts) {
    for (const id of d.revisionIds) revisions.set(id, (revisions.get(id) ?? 0) + 1);
    taggedRuns += d.taggedRuns;
    arcBeats += d.arcBeats;
  }
  const paragraphs = drafts.map((d): FdxParagraph => {
    const length = d.length === null ? null : lengthInEighths(d.length, wholeIsPage);
    const title = oneLine(d.sceneTitle ?? '');
    const colour = fdxColour(d.sceneColor);
    return {
      type: d.type,
      text: d.segments
        .map((s) => (s.kind === 'text' && !s.style.includes('HiddenText') ? s.text : ''))
        .join(''),
      alignment: d.alignment,
      lengthEighths: length,
      container: d.container,
      number: d.number,
      segments: d.segments,
      summary: d.summary,
      sceneTitle: title === '' ? null : title,
      sceneColour: colour === null || isBlankSceneColour(colour) ? null : colour,
    };
  });
  return { paragraphs, unanchored: [...unanchored, ...legacy], listed: placed, revisions, taggedRuns, arcBeats };
}

/**
 * Reads the script paragraphs of an FDX document in order, with their container, scene length, runs and notes. The
 * paragraphs of the title page, the page header, a scene's properties and a note are not script paragraphs and are
 * left out; `parseFdxTitlePage` reads the title page.
 */
export function parseFdxParagraphs(xml: string): FdxParagraph[] {
  return readDocument(readXml(xml)).paragraphs;
}

/** `Key: value` as the exporter writes a title-page entry, or null when the text does not open with a key. */
function labelled(text: string): { key: string; value: string } | null {
  const colon = text.indexOf(':');
  if (colon <= 0 || colon > 40) return null;
  const key = text.slice(0, colon).trim();
  if (!/^[A-Za-z][A-Za-z ]*$/.test(key)) return null;
  return { key, value: text.slice(colon + 1).trim() };
}

/** The first `<TitlePage>` at the top of the document, or null. */
function titlePageOf(root: XmlElement): XmlElement | null {
  const pending: XmlElement[] = [root];
  while (pending.length > 0) {
    const container = pending.shift() as XmlElement;
    for (const child of childElements(container)) {
      if (child.name === 'TitlePage') return child;
      if (child.name === 'FinalDraft') pending.push(child);
    }
  }
  return null;
}

/** The paragraphs of a title page, in order: those inside its `Content`, or directly inside it. */
function titleParagraphs(page: XmlElement): XmlElement[] {
  const out: XmlElement[] = [];
  for (const child of childElements(page)) {
    if (child.name === 'Paragraph') out.push(child);
    else if (child.name === 'Content') out.push(...childElements(child, 'Paragraph'));
  }
  return out;
}

/**
 * Reads the `<TitlePage>` of an FDX document into title-page entries, best effort: Final Draft's title page is free
 * layout, so only what can be named is. In the order the lines are tried: a credit line (`Written by`, `By`, ...), bare or
 * as the key of a `Key: value` paragraph, gives the Credit, and its value or the next line gives the Author; any other
 * `Key: value` paragraph, which is how `renderFdx` writes an entry, keeps its key; a line holding the whole word `draft`,
 * of at most 60 characters, is the Draft date; the first other line is the Title, but only while no credit line has been
 * seen; every remaining line goes to Notes. Null when there is no title page or it holds no text.
 */
export function parseFdxTitlePage(xml: string): Record<string, string> | null {
  return titlePageEntries(readXml(xml));
}

export function titlePageEntries(root: XmlElement): Record<string, string> | null {
  const page = titlePageOf(root);
  if (page === null) return null;
  const entries: Record<string, string> = Object.create(null) as Record<string, string>;
  const add = (key: string, value: string): void => {
    entries[key] = key in entries ? `${entries[key]}\n${value}` : value;
  };
  const notes: string[] = [];
  let credited = false;
  let authorNext = false;
  for (const paragraph of titleParagraphs(page)) {
    const text = runsText(paragraph).trim();
    if (text === '') continue;
    const entry = labelled(text);
    const phrase = entry?.key ?? text.replace(/:$/, '');
    if (CREDIT_LINES.has(phrase.toLowerCase())) {
      credited = true;
      add('Credit', phrase);
      if (entry !== null && entry.value !== '') add('Author', entry.value);
      else authorNext = true;
    } else if (entry !== null) {
      add(entry.key, entry.value);
    } else if (authorNext) {
      add('Author', text);
      authorNext = false;
    } else if (/\bdraft\b/i.test(text) && text.length <= 60) {
      add('Draft date', text);
    } else if (!credited && !('Title' in entries)) {
      add('Title', text);
    } else {
      notes.push(text);
    }
  }
  if (notes.length > 0) add('Notes', notes.join('\n'));
  return Object.keys(entries).length > 0 ? entries : null;
}
