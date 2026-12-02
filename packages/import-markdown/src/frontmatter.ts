/**
 * Front matter for the Markdown import (#280, epic #263).
 *
 * Splits a `---` (YAML) or `+++` (TOML) fence from the body, reads it with the
 * store's own codec (YAML) or a small TOML reader, and maps the keys the import
 * understands. Every other key is kept verbatim as a YAML block in `notes`, so
 * nothing is silently lost (the keep-everything rule). The mapping itself is the
 * preview source's job; this module only reads and sorts the fields.
 */

import { parseFrontMatterFields, type FrontMatterField } from '@caotang/store/frontmatter';
import type { ImportMetadata } from '@caotang/import-core';

export type FrontMatterFormat = 'yaml' | 'toml';

export interface SplitFrontMatter {
  /** The raw front matter text without its fences, or null when there is none. */
  front: string | null;
  format: FrontMatterFormat | null;
  body: string;
}

/** The scene-level facts the import maps, before the preview turns them into SceneMeta. */
export interface MarkdownSceneFacts {
  synopsis?: string;
  keywords?: string[];
  status?: string;
  label?: string;
  pov?: string;
  dayOffset?: number;
  storyPart?: 'prologue' | 'epilogue';
}

export interface MappedFrontMatter {
  metadata: ImportMetadata;
  scene: MarkdownSceneFacts;
  /** Every unmapped key, re-emitted as a YAML block for the scene's notes. */
  notes: string;
}

const YAML_FENCE = /^---[ \t]*\r?\n/;
const TOML_FENCE = /^\+\+\+[ \t]*\r?\n/;

/** Split a leading front-matter fence from the body. Only a fence at byte 0 counts. */
export function splitFrontMatter(text: string): SplitFrontMatter {
  const normalised = text.replace(/^\uFEFF/, '');
  for (const [regex, format, fence] of [
    [YAML_FENCE, 'yaml', '---'],
    [TOML_FENCE, 'toml', '+++'],
  ] as const) {
    if (!regex.test(normalised)) continue;
    const rest = normalised.replace(regex, '');
    // Find a closing fence on its own line.
    const lines = rest.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const line = (lines[i] as string).replace(/\r$/, '');
      if (/^\S/.test(line) && line.trim() === fence) {
        const front = lines.slice(0, i).join('\n');
        const body = lines.slice(i + 1).join('\n').replace(/^\r?\n/, '');
        return { front, format, body };
      }
    }
    // An opener with no closer is not front matter; the body keeps it.
    return { front: null, format: null, body: text };
  }
  return { front: null, format: null, body: text };
}

/** A scalar field's string value, or undefined when it is a block/sequence. */
const scalarOf = (field: FrontMatterField | undefined): string | undefined => {
  if (!field) return undefined;
  if (field.inline) return field.inline.join(', ');
  return field.scalar ?? undefined;
};


/** A field by import-mapping name, case-insensitively: the issue spells `pov|POV`, and an uppercase known key must never fall through silently into or out of notes. */
const fieldOf = (fields: ReadonlyMap<string, FrontMatterField>, name: string): FrontMatterField | undefined => {
  const direct = fields.get(name);
  if (direct !== undefined) return direct;
  const lower = name.toLowerCase();
  for (const [key, field] of fields) if (key.toLowerCase() === lower) return field;
  return undefined;
};

const listOf = (field: FrontMatterField | undefined): string[] | undefined => {
  if (!field) return undefined;
  if (field.block === 'literal') return undefined;
  if (field.inline) return [...field.inline];
  if (field.scalar !== undefined && field.scalar !== null && field.scalar !== '') return [field.scalar];
  return undefined;
};

/** Read TOML's common subset: `key = value` with strings, numbers, bools and arrays of scalars. */
function parseTomlFields(front: string): Map<string, FrontMatterField> {
  const fields = new Map<string, FrontMatterField>();
  for (const raw of tomlLogicalLines(front)) {
    const line = raw.replace(/\r$/, '').trim();
    if (line === '' || line.startsWith('#') || (line.startsWith('[') && !line.includes('='))) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = stripTomlComment(line.slice(eq + 1).trim());
    if (value.startsWith('[') && value.endsWith(']')) {
      const items = splitTomlArray(value.slice(1, -1)).map((v) => unquoteToml(v.trim())).filter((v) => v !== '');
      fields.set(key, { inline: items });
    } else if (/^["']/.test(value)) {
      fields.set(key, { scalar: unquoteToml(value) });
    } else if (value === 'true' || value === 'false') {
      fields.set(key, { scalar: value });
    } else {
      fields.set(key, { scalar: value });
    }
  }
  return fields;
}


/** Join TOML array items split over several lines, with comments stripped per line. */
function tomlLogicalLines(front: string): string[] {
  const out: string[] = [];
  let pending: string | null = null;
  let depth = 0;
  for (const rawLine of front.split('\n')) {
    const line = stripTomlComment(rawLine.replace(/\r$/, '').trim());
    if (pending === null && (line === '' || line.startsWith('#'))) continue;
    const text: string = pending === null ? line : `${pending} ${line}`;
    let quote: string | null = null;
    let escaped = false;
    for (const ch of line) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\' && quote === '"') { escaped = true; continue; }
      if (quote !== null) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '[') depth += 1;
      else if (ch === ']') depth -= 1;
    }
    if (depth <= 0) {
      out.push(text);
      pending = null;
      depth = 0;
    } else {
      pending = text;
    }
  }
  if (pending !== null) out.push(pending);
  return out;
}

