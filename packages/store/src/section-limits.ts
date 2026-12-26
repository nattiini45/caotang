/**
 * Section limits — what a limited goal counts — [goals-progress.md §11](docs/architecture/goals-progress.md).
 *
 * A section limit is a project goal attached to a folder or the manuscript root that can leave parts of the section out of
 * its count: footnote definitions and markers, image captions, and descendant nodes carrying the keyword `references` or
 * `appendix`. The counted text is only read here; no function writes anything, and the same rule serves a goal's progress
 * and the hooks `words` check's enforcement.
 *
 * Markdown is read, not counted away: fenced code blocks, inline code spans and backslash escapes are literal text, so
 * footnote syntax inside them is not a footnote, and a reference-style image's caption is the title of its definition.
 *
 * Pages are an estimate: one page for each 250 counted words (the double-spaced manuscript page), so the count never
 * depends on fonts, paper or a layout pass.
 */
import type { TreeNode } from './manifest.js';
import { getBody, nodeById, type ProjectState } from './state.js';
import { countBody } from './word-count.js';

/** goals-progress §11: the parts a limited goal can leave out of its count. */
export const LIMIT_EXCLUSIONS = ['footnotes', 'references', 'appendix', 'captions'] as const;

export type LimitExclusion = (typeof LIMIT_EXCLUSIONS)[number];

/** The metrics a limited goal counts: words, non-whitespace characters, or estimated pages. */
export type LimitMetric = 'words' | 'chars' | 'pages';

/** goals-progress §11: counted words to an estimated page. */
export const LIMIT_WORDS_PER_PAGE = 250;

const FOOTNOTE_DEFINITION = /^ {0,3}\[\^[^\]\s]+\]:/;
const INDENTED = /^(?: {4}|\t)/;
const REFERENCE_DEFINITION = /^( {0,3}\[([^\]]+)\]:[ \t]*)(<[^>\n]*>|\S+)([ \t]+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\)))?[ \t]*$/;

interface Fence {
  readonly char: string;
  readonly length: number;
}

/** The fence a line opens, if any: three or more backticks or tildes with up to three leading spaces. */
function fenceOpen(line: string): Fence | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (match === null) return undefined;
  const fence = match[1] ?? '';
  const info = match[2] ?? '';
  // A backtick fence's info string may not contain a backtick; such a line is inline code.
  if (fence[0] === '`' && info.includes('`')) return undefined;
  return { char: fence[0] ?? '`', length: fence.length };
}

/** Whether a line closes the open fence: the same character, at least as long, and nothing but spaces after it. */
function fenceClose(line: string, fence: Fence): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  return match !== null && match[1]?.[0] === fence.char && (match[1]?.length ?? 0) >= fence.length;
}

/** Which lines of a body sit inside a fenced code block, the fence lines included. Fenced code is literal text, never markup. */
function fencedLines(lines: readonly string[]): boolean[] {
  const mask: boolean[] = [];
  let fence: Fence | undefined;
  for (const line of lines) {
    if (fence !== undefined) {
      mask.push(true);
      if (fenceClose(line, fence)) fence = undefined;
      continue;
    }
    const open = fenceOpen(line);
    if (open !== undefined) {
      fence = open;
      mask.push(true);
    } else {
      mask.push(false);
    }
  }
  return mask;
}

/** A line with `transform` applied outside its inline code spans, which are copied verbatim. */
function outsideCodeSpans(line: string, transform: (chunk: string) => string): string {
  let out = '';
  let start = 0;
  let index = 0;
  const flush = (end: number): void => {
    if (end > start) out += transform(line.slice(start, end));
  };
  while (index < line.length) {
    if (line[index] === '\\' && index + 1 < line.length) {
      index += 2;
      continue;
    }
    if (line[index] === '`') {
      let run = 1;
      while (line[index + run] === '`') run += 1;
      let at = line.indexOf('`', index + run);
      let end = -1;
      while (at !== -1) {
        let length = 0;
        while (line[at + length] === '`') length += 1;
        if (length === run) {
          end = at + length;
          break;
        }
        at = line.indexOf('`', at + length);
      }
      if (end !== -1) {
        flush(index);
        out += line.slice(index, end);
        index = end;
        start = index;
        continue;
      }
      index += run;
      continue;
    }
    index += 1;
  }
  flush(line.length);
  return out;
}

