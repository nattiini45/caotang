/**
 * Codex redundancy-file codec — [codex.md §3](docs/architecture/codex.md): `codex/<id>.md` is YAML front matter plus the
 * `description` as its Markdown body, written on every entry save, so a recovery pass has a second copy of every entry.
 *
 * The front-matter parser is the document file's (frontmatter.ts); only the interpretation of the fields lives here.
 */

import { emitFlowSequence, emitScalar, parseFrontMatterFields, FrontMatterError } from './frontmatter.js';
import { isCodexDetailObject } from '@caotang/bus';
import { isRecord } from '@caotang/ids';
import { jsonValueProblem } from './json-value.js';
import type { CodexCitation, CodexIncludePolicy, CodexSource } from './manifest.js';
// §2's coercions live in one module, and the manifest path (validate-codex.ts) calls the same ones.
import {
  CODEX_INCLUDE_POLICIES,
  CODEX_ORIGINS,
  citationOffsetProblem,
  coerceIncludePolicy,
  coerceOrigin,
  coerceType,
  type CodexOrigin,
} from './codex-fields.js';
import { CODEX_DIR } from './paths.js';
import { composeFile, fenceLineEnding, readBody } from './file-body.js';

export interface CodexFrontMatter {
  id: string;
  name: string;
  type: string;
  includePolicy: CodexIncludePolicy;
  caseSensitive: boolean;
  aliases: string[];
  exclude: string[];
  attachments: string[];
  keywords: string[];
  /** video-prompt-pack.md §3: the entry's visual reference asset ids. Absent reads as none, and the key is written only when there are some. */
  visualRefs?: string[];
  /** halls.md §4.3, csl.md §14: a `source` entry's bibliography line. Absent reads as none, and the key is written only when there is one. */
  citation?: CodexCitation;
  details?: Record<string, unknown>;
  references?: unknown[];
  relations?: unknown[];
  /**
   * codex.md §10 K4: the entry's provenance. The writer always passes it; a file
   * written before K4 has no key, and the reader reads that absence as `'manual'`
   * (project-format §2), so the field is optional here only for those files.
   */
  origin?: CodexOrigin;
  /**
   * codex.md §10 K4: the citations behind the entry (codex.md §2's `EntrySource`).
   * Written only when there are some, and absent reads as none.
   */
  sources?: CodexSource[];
}

export interface ParsedCodexFile {
  /** What the file held. `origin` and `sources` are always set on a parsed file. */
  frontMatter: CodexFrontMatter & { origin: CodexOrigin; sources: CodexSource[] };
  /** The entry description — the AI-facing payload, Markdown, verbatim. */
  description: string;
  /**
   * One line per value a closed enum changed on the way in, worded as the manifest
   * path words the same coercion (codex.md §2). Empty for a clean file. The codec
   * has no notice channel, so the load that reads the file raises these.
   */
  coercions: string[];
}

/**
 * codex.md §3's key order, then codex.md §10 K4's two provenance keys. The front
 * matter is a fixed-order contract like the manifest's.
 */
const KEY_ORDER = [
  'id',
  'name',
  'type',
  'includePolicy',
  'caseSensitive',
  'aliases',
  'exclude',
  'attachments',
  'keywords',
  'visualRefs',
  'citation',
  'origin',
  'sources',
  'details',
  'references',
  'relations',
] as const;

const FENCE_RE = /^---[ \t]*\r?\n/;

/**
 * Split a `codex/<id>.md` file into its front matter and description. The body is sliced by offset, as a document's is, so the
 * description's own line endings and trailing whitespace survive.
 */
