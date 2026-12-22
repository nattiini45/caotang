/**
 * FDX paragraphs to Fountain elements, and the import itself. `fdx/document.ts` reads the paragraphs; this module turns
 * each into its element (run styles as Fountain emphasis, hidden text and notes as Fountain notes, outline and act
 * breaks as sections), then `importFdx` serialises the elements and runs the Fountain importer over them, attaching
 * each scene's `SceneProperties` length, title and colour, the codex seeds, the production counts, the report and the
 * notices that say what could not be kept.
 */

import { sceneNumberOf } from '../classify.js';
import {
  castListLineTooLong,
  collectSeeds,
  productionData,
  productionNotices,
  FDX_SEED_DESCRIPTION_MAX,
  FDX_SEEDS_MAX,
} from '../fdx-extras.js';
import { readXml } from '../fdx-xml.js';
import { importFountainScript } from '../import.js';
import { serialiseFountain } from '../serialise.js';
import type { ScreenplayElement } from '../types.js';
import { readDocument, titlePageEntries } from './document.js';
import { oneLine, plural } from './text.js';
import type { FdxImportReport, FdxImportedScript, FdxParagraph, FdxSegment } from './types.js';
import { FDX_READ_RULES, PLAIN_TYPES, sectionDepthOf } from './vocabulary.js';

/** A note's text made safe inside `[[…]]`: one line, and no bracket pair that would close or open another note. */
function noteMarkup(text: string): string {
  return `[[${oneLine(text).replace(/\]\]/g, '] ]').replace(/\[\[/g, '[ [')}]]`;
}

/**
 * A `Note` paragraph's text: its runs concatenated exactly as the file holds them, so a word split across runs (a style
 * change or an edit in the middle of it) stays one word and the spaces the runs carry are kept. An anchored script note
 * is a separate piece of text, so it is set off from what is around it by a space when no space is there already.
 */
function noteParagraphText(segments: readonly FdxSegment[]): string {
  let out = '';
  let afterNote = false;
  for (const segment of segments) {
    if (segment.text === '') continue;
    const apart = segment.kind === 'note' || afterNote;
    if (apart && out !== '' && !/\s$/.test(out) && !/^\s/.test(segment.text)) out += ' ';
    out += segment.text;
    afterNote = segment.kind === 'note';
  }
  return out;
}

/** What one paragraph's runs become in Fountain, and what was counted on the way. */
interface Markup {
  readonly inline: string;
  /** Notes (and hidden runs) to write as their own lines after the element, where the element cannot hold them inline. */
  readonly apart: string[];
}

interface Counts {
  notes: number;
  hiddenRuns: number;
  strikeouts: number;
  plainedRuns: number;
  outlineSections: number;
  deepOutlines: number;
  outlineSummaries: number;
  summaryNotes: number;
  noteParagraphs: number;
  actEnds: number;
  lyrics: number;
  /** The text of each `Cast List` paragraph, in order: offered as codex seeds, never written into a scene. */
  castList: string[];
  /** Cast List paragraphs too long for a codex description, kept in the script as notes as well. */
  castListNotes: number;
}

function newCounts(): Counts {
  return {
    notes: 0,
    hiddenRuns: 0,
    strikeouts: 0,
    plainedRuns: 0,
    outlineSections: 0,
    deepOutlines: 0,
    outlineSummaries: 0,
    summaryNotes: 0,
    noteParagraphs: 0,
    actEnds: 0,
    lyrics: 0,
    castList: [],
    castListNotes: 0,
  };
}

/** Wraps `text` in Fountain emphasis, keeping its outer white space outside the marks and each line marked on its own. */
function emphasise(text: string, bold: boolean, italic: boolean, underline: boolean): string {
  if (!bold && !italic && !underline) return text;
  const stars = bold && italic ? '***' : bold ? '**' : italic ? '*' : '';
  return text
    .split('\n')
    .map((line) => {
      const match = /^(\s*)(.*?)(\s*)$/s.exec(line);
      const core = match?.[2] ?? '';
      if (core === '') return line;
      const marked = underline ? `_${stars}${core}${stars}_` : `${stars}${core}${stars}`;
      return `${match?.[1] ?? ''}${marked}${match?.[3] ?? ''}`;
    })
    .join('\n');
}

/**
 * The Fountain text of a paragraph's segments. `styled` says whether bold, italic and underline are written as
 * Fountain emphasis (they cannot be on a heading, a cue or a transition); `inlineNotes` whether a note stays where it
 * was anchored in the line, or goes on a line of its own after the element.
 */