/**
 * A line without its GFM footnote markers: `[^label]` is dropped (with an empty replacement, so `word[^1].` stays one
 * word), while an escaped `\[^label]` and a marker inside an inline code span stay as written.
 */
function stripFootnoteMarkers(line: string): string {
  return outsideCodeSpans(line, (chunk) => {
    let out = '';
    for (let index = 0; index < chunk.length; index += 1) {
      const ch = chunk[index] ?? '';
      if (ch === '\\' && index + 1 < chunk.length) {
        out += ch + (chunk[index + 1] ?? '');
        index += 1;
        continue;
      }
      if (ch === '[' && chunk[index + 1] === '^') {
        const close = chunk.indexOf(']', index + 2);
        if (close !== -1) {
          const label = chunk.slice(index + 2, close);
          if (label !== '' && !/\s/.test(label)) {
            index = close;
            continue;
          }
        }
      }
      out += ch;
    }
    return out;
  });
}

/** A body without its footnote definitions and markers; fenced and inline code and escaped markers are left alone. */
function withoutFootnotes(body: string): string {
  const lines = body.split(/\r?\n/);
  const fenced = fencedLines(lines);
  const kept: string[] = [];
  let inDefinition = false;
  lines.forEach((line, index) => {
    if (fenced[index] === true) {
      inDefinition = false;
      kept.push(line);
      return;
    }
    if (FOOTNOTE_DEFINITION.test(line)) {
      inDefinition = true;
      return;
    }
    if (inDefinition) {
      // A note continues over blank lines and lines indented four spaces; anything else ends it.
      if (line.trim() === '' || INDENTED.test(line)) return;
      inDefinition = false;
    }
    kept.push(stripFootnoteMarkers(line));
  });
  return kept.join('\n');
}

/** A reference label as Markdown matches it: trimmed, inner whitespace collapsed, case-folded. */
function normalizeLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Whether the character at `index` is preceded by an odd number of backslashes, so it is escaped. */
function escapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  for (let at = index - 1; at >= 0 && text[at] === '\\'; at -= 1) backslashes += 1;
  return backslashes % 2 === 1;
}

/** The index of the `]` that closes the `[` before `from`, allowing nested brackets in the text. */
function findClosingBracket(text: string, from: number): number {
  let depth = 0;
  for (let at = from; at < text.length; at += 1) {
    const ch = text[at];
    if (ch === '\\' && at + 1 < text.length) {
      at += 1;
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      if (depth === 0) return at;
      depth -= 1;
    }
  }
  return -1;
}

interface InlineImage {
  readonly end: number;
  readonly alt: string;
  readonly destination: string;
}

/**
 * An inline image `![alt](destination "title")` starting at `start`, or undefined. The destination may hold balanced
 * parentheses and backslash escapes, and is either `<…>` or bare; the optional title is quoted or parenthesized.
 */
function parseInlineImage(text: string, start: number): InlineImage | undefined {
  if (text[start] !== '!' || text[start + 1] !== '[') return undefined;
  const closeAlt = findClosingBracket(text, start + 2);
  if (closeAlt === -1 || text[closeAlt + 1] !== '(') return undefined;
  const alt = text.slice(start + 2, closeAlt);
  let cursor = closeAlt + 2;
  while (cursor < text.length && /\s/.test(text[cursor] ?? '')) cursor += 1;
  const destinationStart = cursor;
  let destination: string;
  if (text[cursor] === '<') {
    cursor += 1;
    while (cursor < text.length && text[cursor] !== '>' && text[cursor] !== '\n') {
      if (text[cursor] === '\\' && cursor + 1 < text.length) cursor += 2;
      else cursor += 1;
    }
    if (text[cursor] !== '>') return undefined;
    destination = text.slice(destinationStart, cursor + 1);
    cursor += 1;
  } else {
    let depth = 0;
    while (cursor < text.length) {
      const ch = text[cursor] ?? '';
      if (ch === '\\' && cursor + 1 < text.length) {
        cursor += 2;
        continue;
      }
      if (/\s/.test(ch)) break;
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        if (depth === 0) break;
        depth -= 1;
      }
      cursor += 1;
    }
    if (depth !== 0) return undefined;
    destination = text.slice(destinationStart, cursor);
  }
  if (destination === '') return undefined;
  const titleStart = cursor;
  while (cursor < text.length && /\s/.test(text[cursor] ?? '')) cursor += 1;
  const opener = text[cursor];
  if (cursor > titleStart && (opener === '"' || opener === "'" || opener === '(')) {
    const closer = opener === '(' ? ')' : opener;
    cursor += 1;
    while (cursor < text.length && text[cursor] !== closer) {
      if (text[cursor] === '\\' && cursor + 1 < text.length) cursor += 2;
      else cursor += 1;
    }
    if (text[cursor] !== closer) return undefined;
    cursor += 1;
  }
  while (cursor < text.length && /\s/.test(text[cursor] ?? '')) cursor += 1;
  if (text[cursor] !== ')') return undefined;
  return { end: cursor + 1, alt, destination };
}

