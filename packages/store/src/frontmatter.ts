/**
 * Document front matter — [project-format.md §3](docs/architecture/project-format.md): redundancy insurance carrying
 * node-local facts only, never `parentId`/`order` (that would rewrite a file on every drag).
 *
 * A codec for the YAML subset the spec writes (a plain scalar, a flow sequence, a block scalar), not a YAML engine. The
 * parser tolerates what editors and other tools produce (`|`, `>`, quoted scalars, CRLF) so a hand-edited file loads.
 * The codex redundancy codec (codex-file.ts) and the agent files share it.
 */

export interface DocumentFrontMatter {
  id: string;
  title: string;
  status: string | null;
  label: string | null;
  keywords: string[];
  /** ≤ 2000 chars per §2; may contain newlines. */
  synopsis: string;
}

export class FrontMatterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrontMatterError';
  }
}

const FENCE = '---';

/** YAML indicator characters that make a plain scalar ambiguous or invalid. */
const NEEDS_QUOTING = /^[-?:,[\]{}#&*!|>'"%@`]|:\s|\s#|^\s|\s$|^$/;

const RESERVED_PLAIN = new Set(['null', '~', 'true', 'false', 'yes', 'no', 'on', 'off']);

/** Numbers/bools that a plain scalar would be re-read as, not as our string. */
const NUMBER_LIKE = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

export function emitScalar(value: string | number | boolean | null): string {
  if (typeof value !== 'string') return String(value);
  if (NEEDS_QUOTING.test(value) || RESERVED_PLAIN.has(value) || NUMBER_LIKE.test(value)) return JSON.stringify(value);
  return value;
}

export function emitFlowSequence(values: readonly string[]): string {
  if (values.length === 0) return '[]';
  return `[${values.map((v) => (NEEDS_QUOTING.test(v) ? JSON.stringify(v) : v)).join(', ')}]`;
}

/**
 * The spec's `>-` (folded) round-trips only a single line with no leading or trailing whitespace; anything else is a
 * literal `|-` block, because `synopsis` is author data and must not be lossy.
 */
function blockStyle(value: string): 'folded' | 'literal' | null {
  if (value === '') return null;
  if (value.includes('\n') || value.includes('\r')) return 'literal';
  if (value !== value.trim()) return 'literal';
  return 'folded';
}

/** Render the front matter block, `---` fences included. */
export function formatFrontMatter(fm: DocumentFrontMatter): string {
  const lines: string[] = [`id: ${emitScalar(fm.id)}`, `title: ${emitScalar(fm.title)}`];
  lines.push(`status: ${emitScalar(fm.status)}`);
  lines.push(`label: ${emitScalar(fm.label)}`);
  lines.push(`keywords: ${emitFlowSequence(fm.keywords)}`);

  const style = blockStyle(fm.synopsis);
  if (style === null) {
    lines.push(`synopsis: ''`);
  } else if (style === 'folded') {
    lines.push('synopsis: >-', `  ${fm.synopsis}`);
  } else {
    lines.push('synopsis: |-');
    for (const line of fm.synopsis.split(/\r\n|\r|\n/)) {
      lines.push(line === '' ? '' : `  ${line}`);
    }
  }

  return `${FENCE}\n${lines.join('\n')}\n${FENCE}\n`;
}

export interface FrontMatterField {
  /** The decoded scalar; `null` for `null`/`~`/empty, absent for a sequence. */
  scalar?: string | null;
  block?: 'folded' | 'literal';
  /** Flow-sequence items, when the value was `[a, b]`. */
  inline?: string[];
}

/** Accept either the bare block or the `---`-fenced form. */
function stripFences(input: string): string {
  return input
    .replace(/\r\n/g, '\n')
    .replace(/^---[ \t]*\n/, '')
    .replace(/\n---[ \t]*\n?$/, '');
}

function unquote(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    return JSON.parse(raw) as string;
  }
  if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
    return raw.slice(1, -1).replace(/''/g, "'");
  }
  return raw;
}

function parseFlowSequence(raw: string): string[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (inner === '') return [];
  const items: string[] = [];
  let current = '';
  let quoteChar: '"' | "'" | null = null;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i] as string;
    if (quoteChar) {
      current += ch;
      if (ch === quoteChar) quoteChar = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quoteChar = ch;
      current += ch;
      continue;
    }
    if (ch === ',') {
      items.push(unquote(current.trim()));
      current = '';
      continue;
    }
    current += ch;
  }
  items.push(unquote(current.trim()));
  return items;
}

function parseScalar(raw: string): string | null {
  const value = raw.trim();
  if (value === '' || value === 'null' || value === '~') return null;
  return unquote(value);
}

function parseBlockScalar(indicator: string, blockLines: readonly string[]): string {
  const folded = indicator.startsWith('>');
  const chomp = indicator.includes('+') ? 'keep' : indicator.includes('-') ? 'strip' : 'clip';
  // Strip the block's own indentation: the common indent of non-blank lines.
  const indents = blockLines
    .filter((l) => l.trim() !== '')
    .map((l) => (/^\s*/.exec(l)?.[0].length ?? 0) as number);
  const base = indents.length > 0 ? Math.min(...indents) : 0;
  const content = blockLines.map((l) => l.slice(base).trimEnd());

  while (content.length > 0 && content[content.length - 1] === '') content.pop();

  let value: string;
  if (folded) {
    // Folding joins consecutive non-empty lines with a space and turns a blank line into a newline.
    const parts: string[] = [];
    for (const line of content) {
      if (line === '') {
        parts.push('\n');
        continue;
      }
      if (parts.length > 0 && !parts[parts.length - 1]?.endsWith('\n')) parts.push(' ');
      parts.push(line);
    }
    value = parts.join('');
  } else {
    value = content.join('\n');
  }

  if (chomp === 'clip' && value !== '') value += '\n';
  return value;
}

