/**
 * The academic recipe's front and back matter (exporter.md §2, Front and back matter; #444):
 * the Deckblatt lines, abstract, lists, abbreviations, the appendix and the declaration page with
 * its signature line, and DOCX's A4 paper and roman-then-arabic page numbers.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate/browser';

import { boilerplateFor } from '../src/boilerplate.js';
import { flatten } from '../src/flatten.js';
import { figureSourcesOf, usedAssetFilesOf } from '../src/figures.js';
import { SIGNATURE_LINE, figureEntriesOf, tableEntriesOf } from '../src/matter.js';
import { renderDocx } from '../src/render-docx.js';
import { renderEpub } from '../src/render-epub.js';
import { parseProse, type ProseBlock } from '../src/prose.js';
import { layoutProsePdf } from '../src/render-prose-pdf.js';
import type { RenderInput } from '../src/render-input.js';
import { renderMarkdown, renderText } from '../src/render-text.js';
import { ACADEMIC_TEMPLATE } from '../src/template.js';
import type { FlatBlock } from '../src/types.js';
import { makeProject, PROJECT_NAME } from './fixture.js';
import { ID_A, pngFile, urlOf } from './figure-fixtures.js';

const ACADEMIC_FIELDS = {
  author: 'M. Ortega',
  institution: 'University of the Coast',
  course: 'MA Creative Writing',
  supervisor: 'Prof. A. Lind',
  subjectSemester: '3. Fachsemester',
  module: 'MA-TIDE-01',
  semester: 'WS 2026/27',
  matriculationNumber: '1234567',
};

const EPUB_META = {
  language: 'en',
  identifier: 'urn:uuid:00000000-0000-4000-8000-000000000444',
  modified: '2026-10-08T09:30:00Z',
  mtime: new Date('2026-10-08T09:30:00Z'),
};

function matterBlocks(): FlatBlock[] {
  return [
    { kind: 'frontmatter', fmKind: 'titlepage' },
    { kind: 'frontmatter', fmKind: 'abstract', text: 'This thesis studies the tide.' },
    { kind: 'frontmatter', fmKind: 'list-of-figures', entries: ['The map'] },
    { kind: 'frontmatter', fmKind: 'list-of-tables', entries: ['Name | Value'] },
    { kind: 'frontmatter', fmKind: 'abbreviations', text: 'MW — mean water' },
    { kind: 'chapter', title: 'Claims', level: 1, number: 1 },
    { kind: 'scene', docId: 'n_1', title: 'Facts', number: 1, body: 'The tide rose.' },
    { kind: 'backmatter', bmKind: 'appendix', text: 'Raw readings.' },
    { kind: 'backmatter', bmKind: 'declaration', text: 'I wrote this thesis myself.', signatureLine: true },
  ];
}

function matterInput(extra: Partial<RenderInput> = {}): RenderInput {
  return {
    blocks: matterBlocks(),
    title: PROJECT_NAME,
    date: '2026-10-08',
    template: ACADEMIC_TEMPLATE,
    toc: true,
    ...ACADEMIC_FIELDS,
    ...extra,
  };
}

async function docxParts(renderInput: RenderInput): Promise<{ xml: string; files: Record<string, Uint8Array> }> {
  const files = unzipSync(await renderDocx(renderInput));
  return { xml: strFromU8(files['word/document.xml'] ?? new Uint8Array()), files };
}

async function docxParagraphs(renderInput: RenderInput): Promise<string[]> {
  const { xml } = await docxParts(renderInput);
  return [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
    .map((match) => [...match[0].matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)].map((run) => run[1] ?? '').join(''))
    .filter((text) => text !== '');
}

/** Each DOCX paragraph's text with whether the paragraph starts a page. */
async function docxParagraphEntries(renderInput: RenderInput): Promise<{ text: string; breakBefore: boolean }[]> {
  const { xml } = await docxParts(renderInput);
  return [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
    .map((match) => ({
      text: [...match[0].matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)].map((run) => run[1] ?? '').join(''),
      breakBefore: /<w:pageBreakBefore\b/.test(match[0]),
    }))
    .filter((entry) => entry.text !== '');
}

