/**
 * The academic and professional export templates (#424) — exporter.md §2, Export templates.
 *
 * The prose goldens are pinned whole (Markdown and plain text), the DOCX goldens as the ordered
 * paragraph texts of the file, and the bus test proves the new recipe options and the template id
 * cross `recipe.save` to a compile.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate/browser';
import { flatten } from '../src/flatten.js';
import { renderDocx } from '../src/render-docx.js';
import { renderEpub } from '../src/render-epub.js';
import { layoutProsePdf } from '../src/render-prose-pdf.js';
import { renderMarkdown, renderText } from '../src/render-text.js';
import { outlineOf, type RenderInput } from '../src/render-input.js';
import {
  ACADEMIC_TEMPLATE,
  ACADEMIC_TEMPLATE_ID,
  DEFAULT_TEMPLATE,
  EXPORT_TEMPLATES,
  PROFESSIONAL_TEMPLATE,
  PROFESSIONAL_TEMPLATE_ID,
  resolveTemplate,
  type ExportTemplate,
} from '../src/template.js';
import type { FlatBlock } from '../src/types.js';
import { makeProject, PROJECT_NAME, IDS, withSceneStyle } from './fixture.js';
import { exporterRig, okValue, outputOf } from './rig.js';

const golden = (name: string): string => readFileSync(fileURLToPath(new URL(`./golden/${name}`, import.meta.url)), 'utf8');

const EPUB_META = {
  language: 'en',
  identifier: 'urn:uuid:00000000-0000-4000-8000-000000000424',
  modified: '2026-10-08T09:30:00Z',
  mtime: new Date('2026-10-08T09:30:00Z'),
};

function blocksOf(styledStorm = false) {
  const state = makeProject();
  if (styledStorm) withSceneStyle(state, IDS.storm, 'section');
  return flatten(state, { includeRootIds: ['manuscript'] }, { titlePage: true }).blocks;
}

const ACADEMIC_FIELDS = {
  author: 'M. Ortega',
  institution: 'University of the Coast',
  course: 'MA Creative Writing',
  supervisor: 'Prof. A. Lind',
};

function input(template: ExportTemplate, extra: Partial<RenderInput> = {}): RenderInput {
  return {
    blocks: blocksOf(template === PROFESSIONAL_TEMPLATE),
    title: PROJECT_NAME,
    author: 'M. Ortega',
    date: '2026-10-08',
    template,
    toc: true,
    ...extra,
  };
}

function academicInput(): RenderInput {
  return input(ACADEMIC_TEMPLATE, ACADEMIC_FIELDS);
}

function professionalInput(): RenderInput {
  return input(PROFESSIONAL_TEMPLATE);
}

function reportInput(blocks: readonly FlatBlock[], template = PROFESSIONAL_TEMPLATE): RenderInput {
  return { blocks, title: 'Report', author: '', date: '2026-10-08', template, toc: false };
}

const PICTURE_BODY = [
  '![Map][map]',
  '',
  '[![Logo](logo.png)](https://example.com)',
  '',
  '![Chart](chart.png)',
  '',
  'The first claim.',
  '',
  'The second claim.',
  '',
  '[map]: map.png',
].join('\n');

function pictureInput(pictures: 'drop' | 'copy'): RenderInput {
  const blocks: readonly FlatBlock[] = [
    { kind: 'chapter', title: 'Claims', level: 1, number: 1 },
    { kind: 'scene', docId: IDS.landing, title: 'Facts', body: PICTURE_BODY, number: 1 },
  ];
  return { ...reportInput(blocks), pictures };
}

async function docxParagraphs(renderInput: RenderInput): Promise<string[]> {
  const files = unzipSync(await renderDocx(renderInput));
  const xml = strFromU8(files['word/document.xml'] ?? new Uint8Array());
  return [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
    .map((match) => [...match[0].matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)].map((run) => run[1] ?? '').join(''))
    .filter((text) => text !== '');
}

/** Every number the professional Markdown prints at the start of a heading or paragraph, in order. */
function printedNumbers(markdown: string): string[] {
  return markdown
    .split('\n')
    .flatMap((line) => {
      const match = /^(?:#{1,6} )?(\d+(?:\.\d+)*) /.exec(line);
      return match?.[1] === undefined ? [] : [match[1]];
    });
}

describe('the template list', () => {
  it('ships default, academic and professional, and resolves each by id', () => {
    expect(EXPORT_TEMPLATES.map((template) => template.id)).toEqual(['default', 'academic', 'professional']);
    expect(resolveTemplate(ACADEMIC_TEMPLATE_ID).template).toBe(ACADEMIC_TEMPLATE);
    expect(resolveTemplate(PROFESSIONAL_TEMPLATE_ID).template).toBe(PROFESSIONAL_TEMPLATE);
    expect(resolveTemplate('default').template).toBe(DEFAULT_TEMPLATE);
  });

  it('falls back to the default template with a note for an id this build does not know', () => {
    const resolved = resolveTemplate('ghost');
    expect(resolved.template).toBe(DEFAULT_TEMPLATE);
    expect(resolved.note).toContain('"ghost" is not known in this build');
  });
});

describe('the academic template — title page fields and prose goldens', () => {
  it('pins the Markdown golden', () => {
    expect(renderMarkdown(academicInput())).toBe(golden('template-academic.md'));
  });

  it('pins the plain-text golden', () => {
    expect(renderText(academicInput())).toBe(golden('template-academic.txt'));
  });

  it('omits a title-page field that has no text, keeping the order institution, course, supervisor, date', () => {
    const out = renderMarkdown(input(ACADEMIC_TEMPLATE, { institution: 'University of the Coast', supervisor: 'Prof. A. Lind', author: '' }));
    expect(out).toContain(`# ${PROJECT_NAME}\n\nUniversity of the Coast\n\nProf. A. Lind\n\n2026-10-08\n`);
    expect(out).not.toContain('MA Creative Writing');
  });

  it('pins the DOCX golden', async () => {
    expect((await docxParagraphs(academicInput())).join('\n')).toBe(golden('template-academic.docx.txt'));
  });

  it('writes the academic lines on the EPUB title page too', async () => {
    const files = unzipSync(await renderEpub({ ...academicInput(), ...EPUB_META }));
    const titlePage = strFromU8(files['OEBPS/titlepage.xhtml'] ?? new Uint8Array());
    expect(titlePage).toContain('<p class="institution">University of the Coast</p>');
    expect(titlePage).toContain('<p class="course">MA Creative Writing</p>');
    expect(titlePage).toContain('<p class="supervisor">Prof. A. Lind</p>');
    expect(titlePage).toContain('<p class="date">2026-10-08</p>');
  });

  it('wraps every academic PDF title-page field in full and moves the next field down by its height', () => {
    const author = 'B'.repeat(100);
    const institution = 'University of the Coast '.repeat(4).trim();
    const layout = layoutProsePdf(input(ACADEMIC_TEMPLATE, { ...ACADEMIC_FIELDS, author, institution }), {});
    const pages = layout.pages.filter((page) => page.kind === 'title');
    expect(pages).toHaveLength(1);
    const texts = pages[0]?.lines.map((line) => line.text) ?? [];
    expect(texts).toEqual([
      PROJECT_NAME,
      author.slice(0, 65),
      author.slice(65),
      institution.slice(0, 65),
      institution.slice(65),
      'MA Creative Writing',
      'Prof. A. Lind',
      '2026-10-08',
    ]);
  });

  it('continues academic PDF title-page fields onto another title page instead of losing them', () => {
    const author = 'C'.repeat(65 * 18);
    const layout = layoutProsePdf(input(ACADEMIC_TEMPLATE, { ...ACADEMIC_FIELDS, author }), {});
    const pages = layout.pages.filter((page) => page.kind === 'title');
    expect(pages.length).toBeGreaterThan(1);
    const texts = pages.flatMap((page) => page.lines.map((line) => line.text));
    expect(texts.filter((text) => /^C+$/.test(text)).join('')).toBe(author);
    expect(texts).toContain('MA Creative Writing');
    expect(texts).toContain('Prof. A. Lind');
    expect(texts).toContain('2026-10-08');
  });
});

describe('the professional template — one numbering sequence for headings and paragraphs', () => {
  it('pins the Markdown golden', () => {
    expect(renderMarkdown(professionalInput())).toBe(golden('template-professional.md'));
  });

  it('pins the plain-text golden', () => {
    expect(renderText(professionalInput())).toBe(golden('template-professional.txt'));
  });

  it('pins the DOCX golden', async () => {
    expect((await docxParagraphs(professionalInput())).join('\n')).toBe(golden('template-professional.docx.txt'));
  });

  it('carries the numbered headings and paragraphs into the prose PDF', () => {
    const layout = layoutProsePdf(professionalInput(), {});
    const text = layout.pages.flatMap((page) => page.lines.map((line) => line.text)).join('\n');
    expect(text).toContain('1 CHAPTER ONE');
    expect(text).toContain('1.3 THE STORM');
    expect(text).toContain('1.3.1 He counted the ships, and the ships counted him.');
    expect(text).toContain('2.1 Light, at last.');
  });

  it('numbers an untitled heading through its localized fallback title, matching its paragraphs', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'chapter', title: 'Part One', level: 1, number: 1, part: true },
      { kind: 'chapter', title: '', level: 2, number: 1 },
      { kind: 'scene', docId: IDS.landing, title: 'Facts', body: 'A line.', number: 1 },
    ];
    const out = renderMarkdown(reportInput(blocks));
    expect(out).toContain('## 1 Part One');
    expect(out).toContain('### 1.1 Chapter 1');
    expect(out).toContain('1.1.1 A line.');
  });

  it('keeps an untitled heading bare under the default template', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'chapter', title: 'Part One', level: 1, number: 1, part: true },
      { kind: 'chapter', title: '', level: 2, number: 1 },
      { kind: 'scene', docId: IDS.landing, title: 'Facts', body: 'A line.', number: 1 },
    ];
    const out = renderMarkdown(reportInput(blocks, DEFAULT_TEMPLATE));
    expect(out).toContain('## Part One');
    expect(out).toContain('### Chapter 1');
    expect(out).not.toContain('## 1 Part One');
    expect(out).toContain('A line.');
  });

  it('numbers headings and paragraphs from one counter, so no number means two things', () => {
    // The fixture's collision case: two paragraphs, then a section heading, then its paragraphs.
    const out = renderMarkdown(professionalInput());
    expect(out).toContain('## 1 Chapter One');
    expect(out).toContain('1.1 The ferry was late, as always.');
    expect(out).toContain('1.2 Elena *stepped* onto the **quay** and [waved](https://example.com/wave).');
    expect(out).toContain('### 1.3 The Storm');
    expect(out).toContain('1.3.1 He counted the ships, and the ships counted him.');
    expect(out).toContain('1.3.2 The glass fell all night.');
    expect(out).toContain('## 2 Chapter Two');
    expect(out).toContain('2.1 Light, at last.');
    // The loose prologue before the first heading is left unnumbered.
    expect(out).toContain('\nThe keeper had been alone on the rock for nine years.\n');
    expect(printedNumbers(out)).toEqual(['1', '1.1', '1.2', '1.3', '1.3.1', '1.3.2', '2', '2.1']);
    expect(new Set(printedNumbers(golden('template-professional.md'))).size).toBe(printedNumbers(golden('template-professional.md')).length);
  });

  it('gives the first section of a chapter 1.1 and its first paragraph 1.1.1, and the next paragraph in the chapter 1.2', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'chapter', title: 'Report', level: 1, number: 1 },
      { kind: 'scene', docId: 'n_section1', title: 'Facts', body: 'The first fact.\n\nThe second fact.', number: 1, style: 'section' },
      { kind: 'scene', docId: IDS.landing, title: 'More', body: 'After the section.', number: 2 },
    ];
    expect(renderMarkdown(reportInput(blocks))).toBe(
      ['## 1 Report', '', '### 1.1 Facts', '', '1.1.1 The first fact.', '', '1.1.2 The second fact.', '', '1.2 After the section.', ''].join('\n'),
    );
  });

  it('leaves a section heading and its text before the first chapter unnumbered, and starts the chapter at 1', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'scene', docId: 'n_preface', title: 'Preface', body: 'Before the first chapter.', number: 1, style: 'section' },
      { kind: 'chapter', title: 'Chapter One', level: 1, number: 1 },
      { kind: 'scene', docId: IDS.landing, title: 'Landing', body: 'The chapter begins.', number: 1 },
    ];
    const out = renderMarkdown(reportInput(blocks));
    expect(out).toContain('### Preface\n\nBefore the first chapter.');
    expect(out).toContain('## 1 Chapter One');
    expect(out).toContain('1.1 The chapter begins.');
  });

  it('caps the number at six segments, matching the deepest heading style', () => {
    const blocks: readonly FlatBlock[] = [
      { kind: 'chapter', title: 'Deep', level: 6, number: 1 },
      { kind: 'scene', docId: IDS.landing, title: 'Facts', body: 'A line.', number: 1 },
    ];
    const outline = outlineOf(reportInput(blocks));
    expect(outline.headings[0]?.headingNumber).toBe('1.1.1.1.1.1');
    expect(outline.paragraphNumbers.get(blocks[1] as FlatBlock)).toEqual(['1.1.1.1.1.2']);
  });
});