function markupOf(segments: readonly FdxSegment[], styled: boolean, inlineNotes: boolean, counts: Counts): Markup {
  let inline = '';
  const apart: string[] = [];
  // A note before any text goes after the line instead: a line that opens with `[[` would need Fountain's `!` to stay action.
  const leading: string[] = [];
  const addNote = (text: string): void => {
    const note = noteMarkup(text);
    if (!inlineNotes) apart.push(note);
    else if (inline.trim() === '') leading.push(note);
    else inline += /\s$/.test(inline) ? note : ` ${note}`;
  };
  // Runs that share their marks are joined first, so a style change in the middle of a word is one span.
  let pending = '';
  let pendingMarks = '';
  const flush = (): void => {
    if (pending === '') return;
    inline += emphasise(pending, pendingMarks.includes('B'), pendingMarks.includes('I'), pendingMarks.includes('U'));
    pending = '';
  };
  for (const segment of segments) {
    if (segment.kind === 'note') {
      flush();
      if (segment.text.trim() !== '') {
        counts.notes += 1;
        addNote(segment.text);
      }
      continue;
    }
    const style = new Set(segment.style);
    if (style.has('HiddenText')) {
      flush();
      if (segment.text.trim() !== '') {
        counts.hiddenRuns += 1;
        addNote(segment.text);
      }
      continue;
    }
    if (segment.text === '') continue;
    if (style.has('Strikeout') && segment.text.trim() !== '') counts.strikeouts += 1;
    const wanted = `${style.has('Bold') ? 'B' : ''}${style.has('Italic') ? 'I' : ''}${style.has('Underline') ? 'U' : ''}`;
    if (!styled && wanted !== '' && segment.text.trim() !== '') counts.plainedRuns += 1;
    const marks = styled ? wanted : '';
    if (marks !== pendingMarks) flush();
    // Text after an inline note is set off from it, so the note never joins a word.
    if (pending === '' && inline.endsWith(']]') && !/^\s/.test(segment.text)) inline += ' ';
    pendingMarks = marks;
    pending += segment.text;
  }
  flush();
  for (const note of leading) inline += inline === '' || /\s$/.test(inline) ? note : ` ${note}`;
  return { inline, apart };
}