/**
 * A chunk of prose with its inline images reduced to alt text and destination and its image reference labels collected:
 * inline `![alt](destination "title")`, full `![alt][label]`, collapsed `![alt][]` and shortcut `![label]`. Escaped
 * openers (an odd number of backslashes before `!`) are literal, the brackets of a full or collapsed reference must be
 * adjacent, and a shortcut image before a separate link (`![Map] [guide]`) is the image's own label only.
 */
function rewriteImages(chunk: string, labels: Set<string>): string {
  let out = '';
  let index = 0;
  while (index < chunk.length) {
    const ch = chunk[index] ?? '';
    if (ch !== '!' || escapedAt(chunk, index)) {
      out += ch;
      index += 1;
      continue;
    }
    const inline = parseInlineImage(chunk, index);
    if (inline !== undefined) {
      out += `![${inline.alt}](${inline.destination})`;
      index = inline.end;
      continue;
    }
    if (chunk[index + 1] === '[') {
      const closeAlt = findClosingBracket(chunk, index + 2);
      if (closeAlt !== -1) {
        const alt = chunk.slice(index + 2, closeAlt);
        let label: string | undefined;
        let end = closeAlt + 1;
        if (chunk[closeAlt + 1] === '[') {
          const closeLabel = findClosingBracket(chunk, closeAlt + 2);
          if (closeLabel !== -1) {
            const raw = chunk.slice(closeAlt + 2, closeLabel);
            label = raw.trim() === '' ? alt : raw;
            end = closeLabel + 1;
          }
        }
        if (label === undefined && chunk[closeAlt + 1] !== '(' && chunk[closeAlt + 1] !== '[') {
          label = alt;
        }
        if (label !== undefined) {
          if (label.trim() !== '') labels.add(normalizeLabel(label));
          out += chunk.slice(index, end);
          index = end;
          continue;
        }
      }
    }
    out += ch;
    index += 1;
  }
  return out;
}

/**
 * A body without image captions: an inline image keeps its alt text and destination and loses its title, and the
 * definition a reference-style image (`![alt][label]`) resolves to loses its title while its label and destination stay,
 * as do link definitions no image uses. Fenced code, inline code and escapes stay as written.
 */
function withoutCaptions(body: string): string {
  const lines = body.split(/\r?\n/);
  const fenced = fencedLines(lines);
  const labels = new Set<string>();
  const inline = lines.map((line, index) => {
    if (fenced[index] === true) return line;
    return outsideCodeSpans(line, (chunk) => rewriteImages(chunk, labels));
  });
  if (labels.size === 0) return inline.join('\n');
  return inline
    .map((line, index) => {
      if (fenced[index] === true) return line;
      return outsideCodeSpans(line, (chunk) => {
        const definition = REFERENCE_DEFINITION.exec(chunk);
        if (definition === null || definition[4] === undefined) return chunk;
        if (!labels.has(normalizeLabel(definition[2] ?? ''))) return chunk;
        return `${definition[1] ?? ''}${definition[3] ?? ''}`;
      });
    })
    .join('\n');
}

