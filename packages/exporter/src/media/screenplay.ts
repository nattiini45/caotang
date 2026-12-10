/**
 * The screenplay formats: Fountain, Final Draft and the screenplay PDF (screenplay.md §5.1–5.3).
 */

import { drawPdf, layoutPdf, preparePdf, renderFdx, renderFountain, isScreenplayKind, PDF_MIME, type PdfLayout, type PdfRenderOptions } from '@caotang/screenplay';
import { nodeById, type ProjectState } from '@caotang/store';
import { kindOf } from '@caotang/storyboard';
import type { IndicScript } from '@caotang/pdf-fonts';

import { colourEmojiDefault } from '../colour-emoji-option.js';
import { MediaRefusedError } from '../errors.js';
import { INDIC_FONT_INFO } from '../indic-font.js';
import { flatten, type FlattenResult } from '../flatten.js';
import type { FlatBlock, MediaFormat } from '../types.js';
import { stripXmlIllegal } from '../xml-text.js';
import { type MediaRequest, type MediaOutput, FOUNTAIN_MIME, FDX_MIME } from './shared.js';

/** The screenplay synopses, by document id: the manifest's field, which is the one truth (screenplay.md §2.2). */
function synopsesOf(state: ProjectState): Record<string, string> {
  const out: Record<string, string> = {};
  for (const node of state.manifest.tree) {
    if (node.type === 'document' && node.synopsis.trim() !== '') out[node.id] = node.synopsis;
  }
  return out;
}

/**
 * The flattened blocks of a screenplay compile. Only screenplay scenes are compiled: a prose document in the
 * selection is left out with a note, because prose is not a scene and its text is not Fountain. The rest of
 * the flatten rules are the prose formats', unchanged: order, empties, chapter headings, separators.
 */
function screenplayBlocks(request: MediaRequest): { readonly flat: FlattenResult; readonly left: readonly string[] } {
  const left: string[] = [];
  const flat = flatten(
    request.state,
    {
      includeRootIds: request.includeRootIds,
      docFilter: (doc) => {
        // An empty document is flatten's to report as empty, so it is not this filter's to report as prose.
        if (doc.body.trim() === '') return true;
        const node = nodeById(request.state, doc.id);
        if (node !== undefined && isScreenplayKind(kindOf(node))) return true;
        left.push(`left out: "${doc.title}" is a prose document, not a screenplay scene, so it is not in this compile`);
        return false;
      },
    },
    { titlePage: request.titlePage },
  );
  return { flat, left };
}

/**
 * A screenplay compile with no scene in it has nothing to write, so it is refused. The reasons say why there is no
 * scene: the prose that was left out, and the empty scenes the flatten skipped.
 */
function requireScenes(format: MediaFormat, flat: FlattenResult, left: readonly string[]): void {
  if (flat.sceneCount === 0) {
    const empty = flat.skippedDocs.map((label) => `"${label}" is empty`);
    throw new MediaRefusedError(format, ['the selection holds no screenplay scene', ...left, ...empty]);
  }
}

export function fountainOutput(request: MediaRequest): MediaOutput {
  const { flat, left } = screenplayBlocks(request);
  requireScenes('fountain', flat, left);
  const rendered = renderFountain(flat.blocks, {
    title: request.title,
    author: request.author,
    date: request.date,
    synopses: synopsesOf(request.state),
  });
  return {
    files: [{ name: `${request.base}.fountain`, mimeType: FOUNTAIN_MIME, text: rendered.text }],
    blockCount: flat.blocks.length,
    chapterCount: flat.chapterCount,
    sceneCount: flat.sceneCount,
    wordCount: flat.wordCount,
    skippedDocs: flat.skippedDocs,
    notes: [...flat.notes, ...left, ...rendered.notes],
  };
}