/** FDX paragraph types to elements. The second cue of a dual-dialogue pair takes the dual marker. */
function fdxElements(paragraphs: readonly FdxParagraph[], notices: string[], counts: Counts): ScreenplayElement[] {
  const elements: ScreenplayElement[] = [];
  const cuesSeen = new Map<number, number>();
  // A `Summary` paragraph is the synopsis of the section or scene heading right above it (notes between do not count).
  // `headingOpen` says one is; `synopsisAt` is the synopsis already written for it, which a further summary extends.
  let headingOpen = false;
  let synopsisAt: number | null = null;
  // A note between a section and its first scene would open an untitled scene of its own, since a section holds no
  // text. Such notes are held and written at the top of the next scene, after its heading and synopsis.
  let inSection = false;
  let held: ScreenplayElement[] = [];
  const release = (): void => {
    if (held.length === 0) return;
    elements.push(...held);
    held = [];
  };
  const push = (element: ScreenplayElement): void => {
    if (element.type === 'note' && inSection) {
      held.push(element);
      return;
    }
    if (element.type === 'section') {
      // Notes held under an empty section stay held, for the first scene that follows.
      elements.push(element);
      inSection = true;
      headingOpen = true;
      synopsisAt = null;
      return;
    }
    if (element.type === 'scene_heading') {
      // Held notes belong to the scene before this one when that scene held nothing else.
      if (!inSection) release();
      inSection = false;
      elements.push(element);
      headingOpen = true;
      synopsisAt = null;
      return;
    }
    if (element.type === 'synopsis' && headingOpen && synopsisAt === null) {
      elements.push(element);
      synopsisAt = elements.length - 1;
      return;
    }
    // The first element after a heading and its synopsis: the held notes go in before it.
    release();
    inSection = false;
    elements.push(element);
    if (element.type !== 'note') {
      headingOpen = false;
      synopsisAt = null;
    }
  };
  const notesAfter = (notes: readonly string[]): void => {
    for (const note of notes) push({ type: 'note', text: note.slice(2, -2) });
  };
  for (const p of paragraphs) {
    const depth = sectionDepthOf(p.type);
    const plainType = depth !== null || PLAIN_TYPES.has(p.type);
    const inlineType = !plainType && p.type !== 'Parenthetical' && !(p.type === 'General' && p.alignment === 'Center');
    if (p.text.trim() === '') {
      // No printed text: what the paragraph held in notes or hidden runs still comes in, each on a line of its own.
      notesAfter(markupOf(p.segments, false, false, counts).apart);
      continue;
    }
    if (depth !== null) {
      counts.outlineSections += 1;
      if (/^Outline\s*([4-9])$/i.test(p.type.trim())) counts.deepOutlines += 1;
      push({ type: 'section', depth, text: oneLine(p.text) });
      notesAfter(markupOf(p.segments, false, false, counts).apart);
      continue;
    }
    if (p.type === 'Cast List') {
      const line = oneLine(p.text);
      counts.castList.push(line);
      // A description too long for the codex is offered cut, so the line stays in the script, whole, as a note.
      if (castListLineTooLong(line)) {
        counts.castListNotes += 1;
        push({ type: 'note', text: noteMarkup(`Cast List: ${line}`).slice(2, -2) });
      }
      notesAfter(markupOf(p.segments, false, false, counts).apart);
      continue;
    }
    if (p.type === 'Summary') {
      const summary = oneLine(p.text);
      const at: number | null = synopsisAt;
      const previous = at === null ? undefined : elements[at];
      if (at !== null && previous !== undefined && previous.type === 'synopsis') {
        counts.outlineSummaries += 1;
        elements[at] = { type: 'synopsis', text: `${previous.text} ${summary}` };
      } else if (headingOpen) {
        counts.outlineSummaries += 1;
        push({ type: 'synopsis', text: summary });
      } else {
        counts.summaryNotes += 1;
        push({ type: 'note', text: noteMarkup(`Summary: ${summary}`).slice(2, -2) });
      }
      notesAfter(markupOf(p.segments, false, false, counts).apart);
      continue;
    }
    if (p.type === 'Note') {
      counts.noteParagraphs += 1;
      const all = noteParagraphText(p.segments);
      push({ type: 'note', text: noteMarkup(all).slice(2, -2) });
      continue;
    }
    const markup = markupOf(p.segments, !plainType, inlineType, counts);
    const text = (plainType ? p.text : markup.inline).trim();
    if (p.type === 'Scene Heading') {
      // The number goes where Fountain keeps it, unless the heading carries one already or this one could not be read back.
      const carriable = p.number !== null && !p.number.includes('#') && !p.number.includes('\n');
      if (p.number !== null && !carriable) {
        notices.push(`"${text}": its Final Draft number "${p.number.replace(/\n/g, ' ')}" cannot be carried into a Fountain heading; it was left out.`);
      }
      const numbered = carriable && sceneNumberOf(text) === null;
      push({ type: 'scene_heading', text: numbered ? `${text} #${p.number}#` : text, forced: false });
      if (p.summary !== null) push({ type: 'synopsis', text: p.summary });
    } else {
      // A type named like an `Object.prototype` member (`constructor`, `toString`) is not a row of the table, so it is
      // read as the unknown type it is and imported as action, as any other unknown type is.
      const rule = Object.hasOwn(FDX_READ_RULES, p.type) ? FDX_READ_RULES[p.type] : undefined;
      if (rule === undefined) {
        notices.push(`Paragraph type "${p.type}" imported as action.`);
        push({ type: 'action', text });
      } else {
        if (rule.count !== undefined) counts[rule.count] += 1;
        let written = rule.oneLine === true ? oneLine(text) : text;
        if (rule.parentheses === true && !written.startsWith('(')) written = `(${written})`;
        if (rule.element === 'character') {
          let dual = false;
          if (rule.dualCue === true && p.container !== null) {
            const seen = (cuesSeen.get(p.container) ?? 0) + 1;
            cuesSeen.set(p.container, seen);
            dual = seen > 1;
          }
          push(dual ? { type: 'character', text: written, dual: true } : { type: 'character', text: written });
        } else if (rule.element === 'transition') {
          push({ type: 'transition', text: written, forced: false });
        } else if (rule.byAlignment === true && p.alignment === 'Center') {
          push({ type: 'centered', text: written });
        } else {
          push({ type: rule.element, text: written } as ScreenplayElement);
        }
      }
    }
    notesAfter(markup.apart);
  }
  release();
  return elements;
}

/**
 * Imports an FDX script. The paragraphs become Fountain, then the Fountain importer maps
 * them onto scenes. Each scene takes the `SceneProperties Length` of its own heading and its `Summary` as its synopsis.
 * Script notes and hidden text become Fountain notes, bold, italic and underline become Fountain emphasis, and a
 * dual-dialogue pair takes Fountain's `^`; the report counts each, and the notices say what was not kept.
 */
