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
import type { RenderInput } from '../src/render-input.js';
import {
  ACADEMIC_TEMPLATE,
  ACADEMIC_TEMPLATE_ID,
  DEFAULT_TEMPLATE,
  EXPORT_TEMPLATES,
  PROFESSIONAL_TEMPLATE,
  PROFESSIONAL_TEMPLATE_ID,
  paragraphLabel,
  resolveTemplate,
  type ExportTemplate,
} from '../src/template.js';
import { makeProject, PROJECT_NAME, IDS, withSceneStyle } from './fixture.js';
import { exporterRig, okValue, outputOf } from './rig.js';

const golden = (name: string): string => readFileSync(fileURLToPath(new URL(`./golden/${name}`, import.meta.url)), 'utf8');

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

async function docxParagraphs(renderInput: RenderInput): Promise<string[]> {
  const files = unzipSync(await renderDocx(renderInput));
  const xml = strFromU8(files['word/document.xml'] ?? new Uint8Array());
  return [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
    .map((match) => [...match[0].matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)].map((run) => run[1] ?? '').join(''))
    .filter((text) => text !== '');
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

  it('numbers a paragraph from its heading path, and alone when it has none', () => {
    expect(paragraphLabel('1', 1)).toBe('1.1');
    expect(paragraphLabel('1.1', 3)).toBe('1.1.3');
    expect(paragraphLabel('', 2)).toBe('2');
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
    const files = unzipSync(
      await renderEpub({
        ...academicInput(),
        language: 'en',
        identifier: 'urn:uuid:00000000-0000-4000-8000-000000000424',
        modified: '2026-10-08T09:30:00Z',
        mtime: new Date('2026-10-08T09:30:00Z'),
      }),
    );
    const titlePage = strFromU8(files['OEBPS/titlepage.xhtml'] ?? new Uint8Array());
    expect(titlePage).toContain('<p class="institution">University of the Coast</p>');
    expect(titlePage).toContain('<p class="course">MA Creative Writing</p>');
    expect(titlePage).toContain('<p class="supervisor">Prof. A. Lind</p>');
    expect(titlePage).toContain('<p class="date">2026-10-08</p>');
  });
});

describe('the professional template — numbered headings and paragraphs', () => {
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
    expect(text).toContain('1.1 THE STORM');
    expect(text).toContain('1.1.1 He counted the ships, and the ships counted him.');
    expect(text).toContain('2.1 Light, at last.');
  });

  it('numbers a section heading one level under its chapter and its paragraphs one below it', () => {
    const out = renderMarkdown(professionalInput());
    expect(out).toContain('## 1 Chapter One');
    expect(out).toContain('### 1.1 The Storm');
    expect(out).toContain('1.1 The ferry was late, as always.');
    expect(out).toContain('1.1.1 He counted the ships, and the ships counted him.');
    expect(out).toContain('1.1.2 The glass fell all night.');
    expect(out).toContain('## 2 Chapter Two');
    expect(out).toContain('2.1 Light, at last.');
  });

  it('numbers only top-level paragraphs: a list keeps its own markers', () => {
    const blocks = [
      { kind: 'chapter', title: 'Claims', level: 1, number: 1 } as const,
      { kind: 'scene', docId: IDS.landing, title: 'Facts', number: 1, body: 'The first claim.\n\n- one\n- two\n\nThe second claim.' } as const,
    ];
    const out = renderMarkdown({ blocks, title: 'Report', author: '', date: '2026-10-08', template: PROFESSIONAL_TEMPLATE, toc: false });
    expect(out).toContain('1.1 The first claim.');
    expect(out).toContain('- one\n- two');
    expect(out).toContain('1.2 The second claim.');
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
