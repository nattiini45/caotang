// @vitest-environment jsdom
/**
 * A source whose record carries no page count makes *Go to source* wait for its stored projection. A lookup the writer has
 * moved on from must not navigate when that read finally answers.
 */
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import type { Source, SourceAnnotation } from '@caotang/sources';

import EditorPassageMenu from '../src/components/EditorPassageMenu.js';
import type { ProjectSession } from '../src/app/session.js';
import { i18n } from '@lingui/core';
import { setupView } from './support/dom.js';

const reads: ((bytes: Uint8Array | undefined) => void)[] = [];
vi.mock('@caotang/store', async (original) => ({
  ...(await original<object>()),
  readSourceFile: () => new Promise<Uint8Array | undefined>((resolve) => { reads.push(resolve); }),
}));

const session = { runtimeStore: () => ({}), projectId: 'p_1' } as unknown as ProjectSession;
const text = { extractor: 'pdf', sha256: 'sha', extractedAt: '2026-01-01T00:00:00.000Z' };
const sources = [
  { id: 's_AAAAAAAAAA', kind: 'pdf', title: 'Slow', bibliographyKey: 'slow2020', text },
  { id: 's_BBBBBBBBBB', kind: 'pdf', title: 'Fast', bibliographyKey: 'fast2021', text: { ...text, pages: 1 } },
] as unknown as Source[];
const projection = new TextEncoder().encode(JSON.stringify({ version: 1, extractor: 'pdf', pages: [{ width: 1, height: 1, lines: ['a'] }] }));
const anchor = { getBoundingClientRect: () => new DOMRect() };

const opened = vi.fn();
const bodyOf = (key: string): string => `A claim [@${key}, S. 1] here.`;
const selectionOf = (key: string): { from: number; to: number } => ({ from: bodyOf(key).indexOf('[@') + 2, to: bodyOf(key).indexOf('[@') + 6 });

beforeEach(() => {
  reads.length = 0;
  opened.mockClear();
  i18n.loadAndActivate({ locale: 'en', messages: {} });
});

const view = setupView({ stubs: ['dialog', 'layout'] });

async function render(key: string, open: boolean, selection = selectionOf(key), editorHidden = false): Promise<void> {
  await view.render(
    <EditorPassageMenu editorHidden={editorHidden} open={open} onOpenChange={() => {}} anchor={anchor} onCut={() => {}} onCopy={() => {}} onDiscuss={() => {}}
      body={bodyOf(key)} selection={selection} sources={sources} annotations={[]} onOpenPassage={opened} session={session} />,
  );
}

async function goToSource(): Promise<void> {
  const item = document.querySelector<HTMLElement>('[data-testid="editor-go-to-source"]');
  expect(item).not.toBeNull();
  await act(async () => item!.click());
}

it('drops a lookup whose projection answers after a newer citation was opened', async () => {
  await render('slow2020', true);
  await goToSource();
  expect(reads).toHaveLength(1);
  await render('fast2021', true);
  await goToSource();
  expect(opened).toHaveBeenCalledTimes(1);
  await act(async () => reads[0]!(projection));
  expect(opened).toHaveBeenCalledTimes(1);
  expect(opened).toHaveBeenLastCalledWith({ sourceId: 's_BBBBBBBBBB', page: 1, emptyNote: true });
});

it('drops a lookup when the menu opens again on the same selection, without another activation', async () => {
  const selection = selectionOf('slow2020');
  await render('slow2020', true, selection);
  await goToSource();
  await render('slow2020', false, selection);
  await render('slow2020', true, selection);
  await act(async () => reads[0]!(projection));
  expect(opened).not.toHaveBeenCalled();
  expect(document.querySelector('dialog')).toBeNull();
});

it('keeps a lookup whose menu only closed after the choice', async () => {
  const selection = selectionOf('slow2020');
  await render('slow2020', true, selection);
  await goToSource();
  await render('slow2020', false, selection);
  await act(async () => reads[0]!(projection));
  expect(opened).toHaveBeenCalledExactlyOnceWith({ sourceId: 's_AAAAAAAAAA', page: 1, emptyNote: true });
});

it('drops a lookup once the writer has left the editor for another view', async () => {
  const selection = selectionOf('slow2020');
  await render('slow2020', true, selection);
  await goToSource();
  await render('slow2020', false, selection);
  await render('slow2020', false, selection, true);
  await act(async () => reads[0]!(projection));
  expect(opened).not.toHaveBeenCalled();
});

const highlight = (id: string, textSha: string, from: number): SourceAnnotation => ({
  id,
  sourceId: 's_BBBBBBBBBB',
  kind: 'highlight',
  anchor: { address: { page: 0 }, from, to: from + 4, exact: 'fast', prefix: '', suffix: '', sourceSha: 'bytes', textSha },
  origin: 'writer',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

async function follow(annotations: readonly SourceAnnotation[]): Promise<void> {
  await view.render(
    <EditorPassageMenu editorHidden={false} open onOpenChange={() => {}} anchor={anchor} onCut={() => {}} onCopy={() => {}} onDiscuss={() => {}}
      body={bodyOf('fast2021')} selection={selectionOf('fast2021')} sources={sources} annotations={annotations} onOpenPassage={opened} session={session} />,
  );
  await goToSource();
}

it('focuses the highlight whose text is still the one it was made on', async () => {
  await follow([highlight('a_1', 'sha', 2)]);
  expect(opened).toHaveBeenCalledExactlyOnceWith({ sourceId: 's_BBBBBBBBBB', page: 1, start: 2, end: 6, textSha: 'sha' });
});

it('marks nothing for a highlight a re-extraction could not place, and says so', async () => {
  await follow([highlight('a_1', 'older', 2)]);
  expect(opened).toHaveBeenCalledExactlyOnceWith({ sourceId: 's_BBBBBBBBBB', page: 1, staleNote: true });
});

it('marks nothing for such a highlight chosen from the picker', async () => {
  await follow([highlight('a_1', 'sha', 2), highlight('a_2', 'older', 9)]);
  await act(async () => document.querySelectorAll<HTMLElement>('[data-testid="citation-evidence-hit"]')[1]!.click());
  expect(opened).toHaveBeenCalledExactlyOnceWith({ sourceId: 's_BBBBBBBBBB', page: 1, staleNote: true });
});

it('lets the latest choice win when it came from another document window', async () => {
  const menu = (key: string, open: boolean) => (
    <EditorPassageMenu key={key} editorHidden={false} open={open} onOpenChange={() => {}} anchor={anchor} onCut={() => {}} onCopy={() => {}} onDiscuss={() => {}}
      body={bodyOf(key)} selection={selections[key]} sources={sources} annotations={[]} onOpenPassage={opened} session={session} />
  );
  const selections: Record<string, { from: number; to: number }> = { slow2020: selectionOf('slow2020'), fast2021: selectionOf('fast2021') };
  await view.render(<>{menu('slow2020', true)}</>);
  await goToSource();
  await view.render(<>{menu('slow2020', false)}{menu('fast2021', true)}</>);
  await act(async () => [...document.querySelectorAll<HTMLElement>('[data-testid="editor-go-to-source"]')].at(-1)!.click());
  await act(async () => reads[0]!(projection));
  expect(opened).toHaveBeenCalledExactlyOnceWith({ sourceId: 's_BBBBBBBBBB', page: 1, emptyNote: true });
});