describe('one definition of a numbered paragraph every format shares', () => {
  const BODY = [
    'The first claim.',
    '',
    '| Col A | Col B |',
    '| --- | --- |',
    '| a1 | b1 |',
    '| a2 | b2 |',
    '',
    '<div>raw html block</div>',
    '',
    '[^unused]: an unreferenced note',
    '',
    'The second claim.',
  ].join('\n');
  const BLOCKS: readonly FlatBlock[] = [
    { kind: 'chapter', title: 'Claims', level: 1, number: 1 },
    { kind: 'scene', docId: IDS.landing, title: 'Facts', body: BODY, number: 1 },
  ];
  const blockInput = (): RenderInput => reportInput(BLOCKS);

  it('pins the Markdown golden: a table row, raw HTML and an unreferenced footnote definition are not numbered', () => {
    const out = renderMarkdown(blockInput());
    expect(out).toBe(golden('template-professional-blocks.md'));
    expect(out).toContain('1.1 The first claim.');
    expect(out).toContain('1.2 The second claim.');
    expect(out).not.toMatch(/^1\.\d+ \|/m);
    expect(out).not.toMatch(/^1\.\d+ <div>/m);
    expect(out).not.toMatch(/^1\.\d+ \[\^unused\]:/m);
  });

  it('pins the plain-text golden, numbering the same two paragraphs', () => {
    const out = renderText(blockInput());
    expect(out).toBe(golden('template-professional-blocks.txt'));
    expect(out).not.toMatch(/^1\.\d+ Col A/m);
    expect(out).not.toMatch(/^1\.\d+ <div>/m);
    expect(out).not.toMatch(/^1\.\d+ \[\^unused\]:/m);
  });

  it('pins the DOCX golden, numbering the same two paragraphs', async () => {
    const out = (await docxParagraphs(blockInput())).join('\n');
    expect(out).toBe(golden('template-professional-blocks.docx.txt'));
    expect(out).not.toContain('1.2 Col A');
  });

  it('numbers the same two paragraphs in EPUB and the prose PDF', async () => {
    const files = unzipSync(await renderEpub({ ...blockInput(), ...EPUB_META }));
    const chapter = strFromU8(files['OEBPS/chapter-001.xhtml'] ?? new Uint8Array());
    expect(chapter).toContain('<p>1.1 The first claim.</p>');
    expect(chapter).toContain('<p>1.2 The second claim.</p>');
    expect(chapter).not.toContain('<p>1.2 Col A | Col B</p>');
    expect(chapter).not.toContain('<p>1.1 Col A | Col B</p>');

    const layout = layoutProsePdf(blockInput(), {});
    const text = layout.pages.flatMap((page) => page.lines.map((line) => line.text)).join('\n');
    expect(text).toContain('1.1 The first claim.');
    expect(text).toContain('1.2 The second claim.');
    expect(text).not.toContain('1.2 Col A');
    expect(text).not.toContain('1.1 Col A');
  });
});

