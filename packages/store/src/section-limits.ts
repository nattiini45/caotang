/**
 * Section limits — what a goal with exclusions counts — [goals-progress.md §11](docs/architecture/goals-progress.md).
 *
 * A section limit is a project goal attached to a folder or the manuscript root that can leave parts of the section out of
 * its count: footnote definitions and markers, image captions, and descendant nodes carrying the keyword `references` or
 * `appendix`. The counted text is only read here; no function writes anything, and the same rule serves a goal's progress
 * and the hooks `words` check's enforcement.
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
const FOOTNOTE_MARKER = /\[\^[^\]\s]+\]/g;
const INDENTED = /^(?: {4}|\t)/;
const IMAGE = /!\[([^\]]*)\]\(\s*([^\s)]+)(?:\s+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\)))?\s*\)/g;

/**
 * The text of a body a limited goal counts (goals-progress §11): the body with the excluded parts removed.
 * - `footnotes`: every GFM footnote definition (a `[^label]:` line and its indented continuation blocks) and every
 *   `[^label]` marker.
 * - `captions`: the title of a Markdown image — its caption and placement suffix — leaving alt text and destination.
 * - `references` and `appendix` leave out whole nodes, so they are read by {@link sectionLimitCount}, not here.
 */
export function limitBodyText(body: string, exclude: readonly LimitExclusion[]): string {
  let text = body;
  if (exclude.includes('footnotes')) text = withoutFootnotes(text);
  if (exclude.includes('captions')) {
    text = text.replace(IMAGE, (_match: string, alt: string, destination: string) => `![${alt}](${destination})`);
  }
  return text;
}

/** A body without its footnote definitions and markers. */
function withoutFootnotes(body: string): string {
  const kept: string[] = [];
  let inDefinition = false;
  for (const line of body.split(/\r?\n/)) {
    if (FOOTNOTE_DEFINITION.test(line)) {
      inDefinition = true;
      continue;
    }
    if (inDefinition) {
      // A note continues over blank lines and lines indented four spaces; anything else ends it.
      if (line.trim() === '' || INDENTED.test(line)) continue;
      inDefinition = false;
    }
    kept.push(line);
  }
  return kept.join('\n').replace(FOOTNOTE_MARKER, ' ');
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

/** The document ids of a folder's or the manuscript root's subtree, in tree order, leaving out excluded nodes and subtrees. */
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
      if (child.type === 'document') ids.push(child.id);
      else walk(child.id);
    }
  };
  walk(rootId);
  return ids;
}

/**
 * A section's count for one limit (goals-progress §11): the subtree of `nodeId` in every metric the goals use, with the
 * exclusions applied and, optionally, a call's prose standing in for a document's stored body. A node that is not a
 * folder (or the manuscript root) counts 0.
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
