/**
 * The CSL-JSON item model (csl.md §5): what a codex `source` entry or an imported CSL JSON file hands the processor. An item
 * outside the model (a season, a raw date string, an unknown type) is refused by name, never guessed at.
 */

import { refusal, type Refusal } from './refusal.js';
import { DATE_VARIABLES, ITEM_TYPES, NAME_VARIABLES, NUMBER_VARIABLES, STANDARD_VARIABLES } from './vocabulary.js';

export interface CslName {
  readonly family?: string;
  readonly given?: string;
  readonly 'dropping-particle'?: string;
  readonly 'non-dropping-particle'?: string;
  readonly suffix?: string;
  /** A name kept whole (an organisation, a mononym). */
  readonly literal?: string;
  readonly 'comma-suffix'?: boolean;
  readonly 'static-ordering'?: boolean;
  readonly 'parse-names'?: boolean;
}

export interface CslDate {
  /** One date (`[[2024, 3, 1]]`) or a range (two of them); each has one to three parts: year, month, day. */
  readonly 'date-parts'?: readonly (readonly number[])[];
  readonly literal?: string;
  readonly circa?: boolean;
}

export interface CslItem {
  readonly id: string;
  readonly type: string;
  readonly names: Readonly<Record<string, readonly CslName[]>>;
  readonly dates: Readonly<Record<string, CslDate>>;
  /** Number variables as written (`"12–14"`, `"3"`); whether one is numeric is the processor's question. */
  readonly numbers: Readonly<Record<string, string>>;
  readonly fields: Readonly<Record<string, string>>;
}

export interface ItemsReadResult {
  readonly items: readonly CslItem[];
  /** Items left out, each with the reason; the rest are still returned. */
  readonly refusals: readonly Refusal[];
}

const NAME_KEYS = ['family', 'given', 'dropping-particle', 'non-dropping-particle', 'suffix', 'literal'] as const;
const NAME_FLAGS = ['comma-suffix', 'static-ordering', 'parse-names'] as const;
const NAME_PROPERTIES: ReadonlySet<string> = new Set([...NAME_KEYS, ...NAME_FLAGS]);

// A local copy of @caotang/ids' isRecord: csl takes no workspace dependency for it.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readName(value: unknown): CslName | string {
  if (!isRecord(value)) return 'a name is not an object';
  const out: Record<string, string | boolean> = {};
  for (const key of NAME_KEYS) {
    const v = value[key];
    if (v === undefined) continue;
    if (typeof v !== 'string') return `the name part "${key}" is not text`;
    out[key] = v;
  }
  for (const key of NAME_FLAGS) {
    const v = value[key];
    if (v === undefined) continue;
    if (typeof v !== 'boolean' && v !== 'true' && v !== 'false') return `the name flag "${key}" is not true or false`;
    out[key] = v === true || v === 'true';
  }
  const unknown = Object.keys(value).find((k) => !NAME_PROPERTIES.has(k));
  if (unknown !== undefined) return `the name property "${unknown}" is not one CSL defines`;
  if (out['family'] === undefined && out['literal'] === undefined && out['given'] === undefined) return 'a name has no family, given or literal part';
  return out as CslName;
}

