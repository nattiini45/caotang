/**
 * The yWriter codex reader (#291): `CHARACTERS`, `LOCATIONS` and `ITEMS` become codex rows with a details page, and
 * the scene reader resolves a scene's declared cast against the names read here. IDs restart per section, so each
 * section keeps its own id-to-name map.
 */

import { childElements, firstChild, type XmlElement } from '@caotang/import-read/xml';

import { cutReported, field, NOTE_CHARS } from './fields.js';
import type { Yw7CodexRow, Yw7Loss } from './types.js';

/** The id-to-name maps a scene's declared cast resolves against, one per codex section. */
export interface Yw7NameMaps {
  readonly CHARACTERS: ReadonlyMap<string, string>;
  readonly LOCATIONS: ReadonlyMap<string, string>;
  readonly ITEMS: ReadonlyMap<string, string>;
}

/** The three codex sections, the codex kind each one is and the tag its rows carry. */
const CODEX_SECTIONS = [
  ['CHARACTERS', 'character', 'CHARACTER'],
  ['LOCATIONS', 'location', 'LOCATION'],
  ['ITEMS', 'item', 'ITEM'],
] as const;

export function readCodexRow(element: XmlElement, kind: Yw7CodexRow['kind'], losses: Yw7Loss[], markup: (text: string) => string): Yw7CodexRow | undefined {
  const id = field(element, 'ID') ?? '';
  const name = field(element, 'Title') ?? '';
  if (name === '') return undefined;
  const alias = field(element, 'AKA');
  const aliases = alias === undefined || alias.trim() === '' ? [] : [alias.trim()];
  const sections: string[] = [];
  const fullName = field(element, 'FullName');
  if (fullName !== undefined && fullName !== name) sections.push(`Name: ${fullName}`);
  for (const [key, heading] of [
    ['Desc', 'Description'],
    ['Bio', 'Biography'],
    ['Goals', 'Goals'],
    ['Notes', 'Notes'],
  ] as const) {
    const value = field(element, key);
    if (value !== undefined && value !== '') sections.push(`## ${heading}\n\n${cutReported(markup(value), NOTE_CHARS, losses, name, heading.toLowerCase())}`);
  }
  const image = field(element, 'ImageFile');
  if (image !== undefined && image !== '') losses.push({ code: 'field', subject: 'image', title: name, value: image, message: `The picture "${image}" of "${name}" is named but is not in the file.` });
  const body = sections.length === 0 ? `# ${name}` : `# ${name}\n\n${sections.join('\n\n')}`;
  return { id, name, kind, aliases, page: { title: name, body } };
}

/** Read every codex row in the three sections, and the id-to-name maps the scenes resolve against. */
export function readCodex(root: XmlElement, losses: Yw7Loss[], markup: (text: string) => string): { codex: Yw7CodexRow[]; namesBySection: Yw7NameMaps } {
  const codex: Yw7CodexRow[] = [];
  const namesBySection = { CHARACTERS: new Map<string, string>(), LOCATIONS: new Map<string, string>(), ITEMS: new Map<string, string>() };
  for (const [block, kind, tag] of CODEX_SECTIONS) {
    const section = firstChild(root, block);
    if (section === undefined) continue;
    for (const element of childElements(section, tag)) {
      const row = readCodexRow(element, kind, losses, markup);
      if (row === undefined) continue;
      codex.push(row);
      if (row.id !== '') namesBySection[block].set(row.id, row.name);
    }
  }
  return { codex, namesBySection };
}
