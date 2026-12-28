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
import { encodePlacementTitle } from '@caotang/pictures';

import { boilerplateFor } from '../src/boilerplate.js';
import { rewriteInputBlocks } from '../src/citations.js';
import { resolveCrossReferences } from '../src/crossref.js';
import { flatten } from '../src/flatten.js';
import { createExporter, type ByteArtifacts, type ExporterService } from '../src/index.js';
import { parseProse } from '../src/prose.js';
import { renderDocx } from '../src/render-docx.js';
import type { RenderInput } from '../src/render-input.js';
import { renderMarkdown, renderText } from '../src/render-text.js';
import { DEFAULT_TEMPLATE } from '../src/template.js';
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

function project(landingBody: string = LANDING_BODY): ProjectState {
  const state = makeProject();
  const landing = state.documents.get(IDS.landing);
  const storm = state.documents.get(IDS.storm);
  if (landing === undefined || storm === undefined) throw new Error('the fixture scenes are missing');
  landing.body = landingBody;
  storm.body = STORM_BODY;
  return state;
}

interface Rig {
  readonly state: ProjectState;
  readonly fs: MemoryArtifactFs;
  readonly exporter: ExporterService;
  readonly bytes: Map<string, Uint8Array>;
}

function rig(landingBody: string = LANDING_BODY): Rig {
  const state = project(landingBody);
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

describe('resolveCrossReferences — a reference in a caption, and an unattached marker', () => {
  const words = boilerplateFor('en');

  it('numbers a table whose caption holds a reference, and resolves it in the list title', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'chapter', title: 'One', level: 1, number: 1 },
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '## Scope {#clause:scope}\n\nTable: Votes for @clause:later {#tbl:votes}\n\n| A |\n| - |\n| 1 |\n\n## Later {#clause:later}',
      },
    ];
    const text = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect(text.bodies.get('a')).toContain('Table 1: Votes for Clause 1.2');
    expect(text.bodies.get('a')).not.toContain('{#tbl:votes}');
    expect(text.bodies.get('a')).not.toContain('@clause:later');
    expect(text.plan.tables.entries).toEqual([{ display: 'Table 1', title: 'Votes for Clause 1.2' }]);
    expect(text.plan.items.get('tbl:votes')?.title).toBe('Votes for Clause 1.2');
    const word = resolveCrossReferences({ blocks, words, keepsLabels: true });
    expect(word.plan.tables.entries).toEqual([{ display: 'Table 1', title: 'Votes for Clause 1.2' }]);
    expect(word.bodies.get('a')).toContain('Table: Votes for Clause 1.2 {#tbl:votes}');
  });

  it('leaves an unattached marker as text and does not number it', () => {
    const blocks: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: `Draft marker {#fig:missing} remains. See @fig:missing.\n\n![Map](${urlOf(pngFile(ID_A))} "Map"){#fig:map}`,
      },
    ];
    const text = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect([...text.plan.items.values()].map((item) => [item.name, item.display])).toEqual([['fig:map', 'Figure 1']]);
    expect(text.plan.figures.entries).toEqual([{ display: 'Figure 1', title: 'Map' }]);
    expect(text.bodies.get('a')).toContain('Draft marker {#fig:missing} remains. See @fig:missing.');
    expect(text.bodies.get('a')).toContain(`![Map](${urlOf(pngFile(ID_A))} "Figure 1: Map")`);
    expect(text.notes).toEqual(['cross-reference: "@fig:missing" in "A" names no label in this compile, so it is written as it stands']);
    const word = resolveCrossReferences({ blocks, words, keepsLabels: true });
    // DOCX keeps its labels and rewrites nothing here: the unattached marker is not a label, so no edit is made.
    expect(word.bodies.has('a')).toBe(false);
    expect(word.plan.figures.entries).toEqual([{ display: 'Figure 1', title: 'Map' }]);
  });
});

describe('resolveCrossReferences — references at a title start, an alt reference and non-prose regions', () => {
  const words = boilerplateFor('en');

  it('resolves a reference at the start of a caption title and of a heading title', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'chapter', title: 'One', level: 1, number: 1 },
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: [
          `![other](${urlOf(pngFile(ID_B))} "Other"){#fig:other}`,
          '',
          `![map](${urlOf(pngFile(ID_A))} "@fig:other"){#fig:map}`,
          '',
          '## @fig:other shows {#clause:scope}',
        ].join('\n'),
      },
    ];
    const text = resolveCrossReferences({ blocks, words, keepsLabels: false });
    const body = text.bodies.get('a') ?? '';
    expect(body).toContain('"Figure 2: Figure 1"');
    expect(body).toContain('## 1.1 Figure 1 shows');
    expect(body).not.toContain('@fig:other');
    const word = resolveCrossReferences({ blocks, words, keepsLabels: true });
    const kept = word.bodies.get('a') ?? '';
    expect(kept).toContain('"Figure 1"');
    expect(kept).toContain('## 1.1 Figure 1 shows');
    expect(kept).not.toContain('@fig:other');
  });

  it('resolves a reference inside the alt text of a title-less figure in the caption it writes', () => {
    const blocks: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: `![see @fig:lamp](${urlOf(pngFile(ID_A))}){#fig:coast}\n\n![lamp](${urlOf(pngFile(ID_B))} "Lamp"){#fig:lamp}`,
      },
    ];
    const text = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect(text.bodies.get('a')).toContain(`![see Figure 2](${urlOf(pngFile(ID_A))} "Figure 1: see Figure 2")`);
    expect(text.plan.figures.entries).toEqual([
      { display: 'Figure 1', title: 'see Figure 2' },
      { display: 'Figure 2', title: 'Lamp' },
    ]);
  });

  it('leaves indented code and HTML comments untouched, with no label and no reference', () => {
    const blocks: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: `Example:\n\n    see @fig:map\n\n<!-- ![map](${urlOf(pngFile(ID_A))} "Cap"){#fig:map} -->`,
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect(result.used).toBe(false);
    expect(result.bodies.size).toBe(0);
    expect(result.plan.items.size).toBe(0);
    expect(result.notes).toEqual([]);
  });
});

