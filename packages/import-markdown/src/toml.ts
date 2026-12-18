/**
 * The Markdown import's TOML front-matter reader (#280): reads TOML's common subset — key = value with strings,
 * numbers, bools and arrays of scalars — joining logical lines across multi-line arrays and stripping comments
 * outside quotes. Used by frontmatter.ts.
 */

import type { FrontMatterField } from '@caotang/store/frontmatter';

/** Read TOML's common subset: `key = value` with strings, numbers, bools and arrays of scalars. */
export function parseTomlFields(front: string): Map<string, FrontMatterField> {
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

/** The single-character TOML basic-string escapes. */
const TOML_ESCAPES: Readonly<Record<string, string>> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };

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
    const simple = TOML_ESCAPES[next];
    if (simple !== undefined) {
      out += simple;
    } else if (next === 'u' || next === 'U') {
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
