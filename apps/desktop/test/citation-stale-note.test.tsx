// @vitest-environment jsdom
/**
 * What a landing marks is read from the shelf and the page text on every render (sources-and-evidence.md §5.2, §5.6): a
 * re-extraction under a mounted reader never leaves old offsets over other words.
 */
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { i18n } from '@lingui/core';

import type { Source, SourceAnnotation } from '@caotang/sources';

import { SourceReader, type PassageMark, type SourcePassageRequest } from '../src/components/SourceReader.js';
import type { ProjectSession } from '../src/app/session.js';
import { setupView } from './support/dom.js';

const report = vi.fn();
vi.mock('../src/components/shared.js', async (original) => ({ ...(await original<object>()), useReport: () => report }));
let projection: unknown;
let loadedSha = 'one';
vi.mock('../src/components/use-source-pdf.js', () => ({ useSourcePdf: () => ({ pdfDocument: null, projection, loadedSha, viewport: { width: 100, height: 100, rotation: 0 }, loading: false }) }));

const pageOf = (line: string): unknown => ({ pages: [{ lines: [line], items: line.split(' ').map((text, index) => ({ line: 0, text, x: index / 10, y: 0, w: 0.1, h: 0.1 })) }] });
const before = pageOf('alpha beta gamma');
const after = pageOf('new alpha beta gamma');
const sourceAt = (sha256: string): Source => ({ id: 's_AAAAAAAAAA', kind: 'pdf', title: 'A study', origin: { fileName: 'study.pdf' }, text: { sha256 } }) as unknown as Source;
const twoPagesOf = (first: string, second: string): unknown => ({ pages: [first, second].map((line) => (pageOf(line) as { pages: unknown[] }).pages[0]) });
const highlight = (textSha: string, from: number, page = 0): SourceAnnotation => ({
  id: 'a_1',
  sourceId: 's_AAAAAAAAAA',
  kind: 'highlight',
  anchor: { address: { page }, from, to: from + 4, exact: 'beta', prefix: '', suffix: '', sourceSha: 'bytes', textSha },
  origin: 'writer',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});
const session = {} as ProjectSession;
const changed = { text: 'The page text has changed, so the cited passage could not be located.', tone: 'info' };

beforeEach(() => {
  report.mockClear();
  projection = before;
  loadedSha = 'one';
  i18n.loadAndActivate({ locale: 'en', messages: {} });
});

const view = setupView({ stubs: ['layout'] });

const request = (mark: PassageMark): SourcePassageRequest => ({ serial: 0, sourceId: 's_AAAAAAAAAA', page: 1, mark });

async function show(passage: SourcePassageRequest, sha: string, annotations: readonly SourceAnnotation[] = []): Promise<void> {
  await view.render(<SourceReader session={session} source={sourceAt(sha)} annotations={annotations} passageRequest={passage} />);
}

const marked = (): string[] => [...view.host.querySelectorAll('[data-focus-passage]')].map((item) => item.textContent!.trim());

it('says nothing when the landing marks its passage', async () => {
  await show(request({ annotationId: 'a_1' }), 'one', [highlight('one', 6)]);
  expect(marked()).toEqual(['beta']);
  expect(report).not.toHaveBeenCalled();
});

it('follows a highlight a re-extraction moved, and marks nothing while the page text is still the old one', async () => {
  const passage = request({ annotationId: 'a_1' });
  await show(passage, 'one', [highlight('one', 6)]);
  expect(marked()).toEqual(['beta']);
  await show(passage, 'two', [highlight('two', 10)]);
  expect(marked()).toEqual([]);
  projection = after;
  loadedSha = 'two';
  await show(passage, 'two', [highlight('two', 10)]);
  expect(marked()).toEqual(['beta']);
});

it('turns to the page a re-extraction moved the highlight to, and back when that is undone', async () => {
  const passage = request({ annotationId: 'a_1' });
  const first = twoPagesOf('alpha beta gamma', 'delta');
  projection = first;
  await show(passage, 'one', [highlight('one', 6)]);
  expect(marked()).toEqual(['beta']);
  // The record changes before the new text is loaded: the reader stays put until it is, because the old file is closed meanwhile.
  await show(passage, 'two', [highlight('two', 10, 1)]);
  expect(view.host.textContent).toContain('PreviousPage 1Next');
  projection = twoPagesOf('alpha gamma', 'delta new beta');
  loadedSha = 'two';
  await show(passage, 'two', [highlight('two', 10, 1)]);
  expect(view.host.textContent).toContain('PreviousPage 2Next');
  expect(marked()).toEqual(['beta']);
  projection = first;
  loadedSha = 'one';
  await show(passage, 'one', [highlight('one', 6)]);
  expect(view.host.textContent).toContain('PreviousPage 1Next');
  expect(marked()).toEqual(['beta']);
  expect(report).not.toHaveBeenCalled();
});

