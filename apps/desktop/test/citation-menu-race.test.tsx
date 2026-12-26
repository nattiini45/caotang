// @vitest-environment jsdom
/**
 * A source whose record carries no page count makes *Go to source* wait for its stored projection. A lookup the writer has
 * moved on from must not navigate when that read finally answers.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Source } from '@caotang/sources';

import EditorPassageMenu from '../src/components/EditorPassageMenu.js';
import type { ProjectSession } from '../src/app/session.js';
import { i18n } from '@lingui/core';
import { I18nProvider } from '@lingui/react';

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

let root: Root;
let host: HTMLDivElement;
const opened = vi.fn();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  i18n.loadAndActivate({ locale: 'en', messages: {} });
  HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.open = false; };
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function capture(key: string): Promise<void> {
  const body = `A claim [@${key}, S. 1] here.`;
  const from = body.indexOf('[@') + 2;
  await act(async () => root.render(
    <I18nProvider i18n={i18n}>
      <EditorPassageMenu open onOpenChange={() => {}} anchor={anchor} onCut={() => {}} onCopy={() => {}} onDiscuss={() => {}}
        body={body} selection={{ from, to: from + 4 }} sources={sources} annotations={[]} onOpenPassage={opened} session={session} />
    </I18nProvider>,
  ));
}

async function goToSource(): Promise<void> {
  const item = document.querySelector<HTMLElement>('[data-testid="editor-go-to-source"]');
  expect(item).not.toBeNull();
  await act(async () => item!.click());
}

it('drops a lookup whose projection answers after a newer citation was opened', async () => {
  await capture('slow2020');
  await goToSource();
  expect(reads).toHaveLength(1);
  await capture('fast2021');
  await goToSource();
  expect(opened).toHaveBeenCalledTimes(1);
  await act(async () => reads[0]!(projection));
  expect(opened).toHaveBeenCalledTimes(1);
  expect(opened).toHaveBeenLastCalledWith({ sourceId: 's_BBBBBBBBBB', page: 1, emptyNote: true });
});
