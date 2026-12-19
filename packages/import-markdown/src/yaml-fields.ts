/**
 * The Markdown import's YAML field reader (#280): decodes key spellings outside the store codec's deliberately
 * narrow project keys, renames them to safe placeholders only for parsing, then restores them in the field map so
 * notes keep every key. Used by frontmatter.ts.
 */

import { parseFrontMatterFields, type FrontMatterField } from '@caotang/store/frontmatter';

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
export function parseImportYamlFields(front: string): ReadonlyMap<string, FrontMatterField> {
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