describe('front and back matter blocks', () => {
  it('flatten adds the recipe’s pages around the manuscript, in reading order', () => {
    const state = makeProject();
    const blocks = flatten(state, { includeRootIds: ['manuscript'] }, {
      titlePage: true,
      matter: {
        abstract: 'This thesis studies the tide.',
        abbreviations: 'MW — mean water',
        appendix: 'Raw readings.',
        declaration: 'I wrote this thesis myself.',
        listOfFigures: true,
        listOfTables: true,
        declarationPage: true,
      },
    }).blocks;
    const shape = blocks
      .filter((block) => block.kind === 'frontmatter' || block.kind === 'backmatter')
      .map((block) => (block.kind === 'frontmatter' ? `front:${block.fmKind}` : `back:${block.bmKind}`));
    expect(shape).toEqual([
      'front:titlepage',
      'front:abstract',
      'front:list-of-figures',
      'front:list-of-tables',
      'front:abbreviations',
      'back:appendix',
      'back:declaration',
    ]);
    const declaration = blocks.at(-1);
    expect(declaration).toMatchObject({ kind: 'backmatter', bmKind: 'declaration', text: 'I wrote this thesis myself.', signatureLine: true });
    // A text left blank adds no page.
    const noBlank = flatten(state, { includeRootIds: ['manuscript'] }, { titlePage: false, matter: { abstract: '   ', declarationPage: false } }).blocks;
    expect(noBlank.some((block) => block.kind === 'frontmatter' || block.kind === 'backmatter')).toBe(false);
  });

  it('lists the pictures by caption and the tables by header row, skipping fenced code', () => {
    const blocks: FlatBlock[] = [
      {
        kind: 'scene',
        docId: 'n_1',
        title: 'Facts',
        number: 1,
        body: ['![Map](map.png "The map")', '', '| Name | Value |', '| --- | --- |', '| a | 1 |', '', '| Solo |', '| --- |', '| x |', '', '```', '| Not | A table |', '| --- | --- |', '```'].join('\n'),
      },
    ];
    expect(figureEntriesOf(blocks)).toEqual(['The map']);
    expect(tableEntriesOf(blocks)).toEqual(['Name | Value', 'Solo']);
  });

  it('prints the academic Deckblatt lines — Fachsemester, Modul, Semester, Matrikelnummer — under the title', () => {
    const markdown = renderMarkdown(matterInput());
    expect(markdown).toContain([PROJECT_NAME, 'M. Ortega', 'University of the Coast', 'MA Creative Writing', '3. Fachsemester', 'Prof. A. Lind', 'MA-TIDE-01', 'WS 2026/27', '1234567', '2026-10-08'].join('\n\n'));
  });

  it('puts the contents, abstract, lists and abbreviations in the front matter and the appendix and declaration after the body', () => {
    const markdown = renderMarkdown(matterInput());
    const at = (needle: string) => markdown.indexOf(needle);
    expect(at('**Contents**')).toBeGreaterThan(at('# The Lighthouse Keeper'));
    expect(at('**Contents**')).toBeLessThan(at('**Abstract**'));
    expect(at('**Abstract**')).toBeLessThan(at('**List of Figures**'));
    expect(at('**List of Figures**')).toBeLessThan(at('**List of Tables**'));
    expect(at('**List of Tables**')).toBeLessThan(at('**Abbreviations**'));
    expect(at('**Abbreviations**')).toBeLessThan(at('## 1. Claims'));
    expect(at('## 1. Claims')).toBeLessThan(at('**Appendix**'));
    expect(at('**Appendix**')).toBeLessThan(at('**Declaration**'));
    expect(markdown).toContain('- The map');
    expect(markdown).toContain('- Name | Value');
    expect(markdown.trimEnd().endsWith(`Signature: ${SIGNATURE_LINE}`)).toBe(true);
  });

  it('names the pages in the project language and lets a recipe name the declaration heading', () => {
    const german = renderMarkdown(matterInput({ boilerplate: boilerplateFor('de'), author: '' }));
    expect(german).toContain('**Zusammenfassung**');
    expect(german).toContain('**Abbildungsverzeichnis**');
    expect(german).toContain('**Tabellenverzeichnis**');
    expect(german).toContain('**Abkürzungsverzeichnis**');
    expect(german).toContain('**Anhang**');
    expect(german).toContain('**Eigenständigkeitserklärung**');
    expect(german).toContain(`Unterschrift: ${SIGNATURE_LINE}`);
    const named = renderText(matterInput({
      blocks: matterBlocks().map((block) => (block.kind === 'backmatter' && block.bmKind === 'declaration' ? { ...block, heading: 'Eidesstattliche Erklärung' } : block)),
    }));
    expect(named).toContain('EIDESSTATTLICHE ERKLÄRUNG');
  });

  it('writes the declaration as the last page in DOCX, with its heading, the writer’s words and the signature line', async () => {
    const paragraphs = await docxParagraphs(matterInput());
    const at = (needle: string) => paragraphs.indexOf(needle);
    const chapter = paragraphs.lastIndexOf('1. Claims');
    expect(chapter).toBeGreaterThan(at('Abbreviations'));
    expect(at('Appendix')).toBeGreaterThan(chapter);
    expect(at('Declaration')).toBeGreaterThan(at('Appendix'));
    expect(at('I wrote this thesis myself.')).toBeGreaterThan(at('Declaration'));
    expect(paragraphs.at(-1)).toBe(`Signature: ${SIGNATURE_LINE}`);
  });

  it('numbers the DOCX front matter in lower roman and the body in decimal from 1, on A4', async () => {
    const { xml, files } = await docxParts(matterInput({ pageNumbering: 'roman-arabic', pageSize: 'A4' }));
    expect((xml.match(/<w:sectPr/g) ?? []).length).toBe(2);
    expect(xml).toContain('w:fmt="lowerRoman"');
    expect(xml).toContain('w:fmt="decimal"');
    expect(xml).toContain('w:w="11906" w:h="16838"');
    const footers = Object.keys(files).filter((name) => /^word\/footer\d+\.xml$/.test(name));
    expect(footers.length).toBeGreaterThanOrEqual(2);
    expect(footers.some((name) => strFromU8(files[name] ?? new Uint8Array()).includes('PAGE'))).toBe(true);
  });

  it('writes the EPUB matter pages as sections of their own in order, with the declaration last', async () => {
    const files = unzipSync(await renderEpub({ ...matterInput(), ...EPUB_META }));
    const names = Object.keys(files).filter((name) => /^OEBPS\/chapter-\d+\.xhtml$/.test(name)).sort();
    expect(names).toEqual([
      'OEBPS/chapter-001.xhtml',
      'OEBPS/chapter-002.xhtml',
      'OEBPS/chapter-003.xhtml',
      'OEBPS/chapter-004.xhtml',
      'OEBPS/chapter-005.xhtml',
      'OEBPS/chapter-006.xhtml',
      'OEBPS/chapter-007.xhtml',
    ]);
    const textOf = (name: string): string => strFromU8(files[name] ?? new Uint8Array());
    expect(textOf(names[0] ?? '')).toContain('<h1>Abstract</h1>');
    expect(textOf(names[0] ?? '')).toContain('This thesis studies the tide.');
    expect(textOf(names[1] ?? '')).toContain('<h1>List of Figures</h1>');
    expect(textOf(names[1] ?? '')).toContain('<li>The map</li>');
    expect(textOf(names[2] ?? '')).toContain('<li>Name | Value</li>');
    expect(textOf(names[3] ?? '')).toContain('<h1>Abbreviations</h1>');
    expect(textOf(names[4] ?? '')).toContain('1. Claims');
    expect(textOf(names[5] ?? '')).toContain('<h1>Appendix</h1>');
    expect(textOf(names[6] ?? '')).toContain('<h1>Declaration</h1>');
    expect(textOf(names[6] ?? '')).toContain('I wrote this thesis myself.');
    expect(textOf(names[6] ?? '')).toContain(`Signature: ${SIGNATURE_LINE}`);
  });

  it('writes the prose PDF’s matter pages on A4 before the body, with the declaration on the last page', () => {
    const layout = layoutProsePdf(matterInput(), { pageSize: 'A4' });
    expect(layout.pageSize).toBe('A4');
    const pages = layout.pages.map((page) => page.lines.map((line) => line.text).join('\n'));
    const all = pages.join('\n---\n');
    expect(all).toContain('ABSTRACT');
    expect(all).toContain('This thesis studies the tide.');
    expect(all).toContain('LIST OF FIGURES');
    expect(all).toContain('- The map');
    expect(all).toContain('LIST OF TABLES');
    expect(all).toContain('Name | Value');
    expect(all).toContain('ABBREVIATIONS');
    expect(all).toContain('APPENDIX');
    expect(all).toContain('DECLARATION');
    expect(all.indexOf('ABSTRACT')).toBeLessThan(all.indexOf('CHAPTER 1. CLAIMS'));
    expect(all.indexOf('CHAPTER 1. CLAIMS')).toBeLessThan(all.indexOf('APPENDIX'));
    expect(pages.at(-1)).toContain('DECLARATION');
    expect(pages.at(-1)).toContain(`Signature: ${SIGNATURE_LINE}`);
  });

  it('keeps the default DOCX’s one section and adds no page number when the recipe asks for none', async () => {
    const { xml, files } = await docxParts(matterInput());
    expect((xml.match(/<w:sectPr/g) ?? []).length).toBe(1);
    expect(xml).not.toContain('lowerRoman');
    expect(Object.keys(files).filter((name) => name.startsWith('word/footer'))).toHaveLength(0);
    const letter = await docxParts(matterInput({ pageSize: 'Letter' }));
    expect(letter.xml).toContain('w:w="12240" w:h="15840"');
  });

  it('makes the Study › Thesis recipe the academic submission with the matter and A4 roman numbering', () => {
    const raw = readFileSync(fileURLToPath(new URL('../../../apps/desktop/public/halls/study.json', import.meta.url)), 'utf8');
    const study = JSON.parse(raw) as { starters: { id: string; recipes?: { format: string; templateId?: string; options?: Record<string, unknown> }[] }[] };
    const thesis = study.starters.find((starter) => starter.id === 'thesis');
    expect(thesis?.recipes?.[0]).toMatchObject({
      format: 'docx',
      templateId: 'academic',
      options: { titlePage: true, toc: true, pageSize: 'A4', pageNumbering: 'roman-arabic', listOfFigures: true, listOfTables: true, declarationPage: true },
    });
  });
});