function readDate(value: unknown): CslDate | { refused: string; name: string } {
  if (!isRecord(value)) return { refused: 'the date is not an object', name: 'date' };
  for (const key of ['season', 'raw'] as const) {
    if (value[key] !== undefined) return { refused: key === 'season' ? 'Seasons are outside the citation subset.' : 'Raw date strings are not parsed; give date-parts or a literal.', name: key };
  }
  const out: { 'date-parts'?: number[][]; literal?: string; circa?: boolean } = {};
  if (value['literal'] !== undefined) {
    if (typeof value['literal'] !== 'string') return { refused: 'the literal date is not text', name: 'literal' };
    out.literal = value['literal'];
  }
  const circa = value['circa'];
  if (circa !== undefined) {
    if (![true, false, 'true', 'false', 1, 0].includes(circa as boolean | string | number)) return { refused: `circa must be true or false, not ${JSON.stringify(circa)}.`, name: 'circa' };
    out.circa = circa === true || circa === 'true' || circa === 1;
  }
  const parts = value['date-parts'];
  if (parts !== undefined) {
    if (!Array.isArray(parts) || parts.length < 1 || parts.length > 2) return { refused: 'date-parts holds one date or a range of two.', name: 'date-parts' };
    const read: number[][] = [];
    for (const p of parts) {
      if (!Array.isArray(p) || p.length < 1 || p.length > 3) return { refused: 'A date has one to three parts (year, month, day); more are outside the citation subset.', name: 'date-parts' };
      const nums = p.map((n) => (typeof n === 'string' && /^-?\d+$/.test(n) ? Number(n) : n));
      if (!nums.every((n) => typeof n === 'number' && Number.isInteger(n))) return { refused: 'A date part is not a whole number.', name: 'date-parts' };
      const [, month, day] = nums as number[];
      if (month !== undefined && (month < 1 || month > 12)) return { refused: `The month ${month} is not 1 to 12; seasons (13 to 16) are outside the citation subset.`, name: 'date-parts' };
      if (day !== undefined && (day < 1 || day > 31)) return { refused: `The day ${day} is not 1 to 31.`, name: 'date-parts' };
      read.push(nums as number[]);
    }
    out['date-parts'] = read;
  }
  if (out['date-parts'] === undefined && out.literal === undefined) return { refused: 'The date has neither date-parts nor a literal.', name: 'date' };
  return out;
}

/**
 * Read CSL-JSON: an array of items, or one item. Unknown keys outside the CSL variable lists are ignored (exports carry their
 * own); a known variable of the wrong shape, an unknown type or a date outside the subset refuses that item by name.
 */
export function readItems(json: unknown): ItemsReadResult {
  const list = Array.isArray(json) ? json : [json];
  const items: CslItem[] = [];
  const refusals: Refusal[] = [];
  const seen = new Set<string>();
  list.forEach((raw, index) => {
    const fallbackAt = `item[${index}]`;
    if (!isRecord(raw)) {
      refusals.push(refusal('invalid-item', 'item', fallbackAt, 'The item is not an object.'));
      return;
    }
    const id = typeof raw['id'] === 'string' || typeof raw['id'] === 'number' ? String(raw['id']) : undefined;
    if (id === undefined || id === '') {
      refusals.push(refusal('invalid-item', 'id', fallbackAt, 'The item has no id.'));
      return;
    }
    const at = `item[${id}]`;
    const refuse = (name: string, message: string, code: 'invalid-item' | 'unsupported-date' = 'invalid-item'): void => {
      refusals.push(refusal(code, name, at, message));
    };
    if (seen.has(id)) return refuse('id', `The id "${id}" is used by an earlier item.`);
    const type = raw['type'];
    if (typeof type !== 'string' || !ITEM_TYPES.has(type)) return refuse('type', `"${String(type)}" is not a CSL item type.`);
    const names: Record<string, CslName[]> = {};
    const dates: Record<string, CslDate> = {};
    const numbers: Record<string, string> = {};
    const fields: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (key === 'id' || key === 'type' || value === null || value === undefined) continue;
      if (NAME_VARIABLES.has(key)) {
        if (!Array.isArray(value)) return refuse(key, `"${key}" is not a list of names.`);
        const read: CslName[] = [];
        for (const n of value) {
          const name = readName(n);
          if (typeof name === 'string') return refuse(key, `In "${key}", ${name}.`);
          read.push(name);
        }
        names[key] = read;
      } else if (DATE_VARIABLES.has(key)) {
        const date = readDate(value);
        if ('refused' in date) return refuse(`${key}.${date.name}`, date.refused, 'unsupported-date');
        dates[key] = date;
      } else if (NUMBER_VARIABLES.has(key)) {
        if (typeof value !== 'string' && typeof value !== 'number') return refuse(key, `"${key}" is not a number or text.`);
        numbers[key] = String(value);
      } else if (STANDARD_VARIABLES.has(key)) {
        if (typeof value !== 'string' && typeof value !== 'number') return refuse(key, `"${key}" is not text.`);
        fields[key] = String(value);
      }
    }
    seen.add(id);
    items.push({ id, type, names, dates, numbers, fields });
  });
  return { items, refusals };
}
