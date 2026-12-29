import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { i18n } from '@lingui/core';
import { createEmptyManifest, createProjectState, readSourceFile, writeProjectState } from '@caotang/store';
import { closeOpenedStores, openTestStore } from '@caotang/store/testing';

import { storedZip } from '../../../e2e/zip-entries.js';
import { OfficeImportError } from '../src/app/source-office-error.js';
import { ProjectSession } from '../src/app/session.js';
import { sourceImportErrorText } from '../src/components/source-shelf-format.js';
import { messages as germanSources } from '../src/i18n/locales/de/chunks/sources.po';
import { activateEnglish } from '../src/i18n/runtime.js';

const ODT_NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
  'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" ' +
  'xmlns:xlink="http://www.w3.org/1999/xlink"';
const BOLD = '<style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>';

function odtBytes(body: string, styles = ''): Uint8Array {
  return new Uint8Array(storedZip({
    mimetype: 'application/vnd.oasis.opendocument.text',
    'content.xml': `<?xml version="1.0"?><office:document-content ${ODT_NS}><office:automatic-styles>${styles}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`,
  }));
}

function docxBytes(body: string): Uint8Array {
  return new Uint8Array(storedZip({
    'word/document.xml': `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  }));
}

async function openSession(): Promise<{ session: ProjectSession; store: Awaited<ReturnType<typeof openTestStore>> }> {
  const store = await openTestStore();
  const state = createProjectState(createEmptyManifest('Project', new Date('2026-12-26T00:00:00.000Z')));
  await writeProjectState(store, state);
  return { session: new ProjectSession({ store, projectId: state.manifest.project.id, state, shadow: null }), store };
}

beforeEach(() => {
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('window', new EventTarget());
  const held = new Set<string>();
  vi.stubGlobal('navigator', {
    locks: {
      request: (name: string, _options: unknown, callback: () => Promise<void>) => {
        if (held.has(name)) return Promise.reject(new Error('The lease is still held.'));
        held.add(name);
        return callback().finally(() => held.delete(name));
      },
    },
  });
});

afterEach(() => {
  closeOpenedStores();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  activateEnglish();
});

it('projects the visible prose of a formatted OpenDocument file, not its generated Markdown', async () => {
  const { session, store } = await openSession();
  try {
    const body =
      '<text:p>The <text:span text:style-name="Bold">harbour</text:span> <text:a xlink:href="https://example.com/">letters</text:a> cost 5* — it’s fine.</text:p>';
    const stagingId = await session.stageSourceOdt(odtBytes(body, BOLD));
    const outcome = await session.importStagedSources([{ stagingId, fileName: 'letters.odt', via: 'file' }]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const result = outcome.value.result as { sourceId: string };
    const projectionBytes = await readSourceFile(store, session.projectId, `sources/${result.sourceId}.text.json`);
    expect(projectionBytes).toBeDefined();
    const projection = JSON.parse(new TextDecoder().decode(projectionBytes)) as { blocks: { lines: string[] }[] };
    expect(projection.blocks[0]?.lines).toEqual(['The harbour letters cost 5* — it’s fine.']);
  } finally {
    await session.close();
  }
});

it("projects an OpenDocument note's own citation label, never the generated reference", async () => {
  const { session, store } = await openSession();
  try {
    const body =
      '<text:p>The ferry came<text:note text:note-class="footnote"><text:note-citation>†</text:note-citation><text:note-body><text:p>At noon exactly.</text:p></text:note-body></text:note>.</text:p>';
    const stagingId = await session.stageSourceOdt(odtBytes(body));
    const outcome = await session.importStagedSources([{ stagingId, fileName: 'ferry.odt', via: 'file' }]);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const result = outcome.value.result as { sourceId: string };
    const projectionBytes = await readSourceFile(store, session.projectId, `sources/${result.sourceId}.text.json`);
    expect(projectionBytes).toBeDefined();
    const projection = JSON.parse(new TextDecoder().decode(projectionBytes)) as { blocks: { lines: string[] }[] };
    expect(projection.blocks[0]?.lines).toEqual(['The ferry came†.']);
  } finally {
    await session.close();
  }
});

it('rejects Office files whose projection holds no quotable blocks', async () => {
  const { session } = await openSession();
  try {
    await expect(session.stageSourceOdt(odtBytes('<text:p><text:soft-page-break/></text:p>'))).rejects.toMatchObject({ name: 'OfficeImportError', kind: 'empty-odt' });
    await expect(session.stageSourceDocx(docxBytes('<w:p><w:pPr><w:pageBreakBefore/></w:pPr></w:p>'))).rejects.toMatchObject({ name: 'OfficeImportError', kind: 'empty-docx' });
  } finally {
    await session.close();
  }
});

it('presents the Office import failures in the active interface language', () => {
  activateEnglish();
  expect(sourceImportErrorText(new OfficeImportError('not-docx'))).toBe(
    'This is not a Word .docx file. In Word, choose Save As and the .docx format; a .doc file cannot be read.',
  );
  expect(sourceImportErrorText(new OfficeImportError('empty-odt'))).toBe('This OpenDocument file has no text.');
  i18n.load('de', germanSources);
  i18n.activate('de');
  try {
    expect(sourceImportErrorText(new OfficeImportError('not-odt'))).toBe(
      'Dies ist keine OpenDocument-Textdatei. Wählen Sie in LibreOffice „Speichern unter“ und das Format .odt.',
    );
    expect(sourceImportErrorText(new OfficeImportError('empty-docx'))).toBe('Diese Word-Datei enthält keinen Text.');
  } finally {
    activateEnglish();
  }
});
