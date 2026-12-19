/**
 * The Plottr entity builder (#290): one character or place record as a codex entity — its id, name, description and
 * notes as Markdown, its tags and ids, and every unrecognised key kept as an attribute in the order the file wrote
 * them. Pure, read as data only.
 */

import { idText, ids, isRecord, text } from './json.js';
import { slateMarkdown } from './slate.js';
import type { PlottrAttribute, PlottrEntity } from './types.js';

const STANDARD_ENTITY_KEYS = new Set(['id', 'name', 'description', 'notes', 'color', 'cards', 'noteIds', 'templates', 'tags', 'categoryId', 'imageId', 'bookIds']);

export function entityOf(raw: unknown): PlottrEntity | undefined {
  if (!isRecord(raw)) return undefined;
  const id = idText(raw['id']);
  const name = text(raw['name']);
  if (id === undefined || name === undefined) return undefined;
  const attributes: PlottrAttribute[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (STANDARD_ENTITY_KEYS.has(key)) continue;
    const markdown = slateMarkdown(value);
    if (markdown !== '') attributes.push({ key, value: markdown });
  }
  return {
    id,
    name,
    description: slateMarkdown(raw['description']),
    notes: slateMarkdown(raw['notes']),
    tags: ids(raw['tags']),
    ...(idText(raw['categoryId']) === undefined ? {} : { categoryId: idText(raw['categoryId']) }),
    ...(idText(raw['imageId']) === undefined ? {} : { imageId: idText(raw['imageId']) }),
    attributes,
  };
}
