/**
 * The export seam for citations (csl.md §14, halls.md §8.1): a recipe that names a citation style turns the bodies' `[@key]` brackets
 * into rendered citations and writes a bibliography, and a key no source answers is named in the compile log rather than dropped.
 *
 * The style files are the shipped ones, read from the package the way a Node host reads them, so the test is the real APA style and not
 * a stand-in: a citation in the file is what APA itself produces.
 */

import { describe, expect, it } from 'vitest';
import { MemoryArtifactFs, type CodexEntry, type ExportRecipe as StoredRecipe, type ProjectState } from '@caotang/store';
import { citationStyleReaderInNode } from '@caotang/csl/node';
import { strFromU8, unzipSync } from 'fflate/browser';

import { createExporter, type ByteArtifacts, type ExporterService } from '../src/index.js';
import { COMPILED_AT, IDS, makeProject } from './fixture.js';

/** The scene the citation tests write into, so the prose around the bracket is a writer's own. */
const CITED = IDS.landing;

/** A source entry the codex holds, cited by the key `example2021`. */
function sourceEntry(overrides: Partial<CodexEntry> = {}): CodexEntry {
  return {
    id: 'c_EXAMPLE001',
    name: 'The Harbour and Its Keepers',
    aliases: [],
    type: 'source',
    description: '',
    includePolicy: 'always',
    caseSensitive: false,
    exclude: [],
    attachments: [],
    keywords: [],
    origin: 'manual',
    sources: [],
    citation: {
      bibliographyKey: 'example2021',
      type: 'book',
      authors: ['Ada Example'],
      year: 2021,
      publisher: 'Molehill Press',
    },
    ...overrides,
  };
}

interface Rig {
  readonly state: ProjectState;
  readonly fs: MemoryArtifactFs;
  readonly exporter: ExporterService;
  /** The metadata seam, so a test can give the project the identifier an EPUB needs. */
  readonly metadata: { identifier?: string; language?: string };
  /** The byte binding the DOCX and the EPUB are stored through, and what the compile wrote there. */
  readonly bytes: Map<string, Uint8Array>;
}

/** A project whose cited scene writes the given body, with the given sources in its codex. */
function rig(body: string, sources: readonly CodexEntry[]): Rig {
  const state = makeProject();
  const doc = state.documents.get(CITED);
  if (doc === undefined) throw new Error('the fixture has no cited scene');
  doc.body = body;
  state.manifest.codex = [...sources];
  const fs = new MemoryArtifactFs();
  const metadata: { identifier?: string; language?: string } = {};
  const bytes = new Map<string, Uint8Array>();
  const binding: ByteArtifacts = {
    writeBytes: async (path, data) => void bytes.set(path, data),
    removeBytes: async (path) => void bytes.delete(path),
    listFiles: async () => [...bytes.keys()].map((path: string) => path.slice('exports/'.length)),
  };
  const exporter = createExporter({
    readState: () => state,
    artifacts: fs,
    bytes: binding,
    clock: { now: () => COMPILED_AT },
    metadata: () => metadata,
    readCitationStyle: citationStyleReaderInNode(),
  });
  return { state, fs, exporter, metadata, bytes };
}

function holdRecipe(state: ProjectState, recipe: StoredRecipe): void {
  state.manifest.recipes = [...(state.manifest.recipes ?? []).filter((held) => held.name !== recipe.name), recipe];
}

/** Compiles one recipe to one format through the bus, and returns the artifact's text and the log row. */
async function compile(r: Rig, format: string, citationStyle?: string): Promise<{ readonly text: string; readonly notes: readonly string[] }> {
  holdRecipe(r.state, {
    name: 'Citations',
    includeRootIds: ['manuscript'],
    format,
    ...(citationStyle === undefined ? {} : { options: { citationStyle: citationStyle as NonNullable<StoredRecipe['options']>['citationStyle'] } }),
  });
  await r.exporter.ready();
  const job = r.exporter.commandPort().compile(r.state, {
    selection: { kind: 'manuscript' },
    format,
    recipeName: 'Citations',
    at: COMPILED_AT,
  });
  await r.exporter.settled(job.digest.jobId);
  const files = r.fs.snapshot();
  const log = JSON.parse(files['exports/compile-log.json'] ?? '[]') as Array<{ notes: string[]; output: string | null }>;
  const row = log.at(-1);
  if (row === undefined) throw new Error('the compile wrote no log row');
  const text = files[row.output ?? ''] ?? '';
  return { text: typeof text === 'string' ? text : strFromU8(text as unknown as Uint8Array), notes: row.notes };
}

/** The bytes of the one artifact the compile wrote with the given extension, from the byte binding. */
function artifactBytes(r: Rig, extension: string): Uint8Array {
  const found = [...r.bytes.entries()].filter(([path]) => path.endsWith(extension)).at(-1);
  if (found === undefined) throw new Error(`the compile wrote no ${extension} file`);
  return found[1];
}