it('drops the mark when a re-extraction could not place the highlight', async () => {
  const passage = request({ annotationId: 'a_1' });
  await show(passage, 'one', [highlight('one', 6)]);
  projection = after;
  loadedSha = 'two';
  await show(passage, 'two', [highlight('one', 6)]);
  expect(marked()).toEqual([]);
  expect(report).toHaveBeenCalledExactlyOnceWith(changed);
});

it('says why a landing on such a highlight marks nothing, once', async () => {
  const passage = request({ annotationId: 'a_1' });
  loadedSha = 'two';
  await show(passage, 'two', [highlight('one', 6)]);
  await show(passage, 'two', [highlight('one', 6)]);
  expect(marked()).toEqual([]);
  expect(report).toHaveBeenCalledExactlyOnceWith(changed);
});

it('says so again when the highlight comes back and is then lost a second time', async () => {
  const passage = request({ annotationId: 'a_1' });
  await show(passage, 'one', [highlight('one', 6)]);
  projection = after;
  loadedSha = 'two';
  await show(passage, 'two', [highlight('one', 6)]);
  projection = before;
  loadedSha = 'one';
  await show(passage, 'one', [highlight('one', 6)]);
  expect(marked()).toEqual(['beta']);
  projection = after;
  loadedSha = 'two';
  await show(passage, 'two', [highlight('one', 6)]);
  expect(report).toHaveBeenCalledTimes(2);
});

it('marks a citation only while its quote is still at the recorded span', async () => {
  const passage = request({ from: 6, to: 10, quote: 'beta' });
  await show(passage, 'one');
  expect(marked()).toEqual(['beta']);
  projection = after;
  loadedSha = 'two';
  await show(passage, 'two');
  expect(marked()).toEqual([]);
});

it('says why a citation whose quote moved marks nothing, once', async () => {
  const passage = request({ from: 6, to: 10, quote: 'beta' });
  projection = after;
  await show(passage, 'one');
  await show(passage, 'one');
  expect(marked()).toEqual([]);
  expect(report).toHaveBeenCalledExactlyOnceWith(changed);
});

it('says why a moved quote marks nothing on a page that has lines and no item positions', async () => {
  projection = { pages: [{ lines: ['new alpha beta gamma'] }] };
  await show(request({ from: 6, to: 10, quote: 'beta' }), 'one');
  expect(report).toHaveBeenCalledExactlyOnceWith(changed);
});

it('says so when a re-extraction moves the quote of a citation the reader is showing', async () => {
  const passage = request({ from: 6, to: 10, quote: 'beta' });
  await show(passage, 'one');
  expect(report).not.toHaveBeenCalled();
  await show(passage, 'two');
  expect(report).not.toHaveBeenCalled();
  projection = after;
  loadedSha = 'two';
  await show(passage, 'two');
  expect(report).toHaveBeenCalledExactlyOnceWith(changed);
});

it('marks nothing while the loaded text is another one, even where it has the same words at the same offsets', async () => {
  const passage = request({ annotationId: 'a_1' });
  projection = pageOf('gamma beta gamma');
  await show(passage, 'two', [highlight('two', 6)]);
  expect(marked()).toEqual([]);
  loadedSha = 'two';
  await show(passage, 'two', [highlight('two', 6)]);
  expect(marked()).toEqual(['beta']);
});

it('leaves focus where the writer put it when another annotation changes', async () => {
  const passage = request({ annotationId: 'a_1' });
  await show(passage, 'one', [highlight('one', 6)]);
  const elsewhere = view.host.querySelector('input')!;
  await act(async () => elsewhere.focus());
  await show(passage, 'one', [highlight('one', 6), { ...highlight('one', 6), id: 'a_2' }]);
  expect(document.activeElement).toBe(elsewhere);
});
