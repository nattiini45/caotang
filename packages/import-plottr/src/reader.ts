/**
 * The Plottr `.pltr` reader (#290): plain JSON, both beat shapes, Slate rich text, embedded data-URL images and the
 * file's own ids made stable strings. Pure and DOM-free; nothing in a file executes or fetches.
 *
 * The reader is one pass over the parsed JSON: books, beats (flat or the heap/index shape), lines, tags, categories,
 * cards, notes and images, with characters and places read by the entity module and the Slate text by the Markdown
 * reader beside it. Unknown top-level keys are tolerated and named.
 */

import { entityOf } from './entities.js';
import { decodeBase64, sniff } from './images.js';
import { idText, ids, isRecord, list, number, text, type Json } from './json.js';
import { slateMarkdown } from './slate.js';
import type {
  PlottrBeat,
  PlottrBook,
  PlottrCard,
  PlottrEntity,
  PlottrImage,
  PlottrLine,
  PlottrNote,
  PlottrResult,
} from './types.js';

export { slateMarkdown };
export type {
  PlottrAttribute,
  PlottrBeat,
  PlottrBook,
  PlottrCard,
  PlottrEntity,
  PlottrImage,
  PlottrLine,
  PlottrNote,
  PlottrRead,
  PlottrResult,
} from './types.js';

const MAX_FILE_BYTES = 25_000_000;
const MAX_IMAGE_BYTES = 5_000_000;
const MAX_ALL_IMAGE_BYTES = 20_000_000;
const MAX_ITEMS = 20_000;

function beatParents(children: unknown): Map<string, string | undefined> {
  const parents = new Map<string, string | undefined>();
  if (!isRecord(children)) return parents;
  const walk = (parent: string | undefined, key: string): void => {
    for (const child of list(children[key]).map(idText).filter((id): id is string => id !== undefined)) {
      parents.set(child, parent);
      walk(child, child);
    }
  };
  walk(undefined, 'null');
  return parents;
}

