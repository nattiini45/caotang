// @vitest-environment jsdom
/** The reader says why a manuscript citation's landing marks nothing (sources-and-evidence.md §5.6). */
import { beforeEach, expect, it, vi } from 'vitest';
import { i18n } from '@lingui/core';

import type { Source } from '@caotang/sources';

import { SourceReader, type SourcePassageRequest } from '../src/components/SourceReader.js';
import type { ProjectSession } from '../src/app/session.js';
import { setupView } from './support/dom.js';

const report = vi.fn();
vi.mock('../src/components/shared.js', async (original) => ({ ...(await original<object>()), useReport: () => report }));
vi.mock('../src/components/use-source-pdf.js', () => ({ useSourcePdf: () => ({ pdfDocument: null, projection: undefined, loadedSha: null, viewport: null, loading: false }) }));

const source = { id: 's_AAAAAAAAAA', kind: 'pdf', title: 'A study', origin: { fileName: 'study.pdf' } } as unknown as Source;
const session = {} as ProjectSession;

beforeEach(() => {
  report.mockClear();
  i18n.loadAndActivate({ locale: 'en', messages: {} });
});

const view = setupView({ stubs: ['layout'] });

async function land(request: Omit<SourcePassageRequest, 'serial' | 'sourceId'> & { page: number }): Promise<void> {
  await view.render(<SourceReader session={session} source={source} annotations={[]} passageRequest={{ ...request, serial: 0, sourceId: source.id }} />);
}

it('says the text has changed when the highlight could not be placed', async () => {
  await land({ page: 1, staleNote: true });
  expect(report).toHaveBeenCalledExactlyOnceWith({ text: 'The text of this page has changed since the passage was highlighted, so nothing is marked.', tone: 'info' });
});

it('says nothing when the landing marks its passage', async () => {
  await land({ page: 1, span: { from: 0, to: 4 } });
  expect(report).not.toHaveBeenCalled();
});
