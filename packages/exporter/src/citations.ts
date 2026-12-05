/**
 * The export seam's prose side (csl.md §14, halls.md §8.1): what a compile does with the recipe's `citationStyle`, and where the
 * bodies' `[@key]` brackets become rendered citations and a bibliography.
 *
 * The split is the pipeline's. The plan is synchronous and knows nothing about CSL, so it records the style the recipe named and
 * the source entries the codex holds; the render is async, loads the style and its locale files through the host's reader once,
 * and hands every scene body back rewritten. A scene whose body has no citation keeps its exact bytes, so a project that never
 * writes `[@` compiles to the file it always did.
 *
 * Nothing here refuses a compile. A style the host cannot read, a body whose citation names no source, and a style option the
 * engine does not apply are all said in the compile log's notes, which is the one place a compile explains itself, and the
 * export still writes — a writer who has typed `[@key]` into a thesis must get the rest of the chapter.
 */

import type { ProjectState } from '@caotang/store';
import type { CodexEntry } from '@caotang/store';
import type { CitationSource, MissingCitation, RenderedCitations, StyleFileReader } from '@caotang/csl';

import type { FlatBlock } from './types.js';
import type { RenderInput } from './render-input.js';
import { bibliographyHeading, type Boilerplate } from './boilerplate.js';

/**
 * The prose formats a citation style reaches. The screenplay's Fountain, the tables and the media formats have no place for one, and
 * neither has `html`: that path writes one file per document, and a bibliography belongs to the book rather than to one article.
 */
export const CITATION_FORMATS: readonly string[] = Object.freeze(['md', 'txt', 'docx', 'epub', 'prose-pdf']);

/** Whether a format renders citations. */
export function readsCitations(format: string): boolean {
  return CITATION_FORMATS.includes(format);
}

/**
 * The sources a project's codex holds: every `source` entry, with the citation fields it carries as a CSL item. An entry of
 * another type is not a source, and an entry with no `bibliographyKey` is a bibliography line nothing cites by key.
 */
export function citationSourcesOf(state: ProjectState): CitationSource[] {
  const out: CitationSource[] = [];
  for (const entry of state.manifest.codex ?? []) {
    if (entry.type !== 'source') continue;
    out.push(citationSourceOf(entry));
  }
  return out;
}

function citationSourceOf(entry: CodexEntry): CitationSource {
  const citation = entry.citation;
  return {
    entryId: entry.id,
    name: entry.name,
    ...(citation?.bibliographyKey === undefined ? {} : { bibliographyKey: citation.bibliographyKey.trim() }),
    ...(citation?.type === undefined ? {} : { type: citation.type }),
    ...(citation?.authors === undefined ? {} : { authors: citation.authors }),
    ...(citation?.year === undefined ? {} : { year: citation.year }),
    title: citation?.title ?? entry.name,
    ...(citation?.publisher === undefined ? {} : { publisher: citation.publisher }),
  };
}

/**
 * A body that writes a citation at all: `[@key]`, and every other form the bracket takes, `[-@key]` (an author suppressed),
 * `[@see @key]` (a prefix) and `[@key, p. 12]` (a locator). Anchored on the `@` the key follows, because a bracket the writer
 * meant as prose holds no `@`.
 */