describe('resolveCrossReferences — a literal comment opener, pipe-led prose and an alt-text reference', () => {
  const words = boilerplateFor('en');

  it('keeps numbering and references after a literal HTML comment opener in inline code', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'chapter', title: 'One', level: 1, number: 1 },
      { kind: 'scene', docId: 'a', title: 'A', number: 1, body: 'Type `<!--` here.\n\n## Scope {#clause:scope}\n\nSee @clause:scope.' },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect(result.bodies.get('a')).toContain('## 1.1 Scope');
    expect(result.bodies.get('a')).toContain('See Clause 1.1.');
    expect(result.plan.items.get('clause:scope')?.display).toBe('Clause 1.1');
  });

  it('does not number a table caption above pipe-led prose that is not a table', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'scene', docId: 'a', title: 'A', number: 1, body: 'Table: Votes {#tbl:x}\n\n| pipe-led prose' },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect(result.used).toBe(false);
    expect(result.bodies.size).toBe(0);
    expect(result.plan.items.size).toBe(0);
  });

  it('resolves a reference that opens an image alt text and names a missing one', () => {
    const blocks: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: `![@fig:lamp](${urlOf(pngFile(ID_A))} "Lamp"){#fig:lamp}\n\n![@fig:absent](${urlOf(pngFile(ID_B))} "Gone"){#fig:gone}`,
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect(result.bodies.get('a')).toContain(`![Figure 1](${urlOf(pngFile(ID_A))} "Figure 1: Lamp")`);
    expect(result.bodies.get('a')).toContain(`![@fig:absent](${urlOf(pngFile(ID_B))} "Figure 2: Gone")`);
    expect(result.notes.some((note) => note.includes('"@fig:absent"'))).toBe(true);
  });

  it('keeps numbering and references after a literal fence example', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'chapter', title: 'One', level: 1, number: 1 },
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: 'Example:\n\n    ```\n\n## Scope {#clause:scope}\n\nSee @clause:scope.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect(result.bodies.get('a')).toContain('## 1.1 Scope');
    expect(result.bodies.get('a')).toContain('See Clause 1.1.');
    expect(result.plan.items.get('clause:scope')?.display).toBe('Clause 1.1');
  });

  it('numbers and resolves a labelled figure whose image is an https URL', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'scene', docId: 'a', title: 'A', number: 1, body: '![Map](https://example.org/map.png){#fig:map}\n\nSee @fig:map.' },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect([...result.plan.items.values()].map((item) => [item.name, item.display])).toEqual([['fig:map', 'Figure 1']]);
    expect(result.bodies.get('a')).toContain('"Figure 1: Map"');
    expect(result.bodies.get('a')).toContain('See Figure 1.');
  });

  it('captions and lists a labelled figure whose https destination holds parentheses', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'scene', docId: 'a', title: 'A', number: 1, body: '![Map](https://example.org/my(map).png){#fig:map}\n\nSee @fig:map.' },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect(result.plan.figures.entries).toEqual([{ display: 'Figure 1', title: 'Map' }]);
    expect(result.bodies.get('a')).toContain('![Map](https://example.org/my(map).png "Figure 1: Map")');
    expect(result.bodies.get('a')).toContain('See Figure 1.');
  });

  it('leaves a reference inside a quoted code fence as written while resolving the real one', () => {
    const blocks: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '> ~~~\n> @fig:inside\n> ~~~\n\n![Lamp](https://example.org/lamp.png "Lamp"){#fig:inside}\n\nSee @fig:inside.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    const body = result.bodies.get('a') ?? '';
    expect(body).toContain('> ~~~\n> @fig:inside\n> ~~~');
    expect(body).toContain('See Figure 1.');
    expect(result.notes).toEqual([]);
  });

  it('leaves an indented code sample after a heading as written and resolves the heading', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'chapter', title: 'One', level: 1, number: 1 },
      { kind: 'scene', docId: 'a', title: 'A', number: 1, body: '## Scope {#clause:scope}\n    See @clause:scope.' },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    const body = result.bodies.get('a') ?? '';
    expect(body).toContain('## 1.1 Scope');
    expect(body).toContain('    See @clause:scope.');
    expect(result.plan.items.get('clause:scope')?.display).toBe('Clause 1.1');
  });

  it('numbers and resolves after a fenced example written in a list item', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'chapter', title: 'One', level: 1, number: 1 },
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '- ~~~~\n  @clause:scope\n  ~~~~\n\n## Scope {#clause:scope}\n\nSee @clause:scope.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    const body = result.bodies.get('a') ?? '';
    expect(body).toContain('- ~~~~\n  @clause:scope\n  ~~~~');
    expect(body).toContain('## 1.1 Scope');
    expect(body).toContain('See Clause 1.1.');
  });

  it('keeps a relative link target that starts on a new line while resolving the prose reference beside it', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'chapter', title: 'One', level: 1, number: 1 },
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '## Scope {#clause:scope}\n\n[the clause](\n  ../notes/@clause:scope.md) links @clause:scope.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    const body = result.bodies.get('a') ?? '';
    expect(body).toContain('[the clause](\n  ../notes/@clause:scope.md)');
    expect(body).toContain('links Clause 1.1.');
  });

  it('keeps a quoted tab-indented list fence as code and resolves the references after it', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'chapter', title: 'One', level: 1, number: 1 },
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '>\t- ~~~~\n>\t  @clause:scope\n>\t  ~~~~\n\n## Scope {#clause:scope}\n\nSee @clause:scope.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    const body = result.bodies.get('a') ?? '';
    expect(body).toContain('>\t  @clause:scope');
    expect(body).toContain('## 1.1 Scope');
    expect(body).toContain('See Clause 1.1.');
  });

  it('keeps a tab-indented list fence as code and resolves the references after it', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'chapter', title: 'One', level: 1, number: 1 },
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '- ~~~~\n\t@clause:scope\n  ~~~~\n\n## Scope {#clause:scope}\n\nSee @clause:scope.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    const body = result.bodies.get('a') ?? '';
    expect(body).toContain('\t@clause:scope');
    expect(body).toContain('## 1.1 Scope');
    expect(body).toContain('See Clause 1.1.');
  });

  it('keeps a quoted multiline link target while resolving a reference beside it', () => {
    const blocks: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '![Dest](https://example.org/dest.png){#fig:dest}\n\n> [see @fig:dest](\n> ../notes/@fig:dest.png) for @fig:dest.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    const body = result.bodies.get('a') ?? '';
    expect(body).toContain('> [see Figure 1](\n> ../notes/@fig:dest.png) for Figure 1.');
    expect(result.plan.items.get('fig:dest')?.display).toBe('Figure 1');
  });

  it('keeps a list-item blockquote multiline link target while resolving its references', () => {
    const blocks: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '![Dest](https://example.org/dest.png){#fig:dest}\n\n- > [see @fig:dest](\n  > ../notes/@fig:dest.png) for @fig:dest.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    const body = result.bodies.get('a') ?? '';
    expect(body).toContain('  > ../notes/@fig:dest.png) for Figure 1.');
    expect(body).toContain('- > [see Figure 1](');
  });

  it('keeps a list-item quote fence literal and resolves the references after it', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'chapter', title: 'One', level: 1, number: 1 },
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '- > ~~~~\n  > @clause:scope\n  > ~~~~\n\n## Scope {#clause:scope}\n\nSee @clause:scope.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    const body = result.bodies.get('a') ?? '';
    expect(body).toContain('- > ~~~~\n  > @clause:scope\n  > ~~~~');
    expect(body).toContain('## 1.1 Scope');
    expect(body).toContain('See Clause 1.1.');
  });

  it('keeps quoted multiline link targets in an ordered list and across tab-separated quotes', () => {
    const ordered: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '![Dest](https://example.org/dest.png){#fig:dest}\n\n1. > [see @fig:dest](\n   > ../notes/@fig:dest.png) for @fig:dest.',
      },
    ];
    const orderedBody = resolveCrossReferences({ blocks: ordered, words, keepsLabels: false }).bodies.get('a') ?? '';
    expect(orderedBody).toContain('1. > [see Figure 1](\n   > ../notes/@fig:dest.png) for Figure 1.');
    const tabs: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'b',
        title: 'B',
        number: 1,
        body: '![Dest](https://example.org/dest.png){#fig:dest}\n\n>\t> [see @fig:dest](\n>\t> ../notes/@fig:dest.png) for @fig:dest.',
      },
    ];
    const tabsBody = resolveCrossReferences({ blocks: tabs, words, keepsLabels: false }).bodies.get('b') ?? '';
    expect(tabsBody).toContain('>\t> [see Figure 1](\n>\t> ../notes/@fig:dest.png) for Figure 1.');
  });

  it('captions a figure whose title ends in an HTTPS URL and one whose alt has brackets', () => {
    const titleUrl: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '![Map](https://example.org/map.png "Map https://example.org/source"){#fig:map}\n\nSee @fig:map.',
      },
    ];
    const a = resolveCrossReferences({ blocks: titleUrl, words, keepsLabels: false });
    expect(a.plan.figures.entries).toEqual([{ display: 'Figure 1', title: 'Map https://example.org/source' }]);
    expect(a.bodies.get('a')).toContain('See Figure 1.');
    const bracketAlt: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'b',
        title: 'B',
        number: 1,
        body: '![Map [inset] view](https://example.org/map.png){#fig:map}\n\nSee @fig:map.',
      },
    ];
    const b = resolveCrossReferences({ blocks: bracketAlt, words, keepsLabels: false });
    expect(b.plan.figures.entries).toEqual([{ display: 'Figure 1', title: 'Map [inset] view' }]);
    expect(b.bodies.get('b')).toContain('"Figure 1: Map [inset] view"');
  });

  it('resolves a reference that opens a footnote definition', () => {
    const blocks: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '![Map](https://example.org/map.png){#fig:map}\n\nBody[^1].\n\n[^1]: @fig:map starts the note.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect(result.bodies.get('a')).toContain('[^1]: Figure 1 starts the note.');
  });

  it('leaves an unfinished multiline link as text and still resolves its reference', () => {
    const blocks: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '![Map](https://example.org/map.png){#fig:map}\n\n[see @fig:map](\n@fig:map is ordinary prose.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect(result.bodies.get('a')).toContain('[see Figure 1](\nFigure 1 is ordinary prose.');
  });

  it('keeps a blank quoted line in a quoted list fence literal and resolves the outside reference', () => {
    const blocks: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '![Map](https://example.org/map.png){#fig:map}\n\n> - ~~~\n>\n>   @fig:map\n>   ~~~\n\nSee @fig:map.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    const body = result.bodies.get('a') ?? '';
    expect(body).toContain('> - ~~~\n>\n>   @fig:map\n>   ~~~');
    expect(body).toContain('See Figure 1.');
  });

  it('keeps a quoted link target when its title sits on the next quoted line', () => {
    const blocks: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '![Map](https://example.org/map.png){#fig:map}\n\n> [map](../notes/@fig:map.md\n> "Map title") and @fig:map.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    const body = result.bodies.get('a') ?? '';
    expect(body).toContain('> [map](../notes/@fig:map.md\n> "Map title")');
    expect(body).toContain('and Figure 1.');
  });

  it('keeps a definition-like prose line readable while resolving its reference', () => {
    const blocks: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '![Map](https://example.org/map.png){#fig:map}\n\n[Note]: @fig:map shows the coastline.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect(result.bodies.get('a')).toContain('[Note]: Figure 1 shows the coastline.');
  });

  it('keeps a link target when the quoted paragraph continues lazily on the next line', () => {
    const blocks: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '![Map](https://example.org/map.png){#fig:map}\n\n> [map](../notes/@fig:map.md\n"Map title") and @fig:map.',
      },
    ];
    const result = resolveCrossReferences({ blocks, words, keepsLabels: false });
    const body = result.bodies.get('a') ?? '';
    expect(body).toContain('> [map](../notes/@fig:map.md\n"Map title")');
    expect(body).toContain('and Figure 1.');
  });

  it('treats a bracketed line with a trailing code span as prose and rejects a title across a blank quoted line', () => {
    const note: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '![Map](https://example.org/map.png){#fig:map}\n\n[Note]: @fig:map `example`',
      },
    ];
    expect(resolveCrossReferences({ blocks: note, words, keepsLabels: false }).bodies.get('a')).toContain('[Note]: Figure 1 `example`');
    const blank: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'b',
        title: 'B',
        number: 1,
        body: '![Map](https://example.org/map.png){#fig:map}\n\n> [map](@fig:map "unfinished\n>\n> continued")',
      },
    ];
    expect(resolveCrossReferences({ blocks: blank, words, keepsLabels: false }).bodies.get('b')).toContain('> [map](Figure 1 "unfinished');
  });

  it('keeps a multiline link title whose next line starts with 2. and resolves it after 1.', () => {
    const two: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '![Map](https://example.org/map.png){#fig:map}\n\n> [map](../notes/@fig:map.md "Title line\n> 2. second line") and @fig:map.',
      },
    ];
    const twoBody = resolveCrossReferences({ blocks: two, words, keepsLabels: false }).bodies.get('a') ?? '';
    expect(twoBody).toContain('> [map](../notes/@fig:map.md "Title line\n> 2. second line")');
    expect(twoBody).toContain('and Figure 1.');
    const one: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'b',
        title: 'B',
        number: 1,
        body: '![Map](https://example.org/map.png){#fig:map}\n\n> [map](../notes/@fig:map.md "Title line\n> 1. second line") and @fig:map.',
      },
    ];
    const oneBody = resolveCrossReferences({ blocks: one, words, keepsLabels: false }).bodies.get('b') ?? '';
    expect(oneBody).toContain('> [map](../notes/Figure 1.md "Title line\n> 1. second line") and Figure 1.');
  });

  it('leaves a link readable when a heading or a trailing backslash interrupts its unfinished title', () => {
    const heading: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'a',
        title: 'A',
        number: 1,
        body: '![Map](https://example.org/map.png){#fig:map}\n\n## Heading [map](../notes/@fig:map.md\n"Map title") and @fig:map.',
      },
    ];
    const headingBody = resolveCrossReferences({ blocks: heading, words, keepsLabels: false }).bodies.get('a') ?? '';
    expect(headingBody).toContain('## Heading [map](../notes/Figure 1.md\n"Map title") and Figure 1.');
    const backslash: readonly FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'b',
        title: 'B',
        number: 1,
        body: '![Map](https://example.org/map.png){#fig:map}\n\n[map](@fig:map "unfinished\\\n## Heading\n") and @fig:map.',
      },
    ];
    const backslashBody = resolveCrossReferences({ blocks: backslash, words, keepsLabels: false }).bodies.get('b') ?? '';
    expect(backslashBody).toContain('[map](Figure 1 "unfinished');
  });
});