/**
 * The screenplay PDF (screenplay.md §5.3). The selection, the gate and the pagination are the plan's, so a refusal writes
 * nothing and the log row can give the page count. The file is drawn in the queue, with Courier Prime (or the recipe font, Cousine) embedded, and the CJK, emoji,
 * Arabic, Hebrew and the Indic fonts when the script needs them. A script with any of them is laid out twice: here, before any font is
 * read, with a column for each letter of a word, which is what the gate and the page count in the log are made of; and again when the
 * file is drawn, with the words measured in their fonts (screenplay.md §5.3). When the measured layout has another page count, the
 * log says so.
 */
export function pdfOutput(request: MediaRequest): MediaOutput {
  const { flat, left } = screenplayBlocks(request);
  requireScenes('pdf', flat, left);
  const options: PdfRenderOptions = {
    title: request.title,
    author: request.author,
    date: request.date,
    synopses: synopsesOf(request.state),
    titlePage: request.titlePage,
    sceneNumbers: request.sceneNumbers ?? 'off',
    continued: request.continued ?? true,
    ...(request.language === undefined ? {} : { language: request.language }),
    // Absent keeps Letter and Courier Prime, which is what every recipe saved before the choice existed gets.
    ...(request.pageSize === undefined ? {} : { pageSize: request.pageSize }),
    ...(request.scriptFont === undefined ? {} : { scriptFont: request.scriptFont }),
    // The screenplay PDF is black and white unless Colour emoji is on: scripts are usually printed and photocopied that way.
    ...((request.colourEmoji ?? colourEmojiDefault('pdf')) ? { colourEmoji: true } : {}),
  };
  const layout = layoutPdf(flat.blocks, options);
  // A scene that survives the gate can still print nothing: a body of only notes, boneyard or blank scenes yields no
  // script page, and the paginator writes one blank page so the PDF is valid — a blank book that reports success. The
  // gate refuses it as it refuses a selection with no scene, before anything is reserved or written.
  if (layout.scriptPageCount === 0) {
    throw new MediaRefusedError('pdf', [
      'the selection holds no screenplay text that prints, so there is nothing to print',
      ...left,
      ...flat.skippedDocs.map((label) => `"${label}" is empty`),
    ]);
  }
  const pages = layout.scriptPageCount;
  const titled = layout.pages.length > pages ? ', and a title page' : '';
  const setting = `${layout.pageSize === 'A4' ? ', on A4' : ''}${request.scriptFont === 'cousine' ? ', in Cousine' : request.scriptFont === 'courier' ? ', in the base-14 Courier' : ''}`;
  return {
    files: [
      {
        name: `${request.base}.pdf`,
        mimeType: PDF_MIME,
        bytes: async () => {
          const prepared = await preparePdf(flat.blocks, options, {
            ...(request.loadFallbackFont === undefined ? {} : { cjk: request.loadFallbackFont }),
            ...(request.loadEmojiFont === undefined ? {} : { emoji: request.loadEmojiFont }),
            ...(request.loadColourEmoji === undefined ? {} : { colourEmoji: request.loadColourEmoji }),
            ...(request.loadArabicFont === undefined ? {} : { arabic: request.loadArabicFont }),
            ...(request.loadHebrewFont === undefined ? {} : { hebrew: request.loadHebrewFont }),
            ...(request.loadIndicFonts === undefined ? {} : { indic: request.loadIndicFonts }),
          });
          const bytes = drawPdf(prepared.layout, prepared.font, prepared.cjk, prepared.emoji, prepared.rtl, prepared.colour);
          const counted = prepared.layout.scriptPageCount;
          const notes = [
            ...prepared.colourNotes,
            ...(counted === pages ? [] : [`pdf: with the words of Arabic, Hebrew and the Indic scripts measured in their fonts the script is ${counted} ${counted === 1 ? 'page' : 'pages'}, not ${pages}`]),
          ];
          return notes.length === 0 ? bytes : { contents: bytes, notes };
        },
      },
    ],
    blockCount: flat.blocks.length,
    chapterCount: flat.chapterCount,
    sceneCount: flat.sceneCount,
    wordCount: flat.wordCount,
    skippedDocs: flat.skippedDocs,
    notes: [
      ...flat.notes,
      ...left,
      ...layout.notes,
      ...unloadedFontNotes(layout, request),
      `pdf: ${pages} script ${pages === 1 ? 'page' : 'pages'}${titled}${setting}, about ${pages} ${pages === 1 ? 'minute' : 'minutes'} of screen time at a page a minute`,
    ],
  };
}