describe('Markdown numbers from the shared paragraph model when pictures rewrite the text', () => {
  it('pins the Markdown golden: reference-style, linked and dropped pictures take no number and do not shift the paragraphs', () => {
    const out = renderMarkdown(pictureInput('drop'));
    expect(out).toBe(golden('template-professional-pictures.md'));
    expect(out).toContain('1.1 The first claim.');
    expect(out).toContain('1.2 The second claim.');
    expect(out).not.toContain('1.1 Map');
    expect(out).not.toContain('1.1 Chart');
    expect(out).not.toContain('1.1 [Logo]');
  });

  it('numbers the same paragraphs as TXT and DOCX for that body', async () => {
    const txt = renderText(pictureInput('drop'));
    expect(txt).toContain('1.1 The first claim.');
    expect(txt).toContain('1.2 The second claim.');
    expect(txt).not.toContain('1.1 Map');
    const docx = (await docxParagraphs(pictureInput('drop'))).join('\n');
    expect(docx).toContain('1.1 The first claim.');
    expect(docx).toContain('1.2 The second claim.');
    expect(docx).not.toContain('1.1 Map');
  });

  it('keeps the numbers on the paragraphs when copy exports a missing picture as its alt text', () => {
    const out = renderMarkdown(pictureInput('copy'));
    expect(out).toContain('1.1 The first claim.');
    expect(out).toContain('1.2 The second claim.');
    expect(out).not.toContain('1.1 Chart');
    expect(out).not.toContain('1.1 Map');
  });
});