export function importFdx(xml: string): FdxImportedScript {
  const notices: string[] = [];
  const root = readXml(xml);
  const document = readDocument(root);
  const { paragraphs } = document;
  const counts = newCounts();
  const elements = fdxElements(paragraphs, notices, counts);
  for (const note of document.unanchored) {
    counts.notes += 1;
    elements.push({ type: 'note', text: noteMarkup(note).slice(2, -2) });
  }
  const script = importFountainScript(serialiseFountain(elements));
  const headings = paragraphs.filter((p) => p.type === 'Scene Heading' && p.text.trim() !== '');
  let next = 0;
  const nodes = script.nodes.map((node) => {
    if (node.kind !== 'scene' || node.heading === null) return node;
    const heading = headings[next];
    next += 1;
    return {
      ...node,
      lengthEighths: heading?.lengthEighths ?? null,
      ...(heading === undefined || heading.sceneTitle === null ? {} : { nodeTitle: heading.sceneTitle }),
      ...(heading === undefined || heading.sceneColour === null ? {} : { colour: heading.sceneColour }),
    };
  });
  const { seeds, skipped, cut } = collectSeeds(root, counts.castList);
  const production = productionData(root, document.revisions, document.taggedRuns, document.arcBeats);
  const cues = new Map<number, number>();
  for (const p of paragraphs) {
    if (p.container !== null && p.type === 'Character' && p.text.trim() !== '') cues.set(p.container, (cues.get(p.container) ?? 0) + 1);
  }
  const report: FdxImportReport = {
    notes: counts.notes,
    unanchoredNotes: document.unanchored.length,
    hiddenRuns: counts.hiddenRuns,
    dualDialogues: [...cues.values()].filter((n) => n > 1).length,
    summaries: headings.filter((p) => p.summary !== null).length,
    strikeouts: counts.strikeouts,
    plainedRuns: counts.plainedRuns,
    sceneTitles: headings.filter((p) => p.sceneTitle !== null).length,
    sceneColours: headings.filter((p) => p.sceneColour !== null).length,
    outlineSections: counts.outlineSections,
    deepOutlines: counts.deepOutlines,
    outlineSummaries: counts.outlineSummaries,
    summaryNotes: counts.summaryNotes,
    noteParagraphs: counts.noteParagraphs,
    actEnds: counts.actEnds,
    lyrics: counts.lyrics,
    castListLines: counts.castList.length,
    castListNotes: counts.castListNotes,
    cutSeedDescriptions: cut,
    skippedSeeds: skipped,
    production,
  };
  if (report.notes > 0) notices.push(`${plural(report.notes, 'script note was', 'script notes were')} kept as Fountain notes ([[…]]), which do not print.`);
  if (report.unanchoredNotes > 0) {
    notices.push(`${plural(report.unanchoredNotes, 'script note has', 'script notes have')} no place in the script and went to the end of the last scene.`);
  }
  if (report.hiddenRuns > 0) notices.push(`${plural(report.hiddenRuns, 'run of hidden text was', 'runs of hidden text were')} kept as Fountain notes, not as printed text.`);
  if (report.strikeouts > 0) notices.push(`Strikeout on ${plural(report.strikeouts, 'run', 'runs')} was not kept: Fountain has no strikeout. The text was kept.`);
  if (report.plainedRuns > 0) {
    notices.push(`Bold, italic or underline on ${plural(report.plainedRuns, 'run', 'runs')} in scene headings, cues or transitions was not kept: Fountain writes those elements plain. The text was kept.`);
  }
  if (report.deepOutlines > 0) {
    notices.push(`${plural(report.deepOutlines, 'Outline 4 element was', 'Outline 4 elements were')} made a section at the third level, the deepest a section goes here, so it sits beside an Outline 3 rather than inside it.`);
  }
  if (report.summaryNotes > 0) {
    notices.push(`${plural(report.summaryNotes, 'Summary paragraph has', 'Summary paragraphs have')} no section or scene heading right above, so ${report.summaryNotes === 1 ? 'it was' : 'they were'} kept as ${report.summaryNotes === 1 ? 'a note' : 'notes'}.`);
  }
  if (report.lyrics > 0) notices.push(`${plural(report.lyrics, 'Lyrics paragraph was', 'Lyrics paragraphs were')} kept as action: Caotang's Fountain has no lyrics element.`);
  if (report.skippedSeeds > 0) notices.push(`${plural(report.skippedSeeds, 'cast or location name was', 'cast or location names were')} not offered for the codex: longer than a codex name may be, or past the ${FDX_SEEDS_MAX} one import offers.`);
  if (report.castListNotes > 0) {
    const rows = report.cutSeedDescriptions > 0 ? `; ${plural(report.cutSeedDescriptions, 'codex row offers its', 'codex rows offer their')} description cut at a word boundary` : '';
    notices.push(
      `${plural(report.castListNotes, 'Cast List line has', 'Cast List lines have')} a description longer than a codex description may be (${FDX_SEED_DESCRIPTION_MAX} characters), so the whole line is kept in the script as a note ([[Cast List: …]])${rows}.`,
    );
  }
  notices.push(...productionNotices(production));
  return { titlePage: titlePageEntries(root) ?? script.titlePage, nodes, notices: [...notices, ...script.notices], report, seeds };
}
