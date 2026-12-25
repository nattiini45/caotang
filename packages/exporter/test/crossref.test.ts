/**
 * Cross-references, numbered captions and lists of figures and tables — exporter.md §2.
 *
 * A label `{#kind:name}` numbers its construct in document order; a reference `@kind:name` resolves to the label's
 * display text in every prose format. DOCX numbers a caption with a SEQ field and writes the lists as `TOC \\c` fields;
 * the other formats write the number into the caption text. A reference no label answers is left as written and named
 * in the compile log. The Markdown of the fixture is pinned whole in `golden/crossrefs.md`.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate/browser';
import { MemoryArtifactFs, type ProjectState } from '@caotang/store';

import { boilerplateFor } from '../src/boilerplate.js';
import { resolveCrossReferences } from '../src/crossref.js';
import { createExporter, type ByteArtifacts, type ExporterService } from '../src/index.js';
import { parseProse } from '../src/prose.js';
import type { FlatBlock } from '../src/types.js';
import { COMPILED_AT, IDS, makeProject } from './fixture.js';
import { holdRecipe } from './rig.js';
import { ID_A, ID_B, pngFile, solidPng, urlOf } from './figure-fixtures.js';

const GOLDEN_MD = fileURLToPath(new URL('./golden/crossrefs.md', import.meta.url));

const LANDING_BODY = [
  '## Scope {#clause:scope}',
  '',
  'See @clause:scope and @fig:coast; the table is @tbl:votes. The lamp is @fig:lamp, and @fig:missing is not here.',
  '',
  `![map](${urlOf(pngFile(ID_A))} "The coast"){#fig:coast}`,
  '',
  'Table: Votes {#tbl:votes}',
  '',
  '| Seat | Count |',
  '| --- | --- |',
  '| North | 3 |',
].join('\n');

const STORM_BODY = `![lamp](${urlOf(pngFile(ID_B))} "The lamp"){#fig:lamp}\n\nBack to @clause:scope.`;

function project(): ProjectState {
  const state = makeProject();
  const landing = state.documents.get(IDS.landing);
  const storm = state.documents.get(IDS.storm);
  if (landing === undefined || storm === undefined) throw new Error('the fixture scenes are missing');
  landing.body = LANDING_BODY;
  storm.body = STORM_BODY;
  return state;
}

interface Rig {
  readonly state: ProjectState;
  readonly fs: MemoryArtifactFs;
  readonly exporter: ExporterService;
  readonly bytes: Map<string, Uint8Array>;
}

function rig(): Rig {
  const state = project();
  const fs = new MemoryArtifactFs();
  const bytes = new Map<string, Uint8Array>();
  const files: Readonly<Record<string, Uint8Array>> = {
    [`assets/${pngFile(ID_A)}`]: solidPng(40, 30),
    [`assets/${pngFile(ID_B)}`]: solidPng(20, 20),
  };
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
    metadata: () => ({ language: 'en', identifier: 'urn:uuid:00000000-0000-4000-8000-000000000440' }),
    readAsset: async (path) => files[path] ?? null,
  });
  return { state, fs, exporter, bytes };
}

async function compile(r: Rig, format: string): Promise<{ readonly text: string; readonly notes: readonly string[]; readonly docx?: Record<string, string> }> {
  holdRecipe(r.state, { name: 'Cross-references', includeRootIds: ['manuscript'], format });
  await r.exporter.ready();
  const job = r.exporter.commandPort().compile(r.state, { selection: { kind: 'manuscript' }, format, recipeName: 'Cross-references', at: COMPILED_AT });
  await r.exporter.settled(job.digest.jobId);
  const snapshot = r.fs.snapshot();
  const log = JSON.parse(snapshot['exports/compile-log.json'] ?? '[]') as Array<{ notes: string[]; output: string | null }>;
  const row = log.at(-1);
  if (row === undefined) throw new Error('the compile wrote no log row');
  if (format === 'docx' || format === 'epub') {
    const written = [...r.bytes.entries()].filter(([path]) => path.endsWith(`.${format}`)).at(-1);
    if (written === undefined) throw new Error(`the compile wrote no ${format} bytes`);
    const zip = unzipSync(written[1]);
    const entries: Record<string, string> = {};
    for (const [name, data] of Object.entries(zip)) if (/\.(xml|xhtml|opf|ncx)$/.test(name)) entries[name] = strFromU8(data);
    return { text: '', notes: row.notes, docx: entries };
  }
  const raw = snapshot[row.output ?? ''];
  return { text: typeof raw === 'string' ? raw : strFromU8(raw as unknown as Uint8Array), notes: row.notes };
}

describe('resolveCrossReferences — numbers and rewrite', () => {
  const words = boilerplateFor('en');
  const blocks: readonly FlatBlock[] = [
    { kind: 'chapter', title: 'One', level: 1, number: 14 },
    { kind: 'scene', docId: 'a', title: 'A', number: 1, body: LANDING_BODY },
    { kind: 'scene', docId: 'b', title: 'B', number: 2, body: STORM_BODY },
  ];

  it('numbers figures and tables in document order and a clause <chapter>.<n> within its chapter', () => {
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect([...result.plan.items.values()].map((item) => [item.name, item.display, item.title])).toEqual([
      ['clause:scope', 'Clause 14.1', 'Scope'],
      ['fig:coast', 'Figure 1', 'The coast'],
      ['tbl:votes', 'Table 1', 'Votes'],
      ['fig:lamp', 'Figure 2', 'The lamp'],
    ]);
    expect(result.plan.figures.entries).toEqual([
      { display: 'Figure 1', title: 'The coast' },
      { display: 'Figure 2', title: 'The lamp' },
    ]);
    expect(result.plan.tables.entries).toEqual([{ display: 'Table 1', title: 'Votes' }]);
    expect(result.plan.figures.heading).toBe('List of Figures');
    expect(result.plan.figures.field).toBe('Figure');
  });

  it('rewrites references and captions for a format that does not keep labels, and names a broken reference', () => {
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    const a = result.bodies.get('a') ?? '';
    expect(a).toContain('## 14.1 Scope\n');
    expect(a).not.toContain('{#');
    expect(a).toContain('See Clause 14.1 and Figure 1; the table is Table 1. The lamp is Figure 2, and @fig:missing is not here.');
    // The caption carries its number in the title slot, so every derived caption reads it.
    expect(a).toContain(`![map](${urlOf(pngFile(ID_A))} "Figure 1: The coast")`);
    expect(a).toContain('Table 1: Votes');
    expect(result.bodies.get('b')).toContain(`![lamp](${urlOf(pngFile(ID_B))} "Figure 2: The lamp")\n\nBack to Clause 14.1.`);
    expect(result.notes).toEqual(['cross-reference: "@fig:missing" in "A" names no label in this compile, so it is written as it stands']);
  });

  it('keeps the labels in the body for DOCX, whose renderer writes the SEQ fields, and still resolves every reference', () => {
    const result = resolveCrossReferences({ blocks, words, keepsLabels: true });
    const a = result.bodies.get('a') ?? '';
    expect(a).toContain('## 14.1 Scope');
    expect(a).toContain(`![map](${urlOf(pngFile(ID_A))} "The coast"){#fig:coast}`);
    expect(a).toContain('Table: Votes {#tbl:votes}');
    expect(a).toContain('See Clause 14.1 and Figure 1; the table is Table 1.');
  });

  it('leaves a body with no label and no reference byte for byte, and reports it unused', () => {
    const plain: readonly FlatBlock[] = [{ kind: 'scene', docId: 'p', title: 'P', number: 1, body: 'Nothing to point at.' }];
    const result = resolveCrossReferences({ blocks: plain, words, keepsLabels: false });
    expect(result.used).toBe(false);
    expect(result.bodies.size).toBe(0);
    expect(result.notes).toEqual([]);
  });

  it('numbers a clause in the local language and resets the clause count at each chapter', () => {
    const localized = resolveCrossReferences({
      blocks: [
        { kind: 'chapter', title: 'Eins', level: 1, number: 1 },
        { kind: 'scene', docId: 'a', title: 'A', number: 1, body: '## A {#sec:a}\n\n## B {#clause:b}' },
        { kind: 'chapter', title: 'Zwei', level: 1, number: 2 },
        { kind: 'scene', docId: 'b', title: 'B', number: 1, body: '## C {#clause:c}\n\nSee @clause:b and @sec:a.' },
      ],
      words: boilerplateFor('de'),
      keepsLabels: false,
    });
    expect([...localized.plan.items.values()].map((item) => item.display)).toEqual(['Abschnitt 1.1', 'Klausel 1.2', 'Klausel 2.1']);
    expect(localized.bodies.get('b')).toContain('See Klausel 1.2 and Abschnitt 1.1.');
  });
});

describe('parseProse — labels attach to their construct', () => {
  it('strips a figure label into the figure block and keeps a caption-less table label as the caption paragraph', () => {
    const parsed = parseProse(`![map](${urlOf(pngFile(ID_A))} "The coast"){#fig:coast}\n\nTable: Votes {#tbl:votes}\n\n| Seat | Count |\n| --- | --- |\n| North | 3 |`);
    expect(parsed.blocks[0]).toMatchObject({ kind: 'figure', label: 'fig:coast' });
    const caption = parsed.blocks[1];
    expect(caption).toMatchObject({ kind: 'paragraph', label: 'tbl:votes' });
    expect(caption?.kind === 'paragraph' ? caption.runs.map((run) => run.text).join('') : '').toBe('Votes');
    // The table's rows are still its words as paragraphs, as they always were.
    expect(parsed.blocks.length).toBeGreaterThan(2);
  });

  it('reads a labelled heading without printing its label', () => {
    const parsed = parseProse('## Scope {#clause:scope}');
    const heading = parsed.blocks[0];
    expect(heading?.kind === 'heading' ? heading.runs.map((run) => run.text).join('') : '').toBe('Scope');
  });
});

describe('a cross-referenced compile', () => {
  it('pins the Markdown of the fixture whole', async () => {
    const md = await compile(rig(), 'md');
    if (process.env.CAOTANG_UPDATE_GOLDEN === '1') writeFileSync(GOLDEN_MD, md.text);
    expect(md.text).toBe(readFileSync(GOLDEN_MD, 'utf8'));
    expect(md.notes).toContain('cross-reference: "@fig:missing" in "The Landing" names no label in this compile, so it is written as it stands');
  });

  it('writes the resolved number and the lists in the plain-text compile', async () => {
    const txt = await compile(rig(), 'txt');
    expect(txt.text).toContain('See Clause 1.1 and Figure 1; the table is Table 1. The lamp is Figure 2, and @fig:missing is not here.');
    expect(txt.text).toContain('[Picture: Figure 1: The coast]');
    expect(txt.text).toContain('Table 1: Votes');
    expect(txt.text).toContain('LIST OF FIGURES\n\nFigure 1: The coast\n\nFigure 2: The lamp');
    expect(txt.text).toContain('LIST OF TABLES\n\nTable 1: Votes');
  });

  it('numbers DOCX captions with SEQ fields and writes the lists as TOC \\c fields with cached entries', async () => {
    const docx = await compile(rig(), 'docx');
    const body = docx.docx?.['word/document.xml'] ?? '';
    const settings = docx.docx?.['word/settings.xml'] ?? '';
    expect(body).toContain('SEQ Figure \\* ARABIC');
    expect(body).toContain('SEQ Table \\* ARABIC');
    expect(body).toContain('TOC \\h \\z \\c &quot;Figure&quot;');
    expect(body).toContain('TOC \\h \\z \\c &quot;Table&quot;');
    expect(body).toContain('List of Figures');
    expect(body).toContain('Figure 1: The coast');
    expect(body).toContain('Figure 2: The lamp');
    expect(body).toContain('Table 1: Votes');
    expect(settings).toContain('<w:updateFields/>');
    // The labels themselves never reach the page.
    expect(body).not.toContain('{#fig:coast}');
    expect(body).not.toContain('{#tbl:votes}');
  });

  it('numbers the EPUB figcaption from the rewritten caption and writes the references resolved', async () => {
    const epub = await compile(rig(), 'epub');
    const chapters = Object.entries(epub.docx ?? {}).filter(([name]) => name.endsWith('.xhtml')).map(([, xml]) => xml).join('\n');
    // The rig runs no picture transcoder, so EPUB degrades each figure to its caption — which is where the number now stands.
    expect(chapters).toContain('<p>Figure 1: The coast</p>');
    expect(chapters).toContain('<p>Figure 2: The lamp</p>');
    expect(chapters).toContain('See Clause 1.1 and Figure 1; the table is Table 1.');
  });

  it('compiles a project with no label to the file it always did (no cross-reference plan, no lists)', async () => {
    const state = makeProject();
    const fs = new MemoryArtifactFs();
    const exporter = createExporter({ readState: () => state, artifacts: fs, clock: { now: () => COMPILED_AT } });
    holdRecipe(state, { name: 'Plain', includeRootIds: ['manuscript'], format: 'md' });
    await exporter.ready();
    const job = exporter.commandPort().compile(state, { selection: { kind: 'manuscript' }, format: 'md', recipeName: 'Plain', at: COMPILED_AT });
    await exporter.settled(job.digest.jobId);
    const snapshot = fs.snapshot();
    const log = JSON.parse(snapshot['exports/compile-log.json'] ?? '[]') as Array<{ output: string | null }>;
    const text = String(snapshot[log.at(-1)?.output ?? ''] ?? '');
    expect(text).not.toContain('List of Figures');
    expect(text).not.toContain('{#');
  });
});