/** Read one `.pltr` file. Unknown top-level keys are tolerated and counted; malformed JSON is a named refusal. */
export function readPlottr(bytes: Uint8Array): PlottrResult {
  if (bytes.length > MAX_FILE_BYTES) return { ok: false, error: { kind: 'too-large', message: 'A Plottr file is at most 25 MB.' } };
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    return { ok: false, error: { kind: 'not-json', message: error instanceof Error ? error.message : 'The JSON could not be read.' } };
  }
  if (!isRecord(raw) || (!Array.isArray(raw['cards']) && !isRecord(raw['beats']))) return { ok: false, error: { kind: 'not-plottr', message: 'The JSON holds no Plottr cards or beats.' } };
  if (list(raw['cards']).length + list(raw['characters']).length + list(raw['places']).length + list(raw['notes']).length > MAX_ITEMS) {
    return { ok: false, error: { kind: 'too-many-items', message: 'A Plottr file holds at most 20,000 cards and research records.' } };
  }

  const series = isRecord(raw['series']) ? raw['series'] : {};
  const file = isRecord(raw['file']) ? raw['file'] : {};
  const booksRaw = isRecord(raw['books']) ? raw['books'] : undefined;
  const allIds = list(booksRaw?.['allIds']).map(idText).filter((id): id is string => id !== undefined);
  const keys = allIds.length > 0 ? allIds : Object.keys(booksRaw ?? {}).filter((key) => key !== 'allIds' && isRecord(booksRaw?.[key]));
  const books: PlottrBook[] = (keys.length === 0 ? ['1'] : keys).map((id) => {
    const book = isRecord(booksRaw?.[id]) ? booksRaw[id] as Json : {};
    return { id, title: text(book['title']) ?? text(series['name']) ?? 'Untitled book' };
  });

  const beats: PlottrBeat[] = [];
  if (Array.isArray(raw['beats'])) {
    for (const beat of raw['beats']) {
      if (!isRecord(beat)) continue;
      const id = idText(beat['id']);
      if (id !== undefined) beats.push({ id, bookId: books[0]?.id ?? '1', title: text(beat['title']) ?? 'Untitled beat', position: number(beat['position']) });
    }
  } else if (isRecord(raw['beats'])) {
    for (const book of books) {
      const container = isRecord(raw['beats'][book.id]) ? raw['beats'][book.id] as Json : undefined;
      const index = isRecord(container?.['index']) ? container['index'] as Json : {};
      const parents = beatParents(container?.['children']);
      for (const value of Object.values(index)) {
        if (!isRecord(value)) continue;
        const id = idText(value['id']);
        if (id === undefined) continue;
        const parentId = parents.get(id);
        beats.push({ id, bookId: book.id, title: text(value['title']) ?? 'Untitled beat', position: number(value['position']), ...(parentId === undefined ? {} : { parentId }) });
      }
    }
  }

  const lines: PlottrLine[] = list(raw['lines']).flatMap((line) => {
    if (!isRecord(line)) return [];
    const id = idText(line['id']);
    const title = text(line['title']);
    if (id === undefined || title === undefined) return [];
    const bookId = idText(line['bookId']) ?? books[0]?.id ?? '1';
    return [{ id, bookId, title, position: number(line['position']), series: bookId === 'series' }];
  });

  const tagNames = new Map<string, string>();
  for (const tag of list(raw['tags'])) if (isRecord(tag)) {
    const id = idText(tag['id']);
    const title = text(tag['title']);
    if (id !== undefined && title !== undefined) tagNames.set(id, title);
  }
  const categories = new Map<string, string>();
  for (const group of ['characters', 'places'] as const) for (const category of list(isRecord(raw['categories']) ? raw['categories'][group] : undefined)) {
    if (!isRecord(category)) continue;
    const id = idText(category['id']);
    const name = text(category['name']);
    if (id !== undefined && name !== undefined) categories.set(id, name);
  }

  const cards: PlottrCard[] = list(raw['cards']).flatMap((card) => {
    if (!isRecord(card)) return [];
    const id = idText(card['id']);
    const title = text(card['title']);
    if (id === undefined || title === undefined) return [];
    const povKey = Object.keys(card).find((key) => /^(pov|point of view)$/i.test(key));
    const pov = povKey === undefined ? undefined : slateMarkdown(card[povKey]);
    return [{
      id,
      ...(idText(card['bookId']) === undefined ? {} : { bookId: idText(card['bookId']) }),
      ...(idText(card['beatId']) === undefined ? {} : { beatId: idText(card['beatId']) }),
      ...(idText(card['lineId']) === undefined ? {} : { lineId: idText(card['lineId']) }),
      ...(idText(card['seriesLineId']) === undefined ? {} : { seriesLineId: idText(card['seriesLineId']) }),
      title,
      description: slateMarkdown(card['description']),
      position: number(card['position']),
      positionWithinLine: number(card['positionWithinLine']),
      positionInChapter: number(card['positionInChapter']),
      tags: ids(card['tags']),
      characters: ids(card['characters']),
      places: ids(card['places']),
      ...(idText(card['imageId']) === undefined ? {} : { imageId: idText(card['imageId']) }),
      ...(pov === undefined || pov === '' ? {} : { pov }),
    }];
  });

  const notes: PlottrNote[] = list(raw['notes']).flatMap((note) => {
    if (!isRecord(note)) return [];
    const id = idText(note['id']);
    const title = text(note['title']);
    if (id === undefined || title === undefined) return [];
    return [{ id, title, content: slateMarkdown(note['content']), tags: ids(note['tags']), characters: ids(note['characters']), places: ids(note['places']), ...(idText(note['imageId']) === undefined ? {} : { imageId: idText(note['imageId']) }) }];
  });

  let used = 0;
  let dropped = 0;
  const images: PlottrImage[] = [];
  for (const value of Object.values(isRecord(raw['images']) ? raw['images'] : {})) {
    if (!isRecord(value)) continue;
    const id = idText(value['id']);
    const data = text(value['data']);
    if (id === undefined || data === undefined) continue;
    const match = /^data:([^;,]+)?;base64,(.*)$/s.exec(data);
    if (match === null) continue;
    const bytes = decodeBase64(match[2] ?? '');
    if (bytes === undefined || bytes.length > MAX_IMAGE_BYTES || used + bytes.length > MAX_ALL_IMAGE_BYTES) {
      dropped += bytes?.length ?? 0;
      continue;
    }
    used += bytes.length;
    const declared = match[1] ?? 'application/octet-stream';
    const type = sniff(bytes, declared);
    images.push({ id, name: text(value['name']) ?? `Image ${id}`, mime: type.mime, bytes, mislabeled: type.mislabeled });
  }

  const title = text(series['name']) ?? text(file['fileName']);
  const known = new Set(['series', 'beats', 'books', 'cards', 'lines', 'characters', 'places', 'notes', 'tags', 'images', 'categories', 'attributes', 'customAttributes', 'file', 'hierarchyLevels', 'featureFlags', 'ui', 'appliedMigrations']);
  const unknownKeys = Object.keys(raw).filter((key) => !known.has(key)).sort();
  return {
    ok: true,
    value: {
      ...(title === undefined ? {} : { title }),
      books,
      beats,
      lines,
      cards,
      characters: list(raw['characters']).map(entityOf).filter((entity): entity is PlottrEntity => entity !== undefined),
      places: list(raw['places']).map(entityOf).filter((entity): entity is PlottrEntity => entity !== undefined),
      notes,
      tags: tagNames,
      categories,
      images,
      unknownKeys,
      imageBytesDropped: dropped,
    },
  };
}