/** What the screenplay PDF prints as "?" because this compile has no loader for the font that prints it. */
function unloadedFontNotes(layout: PdfLayout, request: MediaRequest): string[] {
  const missing = (characters: readonly string[], what: string): string[] =>
    characters.length === 0
      ? []
      : [`pdf: this compile has no ${what}, so ${characters.length === 1 ? 'this character is' : `these ${characters.length} characters are`} printed as "?": ${characters.slice(0, 10).join(' ')}${characters.length > 10 ? ' …' : ''}`];
  return [
    ...(request.loadFallbackFont === undefined ? missing(layout.fallbackCharacters, 'CJK fallback font') : []),
    ...(request.loadEmojiFont === undefined ? missing(layout.emojiCharacters, 'emoji font') : []),
    ...(request.colourEmoji === true && request.loadColourEmoji === undefined && layout.emojiCharacters.length > 0
      ? ['pdf: this compile has no colour emoji file, so the emoji are printed in black and white']
      : []),
    ...(request.loadArabicFont === undefined && layout.shapedScripts.includes('arabic') ? ['pdf: this compile has no Arabic font, so the Arabic text is printed as "?"'] : []),
    ...(request.loadHebrewFont === undefined && layout.shapedScripts.includes('hebrew') ? ['pdf: this compile has no Hebrew font, so the Hebrew text is printed as "?"'] : []),
    ...layout.shapedScripts
      .filter((script) => script !== 'arabic' && script !== 'hebrew' && request.loadIndicFonts?.[script as IndicScript] === undefined)
      .map((script) => `pdf: this compile has no ${INDIC_FONT_INFO[script as IndicScript].name} font, so the ${INDIC_FONT_INFO[script as IndicScript].name.split(' ').slice(2).join(' ')} text is printed as "?"`),
  ];
}

/** The flattened blocks with every code point XML 1.0 forbids removed from their text (xml-text.ts, the DOCX and EPUB rule). */
function xmlSafeBlocks(blocks: readonly FlatBlock[]): FlatBlock[] {
  return blocks.map((block) => {
    if (block.kind === 'chapter') return { ...block, title: stripXmlIllegal(block.title) };
    if (block.kind === 'scene') return { ...block, title: stripXmlIllegal(block.title), body: stripXmlIllegal(block.body) };
    return block;
  });
}

function xmlSafeSynopses(synopses: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(synopses).map(([id, text]) => [id, stripXmlIllegal(text)]));
}

export function fdxOutput(request: MediaRequest): MediaOutput {
  const { flat, left } = screenplayBlocks(request);
  requireScenes('fdx', flat, left);
  // D11's emit set (screenplay.md §5.2): the paragraphs, the title page, and the pagination the scene lengths come from.
  // Every text the file holds is sanitised first: the renderer escapes the five markup characters and nothing else, and
  // a pasted scene can carry a code point XML 1.0 forbids, which would leave the file unreadable to Final Draft.
  const rendered = renderFdx(xmlSafeBlocks(flat.blocks), {
    title: stripXmlIllegal(request.title),
    author: stripXmlIllegal(request.author),
    date: request.date,
    synopses: xmlSafeSynopses(synopsesOf(request.state)),
    ...(request.pageSize === undefined ? {} : { pageSize: request.pageSize }),
  });
  return {
    files: [{ name: `${request.base}.fdx`, mimeType: FDX_MIME, text: rendered.xml }],
    blockCount: flat.blocks.length,
    chapterCount: flat.chapterCount,
    sceneCount: flat.sceneCount,
    wordCount: flat.wordCount,
    skippedDocs: flat.skippedDocs,
    notes: [...flat.notes, ...left, ...rendered.notes],
  };
}