/**
 * The text of a body a limited goal counts (goals-progress §11): the body with the excluded parts removed.
 * - `footnotes`: every GFM footnote definition (a `[^label]:` line and its indented continuation blocks) and every
 *   `[^label]` marker outside code and escapes.
 * - `captions`: the caption of an inline or reference-style Markdown image — its title, with any placement suffix —
 *   leaving alt text, destination, definition labels and unrelated definitions.
 * - `references` and `appendix` leave out whole nodes, so they are read by {@link sectionLimitCount}, not here.
 */
export function limitBodyText(body: string, exclude: readonly LimitExclusion[]): string {
  let text = body;
  if (exclude.includes('footnotes')) text = withoutFootnotes(text);
  if (exclude.includes('captions')) text = withoutCaptions(text);
  return text;
}

/** Characters as the `chars` metric counts them (goals-progress §9.2): non-whitespace code points. */
function nonWhitespace(text: string): number {
  let count = 0;
  for (const character of text) if (!/\s/u.test(character)) count += 1;
  return count;
}

export interface SectionLimitOptions {
  /** Bodies that stand in for a document's stored body: the prose a call is about to write. */
  readonly replace?: ReadonlyMap<string, string>;
  /** Documents a read rule withholds, which a limit count must not read. */
  readonly skip?: ReadonlySet<string>;
  /** Refuse a section whose bodies are longer than this many characters, as a hook's prose cap does. */
  readonly cap?: number;
}

/** Whether a node carries one of the keyword exclusions (`references`, `appendix`). */
function excludedNode(node: TreeNode, names: ReadonlySet<string>): boolean {
  if (names.size === 0) return false;
  return node.keywords.some((keyword) => names.has(keyword.trim().toLowerCase()));
}

/**
 * The body-holding ids of a folder's or the manuscript root's subtree, in tree order, leaving out excluded nodes and
 * subtrees. A document and a dialogue container each hold a body; a folder is walked, and any other node holds none.
 */
function sectionDocuments(state: ProjectState, rootId: string, exclude: readonly LimitExclusion[]): string[] {
  const children = new Map<string, TreeNode[]>();
  for (const node of state.manifest.tree) {
    if (node.parentId === null) continue;
    const list = children.get(node.parentId) ?? [];
    list.push(node);
    children.set(node.parentId, list);
  }
  const names = new Set(exclude.filter((name) => name === 'references' || name === 'appendix'));
  const ids: string[] = [];
  const walk = (id: string): void => {
    for (const child of children.get(id) ?? []) {
      if (excludedNode(child, names)) continue;
      if (child.type === 'folder') walk(child.id);
      else if (state.documents.has(child.id)) ids.push(child.id);
    }
  };
  walk(rootId);
  return ids;
}

/**
 * A section's count for one limit (goals-progress §11): the subtree of `nodeId` in every metric the goals use, with the
 * exclusions applied and, optionally, the body a call would leave a document holding. A node that is not a folder (or the
 * manuscript root) counts 0.
 */
export function sectionLimitCount(
  state: ProjectState,
  nodeId: string,
  metric: LimitMetric,
  exclude: readonly LimitExclusion[] = [],
  options: SectionLimitOptions = {},
): number {
  const root = nodeById(state, nodeId);
  if (root === undefined || (root.type !== 'folder' && nodeId !== 'manuscript')) return 0;
  const exclusions = exclude.filter((name) => (LIMIT_EXCLUSIONS as readonly string[]).includes(name));
  let words = 0;
  let chars = 0;
  let read = 0;
  for (const id of sectionDocuments(state, nodeId, exclusions)) {
    if (options.skip?.has(id) === true) continue;
    const body = options.replace?.get(id) ?? getBody(state, id);
    read += body.length + 1;
    if (options.cap !== undefined && read > options.cap) throw new Error(`the text is over ${options.cap} characters`);
    const text = limitBodyText(body, exclusions);
    words += countBody(text).words;
    if (metric === 'chars') chars += nonWhitespace(text);
  }
  if (metric === 'pages') return words === 0 ? 0 : Math.ceil(words / LIMIT_WORDS_PER_PAGE);
  return metric === 'chars' ? chars : words;
}