export function parseCodexFile(raw: string): ParsedCodexFile {
  const openMatch = raw.match(FENCE_RE);
  if (!openMatch) {
    throw new FrontMatterError('codex entry does not start with a `---` front matter fence');
  }
  const rest = raw.slice(openMatch[0].length);
  const closing = /^---[ \t]*(?:\r?\n|$)/m;
  closing.lastIndex = rest.length;
  const closingMatch = closing.exec(rest);
  if (!closingMatch) {
    throw new FrontMatterError('codex entry has no closing `---` front matter fence');
  }

  const fields = parseFrontMatterFields(rest.slice(0, closingMatch.index));
  // The envelope is the same one a document body is written in (file-body.ts).
  const body = readBody(rest.slice(closingMatch.index + closingMatch[0].length), fenceLineEnding(openMatch[0]));

  if (!fields.has('id')) throw new FrontMatterError('codex entry front matter has no `id`');
  if (!fields.has('name')) throw new FrontMatterError('codex entry front matter has no `name`');

  const scalar = (key: string): string | null | undefined => fields.get(key)?.scalar;
  const list = (key: string): string[] => fields.get(key)?.inline ?? [];

  const rawPolicy = scalar('includePolicy');
  const policy = coerceIncludePolicy(rawPolicy);
  const coercions: string[] = [];
  if (policy.coerced) {
    const shown = rawPolicy === undefined ? 'missing' : JSON.stringify(rawPolicy);
    coercions.push(
      `front matter includePolicy ${shown} is not a codex policy; read as "${policy.value}" (valid: ${CODEX_INCLUDE_POLICIES.join(', ')})`,
    );
  }

  // codex.md §10 K4: an absent key is a pre-K4 file, 'manual' by default and not noted; a key that is not an origin is coerced and noted.
  const rawOrigin = scalar('origin');
  let origin: CodexOrigin = 'manual';
  if (rawOrigin !== undefined && rawOrigin !== null) {
    const coerced = coerceOrigin(rawOrigin);
    origin = coerced.value;
    if (coerced.coerced) {
      coercions.push(
        `front matter origin ${JSON.stringify(rawOrigin)} is not a codex origin; read as "${coerced.value}" (valid: ${CODEX_ORIGINS.join(', ')})`,
      );
    }
  }
  const sources = parseSources(scalar('sources'), coercions);
  // `details`, `citation`, `references` and `relations` are each one JSON value in a quoted scalar: a field the file holds and this
  // build cannot read is said and not recovered.
  const jsonField = <T>(name: string, accept: (value: unknown) => boolean, lost: string): T | undefined => {
    if (!fields.has(name)) return undefined;
    let value: T | undefined;
    try {
      const parsed: unknown = JSON.parse(scalar(name) ?? 'null');
      if (accept(parsed) && jsonValueProblem(parsed, name) === undefined) value = parsed as T;
    } catch {
      value = undefined;
    }
    if (value === undefined) coercions.push(`front matter ${name} must be a JSON ${lost}`);
    return value;
  };
  const details = jsonField<Record<string, unknown>>('details', isCodexDetailObject, 'object; details was not recovered');
  const citation = jsonField<CodexCitation>('citation', isRecord, 'object; citation was not recovered');
  const references = jsonField<unknown[]>('references', Array.isArray, 'list; references were not recovered');
  const relations = jsonField<unknown[]>('relations', Array.isArray, 'list; entry relations were not recovered');

  return {
    frontMatter: {
      id: scalar('id') ?? '',
      name: scalar('name') ?? '',
      type: coerceType(scalar('type')).value,
      includePolicy: policy.value,
      caseSensitive: scalar('caseSensitive') === 'true',
      aliases: list('aliases'),
      exclude: list('exclude'),
      attachments: list('attachments'),
      keywords: list('keywords'),
      // Present only when the file names some, so a file written before visual references reads with the key absent.
      ...(fields.has('visualRefs') ? { visualRefs: list('visualRefs') } : {}),
      ...(citation === undefined ? {} : { citation }),
      ...(details === undefined ? {} : { details }),
      ...(references === undefined ? {} : { references }),
      ...(relations === undefined ? {} : { relations }),
      origin,
      sources,
    },
    description: body,
    coercions,
  };
}

/**
 * The `sources` key's citations: a JSON list in one double-quoted scalar, since the shared front-matter subset has no nesting.
 * An absent key or `[]` reads as none. A malformed citation is dropped with a note; the entry still loads (codex.md §2).
 */
