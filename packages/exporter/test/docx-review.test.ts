/**
 * The DOCX review round trip (exporter.md §3, review.md): a document whose manifest entry still holds pending
 * suggestions and comments is written with Word's own tracked changes and comments, and every document with nothing
 * pending — and every other format — is written exactly as it was.
 *
 * The assertions read what Word reads: `w:ins` and `w:del` in `word/document.xml`, the comment range around the
 * passage a comment is anchored to, and the `word/comments.xml` part that carries what the reviewer said.
 */

import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate/browser';
import type { ReviewEntry } from '@caotang/review';
import { addDocument, createEmptyManifest, createProjectState } from '@caotang/store';
import { renderDocx } from '../src/render-docx.js';
import type { RenderInput } from '../src/render-input.js';
import { DEFAULT_TEMPLATE } from '../src/template.js';
import type { FlatBlock } from '../src/types.js';
import { BODIES, IDS, makeProject, OPENED } from './fixture.js';
import { exporterRig, logRows, okValue, outputOf } from './rig.js';
import { assertWellFormedXml } from './xml.js';

const DOC_ID = 'n_REVIEW001';

/** The stored body is the all-accepted text: the inserted words are in it, the deleted ones are not. */
const BODY = 'The slow ferry was late, as always.';

/** The pending review of {@link BODY}: `The [slow ][fast ]ferry…` — an insertion over `slow `, a deletion where `fast ` would come back. */
const REDLINE: ReviewEntry = {
  suggestions: [
    { id: 's1', kind: 'insert', at: 4, text: 'slow ', author: 'Rosa', date: '2026-01-02T03:04:05Z' },
    { id: 's2', kind: 'delete', at: 9, text: 'fast ', author: 'Rosa', date: '2026-01-02T03:04:05Z' },
  ],
  comments: [],
};

function scene(body: string = BODY): FlatBlock {
  return { kind: 'scene', docId: DOC_ID, title: 'The Landing', body, number: 1 };
}

function input(review?: ReadonlyMap<string, ReviewEntry>, blocks: readonly FlatBlock[] = [scene()]): RenderInput {
  return {
    blocks,
    title: 'The Lighthouse Keeper',
    author: 'M. Ortega',
    date: '2026-10-08',
    template: DEFAULT_TEMPLATE,
    toc: false,
    ...(review === undefined ? {} : { review }),
  };
}

/** Every entry of a package as text, so two renders can be compared part by part. */
function packageParts(bytes: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, data] of Object.entries(unzipSync(bytes))) out[name] = strFromU8(data);
  return out;
}

/** The notes of the one compile-log row a rig wrote. */
function notesOf(r: ReturnType<typeof exporterRig>): string[] {
  return (logRows(r.fs)[0]?.['notes'] ?? []) as string[];
}


describe('the DOCX review round trip — pending suggestions', () => {
  it('writes a pending insertion and a pending deletion as tracked changes, with their author and date', async () => {
    const body = (packageParts(await renderDocx(input(new Map([[DOC_ID, REDLINE]])))))['word/document.xml'] ?? '';
    assertWellFormedXml('word/document.xml', body);
    const inserted = /<w:ins [^>]*>([\s\S]*?)<\/w:ins>/.exec(body);
    expect(inserted, 'the package holds no w:ins').not.toBeNull();
    expect(inserted?.[0] ?? '').toContain('w:author="Rosa"');
    expect(inserted?.[0] ?? '').toContain('w:date="2026-01-02T03:04:05Z"');
    expect(inserted?.[1] ?? '').toContain('>slow <');
    const deleted = /<w:del [^>]*>([\s\S]*?)<\/w:del>/.exec(body);
    expect(deleted, 'the package holds no w:del').not.toBeNull();
    expect(deleted?.[0] ?? '').toContain('w:author="Rosa"');
    expect(deleted?.[0] ?? '').toContain('w:date="2026-01-02T03:04:05Z"');
    expect(deleted?.[1] ?? '').toContain('>fast <');
    // The body's own words are still all there: the accepted text is what the file reads when every change is accepted.
    expect(body).toContain('The ');
    expect(body).toContain('ferry was late, as always.');
  });

  it('names Caotang as the author of a change that names none, and writes no date for it', async () => {
    const entry: ReviewEntry = { suggestions: [{ id: 's1', kind: 'insert', at: 4, text: 'slow ' }], comments: [] };
    const body = (packageParts(await renderDocx(input(new Map([[DOC_ID, entry]])))))['word/document.xml'] ?? '';
    const opened = /<w:ins [^>]*>/.exec(body)?.[0] ?? '';
    expect(opened).toContain('w:author="Caotang"');
    expect(opened).not.toContain('w:date');
  });
});