/** Strip a TOML comment outside either quote style. */
function stripTomlComment(value: string): string {
  let quote: string | null = null;
  let escaped = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i] as string;
    if (escaped) { escaped = false; continue; }
    if (ch === '\\' && quote === '"') { escaped = true; continue; }
    if (quote !== null) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#') return value.slice(0, i).trim();
  }
  return value.trim();
}

/** Split a TOML array at commas outside either quote style. */
function splitTomlArray(value: string): string[] {
  const out: string[] = [];
  let quote: string | null = null;
  let escaped = false;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i] as string;
    if (escaped) { escaped = false; continue; }
    if (ch === '\\' && quote === '"') { escaped = true; continue; }
    if (quote !== null) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ',') {
      out.push(value.slice(start, i));
      start = i + 1;
    }
  }
  out.push(value.slice(start));
  return out;
}

function decodeTomlBasic(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] as string;
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = text[i + 1];
    if (next === undefined) {
      out += ch;
      continue;
    }
    i += 1;
    if (next === 'b') out += '\b';
    else if (next === 't') out += '\t';
    else if (next === 'n') out += '\n';
    else if (next === 'f') out += '\f';
    else if (next === 'r') out += '\r';
    else if (next === '"' || next === '\\') out += next;
    else if (next === 'u' || next === 'U') {
      const width = next === 'u' ? 4 : 8;
      const hex = text.slice(i + 1, i + 1 + width);
      const code = /^[0-9A-Fa-f]+$/.test(hex) ? Number.parseInt(hex, 16) : -1;
      if (hex.length === width && code >= 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
        out += String.fromCodePoint(code);
        i += width;
      } else {
        out += `\\${next}`;
      }
    } else {
      out += next;
    }
  }
  return out;
}

function unquoteToml(value: string): string {
  if (value.length >= 2 && value[0] === '"' && value.endsWith('"')) return decodeTomlBasic(value.slice(1, -1));
  if (value.length >= 2 && value[0] === "'" && value.endsWith("'")) return value.slice(1, -1);
  return value;
}

const SAFE_YAML_KEY = /^\w[\w-]*$/;

/** Decode the key spelling the import accepts beyond the store codec's deliberately narrow project keys. */
function yamlImportKey(raw: string): string {
  const key = raw.trim();
  if (key.length >= 2 && key.startsWith('"') && key.endsWith('"')) {
    try {
      return JSON.parse(key) as string;
    } catch {
      return key.slice(1, -1);
    }
  }
  if (key.length >= 2 && key.startsWith("'") && key.endsWith("'")) return key.slice(1, -1).replace(/''/g, "'");
  return key;
}

/** A top-level YAML mapping key, plainly or in quotes, with the colon that ends it. */
function yamlKeyMatch(line: string): { raw: string; end: number } | undefined {
  if (/^[ \t#]/.test(line)) return undefined;
  const first = line[0];
  if (first === '"' || first === "'") {
    let end = 1;
    let escaped = false;
    while (end < line.length) {
      const ch = line[end] as string;
      if (first === '"' && ch === '\\' && !escaped) {
        escaped = true;
        end += 1;
        continue;
      }
      if (ch === first && !escaped) {
        if (first === "'" && line[end + 1] === "'") {
          end += 2;
          continue;
        }
        end += 1;
        break;
      }
      escaped = false;
      end += 1;
    }
    const after = line.slice(end);
    if (!/^\s*:(?=\s|$)/.test(after)) return undefined;
    const colon = end + after.indexOf(':');
    return { raw: line.slice(0, end), end: colon };
  }
  const match = /^([^:\n]+):(?=\s|$)/.exec(line);
  if (match === null) return undefined;
  return { raw: match[1] as string, end: (match[1] as string).length };
}

/**
 * Parse import YAML with the store codec where possible, but do not make a valid key outside the project codec's narrow key
 * subset fatal. Such a key is renamed to a safe placeholder only for parsing, then restored in the field map so notes keep it.
 */
function parseImportYamlFields(front: string): ReadonlyMap<string, FrontMatterField> {
  const lines = front.split('\n');
  const restored = new Map<string, string>();
  let serial = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] as string;
    const found = yamlKeyMatch(line);
    if (found === undefined) continue;
    const key = yamlImportKey(found.raw);
    if (SAFE_YAML_KEY.test(key)) continue;
    let placeholder = `import_key_${serial}`;
    serial += 1;
    while (lines.some((candidate) => candidate.startsWith(`${placeholder}:`))) {
      placeholder = `import_key_${serial}`;
      serial += 1;
    }
    restored.set(placeholder, key);
    lines[index] = `${placeholder}${line.slice(found.end)}`;
  }
  const parsed = parseFrontMatterFields(lines.join('\n'));
  if (restored.size === 0) return parsed;
  const fields = new Map<string, FrontMatterField>();
  for (const [key, field] of parsed) fields.set(restored.get(key) ?? key, field);
  return fields;
}

