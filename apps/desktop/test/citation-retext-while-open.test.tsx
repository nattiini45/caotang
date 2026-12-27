// @vitest-environment jsdom
/**
 * A citation's offsets belong to the projection text they were measured in (sources-and-evidence.md §5.6): when a
 * re-extraction replaces that text while the same reader stays mounted, the old span must not mark the words that
 * now sit at those offsets.
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { i18n } from '@lingui/core';

import type { ReadingProjection, Source, SourceAnnotation } from '@caotang/sources';

import { SourceReader, type SourcePassageRequest } from '../src/components/SourceReader.js';
import type { ProjectSession } from '../src/app/session.js';
import { setupView } from './support/dom.js';

const report = vi.fn();
vi.mock('../src/components/shared.js', async (original) => ({ ...(await original<object>()), useReport: () => report }));
const pdf = vi.hoisted(() => ({ projection: null as ReadingProjection | null, loadedSha: null as string | null }));
vi.mock('../src/components/use-source-pdf.js', () => ({
  useSourcePdf: () => ({ pdfDocument: null, projection: pdf.projection, loadedSha: pdf.loadedSha, viewport: { width: 600, height: 800 }, loading: false }),
}));

const SOURCE_ID = 's_AAAAAAAAAA';
const session = {} as ProjectSession;

function sourceWith(sha: string): Source {
  return {
    id: SOURCE_ID,
    kind: 'pdf',
    title: 'A study',
    origin: { fileName: 'study.pdf' },
    text: { extractor: 'pdf', sha256: sha, pages: 1, extractedAt: '2026-01-01T00:00:00.000Z' },
  } as unknown as Source;
}

function annotationWith(textSha: string, from: number, to: number): SourceAnnotation {
  return {
    id: 'h_AAAAAAAAAA',
    sourceId: SOURCE_ID,
    kind: 'highlight',
    anchor: { address: { page: 0 }, from, to, exact: 'alpha beta', prefix: '', suffix: '', sourceSha: 'bytes', textSha },
    origin: 'writer',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

/** The page before re-extraction: the cited words sit at the start of the line. */
const before: ReadingProjection = {
  version: 1,
  extractor: 'pdf',
  pages: [{
    width: 600,
    height: 800,
    lines: ['alpha beta'],
    items: [
      { line: 0, text: 'alpha', x: 0.05, y: 0.05, w: 0.3, h: 0.04 },
      { line: 0, text: 'beta', x: 0.4, y: 0.05, w: 0.25, h: 0.04 },
    ],
  }],
};

/** The page after re-extraction: a header precedes the cited words, so the old offsets now cover other words. */
const after: ReadingProjection = {
  version: 1,
  extractor: 'pdf',
  pages: [{
    width: 600,
    height: 800,
    lines: ['cover page alpha beta'],
    items: [
      { line: 0, text: 'cover', x: 0.05, y: 0.05, w: 0.15, h: 0.04 },
      { line: 0, text: 'page', x: 0.22, y: 0.05, w: 0.15, h: 0.04 },
      { line: 0, text: 'alpha', x: 0.4, y: 0.05, w: 0.2, h: 0.04 },
      { line: 0, text: 'beta', x: 0.62, y: 0.05, w: 0.15, h: 0.04 },
    ],
  }],
};

const focusedText = (): string[] => [...document.querySelectorAll<HTMLElement>('.source-text-layer [data-focus-passage]')].map((node) => node.textContent?.trim() ?? '');

beforeEach(() => {
  report.mockClear();
  i18n.loadAndActivate({ locale: 'en', messages: {} });
});

const view = setupView({ stubs: ['layout'] });

const landed: SourcePassageRequest = { serial: 1, sourceId: SOURCE_ID, page: 1, mark: { annotationId: 'h_AAAAAAAAAA' } };

it('marks nothing when a re-extraction shifts the cited words while the same reader stays open', async () => {
  pdf.projection = before;
  pdf.loadedSha = 'sha-v1';
  await view.render(<SourceReader session={session} source={sourceWith('sha-v1')} annotations={[annotationWith('sha-v1', 0, 10)]} passageRequest={landed} />);
  expect(focusedText()).toEqual(['alpha', 'beta']);
  const pane = document.querySelector('.source-reader-pane');

  // The same reader stays mounted while the re-extraction's record arrives, before its new projection has loaded.
  await view.render(<SourceReader session={session} source={sourceWith('sha-v2')} annotations={[annotationWith('sha-v2', 11, 21)]} passageRequest={landed} />);
  expect(document.querySelector('.source-reader-pane')).toBe(pane);
  expect(focusedText()).toEqual([]);

  // The new projection replaces the old text, and the highlight is placed again from its annotation: on the cited words, not on the old offsets.
  pdf.projection = after;
  pdf.loadedSha = 'sha-v2';
  await view.render(<SourceReader session={session} source={sourceWith('sha-v2')} annotations={[annotationWith('sha-v2', 11, 21)]} passageRequest={landed} />);
  expect(focusedText()).toEqual(['alpha', 'beta']);

  // Undo restores the old record while the replacement projection is still the one loaded: still nothing is marked.
  await view.render(<SourceReader session={session} source={sourceWith('sha-v1')} annotations={[annotationWith('sha-v1', 0, 10)]} passageRequest={landed} />);
  expect(focusedText()).toEqual([]);

  // The old projection loads: the span belongs to its own text again.
  pdf.projection = before;
  pdf.loadedSha = 'sha-v1';
  await view.render(<SourceReader session={session} source={sourceWith('sha-v1')} annotations={[annotationWith('sha-v1', 0, 10)]} passageRequest={landed} />);
  expect(focusedText()).toEqual(['alpha', 'beta']);
});

it('marks nothing and says so when the re-extraction cannot place the highlight again', async () => {
  pdf.projection = before;
  pdf.loadedSha = 'sha-v1';
  await view.render(<SourceReader session={session} source={sourceWith('sha-v1')} annotations={[annotationWith('sha-v1', 0, 10)]} passageRequest={landed} />);
  expect(focusedText()).toEqual(['alpha', 'beta']);
  expect(report).not.toHaveBeenCalled();

  // An annotation the re-extraction cannot place keeps its old range and hash, so its offsets now point at other words.
  pdf.projection = after;
  pdf.loadedSha = 'sha-v2';
  await view.render(<SourceReader session={session} source={sourceWith('sha-v2')} annotations={[annotationWith('sha-v1', 0, 10)]} passageRequest={landed} />);
  await view.render(<SourceReader session={session} source={sourceWith('sha-v2')} annotations={[annotationWith('sha-v1', 0, 10)]} passageRequest={landed} />);
  expect(focusedText()).toEqual([]);
  expect(report).toHaveBeenCalledExactlyOnceWith({ text: 'The text of this page has changed since the passage was highlighted, so nothing is marked.', tone: 'info' });
});

it('marks the moved words when the writer looks the citation up again after the re-extraction', async () => {
  pdf.projection = after;
  pdf.loadedSha = 'sha-v2';
  const relanded: SourcePassageRequest = { serial: 2, sourceId: SOURCE_ID, page: 1, mark: { annotationId: 'h_AAAAAAAAAA' } };
  await view.render(<SourceReader session={session} source={sourceWith('sha-v2')} annotations={[annotationWith('sha-v2', 11, 21)]} passageRequest={relanded} />);
  expect(focusedText()).toEqual(['alpha', 'beta']);
});