const CITES = /\[(?:[^@\n]*?)@[A-Za-z0-9_:.#$%&+?<>~/-]/u;

/**
 * Whether any body of a compile writes a citation. Read by the plan, so a compile whose bodies hold none never loads the style
 * set at all — and the `csl` chunk stays unfetched.
 */
export function writesCitations(blocks: readonly FlatBlock[]): boolean {
  return blocks.some((block) => block.kind === 'scene' && CITES.test(block.body));
}

/** What the plan keeps for the render: the style the recipe named, the sources the project holds and the project's language. */
export interface CitationPlan {
  readonly styleId: string;
  readonly sources: readonly CitationSource[];
  /** The project language, a BCP 47 tag, which the citations render in when the build ships its terms. */
  readonly language?: string;
}

/** The plan half: what a compile with a citation style needs, or nothing when it names none. */
export function citationPlanOf(
  state: ProjectState,
  styleId: string | undefined,
  blocks: readonly FlatBlock[],
  language?: string,
): CitationPlan | undefined {
  if (styleId === undefined || !writesCitations(blocks)) return undefined;
  const tag = language?.trim() ?? '';
  return { styleId, sources: citationSourcesOf(state), ...(tag === '' ? {} : { language: tag }) };
}

/** A body's rewritten text: the citations rendered in, and whether anything changed. */
export interface RewrittenScene {
  readonly body: string;
  readonly changed: boolean;
}

/**
 * Everything one compile's citations produced, once. The render computes it before any renderer runs, because the note markers a
 * note style writes are footnote definitions the prose pipeline reads back, and every format must see the same bodies.
 */
export interface RenderedCompileCitations {
  /** Each scene's body, rewritten; a scene the map does not hold is written as it stands. */
  readonly bodies: ReadonlyMap<string, string>;
  /** The bibliography as Markdown paragraphs, in the style's order. Empty when nothing was cited. */
  readonly bibliography: string;
  /** The notes the compile log carries: the missing keys, the style's inapplicable options, and a locale it fell back from. */
  readonly notes: readonly string[];
}

/** How the citation render is asked for: the plan, the host's file reader, and the project language. */
export interface CitationRenderRequest {
  readonly plan: CitationPlan;
  readonly read: StyleFileReader;
  /** The first number a note-style citation's footnote marker takes, so a compile's markers read `1`, `2`, … through the book. */
  readonly firstNote: number;
}

/**
 * Resolve and render every body's citations, then write them back. One style load and one locale load per compile, and the
 * bodies of one compile share a cluster sequence, so a note style numbers its notes through the book rather than per scene.
 */
export async function renderCompileCitations(
  blocks: readonly FlatBlock[],
  request: CitationRenderRequest,
): Promise<RenderedCompileCitations> {
  // The engine is a chunk of its own (csl.md §14), so it is imported here rather than at the top of this module: a compile whose
  // recipe names no citation style reaches this function and never runs this line, so such a project fetches no engine at all.
  const { bibliographyMarkdown, loadCitationStyle, loadLocaleSources, renderBodyCitations, resolveBodies, rewriteBody, sourceIndex } =
    await import('@caotang/csl');
  const notes: string[] = [];
  const loaded = await loadCitationStyle(request.plan.styleId, request.read);
  if (!loaded.ok) {
    for (const refusal of loaded.refusals) notes.push(`citation: ${refusal.message}`);
    return { bodies: new Map(), bibliography: '', notes };
  }
  const index = sourceIndex(request.plan.sources);
  for (const refusal of index.refusals) notes.push(`citation: ${refusal.message}`);
  for (const key of index.duplicateKeys) {
    notes.push(`citation: more than one source entry answers to the key "${key}", so the first one in the codex is the line every citation of it renders`);
  }
  const scenes = blocks.filter((block): block is Extract<FlatBlock, { kind: 'scene' }> => block.kind === 'scene' && CITES.test(block.body));
  const bodies = scenes.map((block) => ({ docId: block.docId, body: block.body }));
  const resolved = resolveBodies(bodies, index);
  const locales = await loadLocaleSources(request.read);
  const rendered = renderBodyCitations(resolved, {
    style: loaded.style,
    locales,
    ...(request.plan.language === undefined ? {} : { locale: request.plan.language }),
  });
  notes.push(...citationNotes(rendered, loaded.citation.title, request.plan.language));
  const noteMode = loaded.style.class === 'note';
  const byDoc = new Map<string, RenderedCitations['citations'][number][]>();
  for (const citation of rendered.citations) {
    const list = byDoc.get(citation.docId) ?? [];
    list.push(citation);
    byDoc.set(citation.docId, list);
  }
  const rewritten = new Map<string, string>();
  let note = request.firstNote;
  for (const scene of scenes) {
    const citations = byDoc.get(scene.docId);
    if (citations === undefined) continue;
    const result = rewriteBody(scene.body, citations, { noteMode, firstNote: note });
    note += result.notes.length;
    rewritten.set(scene.docId, result.body);
  }
  return { bodies: rewritten, bibliography: bibliographyMarkdown(rendered.bibliography), notes };
}

/** What a citation render has to say, in the compile log's words: every key that resolved to nothing, and every option unapplied. */
function citationNotes(rendered: RenderedCitations, styleTitle: string, language: string | undefined): string[] {
  const notes: string[] = [];
  for (const missing of rendered.missing) notes.push(missingCitationNote(missing));
  for (const option of rendered.unsupported) {
    notes.push(`citation: the ${styleTitle} style asks for ${option}, which this build does not apply, so the citations and the bibliography are rendered without it`);
  }
  if (rendered.fellBack && language !== undefined && language.trim() !== '') {
    notes.push(`citation: this build has no ${language} terms for the ${styleTitle} style, so its citations are written in en-US`);
  }
  return notes;
}

/** One unresolved key, in the writer's words: which key, which document, and the two things that make a key resolve. */
export function missingCitationNote(missing: MissingCitation): string {
  return `citation key not found: "${missing.key}" in ${missing.docId} — a citation key resolves against a codex entry of type source whose bibliography key is exactly that`;
}

/** The heading this compile writes over its bibliography, in the project's language (i18n.md §7.1). */
export function bibliographyHeadingFor(boilerplate: Boilerplate): string {
  return bibliographyHeading(boilerplate);
}

/** The bibliography a compile appends: its heading and its entries as Markdown paragraphs. */
export interface BibliographyBlock {
  readonly heading: string;
  readonly markdown: string;
}

/**
 * The render input with every cited body rewritten and, when the compile cited anything, the bibliography the formats append. The
 * body bytes of an uncited scene are untouched, so a project whose recipe names no style compiles to the file it always did.
 */
export function rewriteInputBlocks(input: RenderInput, bodies: ReadonlyMap<string, string>, bibliography?: BibliographyBlock): RenderInput {
  const blocks =
    bodies.size === 0
      ? input.blocks
      : input.blocks.map((block) => (block.kind === 'scene' && bodies.has(block.docId) ? { ...block, body: bodies.get(block.docId) ?? block.body } : block));
  return {
    ...input,
    blocks,
    ...(bibliography === undefined ? {} : { bibliography }),
  };
}