/**
 * Reads the block under a key whose inline value is empty (the Markdown import, #263). A block sequence of plain scalars
 * (`- item`, as Obsidian writes `aliases`) becomes `inline`, as a flow sequence does; anything deeper is kept verbatim as a
 * literal block. Null when the next line is not an indented block.
 */
function readBlockValue(
  lines: readonly string[],
  start: number,
): { field: FrontMatterField; end: number } | null {
  let j = start;
  while (j < lines.length && (lines[j] as string).trim() === '') j += 1;
  if (j >= lines.length) return null;
  const indentOf = (s: string): number => (/^[ \t]*/.exec(s)?.[0].length ?? 0);
  const first = lines[j] as string;
  const baseIndent = indentOf(first);
  const indentlessSequence = baseIndent === 0 && /^-[ \t]+/.test(first);
  if (baseIndent === 0 && !indentlessSequence) return null;

  const body: string[] = [];
  let k = j;
  let deeper = false;
  for (; k < lines.length; k += 1) {
    const ln = (lines[k] as string).replace(/[ \t]+$/, '');
    if (ln.trim() === '') {
      body.push('');
      continue;
    }
    const indent = indentOf(ln);
    if (indent < baseIndent || (indentlessSequence && indent === 0 && !/^-[ \t]+/.test(ln))) break;
    if (indent > baseIndent) deeper = true;
    body.push(ln);
  }
  while (body.length > 0 && body[body.length - 1] === '') body.pop();

  const items: string[] = [];
  let scalarSequence = !deeper && body.length > 0;
  for (const ln of body) {
    if (ln.trim() === '') continue;
    const match = /^-[ \t]+(.*)$/.exec(ln.slice(baseIndent));
    const raw = match?.[1]?.trim();
    // A mapping item (`- key: value`) or a non-item line is nested structure.
    if (raw === undefined || /^\w[\w-]*:(\s|$)/.test(raw)) {
      scalarSequence = false;
      break;
    }
    try {
      items.push(unquote(raw));
    } catch {
      scalarSequence = false;
      break;
    }
  }
  if (scalarSequence) return { field: { inline: items }, end: k - 1 };

  const text = body.map((ln) => (ln === '' ? '' : ln.slice(baseIndent))).join('\n');
  return { field: { scalar: text, block: 'literal' }, end: k - 1 };
}

/**
 * Parse a front matter block into its fields, without deciding what a shape of front matter means: the document and the
 * codex shapes differ only in the keys they require. Throws {@link FrontMatterError} on a malformed block.
 */
export function parseFrontMatterFields(input: string): ReadonlyMap<string, FrontMatterField> {
  const yaml = stripFences(input);
  const lines = yaml.replace(/\r\n/g, '\n').split('\n');
  const fields = new Map<string, FrontMatterField>();

  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] as string).replace(/\s+$/, '');
    if (line === '' || line === FENCE || line.startsWith('#')) continue;

    const blockMatch = /^(\w[\w-]*):\s*([>|][+-]?)\s*$/.exec(line);
    if (blockMatch) {
      const key = blockMatch[1] as string;
      const indicator = blockMatch[2] as string;
      const body: string[] = [];
      let j = i + 1;
      for (; j < lines.length; j += 1) {
        const next = (lines[j] as string).replace(/\r$/, '');
        if (next.trim() === '') {
          body.push('');
          continue;
        }
        if (!/^\s/.test(next)) break;
        body.push(next);
      }
      while (body.length > 0 && body[body.length - 1] === '') body.pop();
      fields.set(key, {
        block: indicator.startsWith('>') ? 'folded' : 'literal',
        scalar: parseBlockScalar(indicator, body),
      });
      i = j - 1;
      continue;
    }

    const pair = /^(\w[\w-]*):\s?(.*)$/.exec(line);
    if (!pair) throw new FrontMatterError(`malformed front matter line: ${JSON.stringify(line)}`);
    const key = pair[1] as string;
    const value = (pair[2] as string).trim();
    if (value.startsWith('[') && value.endsWith(']')) {
      fields.set(key, { inline: parseFlowSequence(value) });
    } else if (value === '') {
      // A key with no inline value may carry a block sequence or a nested block; with none under it, it is null.
      const block = readBlockValue(lines, i + 1);
      if (block) {
        fields.set(key, block.field);
        i = block.end;
      } else {
        fields.set(key, { scalar: null });
      }
    } else {
      fields.set(key, { scalar: parseScalar(value) });
    }
  }

  return fields;
}

/**
 * Parse a document front matter block, bare or `---`-fenced. Throws {@link FrontMatterError} on a malformed block or a
 * missing `id`/`title`.
 */
export function parseFrontMatter(input: string): DocumentFrontMatter {
  const raw = parseFrontMatterFields(input);

  const value = (key: string): string | null | undefined => raw.get(key)?.scalar;
  const str = (key: string): string => value(key) ?? '';
  const nullable = (key: string): string | null => value(key) ?? null;

  if (!raw.has('id')) throw new FrontMatterError('front matter has no `id`');
  if (!raw.has('title')) throw new FrontMatterError('front matter has no `title`');

  return {
    id: str('id'),
    title: str('title'),
    status: nullable('status'),
    label: nullable('label'),
    keywords: raw.get('keywords')?.inline ?? [],
    synopsis: str('synopsis'),
  };
}