describe('resolveCrossReferences — clause numbering across parts, and a title-less figure', () => {
  const words = boilerplateFor('en');

  it('numbers a clause in a scene filed directly under a part 0.n, and starts again at the chapter below it', () => {
    const result = resolveCrossReferences({
      blocks: [
        { kind: 'chapter', title: 'One', level: 1, number: 1 },
        { kind: 'scene', docId: 'a', title: 'A', number: 1, body: '## A {#clause:a}' },
        { kind: 'chapter', title: 'Part Two', level: 1, number: 1, part: true },
        { kind: 'scene', docId: 'b', title: 'B', number: 1, body: '## B {#clause:b}' },
        { kind: 'chapter', title: 'Wrapped', level: 2, number: 2 },
        { kind: 'scene', docId: 'c', title: 'C', number: 1, body: '## C {#clause:c}' },
      ],
      words,
      keepsLabels: false,
    });
    expect([...result.plan.items.values()].map((item) => item.display)).toEqual(['Clause 1.1', 'Clause 0.1', 'Clause 2.1']);
    expect(result.bodies.get('b')).toContain('## 0.1 B');
    expect(result.bodies.get('c')).toContain('## 2.1 C');
  });

  it('gives a title-less labelled figure the caption the list prints: the number and its alt text', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'scene', docId: 'a', title: 'A', number: 1, body: '![The coast](../assets/a_8K3QZ2M7RD.png){#fig:coast}' },
    ];
    const text = resolveCrossReferences({ blocks, words, keepsLabels: false });
    expect(text.plan.figures.entries).toEqual([{ display: 'Figure 1', title: 'The coast' }]);
    expect(text.bodies.get('a')).toContain('![The coast](../assets/a_8K3QZ2M7RD.png "Figure 1: The coast")');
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

  it('keeps a label example written as code, in a heading, after an image and on a table caption line', () => {
    const heading = parseProse('## Literal `{#sec:example}`').blocks[0];
    expect(heading?.kind === 'heading' ? heading.runs.map((run) => run.text).join('') : '').toBe('Literal {#sec:example}');
    const figure = parseProse(`![Map](${urlOf(pngFile(ID_A))})\`{#fig:map}\``).blocks;
    expect(figure[0]).toMatchObject({ kind: 'figure' });
    expect(figure[0]?.kind === 'figure' ? figure[0].label : 'labelled').toBeUndefined();
    expect(figure[1]?.kind === 'paragraph' ? figure[1].runs.map((run) => run.text).join('') : '').toBe('{#fig:map}');
    const caption = parseProse('Table: Votes `{#tbl:votes}`\n\n| A |\n| - |\n| 1 |').blocks[0];
    expect(caption?.kind === 'paragraph' ? caption.label : 'labelled').toBeUndefined();
    expect(caption?.kind === 'paragraph' ? caption.runs.map((run) => run.text).join('') : '').toBe('Table: Votes {#tbl:votes}');
  });

  it('keeps a footnote marker inside a labelled table caption', () => {
    const caption = parseProse('Table: Votes[^1] {#tbl:votes}\n\n| A |\n| - |\n| 1 |\n\n[^1]: The count.').blocks[0];
    expect(caption).toMatchObject({ kind: 'paragraph', label: 'tbl:votes' });
    const runs = caption?.kind === 'paragraph' ? caption.runs : [];
    expect(runs.map((run) => run.text).join('')).toBe('Votes');
    expect(runs.some((run) => run.noteId === '1')).toBe(true);
  });

  it('reads an image label followed by prose, keeping the prose after the figure', () => {
    const blocks = parseProse(`See ![Map](${urlOf(pngFile(ID_A))}){#fig:map} for details.`).blocks;
    expect(blocks.map((block) => block.kind)).toEqual(['paragraph', 'figure', 'paragraph']);
    expect(blocks[1]).toMatchObject({ kind: 'figure', label: 'fig:map' });
    expect(blocks[0]?.kind === 'paragraph' ? blocks[0].runs.map((run) => run.text).join('') : '').toBe('See ');
    expect(blocks[2]?.kind === 'paragraph' ? blocks[2].runs.map((run) => run.text).join('') : '').toBe('for details.');
  });

  it('attaches a figure label only where the shared scanner accepted it', () => {
    // A CJK full stop glued after the label is not whitespace: the scanner accepts the label, so the parser attaches it and keeps the stop.
    const glued = parseProse(`![map](${urlOf(pngFile(ID_A))} "Cap"){#fig:map}。`).blocks;
    expect(glued[0]).toMatchObject({ kind: 'figure', label: 'fig:map' });
    expect(glued[1]?.kind === 'paragraph' ? glued[1].runs.map((run) => run.text).join('') : '').toBe('。');
    // A reference-style image and a single-quoted title are not figures the scanner attaches a label to: the marker stays text.
    const reference = parseProse('![map][m]{#fig:map}\n\n[m]: ../assets/a.png "Map"').blocks;
    expect(reference[0]?.kind === 'figure' ? reference[0].label : 'labelled').toBeUndefined();
    expect(reference[1]?.kind === 'paragraph' ? reference[1].runs.map((run) => run.text).join('') : '').toBe('{#fig:map}');
    const quoted = parseProse("![map](../assets/a.png 'Cap'){#fig:map}").blocks;
    expect(quoted[0]?.kind === 'figure' ? quoted[0].label : 'labelled').toBeUndefined();
    expect(quoted[1]?.kind === 'paragraph' ? quoted[1].runs.map((run) => run.text).join('') : '').toBe('{#fig:map}');
  });

  it('keeps escaped literal label examples in headings, table captions and after images', () => {
    const heading = parseProse('## Literal \\{#sec:example\\}').blocks[0];
    expect(heading?.kind === 'heading' ? heading.runs.map((run) => run.text).join('') : '').toBe('Literal {#sec:example}');
    const caption = parseProse('Table: c \\{#tbl:x\\}\n\n| A |\n| - |\n| 1 |').blocks[0];
    expect(caption?.kind === 'paragraph' ? caption.label : 'labelled').toBeUndefined();
    expect(caption?.kind === 'paragraph' ? caption.runs.map((run) => run.text).join('') : '').toBe('Table: c {#tbl:x}');
    const figure = parseProse(`![Map](${urlOf(pngFile(ID_A))})\\{#fig:map\\}`).blocks;
    expect(figure[0]?.kind === 'figure' ? figure[0].label : 'labelled').toBeUndefined();
    expect(figure[1]?.kind === 'paragraph' ? figure[1].runs.map((run) => run.text).join('') : '').toBe('{#fig:map}');
  });

  it('keeps a footnote marker after a space in a labelled table caption', () => {
    const caption = parseProse('Table: Votes [^1] {#tbl:votes}\n\n| A |\n| - |\n| 1 |\n\n[^1]: The count.').blocks[0];
    expect(caption).toMatchObject({ kind: 'paragraph', label: 'tbl:votes' });
    const runs = caption?.kind === 'paragraph' ? caption.runs : [];
    expect(runs.map((run) => run.text).join('')).toBe('Votes');
    expect(runs.some((run) => run.noteId === '1')).toBe(true);
  });

  it('keeps an escaped label opener as literal text, not a label', () => {
    const heading = parseProse('## Literal \\{#sec:example}').blocks[0];
    expect(heading?.kind === 'heading' ? heading.runs.map((run) => run.text).join('') : '').toBe('Literal {#sec:example}');
    const caption = parseProse('Table: c \\{#tbl:x}\n\n| A |\n| - |\n| 1 |').blocks[0];
    expect(caption?.kind === 'paragraph' ? caption.label : 'labelled').toBeUndefined();
    expect(caption?.kind === 'paragraph' ? caption.runs.map((run) => run.text).join('') : '').toBe('Table: c {#tbl:x}');
  });

  it('splits a table caption that follows prose without a blank line into prose and the caption', () => {
    const blocks = parseProse('Some prose\nTable: Votes {#tbl:votes}\n\n| A |\n| - |\n| 1 |').blocks;
    expect(blocks[0]).toMatchObject({ kind: 'paragraph' });
    expect(blocks[0]?.kind === 'paragraph' ? blocks[0].runs.map((run) => run.text).join('') : '').toBe('Some prose');
    expect(blocks[1]).toMatchObject({ kind: 'paragraph', label: 'tbl:votes' });
    expect(blocks[1]?.kind === 'paragraph' ? blocks[1].runs.map((run) => run.text).join('') : '').toBe('Votes');
  });

  it('splits a table caption that follows a hard break from the prose line before it', () => {
    for (const body of [
      'Some prose  \nTable: Votes {#tbl:votes}\n\n| A |\n| - |\n| 1 |',
      'Some prose\\' + '\n' + 'Table: Votes {#tbl:votes}\n\n| A |\n| - |\n| 1 |',
    ]) {
      const blocks = parseProse(body).blocks;
      expect(blocks[0]).toMatchObject({ kind: 'paragraph' });
      expect(blocks[0]?.kind === 'paragraph' ? blocks[0].runs.map((run) => run.text).join('') : '').toBe('Some prose');
      expect(blocks[1]).toMatchObject({ kind: 'paragraph', label: 'tbl:votes' });
      expect(blocks[1]?.kind === 'paragraph' ? blocks[1].runs.map((run) => run.text).join('') : '').toBe('Votes');
    }
  });

  it('keeps a footnote marker on the prose before a hard-break caption', () => {
    const blocks = parseProse('Some prose[^1]  \nTable: Votes {#tbl:votes}\n\n| A |\n| - |\n| 1 |\n\n[^1]: The count.').blocks;
    expect(blocks[0]).toMatchObject({ kind: 'paragraph' });
    const prose = blocks[0]?.kind === 'paragraph' ? blocks[0].runs : [];
    expect(prose.map((run) => run.text).join('')).toBe('Some prose');
    expect(prose.some((run) => run.noteId === '1')).toBe(true);
    expect(blocks[1]).toMatchObject({ kind: 'paragraph', label: 'tbl:votes' });
    const caption = blocks[1]?.kind === 'paragraph' ? blocks[1].runs : [];
    expect(caption.map((run) => run.text).join('')).toBe('Votes');
    expect(caption.some((run) => run.noteId !== undefined)).toBe(false);
  });

  it('keeps prose that starts with Table: separate from the caption line below it', () => {
    const blocks = parseProse('Table: preliminary discussion\nTable: Votes {#tbl:votes}\n\n| A |\n| - |\n| 1 |').blocks;
    expect(blocks[0]).toMatchObject({ kind: 'paragraph' });
    expect(blocks[0]?.kind === 'paragraph' ? blocks[0].runs.map((run) => run.text).join('') : '').toBe('Table: preliminary discussion');
    expect(blocks[0]?.kind === 'paragraph' ? blocks[0].label : 'labelled').toBeUndefined();
    expect(blocks[1]).toMatchObject({ kind: 'paragraph', label: 'tbl:votes' });
    expect(blocks[1]?.kind === 'paragraph' ? blocks[1].runs.map((run) => run.text).join('') : '').toBe('Votes');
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

  it('numbers a title-less labelled figure with its alt text, in the caption and in the list, in Markdown and Word', async () => {
    const body = '![The coast](../assets/a_8K3QZ2M7RD.png){#fig:coast}\n\nSee @fig:coast.';
    const md = await compile(rig(body), 'md');
    expect(md.text).toContain('![The coast](Cross-references.assets/a_8K3QZ2M7RD.png "Figure 1: The coast")');
    expect(md.text).toContain('- Figure 1: The coast');
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    const at = xml.indexOf('SEQ Figure');
    expect(at).toBeGreaterThan(-1);
    expect(xml.slice(at, xml.indexOf('</w:p>', at))).toContain('The coast');
  });

  it('writes the lists of figures and tables at the book’s end, before the bibliography, in Markdown, plain text and Word', async () => {
    const state = project();
    const flat = flatten(state, { includeRootIds: ['manuscript'] }, { titlePage: false });
    const words = boilerplateFor('en');
    const bibliography = { heading: 'Bibliography', markdown: 'Example, A. (2021). *A Book*.' };
    const base: RenderInput = { blocks: flat.blocks, title: 'T', author: '', date: '2026-10-08', template: DEFAULT_TEMPLATE, toc: false, bibliography };
    const text = resolveCrossReferences({ blocks: flat.blocks, words, keepsLabels: false });
    const textInput: RenderInput = { ...rewriteInputBlocks(base, text.bodies), crossref: text.plan };
    const md = renderMarkdown(textInput);
    expect(md.indexOf('# List of Figures')).toBeGreaterThan(-1);
    expect(md.indexOf('# List of Figures')).toBeLessThan(md.indexOf('# Bibliography'));
    expect(md.indexOf('# List of Tables')).toBeLessThan(md.indexOf('# Bibliography'));
    const plain = renderText(textInput);
    expect(plain.indexOf('LIST OF FIGURES')).toBeGreaterThan(-1);
    expect(plain.indexOf('LIST OF FIGURES')).toBeLessThan(plain.indexOf('BIBLIOGRAPHY'));
    expect(plain.indexOf('LIST OF TABLES')).toBeLessThan(plain.indexOf('BIBLIOGRAPHY'));
    const word = resolveCrossReferences({ blocks: flat.blocks, words, keepsLabels: true });
    const wordInput: RenderInput = { ...rewriteInputBlocks(base, word.bodies), crossref: word.plan };
    const xml = strFromU8(unzipSync(await renderDocx(wordInput))['word/document.xml'] ?? new Uint8Array());
    expect(xml.indexOf('List of Figures')).toBeGreaterThan(-1);
    expect(xml.indexOf('List of Figures')).toBeLessThan(xml.indexOf('Bibliography'));
    expect(xml.indexOf('List of Tables')).toBeLessThan(xml.indexOf('Bibliography'));
  });

  it('numbers each placement of one picture separately, in its caption and in the list, in every format', async () => {
    const body = [
      `![First](${urlOf(pngFile(ID_A))} "Cap A"){#fig:one}`,
      '',
      `![Second](${urlOf(pngFile(ID_A))} "Cap B"){#fig:two}`,
      '',
      'See @fig:one and @fig:two.',
    ].join('\n');
    const md = await compile(rig(body), 'md');
    expect(md.text).toContain(`![First](Cross-references.assets/${pngFile(ID_A)} "Figure 1: Cap A")`);
    expect(md.text).toContain(`![Second](Cross-references.assets/${pngFile(ID_A)} "Figure 2: Cap B")`);
    expect(md.text).toContain('- Figure 1: Cap A');
    expect(md.text).toContain('- Figure 2: Cap B');
    expect(md.text).toContain('See Figure 1 and Figure 2.');
    const txt = await compile(rig(body), 'txt');
    expect(txt.text).toContain('[Picture: Figure 1: Cap A]');
    expect(txt.text).toContain('[Picture: Figure 2: Cap B]');
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    const captions = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).filter((paragraph) => paragraph.includes('SEQ Figure'));
    expect(captions).toHaveLength(3);
    expect(captions[0]).toContain('Cap A');
    expect(captions[0]).not.toContain('Cap B');
    expect(captions[0]).toMatch(/w:t[^>]*>1</);
    expect(captions[1]).toContain('Cap B');
    expect(captions[1]).not.toContain('Cap A');
    expect(captions[1]).toMatch(/w:t[^>]*>2</);
  });

  it('keeps a footnote marker in a labelled table caption in Word', async () => {
    const body = 'Table: Votes[^1] {#tbl:votes}\n\n| A |\n| - |\n| 1 |\n\n[^1]: The count.';
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    const caption = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).find((paragraph) => paragraph.includes('SEQ Table'));
    expect(caption).toBeDefined();
    expect(caption).toContain('footnoteReference');
    expect(docx.docx?.['word/footnotes.xml'] ?? '').toContain('The count.');
  });

  it('keeps the Word figure sequence when a labelled picture’s file is missing', async () => {
    const body = [
      '![Gone](../assets/a_ZZZZZZZZZZ.png "Gone"){#fig:gone}',
      '',
      `![Second](${urlOf(pngFile(ID_A))} "Second"){#fig:second}`,
      '',
      'See @fig:gone and @fig:second.',
    ].join('\n');
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    const captions = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).filter((paragraph) => paragraph.includes('SEQ Figure'));
    expect(captions).toHaveLength(3);
    expect(captions[0]).toContain('Gone');
    expect(captions[0]).toMatch(/w:t[^>]*>1</);
    expect(captions[1]).toContain('Second');
    expect(captions[1]).toMatch(/w:t[^>]*>2</);
    expect(captions[2]).toContain('The lamp');
    expect(captions[2]).toMatch(/w:t[^>]*>3</);
  });

  it('numbers a labelled picture that sits inside a sentence, and prints the sentence around it in Word', async () => {
    const body = `See ![Map](${urlOf(pngFile(ID_A))} "Map"){#fig:map} for details.`;
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    const captions = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).filter((paragraph) => paragraph.includes('SEQ Figure'));
    expect(captions[0]).toContain('Map');
    expect(xml).toContain('for details.');
    expect(xml).not.toContain('{#fig:map}');
    const md = await compile(rig(body), 'md');
    expect(md.text).toContain(`![Map](Cross-references.assets/${pngFile(ID_A)} "Figure 1: Map")`);
    expect(md.text).not.toContain('{#fig:map}');
  });

  it('numbers a labelled picture the scanner accepted when CJK punctuation is glued to the label, in Word and Markdown', async () => {
    const body = `![Map](${urlOf(pngFile(ID_A))} "Cap"){#fig:map}。\n\nSee @fig:map.`;
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    const captions = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).filter((paragraph) => paragraph.includes('SEQ Figure'));
    expect(captions[0]).toContain('Cap');
    expect(xml).toContain('。');
    expect(xml).not.toContain('{#fig:map}');
    const md = await compile(rig(body), 'md');
    expect(md.text).toContain(`![Map](Cross-references.assets/${pngFile(ID_A)} "Figure 1: Cap")。`);
    expect(md.text).not.toContain('{#fig:map}');
  });

  it('keeps escaped literal label examples in Word headings and table captions', async () => {
    const body = '## Literal \\{#sec:example\\}\n\nTable: c \\{#tbl:x\\}\n\n| A |\n| - |\n| 1 |';
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    expect(xml).toContain('{#sec:example}');
    expect(xml).toContain('Table: c {#tbl:x}');
    expect(xml).not.toContain('SEQ Table');
  });

  it('keeps a footnote marker after a space in a labelled table caption in Word', async () => {
    const body = 'Table: Votes [^1] {#tbl:votes}\n\n| A |\n| - |\n| 1 |\n\n[^1]: The count.';
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    const caption = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).find((paragraph) => paragraph.includes('SEQ Table'));
    expect(caption).toBeDefined();
    expect(caption).toContain('footnoteReference');
    expect(docx.docx?.['word/footnotes.xml'] ?? '').toContain('The count.');
  });

  it('never gives a title-less placement another placement’s caption in Word or Markdown', async () => {
    const body = [
      `![](${urlOf(pngFile(ID_A))}){#fig:one}`,
      '',
      `![Second](${urlOf(pngFile(ID_A))} "Cap B"){#fig:two}`,
      '',
      'See @fig:one and @fig:two.',
    ].join('\n');
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    const captions = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).filter((paragraph) => paragraph.includes('SEQ Figure'));
    expect(captions).toHaveLength(3);
    expect(captions[0]).not.toContain('Cap B');
    expect(captions[0]).not.toContain('Second');
    expect(captions[0]).toMatch(/w:t[^>]*>1</);
    expect(captions[1]).toContain('Cap B');
    const md = await compile(rig(body), 'md');
    expect(md.text).toContain(`![](Cross-references.assets/${pngFile(ID_A)} "Figure 1")`);
    expect(md.text).toContain(`![Second](Cross-references.assets/${pngFile(ID_A)} "Figure 2: Cap B")`);
    expect(md.text).not.toContain('Figure 1: Cap B');
  });

  it('keeps an escaped label opener as literal text in Word too', async () => {
    const body = '## Literal \\{#sec:example}\n\nTable: c \\{#tbl:x}\n\n| A |\n| - |\n| 1 |';
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    expect(xml).toContain('{#sec:example}');
    expect(xml).toContain('Table: c {#tbl:x}');
    expect(xml).not.toContain('SEQ Table');
  });

  it('keeps an informative placement’s description when a later placement of the same picture is decorative', async () => {
    const decorativeTitle = encodePlacementTitle({ caption: 'Cap B', decorative: true }) ?? '';
    const body = [
      `![First](${urlOf(pngFile(ID_A))} "Cap A"){#fig:one}`,
      '',
      `![Second](${urlOf(pngFile(ID_A))} "${decorativeTitle}"){#fig:two}`,
      '',
      'See @fig:one and @fig:two.',
    ].join('\n');
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    expect(xml).toContain('descr="First"');
    expect(xml).not.toContain('descr="Second"');
  });

  it('numbers a DOCX table caption that follows prose without a blank line', async () => {
    const body = 'Some prose\nTable: Votes {#tbl:votes}\n\n| A |\n| - |\n| 1 |\n\nSee @tbl:votes.';
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    const caption = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).find((paragraph) => paragraph.includes('SEQ Table'));
    expect(caption).toBeDefined();
    expect(caption).toContain('Votes');
    expect(xml).not.toContain('{#tbl:votes}');
    expect(xml).toContain('Some prose');
  });

  it('numbers a DOCX table caption that follows a hard break from the prose', async () => {
    const body = 'Some prose  \nTable: Votes {#tbl:votes}\n\n| A |\n| - |\n| 1 |\n\nSee @tbl:votes.';
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    const caption = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).find((paragraph) => paragraph.includes('SEQ Table'));
    expect(caption).toBeDefined();
    expect(caption).toContain('Votes');
    expect(xml).not.toContain('{#tbl:votes}');
    expect(xml).toContain('Some prose');
  });

  it('keeps the footnote on the prose paragraph before a hard-break table caption in Word', async () => {
    const body = 'Some prose[^1]  \nTable: Votes {#tbl:votes}\n\n| A |\n| - |\n| 1 |\n\n[^1]: The count.';
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    const paragraphs = xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? [];
    const prose = paragraphs.find((paragraph) => paragraph.includes('Some prose'));
    expect(prose).toBeDefined();
    expect(prose).toContain('footnoteReference');
    const caption = paragraphs.find((paragraph) => paragraph.includes('SEQ Table'));
    expect(caption).toBeDefined();
    expect(caption).toContain('Votes');
    expect(caption).not.toContain('footnoteReference');
    expect(docx.docx?.['word/footnotes.xml'] ?? '').toContain('The count.');
  });

  it('keeps prose that starts with Table: out of the Word table caption', async () => {
    const body = 'Table: preliminary discussion\nTable: Votes {#tbl:votes}\n\n| A |\n| - |\n| 1 |\n\nSee @tbl:votes.';
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    const paragraphs = xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? [];
    const caption = paragraphs.find((paragraph) => paragraph.includes('SEQ Table'));
    expect(caption).toBeDefined();
    expect(caption).toContain('Votes');
    expect(caption).not.toContain('preliminary discussion');
    const prose = paragraphs.find((paragraph) => paragraph.includes('preliminary discussion'));
    expect(prose).toBeDefined();
    expect(prose).not.toContain('SEQ Table');
    expect(xml).not.toContain('{#tbl:votes}');
  });

  it('keeps a picture in a labelled table caption in Word, with its alt text, and one numbered table caption', async () => {
    const body = `Table: ![Chart](${urlOf(pngFile(ID_A))}) Votes {#tbl:votes}\n\n| A |\n| - |\n| 1 |`;
    const docx = await compile(rig(body), 'docx');
    const xml = docx.docx?.['word/document.xml'] ?? '';
    const captions = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).filter((paragraph) => paragraph.includes('SEQ Table'));
    expect(captions).toHaveLength(1);
    expect(captions[0]).toContain('Votes');
    expect(xml).toContain('<w:drawing');
    expect(xml).toContain('descr="Chart"');
    expect(xml).not.toContain('{#tbl:votes}');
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

  it('writes the numbered caption for a labelled figure with a parenthesized https destination in Markdown', async () => {
    const body = '![Map](https://example.org/my(map).png){#fig:map}\n\nSee @fig:map.';
    const md = await compile(rig(body), 'md');
    expect(md.text).toContain('See Figure 1.');
    expect(md.text).toContain('- Figure 1: Map');
    // The compile log names the picture that stays outside the project's assets, rather than losing the figure's title.
    expect(md.notes.some((note) => note.includes('https://example.org/my(map).png'))).toBe(true);
  });
});