describe('a prose compile renders the bodies’ citation keys', () => {
  it('writes the rendered citation in place of the bracket, and the bibliography at the end', async () => {
    const r = rig('The harbour was late, as always [@example2021].', [sourceEntry()]);
    const { text, notes } = await compile(r, 'md', 'apa');
    // APA's in-text form is the author and the year in parentheses; the bracket is gone.
    expect(text).toContain('The harbour was late, as always (Example, 2021).');
    expect(text).not.toContain('[@');
    // The bibliography is a heading of its own and the entry under it, italicising the title as APA does.
    expect(text).toContain('# Bibliography');
    expect(text).toMatch(/Example, A\. \(\d{4}\)\. \*The Harbour and Its Keepers\*/);
    // APA asks for three options this build does not apply, and every one of them is named rather than approximated silently.
    const citationNotes = notes.filter((note) => note.startsWith('citation: '));
    expect(citationNotes.length).toBeGreaterThan(0);
    for (const note of citationNotes) expect(note).toContain('the APA style asks for');
  });

  it('names a locator the writer typed after the key, in the style’s own words', async () => {
    const r = rig('A claim about one page [@example2021, p. 42].', [sourceEntry()]);
    const { text } = await compile(r, 'md', 'apa');
    expect(text).toContain('(Example, 2021, p. 42)');
  });

  it('leaves every body byte alone when the recipe names no style', async () => {
    const r = rig('The harbour was late, as always [@example2021].', [sourceEntry()]);
    const { text } = await compile(r, 'md');
    expect(text).toContain('[@example2021]');
    expect(text).not.toContain('Bibliography');
  });

  it('names a key no source answers in the compile log, and writes the rest of the chapter', async () => {
    const r = rig('One claim [@example2021] and another [@nobody2019].', [sourceEntry()]);
    const { text, notes } = await compile(r, 'md', 'apa');
    expect(text).toContain('(Example, 2021)');
    // The unresolved bracket is left as the writer wrote it, so nothing silently disappears from the thesis.
    expect(text).toContain('[@nobody2019]');
    expect(notes.some((note) => note.startsWith('citation key not found: "nobody2019"'))).toBe(true);
    expect(notes.some((note) => note.includes(CITED))).toBe(true);
  });

  it('renders a note style as footnote markers with their definitions, which the prose pipeline reads back', async () => {
    const r = rig('A claim worth a footnote [@example2021].', [sourceEntry()]);
    const { text } = await compile(r, 'md', 'chicago-notes-bibliography');
    expect(text).toMatch(/\[\^csl-1\]/);
    expect(text).toMatch(/\[\^csl-1\]: .*Example/);
  });

  it('writes the citations into the DOCX, with the bibliography as its own heading', async () => {
    const r = rig('The harbour was late, as always [@example2021].', [sourceEntry()]);
    await compile(r, 'docx', 'apa');
    // The DOCX is a ZIP of XML: the document part carries the rendered citation and the bibliography's heading.
    const unzipped = unzipSync(artifactBytes(r, '.docx'));
    const document = strFromU8(unzipped['word/document.xml'] ?? new Uint8Array());
    expect(document).toContain('Example');
    expect(document).toContain('Bibliography');
  });

  it('writes the bibliography as a section of the EPUB', async () => {
    const r = rig('The harbour was late, as always [@example2021].', [sourceEntry()]);
    r.metadata.identifier = 'urn:uuid:3f2a9c1e-8b4d-4a5e-9c7f-2d1e0a9b8c7d';
    await compile(r, 'epub', 'apa');
    const unzipped = unzipSync(artifactBytes(r, '.epub'));
    const names = Object.keys(unzipped).filter((name) => name.startsWith('OEBPS/chapter-'));
    const bodies = names.map((name) => strFromU8(unzipped[name] ?? new Uint8Array()));
    expect(bodies.some((body) => body.includes('Bibliography'))).toBe(true);
    expect(bodies.some((body) => body.includes('Example'))).toBe(true);
  });

  it('writes the bibliography into the prose PDF', async () => {
    const r = rig('The harbour was late, as always [@example2021].', [sourceEntry()]);
    await compile(r, 'prose-pdf', 'apa');
    const pdf = Buffer.from(artifactBytes(r, '.pdf')).toString('latin1');
    // A line is drawn a word at a time and a bracket is escaped in the content stream, so the heading and the entry are found
    // as the words that carry no bracket.
    expect(pdf).toContain('(BIBLIOGRAPHY)');
    expect(pdf).toContain('(Example, A.');
    expect(pdf).toContain('The Harbour and Its Keepers.');
    expect(pdf).toContain('Molehill)');
    expect(pdf).toContain('(Press.)');
  });

  it('gives a citation that follows another its own parentheses, and keeps its author suppressed when the writer says so', async () => {
    const r = rig('One claim [@example2021] and another [@example2021]. A third [-@example2021].', [sourceEntry()]);
    const { text } = await compile(r, 'md', 'apa');
    // One bracket per citation, so no two marks share a cluster: each renders its own parentheses rather than joining the last.
    expect(text).toContain('One claim (Example, 2021) and another (Example, 2021).');
    // `[-@key]` suppresses the author, so only the year stands.
    expect(text).toContain('A third (2021).');
  });

  it('renders a body whose only citation suppresses the author, so the pre-check reads every bracket form', async () => {
    // The plan decides whether a compile loads the engine from this pre-check, so a body that writes only `[-@key]` must count as
    // citing: gating on the literal `[@` left it unrendered, with no bibliography entry and no note (csl.md §14).
    const r = rig('A third [-@example2021].', [sourceEntry()]);
    const { text } = await compile(r, 'md', 'apa');
    expect(text).toContain('A third (2021).');
    expect(text).toContain('The Harbour and Its Keepers');
  });

  it('says which of a style’s options it did not apply, instead of rendering them almost right', async () => {
    // The engine applies CSL 1.0.2's disambiguation and collapse rules and names the options it does not (csl.md §12); a style that
    // asks for one gets the rendered citation plus a line in the compile log, never a silently different form.
    const r = rig('A claim [@example2021].', [sourceEntry()]);
    const { text, notes } = await compile(r, 'md', 'apa');
    expect(text).toContain('(Example, 2021)');
    expect(notes.some((note) => note.startsWith('citation: the APA style asks for disambiguate-add-names'))).toBe(true);
  });
});