describe('the review findings on the academic recipe', () => {
  const cited = (): FlatBlock[] =>
    matterBlocks().map((block) => (block.kind === 'scene' ? { ...block, body: 'The tide rose.[^1]\n\n[^1]: A note at the end.' } : block));

  it('keeps the endnotes before the declaration in the prose PDF', () => {
    const layout = layoutProsePdf(matterInput({ blocks: cited() }), { notes: 'endnote', pageSize: 'A4' });
    const pages = layout.pages.map((page) => page.lines.map((line) => line.text).join('\n'));
    const notesAt = pages.findIndex((text) => text.includes('NOTES') && text.includes('A note at the end.'));
    const declarationAt = pages.findIndex((text) => text.includes('DECLARATION'));
    expect(notesAt).toBeGreaterThanOrEqual(0);
    expect(declarationAt).toBeGreaterThan(notesAt);
    expect(pages.at(-1)).toContain('DECLARATION');
    expect(pages.at(-1)).toContain(`Signature: ${SIGNATURE_LINE}`);
  });

  it('keeps the EPUB endnotes file before the declaration in the spine', async () => {
    const files = unzipSync(await renderEpub({ ...matterInput({ blocks: cited() }), notes: 'endnote', ...EPUB_META }));
    const opf = strFromU8(files['OEBPS/content.opf'] ?? new Uint8Array());
    const spine = opf.slice(opf.indexOf('<spine'), opf.indexOf('</spine>'));
    const ids = [...spine.matchAll(/<itemref idref="([^"]+)"/g)].map((match) => match[1] ?? '');
    const chapters = ids.filter((id) => id.startsWith('chapter-'));
    const lastChapter = chapters.at(-1) ?? '';
    expect(ids.indexOf('endnotes')).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf('endnotes')).toBeLessThan(ids.indexOf(lastChapter));
    const lastFile = `OEBPS/${lastChapter}.xhtml`;
    expect(strFromU8(files[lastFile] ?? new Uint8Array())).toContain('<h1>Declaration</h1>');
    expect(strFromU8(files[lastFile] ?? new Uint8Array())).toContain('I wrote this thesis myself.');
    expect(strFromU8(files['OEBPS/endnotes.xhtml'] ?? new Uint8Array())).toContain('A note at the end.');
  });

  it('starts a loose first scene on a page of its own after the front matter in the prose PDF', () => {
    const blocks: FlatBlock[] = [
      { kind: 'frontmatter', fmKind: 'titlepage' },
      { kind: 'frontmatter', fmKind: 'abstract', text: 'A short abstract.' },
      { kind: 'scene', docId: 'n_1', title: 'Opening', number: 1, body: 'The tide rose.' },
    ];
    const layout = layoutProsePdf(matterInput({ blocks }), { pageSize: 'A4' });
    const pages = layout.pages.map((page) => page.lines.map((line) => line.text).join('\n'));
    const abstractAt = pages.findIndex((text) => text.includes('ABSTRACT'));
    const sceneAt = pages.findIndex((text) => text.includes('The tide rose.'));
    expect(abstractAt).toBeGreaterThanOrEqual(0);
    expect(sceneAt).toBeGreaterThan(abstractAt);
    expect(pages[abstractAt] ?? '').not.toContain('The tide rose.');
  });

  it('starts a loose first scene on a body page after the front matter in DOCX unless a section break does', async () => {
    const front: FlatBlock[] = [
      { kind: 'frontmatter', fmKind: 'titlepage' },
      { kind: 'frontmatter', fmKind: 'abstract', text: 'A short abstract.' },
    ];
    const scene: FlatBlock = { kind: 'scene', docId: 'n_1', title: 'Opening', number: 1, body: 'The tide rose.' };
    const entries = await docxParagraphEntries(matterInput({ blocks: [...front, scene] }));
    expect(entries.find((entry) => entry.text === 'The tide rose.')?.breakBefore).toBe(true);
    // A roman-then-arabic recipe already starts the body in a new section, so no second page break is needed.
    const split = await docxParagraphEntries(matterInput({ blocks: [...front, scene], pageNumbering: 'roman-arabic' }));
    expect(split.find((entry) => entry.text === 'The tide rose.')?.breakBefore).toBe(false);
    // A chapter heading carries its own page break; the scene under it must not add another.
    const chapter: FlatBlock = { kind: 'chapter', title: 'Claims', level: 1, number: 1 };
    const withChapter = await docxParagraphEntries(matterInput({ blocks: [...front, chapter, scene] }));
    expect(withChapter.find((entry) => entry.text === 'The tide rose.')?.breakBefore).toBe(false);
  });

  it('parses a matter field as one Markdown document in DOCX, keeping code blocks and reference definitions whole', async () => {
    const appendix = [
      '```',
      '# alpha',
      '',
      '# beta',
      '```',
      '',
      '![Chart][map]',
      '',
      `[map]: ${urlOf(pngFile(ID_A))}`,
    ].join('\n');
    const blocks = matterBlocks().map((block) => (block.kind === 'backmatter' && block.bmKind === 'appendix' ? { ...block, text: appendix } : block));
    const paragraphs = await docxParagraphs(matterInput({ blocks }));
    // A blank line inside the fenced code block keeps both code lines as code, with their `#` intact.
    expect(paragraphs).toContain('# alpha');
    expect(paragraphs).toContain('# beta');
    // The reference definition after a blank line still resolves the picture above it.
    expect(paragraphs).toContain('Chart');
    expect(paragraphs).not.toContain('![Chart][map]');
    expect(paragraphs.filter((text) => text.includes('```'))).toEqual([]);
  });

  it('applies the Markdown picture settings to matter text and discovers its pictures', () => {
    const url = urlOf(pngFile(ID_A));
    const blocks = matterBlocks().map((block) => (block.kind === 'backmatter' && block.bmKind === 'appendix' ? { ...block, text: `![Chart](${url})\n\nRaw readings.` } : block));
    const markdown = renderMarkdown(matterInput({ blocks, pictures: 'drop' }));
    expect(markdown).not.toContain(url);
    expect(markdown).toContain('Raw readings.');
    const matter: FlatBlock = { kind: 'backmatter', bmKind: 'appendix', text: `![Chart](${url})` };
    expect(figureSourcesOf([matter]).map((ref) => ref.url)).toEqual([url]);
    expect(usedAssetFilesOf([matter])).toEqual([pngFile(ID_A)]);
  });
});

