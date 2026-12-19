/**
 * The Obsidian vault field and path rules (#281): reading a YAML front-matter field as one value or a list, turning
 * the help properties into link relations and property lines, and deciding which vault paths are notes to read and
 * which are skipped (.obsidian/, .trash/, templates, .canvas, .base).
 */

import type { FrontMatterField } from '@caotang/store/frontmatter';

export const MD_EXT = /\.(md|markdown|mdown|mkd)$/i;

/** The property keys the import handles itself rather than copying onto a codex entry. */
const KNOWN_KEYS = ['title', 'aliases', 'type', 'category', 'tags'];

export const scalarOf = (field: FrontMatterField | undefined): string | undefined => {
  if (field === undefined) return undefined;
  if (field.inline !== undefined) return field.inline.join(', ');
  return field.scalar ?? undefined;
};

export const listOf = (field: FrontMatterField | undefined): string[] => {
  if (field === undefined) return [];
  if (field.inline !== undefined) return [...field.inline];
  const scalar = scalarOf(field);
  return scalar === undefined || scalar === '' ? [] : scalar.split(',').map((item) => item.trim()).filter((item) => item !== '');
};

export const valueText = (field: FrontMatterField): string => scalarOf(field) ?? '';

export const relationTargets = (fields: ReadonlyMap<string, FrontMatterField>, dataview: Record<string, string> = {}): { target: string }[] => {
  const out: { target: string }[] = [];
  const values = new Map<string, string>();
  for (const [key, value] of Object.entries(dataview)) values.set(key, value);
  for (const [key, field] of fields) values.set(key, valueText(field));
  for (const [key, value] of values) {
    if (KNOWN_KEYS.includes(key.toLowerCase())) continue;
    const link = value.match(/^\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]$/);
    if (link !== null && (link[1] ?? '') !== '') out.push({ target: link[1] as string });
  }
  return out;
};

export const propertyLines = (fields: ReadonlyMap<string, FrontMatterField>): string[] => {
  const out: string[] = [];
  for (const [key, field] of fields) {
    if (KNOWN_KEYS.includes(key.toLowerCase())) continue;
    const value = valueText(field);
    if (value !== '') out.push(`${key}: ${value}`);
  }
  return out;
};

/** Whether a vault path is a note the import reads (not config, trash, a template, a canvas or a base). */
export function isNote(path: string): boolean {
  if (!MD_EXT.test(path)) return false;
  const lower = path.toLowerCase();
  if (lower.startsWith('.obsidian/') || lower.includes('/.obsidian/') || lower.startsWith('.trash/') || lower.includes('/.trash/')) return false;
  if (lower.includes('/templates/') || lower.startsWith('templates/')) return false;
  return true;
}

export function isSkipped(path: string): boolean {
  const lower = path.toLowerCase();
  return lower.startsWith('.obsidian/') || lower.includes('/.obsidian/') || lower.startsWith('.trash/') || lower.includes('/.trash/') || lower.endsWith('.canvas') || lower.endsWith('.base') || lower.includes('/templates/') || lower.startsWith('templates/');
}