const KNOWN_SCENE = new Set(['synopsis', 'summary', 'description', 'tags', 'keywords', 'status', 'label', 'pov', 'prologue', 'epilogue']);
const KNOWN_META = new Set(['title', 'author', 'language']);

/** Map the front-matter fields to metadata, scene facts and a notes block. */
export function mapFrontMatter(front: string, format: FrontMatterFormat): MappedFrontMatter {
  const fields = format === 'toml' ? parseTomlFields(front) : parseImportYamlFields(front);
  return mapFields(fields);
}

/** Map plain key→value fields (e.g. Obsidian Dataview) with the same rules as front matter. */
export function mapScalarFields(record: Record<string, string>): MappedFrontMatter {
  const fields = new Map<string, FrontMatterField>();
  for (const [key, value] of Object.entries(record)) fields.set(key, { scalar: value });
  return mapFields(fields);
}

/** Sort already-parsed fields into metadata, scene facts and a keep-everything notes block. */
function mapFields(fields: ReadonlyMap<string, FrontMatterField>): MappedFrontMatter {
  const metadata: ImportMetadata = {};
  const scene: MarkdownSceneFacts = {};
  const notesLines: string[] = [];

  const title = scalarOf(fieldOf(fields, 'title'));
  if (title !== undefined && title !== '') metadata.title = title;
  const author = scalarOf(fieldOf(fields, 'author'));
  if (author !== undefined && author !== '') metadata.author = author;
  const language = scalarOf(fieldOf(fields, 'language'));
  if (language !== undefined && language !== '') metadata.language = language;

  const synopsis = scalarOf(fieldOf(fields, 'synopsis')) ?? scalarOf(fieldOf(fields, 'summary')) ?? scalarOf(fieldOf(fields, 'description'));
  if (synopsis !== undefined && synopsis !== '') scene.synopsis = synopsis;
  const keywords = listOf(fieldOf(fields, 'tags')) ?? listOf(fieldOf(fields, 'keywords'));
  if (keywords && keywords.length > 0) scene.keywords = keywords;
  const status = scalarOf(fieldOf(fields, 'status'));
  if (status !== undefined && status !== '') scene.status = status;
  const label = scalarOf(fieldOf(fields, 'label'));
  if (label !== undefined && label !== '') scene.label = label;
  const pov = scalarOf(fieldOf(fields, 'pov'));
  if (pov !== undefined && pov !== '') scene.pov = pov;
  const day = scalarOf(fieldOf(fields, 'day')) ?? scalarOf(fieldOf(fields, 'storyDay'));
  if (day !== undefined && day !== '') {
    const n = Number(day);
    if (Number.isInteger(n) && n >= -10_000_000 && n <= 10_000_000) scene.dayOffset = n;
  }
  if (scalarOf(fieldOf(fields, 'prologue')) === 'true') scene.storyPart = 'prologue';
  else if (scalarOf(fieldOf(fields, 'epilogue')) === 'true') scene.storyPart = 'epilogue';

  // Every other key is kept verbatim as a YAML block in notes.
  for (const [key, field] of fields) {
    const lower = key.toLowerCase();
    if (KNOWN_META.has(lower) || KNOWN_SCENE.has(lower)) {
      const unmappedKeywords = (lower === 'tags' || lower === 'keywords') && listOf(field) === undefined;
      if (!unmappedKeywords) continue;
    }
    if ((lower === 'day' || lower === 'storyday') && scene.dayOffset !== undefined) continue;
    if (field.inline) {
      notesLines.push(`${key}: [${field.inline.map((value) => JSON.stringify(value)).join(', ')}]`);
    } else if (field.block === 'literal' && field.scalar) {
      notesLines.push(`${key}: |`);
      for (const ln of field.scalar.split('\n')) notesLines.push(`  ${ln}`);
    } else if (field.scalar !== undefined && field.scalar !== null) {
      notesLines.push(`${key}: ${field.scalar}`);
    } else {
      notesLines.push(`${key}:`);
    }
  }

  return { metadata, scene, notes: notesLines.join('\n') };
}