describe('the second review findings on the academic recipe', () => {
  it('keeps the notes in plain-text front and back matter and drains them before the declaration', () => {
    const blocks = matterBlocks().map((block) =>
      block.kind === 'backmatter' && block.bmKind === 'appendix' ? { ...block, text: 'Claim[^1].\n\n[^1]: Supporting evidence.' } : block,
    );
    for (const notes of ['footnote', 'endnote'] as const) {
      const text = renderText(matterInput({ blocks, notes }));
      expect(text).toContain('Claim[1].');
      expect(text).toContain('Supporting evidence.');
      expect(text.indexOf('Supporting evidence.')).toBeLessThan(text.indexOf('DECLARATION'));
      expect(text.trimEnd().endsWith(`Signature: ${SIGNATURE_LINE}`)).toBe(true);
    }
  });

  it('keeps Word endnotes ahead of the declaration and puts the declaration’s own notes at its page foot', async () => {
    const blocks = matterBlocks().map((block) => {
      if (block.kind === 'scene') return { ...block, body: 'The tide rose.[^1]\n\n[^1]: A note before the declaration.' };
      if (block.kind === 'backmatter' && block.bmKind === 'declaration') {
        return { ...block, text: 'I wrote this thesis myself.[^1]\n\n[^1]: Declaration evidence.' };
      }
      return block;
    });
    const { xml, files } = await docxParts(matterInput({ blocks, notes: 'endnote', pageNumbering: 'roman-arabic' }));
    const sections = xml.match(/<w:sectPr[^>]*>[\s\S]*?<\/w:sectPr>/g) ?? [];
    expect(sections.length).toBe(3);
    const endnoteProp = '<w:endnotePr><w:pos w:val="sectEnd"/><w:numRestart w:val="continuous"/></w:endnotePr>';
    for (const section of sections.slice(0, -1)) expect(section).toContain(endnoteProp);
    expect(sections.at(-1) ?? '').not.toContain('<w:endnotePr');
    const signature = `Signature: ${SIGNATURE_LINE}`;
    expect(xml.indexOf(signature)).toBeGreaterThan(xml.lastIndexOf('<w:endnotePr'));
    expect(xml).toContain('<w:endnoteReference w:id="1"/>');
    expect(xml).not.toContain('endnoteReference w:id="2"');
    expect(xml).toContain('<w:footnoteReference w:id="1"/>');
    expect(strFromU8(files['word/endnotes.xml'] ?? new Uint8Array())).toContain('A note before the declaration.');
    expect(strFromU8(files['word/footnotes.xml'] ?? new Uint8Array())).toContain('Declaration evidence.');
  });

  it('keeps a full footnote page from spilling across a forced page break in the prose PDF', () => {
    const paragraphs = ['First paragraph.[^1]', ...Array.from({ length: 18 }, (_, index) => `Line ${index + 2}.`)].join('\n\n');
    const note = `[^1]: ${'Supporting evidence '.repeat(12).trim()}.`;
    const blocks: FlatBlock[] = [
      { kind: 'frontmatter', fmKind: 'titlepage' },
      { kind: 'frontmatter', fmKind: 'abstract', text: `${paragraphs}\n\n${note}` },
      { kind: 'scene', docId: 'n_1', title: 'Opening', number: 1, body: 'The tide rose.' },
    ];
    const layout = layoutProsePdf(matterInput({ blocks }), { pageSize: 'Letter' });
    const pages = layout.pages.map((page) => page.lines.map((line) => line.text).join('\n'));
    const sceneAt = pages.findIndex((text) => text.includes('The tide rose.'));
    expect(sceneAt).toBeGreaterThanOrEqual(0);
    expect(pages[sceneAt] ?? '').not.toContain('Line ');
    expect(pages[sceneAt] ?? '').not.toContain('First paragraph');
    expect(pages[sceneAt] ?? '').not.toContain('Supporting evidence');
    expect(pages.join('\n---\n')).toContain('Supporting evidence');
  });

  it('escapes generated Markdown list entries so a caption or table header stays literal text', () => {
    const blocks = matterBlocks().map((block) =>
      block.kind === 'frontmatter' && block.fmKind === 'list-of-tables' ? { ...block, entries: ['![chart](assets/chart.png) | Value'] } : block,
    );
    const markdown = renderMarkdown(matterInput({ blocks, pictures: 'drop' }));
    expect(markdown).not.toContain('![chart](assets/chart.png)');
    expect(markdown).toContain('- \\!\\[chart\\]\\(assets/chart.png\\) | Value');
  });

  it('lists a picture placed in a referenced scene note', () => {
    const blocks: FlatBlock[] = [
      { kind: 'scene', docId: 'n_1', title: 'Facts', number: 1, body: 'Claim.[^1]\n\n[^1]: See ![Chart](chart.png "The chart").' },
    ];
    expect(figureEntriesOf(blocks)).toEqual(['The chart']);
  });
});

