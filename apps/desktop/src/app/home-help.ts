/**
 * The home agent's help retrieval (window-manager.md §7): the user guide bundled with the app, searched locally.
 * The guide files are emitted as assets and read from the app’s own origin when the tool is used, so first load carries neither guide. No project or key is read. The guide is Markdown; each section keeps its heading and is indexed as passage-sized pieces, so a long section stays searchable to its end.
 */

import { uiLocale } from '../i18n/format-locale.js';

export interface HelpAnswer {
  readonly heading: string;
  readonly text: string;
  readonly score: number;
}

interface Section {
  readonly heading: string;
  readonly text: string;
  readonly words: ReadonlySet<string>;
}

const MAX_PIECE_CHARS = 1200;

function chunksOf(text: string): readonly string[] {
  const pieces: string[] = [];
  let rest = text.trim();
  while (rest.length > MAX_PIECE_CHARS) {
    const window = rest.slice(0, MAX_PIECE_CHARS + 1);
    let cut = window.lastIndexOf('. ');
    if (cut < MAX_PIECE_CHARS * 0.45) cut = window.lastIndexOf('; ');
    if (cut < MAX_PIECE_CHARS * 0.45) cut = window.lastIndexOf(', ');
    if (cut < MAX_PIECE_CHARS * 0.45) cut = window.lastIndexOf(' ');
    if (cut < MAX_PIECE_CHARS * 0.45) cut = MAX_PIECE_CHARS;
    const end = cut === MAX_PIECE_CHARS ? cut : cut + 1;
    pieces.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  if (rest !== '') pieces.push(rest);
  return pieces;
}

/** Passage-sized pieces of one section: blank-line blocks where they fit, otherwise lines and sentence chunks, all under the section's heading. */
function piecesOf(text: string): readonly string[] {
  const pieces: string[] = [];
  for (const block of text.split(/\n\s*\n/).map((part) => part.trim()).filter((part) => part !== '')) {
    if (block.length <= MAX_PIECE_CHARS) {
      pieces.push(block);
      continue;
    }
    const lines = block.split('\n').map((line) => line.trim()).filter((line) => line !== '');
    if (lines.length > 1) {
      for (const line of lines) pieces.push(...chunksOf(line));
    } else {
      pieces.push(...chunksOf(block));
    }
  }
  return pieces;
}

function sectionsOf(markdown: string): readonly Section[] {
  const rows: Section[] = [];
  let heading = 'Guide';
  let parent = 'Guide';
  let lines: string[] = [];
  const close = (): void => {
    const text = lines.join('\n').trim();
    if (text === '') return;
    for (const piece of piecesOf(text)) {
      const words = new Set(`${heading}\n${piece}`.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1));
      rows.push({ heading, text: piece, words });
    }
  };
  for (const line of markdown.split('\n')) {
    const match = /^(#{1,3})\s+(.+?)\s*$/.exec(line);
    if (match !== null) {
      close();
      const title = match[2] ?? heading;
      if ((match[1] ?? '').length <= 2) {
        parent = title;
        heading = title;
      } else {
        heading = `${parent} › ${title}`;
      }
      lines = [];
    } else {
      lines.push(line);
    }
  }
  close();
  return rows;
}

type GuideLoader = (locale: string) => Promise<string>;

let cached: { readonly locale: string; readonly sections: readonly Section[] } | null = null;
const loading = new Map<string, Promise<readonly Section[]>>();

async function bundledGuide(locale: string): Promise<string> {
  const asset = locale.toLowerCase().startsWith('de')
    ? await import('../../../../docs/i18n/de/USER-GUIDE.md?url')
    : await import('../../../../docs/USER-GUIDE.md?url');
  const response = await fetch(asset.default);
  if (!response.ok) throw new Error(`The bundled guide could not be read (${response.status}).`);
  return response.text();
}

async function sections(loadGuide: GuideLoader): Promise<readonly Section[]> {
  const locale = uiLocale();
  if (cached?.locale === locale) return cached.sections;
  const existing = loading.get(locale);
  if (existing !== undefined) return existing;
  const made = loadGuide(locale).then((markdown) => {
    const parsed = sectionsOf(markdown);
    cached = { locale, sections: parsed };
    loading.delete(locale);
    return parsed;
  }).catch((error: unknown) => {
    loading.delete(locale);
    throw error;
  });
  loading.set(locale, made);
  return made;
}

/**
 * A small lexical retrieval over the bundled guide: a query word in the heading scores 4, and each body occurrence scores 1 up to 3.
 * The loader is a seam for tests; the app uses the emitted guide asset.
 */
export async function searchHomeHelp(query: string, limit = 3, loadGuide: GuideLoader = bundledGuide): Promise<readonly HelpAnswer[]> {
  const words = [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1))];
  if (words.length === 0) return [];
  const scored = (await sections(loadGuide)).map((section) => {
    let score = 0;
    const heading = section.heading.toLowerCase();
    const body = section.text.toLowerCase();
    for (const word of words) {
      if (!section.words.has(word)) continue;
      if (heading.split(/[^\p{L}\p{N}]+/u).includes(word)) score += 4;
      score += Math.min(body.split(word).length - 1, 3);
    }
    return { heading: section.heading, text: section.text, score };
  }).filter((section) => section.score > 0);
  scored.sort((a, b) => b.score - a.score || a.heading.localeCompare(b.heading));
  const distinct: HelpAnswer[] = [];
  const headings = new Set<string>();
  for (const answer of scored) {
    if (headings.has(answer.heading)) continue;
    headings.add(answer.heading);
    distinct.push(answer);
  }
  return distinct.slice(0, Math.max(1, Math.min(5, Math.trunc(limit))));
}
