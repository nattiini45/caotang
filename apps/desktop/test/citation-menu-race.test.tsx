// @vitest-environment jsdom
/**
 * A source whose record carries no page count makes *Go to source* wait for its stored projection. A lookup the writer has
 * moved on from must not navigate when that read finally answers.
 */
import { act } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import type { Source } from '@caotang/sources';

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
