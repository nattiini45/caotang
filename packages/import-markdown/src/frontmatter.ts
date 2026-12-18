/**
 * Front matter for the Markdown import (#280, epic #263).
 *
 * Splits a `---` (YAML) or `+++` (TOML) fence from the body, reads it with the
 * store's own codec (YAML) or a small TOML reader, and maps the keys the import
 * understands. Every other key is kept verbatim as a YAML block in `notes`, so
 * nothing is silently lost (the keep-everything rule). The mapping itself is the
 * preview source's job; this module only reads and sorts the fields.
 *
 * The TOML reader lives in toml.ts and the YAML field reader in yaml-fields.ts; this module owns the fence split
 * and the field mapping.
 */

import type { ImportMetadata } from '@caotang/import-core';
import type { FrontMatterField } from '@caotang/store/frontmatter';

import { parseTomlFields } from './toml.js';
import { parseImportYamlFields } from './yaml-fields.js';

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