describe('the DOCX review round trip — comments', () => {
  it('writes a comment as a range around its passage and a comments part that carries it', async () => {
    const entry: ReviewEntry = {
      suggestions: [],
      comments: [{ id: 'c1', at: 9, anchor: 'ferry', text: 'Check the timetable.', author: 'Rosa', date: '2026-01-02T03:04:05Z' }],
    };
    const parts = packageParts(await renderDocx(input(new Map([[DOC_ID, entry]]))));
    const body = parts['word/document.xml'] ?? '';
    const start = body.indexOf('<w:commentRangeStart');
    const end = body.indexOf('<w:commentRangeEnd');
    expect(start, 'the package holds no comment range').toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(body).toContain('<w:commentReference');
    // The range wraps the passage the comment is anchored to.
    expect(body.slice(start, end)).toContain('ferry');
    const comments = parts['word/comments.xml'] ?? '';
    assertWellFormedXml('word/document.xml', body);
    assertWellFormedXml('word/comments.xml', comments);
    expect(comments).toContain('Check the timetable.');
    expect(comments).toContain('w:author="Rosa"');
    expect(comments).toMatch(/w:date="2026-01-02/);
  });

  it('gives a comment with no anchored passage a reference at its offset', async () => {
    const entry: ReviewEntry = { suggestions: [], comments: [{ id: 'c1', at: 4, anchor: '', text: 'A note.' }] };
    const parts = packageParts(await renderDocx(input(new Map([[DOC_ID, entry]]))));
    expect(parts['word/document.xml'] ?? '').toContain('<w:commentReference');
    expect(parts['word/document.xml'] ?? '').not.toContain('<w:commentRangeStart');
    expect(parts['word/comments.xml'] ?? '').toContain('A note.');
    // A comment the entry dates no time for is written without one, never with the compile's clock.
    expect(parts['word/comments.xml'] ?? '').not.toContain('w:date');
  });
});

/** Every part but `docProps/core.xml`, which carries the clock (`dcterms:created` is the moment of the render). */
function stableParts(bytes: Uint8Array): Record<string, string> {
  const parts = packageParts(bytes);
  delete parts['docProps/core.xml'];
  return parts;
}

describe('a document with nothing pending', () => {
  it('is written exactly as it was: every part is the one a compile without a review writes', async () => {
    const plain = stableParts(await renderDocx(input()));
    const beside = stableParts(await renderDocx(input(new Map([['n_OTHER0001', REDLINE]]))));
    expect(beside).toEqual(plain);
    expect(plain['word/document.xml'] ?? '').not.toContain('<w:ins');
    expect(plain['word/document.xml'] ?? '').not.toContain('<w:del');
    expect(Object.keys(plain)).not.toContain('word/comments.xml');
  });
});

describe('the compile — the manifest review reaches the DOCX, and only the DOCX', () => {
  it('writes what still stands of an entry that no longer matches its body, and says in the log how many were dropped', async () => {
    const state = makeProject();
    const at = BODIES.landing.indexOf('Elena');
    state.manifest.review = {
      [IDS.landing]: {
        suggestions: [
          // Its words are gone from the body, so it cannot be placed.
          { id: 's1', kind: 'insert', at: 4, text: 'very ', author: 'Rosa' },
          { id: 's2', kind: 'insert', at, text: 'Elena', author: 'Rosa' },
        ],
        comments: [],
      },
    };
    const r = exporterRig({ state, bytes: true });
    await r.exporter.ready();
    const outcome = okValue(r.run('export.compile', { format: 'docx' }));
    await r.exporter.idle();

    const body = (packageParts(r.bytes.get(outputOf(outcome)) ?? new Uint8Array()))['word/document.xml'] ?? '';
    const inserted = /<w:ins [^>]*>([\s\S]*?)<\/w:ins>/.exec(body);
    expect(inserted?.[1] ?? '', 'the suggestion that still stands was not written').toContain('Elena');
    // The dropped suggestion's words were never in the body, so the package is checked for the one insertion it holds.
    expect([...body.matchAll(/<w:ins /g)]).toHaveLength(1);
    expect(notesOf(r).some((note) => note.includes('The Landing') && note.includes('1 suggestion') && note.includes('dropped'))).toBe(true);
  });

  it('names in the compile log how many documents were written with tracked changes and how many comments went out', async () => {
    const state = makeProject();
    const at = BODIES.landing.indexOf('Elena');
    state.manifest.review = {
      [IDS.landing]: {
        suggestions: [{ id: 's1', kind: 'insert', at, text: 'Elena', author: 'Rosa' }],
        comments: [{ id: 'c1', at, anchor: 'Elena', text: 'Who is Elena?', author: 'Rosa' }],
      },
    };
    const r = exporterRig({ state, bytes: true });
    await r.exporter.ready();
    okValue(r.run('export.compile', { format: 'docx' }));
    await r.exporter.idle();

    expect(notesOf(r).some((note) => note.includes('1 document') && note.includes('tracked changes') && note.includes('1 comment'))).toBe(true);
  });

  it('leaves every other format on the accepted body', async () => {
    const reviewed = makeProject();
    reviewed.manifest.review = { [IDS.landing]: REDLINE };
    const plain = exporterRig();
    const withReview = exporterRig({ state: reviewed });
    await plain.exporter.ready();
    await withReview.exporter.ready();
    const output = outputOf(okValue(plain.run('export.compile', { format: 'md' })));
    okValue(withReview.run('export.compile', { format: 'md' }));
    await plain.exporter.idle();
    await withReview.exporter.idle();

    expect(withReview.fs.snapshot()[output]).toBe(plain.fs.snapshot()[output]);
  });
});

/** The paragraph of `word/document.xml` that holds `needle`. */
function paragraphOf(xml: string, needle: string): string {
  return xml.split('</w:p>').find((paragraph) => paragraph.includes(needle)) ?? '';
}

describe('a body the compile rewrote', () => {
  it('leaves that document out of the review and names it in the log, so a change is never written at an offset into another text', async () => {
    const state = createProjectState(createEmptyManifest('The Lighthouse Keeper', OPENED));
    state.manifest.project.id = 'p_9XK2M4Q7RZ';
    addDocument(state, { parentId: 'manuscript', title: 'Scope', body: '## Scope {#clause:scope}\n\nText.', now: OPENED, id: 'n_SCOPE0001' });
    const rewritten = 'See @clause:scope now. The fast ferry was late.';
    addDocument(state, { parentId: 'manuscript', title: 'The Landing', body: rewritten, now: OPENED, id: 'n_LANDING01' });
    const plain = 'The slow boat was late.';
    addDocument(state, { parentId: 'manuscript', title: 'The Quay', body: plain, now: OPENED, id: 'n_QUAY00001' });
    state.manifest.review = {
      n_LANDING01: { suggestions: [{ id: 's1', kind: 'delete', at: rewritten.indexOf('fast '), text: 'fast ', author: 'Rosa' }], comments: [] },
      n_QUAY00001: { suggestions: [{ id: 's1', kind: 'delete', at: plain.indexOf('slow '), text: 'slow ', author: 'Rosa' }], comments: [] },
    };
    const r = exporterRig({ state, bytes: true });
    await r.exporter.ready();
    const outcome = okValue(r.run('export.compile', { format: 'docx' }));
    await r.exporter.idle();

    const body = (packageParts(r.bytes.get(outputOf(outcome)) ?? new Uint8Array()))['word/document.xml'] ?? '';
    // The document whose body the compile rewrote keeps its words and carries no tracked change …
    const landing = paragraphOf(body, 'ferry');
    expect(landing).toContain('The fast ferry was late.');
    expect(landing).not.toContain('<w:del');
    expect(notesOf(r).some((note) => note.includes('The Landing') && note.includes('left out') && note.includes('1 suggestion'))).toBe(true);
    // … and the document the compile left alone still carries its own.
    expect(paragraphOf(body, 'boat')).toContain('<w:del');
  });
});

describe('a change whose place the file does not write as body characters', () => {
  it('leaves out a deletion inside a footnote definition and names it, rather than writing it at the end of the scene', async () => {
    const body = 'The ferry was late.[^1]\n\n[^1]: The note said fast here.';
    const entry: ReviewEntry = { suggestions: [{ id: 's1', kind: 'delete', at: body.indexOf('fast '), text: 'fast ' }], comments: [] };
    const notes: string[] = [];
    const parts = packageParts(await renderDocx(input(new Map([[DOC_ID, entry]]), [scene(body)]), notes));
    expect(parts['word/document.xml'] ?? '').not.toContain('<w:del');
    expect(parts['word/footnotes.xml'] ?? '').toContain('The note said');
    expect(notes.some((note) => note.includes('1 suggestion') && note.includes('left out'))).toBe(true);
  });

  it('leaves out a deletion inside inline code and names it', async () => {
    const body = 'The `fast ferry` was late.';
    const entry: ReviewEntry = { suggestions: [{ id: 's1', kind: 'delete', at: body.indexOf('fast '), text: 'fast ' }], comments: [] };
    const notes: string[] = [];
    const xml = (packageParts(await renderDocx(input(new Map([[DOC_ID, entry]]), [scene(body)]), notes)))['word/document.xml'] ?? '';
    expect(xml).not.toContain('<w:del');
    expect(notes.some((note) => note.includes('1 suggestion') && note.includes('left out'))).toBe(true);
  });

  it('leaves out a deleted fragment that spans a paragraph break and names it', async () => {
    const body = 'The ferry was late.';
    const entry: ReviewEntry = { suggestions: [{ id: 's1', kind: 'delete', at: body.length, text: 'one\n\ntwo' }], comments: [] };
    const notes: string[] = [];
    const xml = (packageParts(await renderDocx(input(new Map([[DOC_ID, entry]]), [scene(body)]), notes)))['word/document.xml'] ?? '';
    expect(xml).not.toContain('<w:del');
    expect(notes.some((note) => note.includes('1 suggestion') && note.includes('paragraph break') && note.includes('left out'))).toBe(true);
  });

  it('writes a deleted fragment that holds a line break as the one run that keeps it', async () => {
    const body = 'The ferry was late.';
    const entry: ReviewEntry = { suggestions: [{ id: 's1', kind: 'delete', at: body.length, text: 'one\ntwo' }], comments: [] };
    const xml = (packageParts(await renderDocx(input(new Map([[DOC_ID, entry]]), [scene(body)]))))['word/document.xml'] ?? '';
    const deleted = /<w:del [^>]*>([\s\S]*?)<\/w:del>/.exec(xml);
    expect(deleted, 'the package holds no w:del').not.toBeNull();
    expect(deleted?.[1] ?? '').toContain('>one\ntwo<');
  });

  it('writes a deletion at the end of a paragraph in that paragraph, not at the start of the next', async () => {
    const body = 'The ferry was late.\n\nThe boat left.';
    const entry: ReviewEntry = { suggestions: [{ id: 's1', kind: 'delete', at: 'The ferry was late.'.length, text: ' today' }], comments: [] };
    const xml = (packageParts(await renderDocx(input(new Map([[DOC_ID, entry]]), [scene(body)]))))['word/document.xml'] ?? '';
    expect(paragraphOf(xml, 'ferry')).toContain('<w:del');
    expect(paragraphOf(xml, 'boat')).not.toContain('<w:del');
  });
});

describe('a comment whose anchor no longer stands where the entry says', () => {
  it('drops it and names it in the log, rather than wrapping the words that now stand at its offset', async () => {
    const body = 'The boat was late.';
    const entry: ReviewEntry = { suggestions: [], comments: [{ id: 'c1', at: 4, anchor: 'ferry', text: 'Check the timetable.', author: 'Rosa' }] };
    const notes: string[] = [];
    const parts = packageParts(await renderDocx(input(new Map([[DOC_ID, entry]]), [scene(body)]), notes));
    const xml = parts['word/document.xml'] ?? '';
    expect(xml).not.toContain('<w:commentRangeStart');
    expect(xml).not.toContain('<w:commentReference');
    expect(Object.keys(parts)).not.toContain('word/comments.xml');
    expect(notes.some((note) => note.includes('1 comment') && note.includes('dropped'))).toBe(true);
  });

  it('leaves out a comment whose anchor stands in a footnote definition and names it', async () => {
    const body = 'The ferry was late.[^1]\n\n[^1]: The note said fast here.';
    const entry: ReviewEntry = { suggestions: [], comments: [{ id: 'c1', at: body.indexOf('fast'), anchor: 'fast', text: 'Check the timetable.' }] };
    const notes: string[] = [];
    const parts = packageParts(await renderDocx(input(new Map([[DOC_ID, entry]]), [scene(body)]), notes));
    expect(parts['word/document.xml'] ?? '').not.toContain('<w:commentRangeStart');
    expect(Object.keys(parts)).not.toContain('word/comments.xml');
    expect(notes.some((note) => note.includes('1 comment') && note.includes('left out'))).toBe(true);
  });

  it('writes a comment whose anchor reanchor finds elsewhere at the place it now stands', async () => {
    const body = 'The boat was late. The ferry left.';
    const entry: ReviewEntry = { suggestions: [], comments: [{ id: 'c1', at: 4, anchor: 'ferry', text: 'Check the timetable.' }] };
    const xml = (packageParts(await renderDocx(input(new Map([[DOC_ID, entry]]), [scene(body)]))))['word/document.xml'] ?? '';
    const start = xml.indexOf('<w:commentRangeStart');
    const end = xml.indexOf('<w:commentRangeEnd');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(xml.slice(start, end)).toContain('ferry');
    expect(xml.slice(start, end)).not.toContain('boat');
  });
});