describe('the default template’s prose PDF title page keeps its rows', () => {
  it('gives a long title the same two rows when the author is empty as when it is set', () => {
    const longTitle = 'A title long enough to wrap well past one row '.repeat(4).trim();
    const titleLinesOf = (author: string): string[] => {
      const layout = layoutProsePdf(input(DEFAULT_TEMPLATE, { title: longTitle, author }), {});
      const titlePage = layout.pages.find((page) => page.kind === 'title');
      return (titlePage?.lines ?? []).filter((line) => line.tag === 'Title').map((line) => line.text);
    };
    expect(titleLinesOf('')).toEqual(titleLinesOf('M. Ortega'));
    expect(titleLinesOf('').length).toBe(2);
  });
});

describe('a saved recipe carries the template and the academic fields through the bus', () => {
  it('compiles the academic title page with no unknown-template note', async () => {
    const state = makeProject();
    const r = exporterRig({ state });
    await r.exporter.ready();
    okValue(
      r.run('recipe.save', {
        name: 'Thesis',
        includeRootIds: ['manuscript'],
        format: 'md',
        templateId: ACADEMIC_TEMPLATE_ID,
        options: ACADEMIC_FIELDS,
      }),
    );
    const outcome = okValue(r.run('export.compile', { format: 'md', recipeName: 'Thesis' }));
    await r.exporter.idle();
    const text = r.fs.snapshot()[outputOf(outcome)] ?? '';
    expect(text).toContain('University of the Coast\n\nMA Creative Writing\n\nProf. A. Lind\n\n2026-10-08');
    expect(text).not.toContain('is not known in this build');
  });

  it('names the unknown template in the compile log and still writes the default', async () => {
    const state = makeProject();
    const r = exporterRig({ state });
    await r.exporter.ready();
    okValue(r.run('recipe.save', { name: 'Ghost', includeRootIds: ['manuscript'], format: 'md', templateId: 'ghost' }));
    const outcome = okValue(r.run('export.compile', { format: 'md', recipeName: 'Ghost' }));
    await r.exporter.idle();
    const digest = outcome.result as { notes: readonly string[] };
    expect(digest.notes.join('\n')).toContain('template "ghost" is not known in this build');
  });
});