function parseSources(raw: string | null | undefined, coercions: string[]): CodexSource[] {
  if (raw === undefined || raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    coercions.push('front matter sources is not a JSON list of citations; citations dropped');
    return [];
  }
  if (!Array.isArray(parsed)) {
    coercions.push('front matter sources is not a list of citations; citations dropped');
    return [];
  }
  const kept: CodexSource[] = [];
  parsed.forEach((item: unknown, i: number) => {
    const where = `front matter sources[${i}]`;
    if (!isRecord(item)) {
      coercions.push(`${where} is not an object; citation dropped`);
      return;
    }
    const candidate = item;
    const docId = candidate['docId'];
    const quote = candidate['quote'];
    if (typeof docId !== 'string' || docId === '') {
      coercions.push(`${where} needs a docId; citation dropped`);
      return;
    }
    if (typeof quote !== 'string') {
      coercions.push(`${where} needs a quote; citation dropped`);
      return;
    }
    const problem = citationOffsetProblem(candidate);
    if (problem !== undefined) {
      coercions.push(`${where} ${problem}; citation dropped`);
      return;
    }
    // Built field by field, so an unknown key is not carried and an absent optional stays absent; citationOffsetProblem typed the rest.
    const citation: CodexSource = { docId, quote };
    const { from, to, extractedAt } = candidate;
    if (from !== undefined) citation.from = from as number;
    if (to !== undefined) citation.to = to as number;
    if (extractedAt !== undefined) citation.extractedAt = extractedAt as string;
    kept.push(citation);
  });
  return kept;
}

export interface SerializeCodexOptions {
  /** Line ending for the fence block; the description is never touched. */
  newline?: '\n' | '\r\n';
}

/** Render the fenced front matter block, in codex.md §3's key order, then K4's keys. */
export function formatCodexFrontMatter(fm: CodexFrontMatter): string {
  const values: Partial<Record<(typeof KEY_ORDER)[number], string>> = {
    id: emitScalar(fm.id),
    name: emitScalar(fm.name),
    type: emitScalar(fm.type),
    includePolicy: emitScalar(fm.includePolicy),
    caseSensitive: emitScalar(fm.caseSensitive),
    aliases: emitFlowSequence(fm.aliases),
    exclude: emitFlowSequence(fm.exclude),
    attachments: emitFlowSequence(fm.attachments),
    keywords: emitFlowSequence(fm.keywords),
  };
  // Sources only when there are some, so a manual entry with no citations keeps the file it had before K4.
  if (fm.origin !== undefined) values.origin = emitScalar(fm.origin);
  if (fm.sources !== undefined && fm.sources.length > 0) values.sources = JSON.stringify(JSON.stringify(fm.sources));
  if (fm.visualRefs !== undefined && fm.visualRefs.length > 0) values.visualRefs = emitFlowSequence(fm.visualRefs);
  if (fm.citation !== undefined && Object.keys(fm.citation).length > 0) values.citation = JSON.stringify(JSON.stringify(fm.citation));
  if (fm.details !== undefined) values.details = JSON.stringify(JSON.stringify(fm.details));
  if (fm.references !== undefined && fm.references.length > 0) values.references = JSON.stringify(JSON.stringify(fm.references));
  if (fm.relations !== undefined && fm.relations.length > 0) values.relations = JSON.stringify(JSON.stringify(fm.relations));
  const lines = KEY_ORDER.flatMap((key) => {
    const value = values[key];
    return value === undefined ? [] : [`${key}: ${value}`];
  });
  return `---\n${lines.join('\n')}\n---\n`;
}

export function serializeCodexFile(
  frontMatter: CodexFrontMatter,
  description: string,
  options: SerializeCodexOptions = {},
): string {
  const nl = options.newline ?? '\n';
  const block = formatCodexFrontMatter(frontMatter).replace(/\n/g, nl);
  return composeFile(block, description, nl);
}

export function codexFile(id: string): string {
  return `${CODEX_DIR}/${id}.md`;
}

export { FrontMatterError };