describe('the third review findings on the academic recipe', () => {
  const textOfBlocks = (blocks: readonly ProseBlock[]): string =>
    blocks
      .map((block) => {
        if (block.kind === 'paragraph' || block.kind === 'heading') return block.runs.map((run) => run.text).join('');
        if (block.kind === 'code') return block.text;
        if (block.kind === 'quote') return textOfBlocks(block.blocks);
        if (block.kind === 'list') return block.items.map((item) => textOfBlocks(item)).join(' ');
        return '';
      })
      .join(' ');

  const runsOfParagraph = (blocks: readonly ProseBlock[], needle: string): readonly { readonly text: string; readonly noteId?: string }[] | undefined => {
    for (const block of blocks) {
      if (block.kind === 'paragraph') {
        if (block.runs.map((run) => run.text).join('').includes(needle)) return block.runs;
      } else if (block.kind === 'quote') {
        const found = runsOfParagraph(block.blocks, needle);
        if (found !== undefined) return found;
      } else if (block.kind === 'list') {
        for (const item of block.items) {
          const found = runsOfParagraph(item, needle);
          if (found !== undefined) return found;
        }
      }
    }
    return undefined;
  };

  it('splits an appendix note too tall to sit beside its marker instead of moving the marker forever', () => {
    // A note of 51 or 52 lines needs more room than a page leaves beside its own marker row, so moving the marker can
    // never make it fit; the marker stays and the note continues at the following pages' feet.
    for (const rows of [50, 51]) {
      const code = Array.from({ length: rows }, (_, index) => `    row ${index + 1}`);
      const appendix = ['Claim[^1].', '', '[^1]: Reading.', '', '    ```', ...code, '    ```'].join('\n');
      const blocks = matterBlocks().map((block) => (block.kind === 'backmatter' && block.bmKind === 'appendix' ? { ...block, text: appendix } : block));
      const layout = layoutProsePdf(matterInput({ blocks }), { pageSize: 'Letter' });
      const pages = layout.pages.map((page) => page.lines.map((line) => line.text).join('\n'));
      const all = pages.join('\n---\n');
      expect(pages.length).toBeLessThan(30);
      const appendixAt = pages.findIndex((text) => text.includes('APPENDIX'));
      expect(appendixAt).toBeGreaterThanOrEqual(0);
      expect(pages[appendixAt] ?? '').toContain('Claim');
      expect(all).toContain('row 1');
      expect(all).toContain(`row ${rows}`);
      expect(pages.at(-1)).toContain('DECLARATION');
    }
  });

  it('keeps a matter note’s label apart from the manuscript’s, so no claim cites another part’s source', () => {
    const blocks = matterBlocks().map((block) => {
      if (block.kind === 'scene') return { ...block, body: 'The tide rose.[^1]\n\n[^1]: Manuscript source.' };
      if (block.kind === 'frontmatter' && block.fmKind === 'abstract') return { ...block, text: 'This thesis studies the tide.[^1]\n\n[^1]: Abstract source.' };
      if (block.kind === 'backmatter' && block.bmKind === 'appendix') {
        return { ...block, text: ['Raw readings.[^1]', '', '[^1]: Appendix source.', '', '```', '[^1] inside a code example', '```'].join('\n') };
      }
      return block;
    });
    const markdown = renderMarkdown(matterInput({ blocks }));
    const parsed = parseProse(markdown);
    const noteOf = (needle: string): string => {
      const id = runsOfParagraph(parsed.blocks, needle)?.find((run) => run.noteId !== undefined)?.noteId;
      return id === undefined ? '' : textOfBlocks(parsed.notes.get(id) ?? []);
    };
    expect(noteOf('The tide rose.')).toContain('Manuscript source.');
    expect(noteOf('This thesis studies the tide.')).toContain('Abstract source.');
    expect(noteOf('Raw readings.')).toContain('Appendix source.');
    // A code example is never a note, so its `[^1]` stays the text it is.
    expect(markdown).toContain('[^1] inside a code example');
  });

  it('keeps the recipe’s own front-matter list as the book’s list, without appending a second one', () => {
    const crossref = {
      items: new Map(),
      figures: { heading: 'List of Figures', field: 'Figure', entries: [{ display: 'Figure 1', title: 'The map' }] },
      tables: { heading: 'List of Tables', field: 'Table', entries: [{ display: 'Table 1', title: 'Votes' }] },
    };
    const withLists = matterBlocks().filter((block) => block.kind === 'frontmatter' && block.fmKind !== 'list-of-figures' && block.fmKind !== 'list-of-tables');
    const markdown = renderMarkdown(matterInput({ blocks: matterBlocks(), crossref }));
    expect(markdown).toContain('**List of Figures**');
    expect(markdown).not.toContain('# List of Figures');
    expect(markdown).not.toContain('Figure 1');
    const text = renderText(matterInput({ blocks: matterBlocks(), crossref }));
    expect(text).not.toContain('FIGURE 1');
    // A recipe without the front-matter lists still gets the generated ones at the book's end.
    const plain = renderMarkdown(matterInput({ blocks: withLists, crossref }));
    expect(plain).toContain('# List of Figures');
    expect(plain).toContain('- Figure 1: The map');
    expect(plain).toContain('# List of Tables');
  });
});
describe('the fourth review findings on the academic recipe', () => {
  const noteIdIn = (blocks: readonly ProseBlock[], needle: string): string | undefined => {
    for (const block of blocks) {
      if (block.kind === 'paragraph') {
        if (block.runs.map((run) => run.text).join('').includes(needle)) return block.runs.find((run) => run.noteId !== undefined)?.noteId;
      } else if (block.kind === 'quote') {
        const found = noteIdIn(block.blocks, needle);
        if (found !== undefined) return found;
      } else if (block.kind === 'list') {
        for (const item of block.items) {
          const found = noteIdIn(item, needle);
          if (found !== undefined) return found;
        }
      }
    }
    return undefined;
  };

  const noteText = (blocks: readonly ProseBlock[]): string =>
    blocks
      .map((block) => {
        if (block.kind === 'paragraph' || block.kind === 'heading') return block.runs.map((run) => run.text).join('');
        if (block.kind === 'code') return block.text;
        if (block.kind === 'quote') return noteText(block.blocks);
        if (block.kind === 'list') return block.items.map((item) => noteText(item)).join(' ');
        return '';
      })
      .join(' ');

  it('moves a marker inside a moved note with it, so a note in a note still cites its own part', () => {
    const blocks = matterBlocks().map((block) => {
      if (block.kind === 'scene') return { ...block, body: 'The tide rose.[^1]\n\n[^1]: Manuscript source.\n\n[^2]: Manuscript second source.' };
      if (block.kind === 'frontmatter' && block.fmKind === 'abstract') {
        return { ...block, text: 'This thesis studies the tide.[^1]\n\n[^1]: Abstract source, with [^2].\n\n[^2]: Abstract second source.' };
      }
      return block;
    });
    const parsed = parseProse(renderMarkdown(matterInput({ blocks })));
    const outer = parsed.notes.get(noteIdIn(parsed.blocks, 'This thesis studies the tide.') ?? '') ?? [];
    expect(noteText(outer)).toContain('Abstract source');
    const nested = parsed.notes.get(noteIdIn(outer, 'Abstract source') ?? '') ?? [];
    expect(noteText(nested)).toContain('Abstract second source.');
    expect(noteText(nested)).not.toContain('Manuscript second source.');
  });

  it('measures a note label past an escaped bracket, so a moved note stays a definition', () => {
    const blocks = matterBlocks().map((block) => {
      if (block.kind === 'scene') return { ...block, body: 'The tide rose.[^a\\]b]\n\n[^a\\]b]: Manuscript source.' };
      if (block.kind === 'frontmatter' && block.fmKind === 'abstract') return { ...block, text: 'This thesis studies the tide.[^a\\]b]\n\n[^a\\]b]: Abstract source.' };
      return block;
    });
    const markdown = renderMarkdown(matterInput({ blocks }));
    expect(markdown).not.toContain('[^matter-1]b]');
    const parsed = parseProse(markdown);
    expect(noteText(parsed.notes.get(noteIdIn(parsed.blocks, 'The tide rose.') ?? '') ?? [])).toContain('Manuscript source.');
    expect(noteText(parsed.notes.get(noteIdIn(parsed.blocks, 'This thesis studies the tide.') ?? '') ?? [])).toContain('Abstract source.');
  });

  it('never gives a moved note a label another matter field already defines', () => {
    const blocks = matterBlocks().map((block) => {
      if (block.kind === 'scene') return { ...block, body: 'The tide rose.[^1]\n\n[^1]: Manuscript source.' };
      if (block.kind === 'frontmatter' && block.fmKind === 'abstract') {
        return { ...block, text: 'This thesis studies the tide.[^1]\n\n[^1]: Abstract source, see also [^matter-1].' };
      }
      if (block.kind === 'backmatter' && block.bmKind === 'appendix') return { ...block, text: 'Raw readings.[^matter-1]\n\n[^matter-1]: Appendix source.' };
      return block;
    });
    const parsed = parseProse(renderMarkdown(matterInput({ blocks })));
    const outer = parsed.notes.get(noteIdIn(parsed.blocks, 'This thesis studies the tide.') ?? '') ?? [];
    expect(noteText(outer)).toContain('Abstract source');
    expect(noteText(parsed.notes.get(noteIdIn(outer, 'Abstract source') ?? '') ?? [])).toContain('Appendix source.');
    expect(noteText(parsed.notes.get(noteIdIn(parsed.blocks, 'Raw readings.') ?? '') ?? [])).toContain('Appendix source.');
  });
});