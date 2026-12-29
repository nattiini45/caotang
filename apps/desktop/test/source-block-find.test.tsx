// @vitest-environment jsdom
/** Find in source reads a query as the shelf search does (sources-and-evidence.md §3.1): spacing and accent form do not matter. */
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { i18n } from '@lingui/core';

import type { Source } from '@caotang/sources';

import { SourceBlockReader } from '../src/components/SourceBlockReader.js';
import type { ProjectSession } from '../src/app/session.js';
import { setupView } from './support/dom.js';

const projection = { version: 1, blocks: [{ id: 'b1', lines: ['The red tide', 'reached the café.'] }] };
vi.mock('@caotang/store', async (original) => ({ ...(await original<object>()), readSourceFile: async () => new TextEncoder().encode(JSON.stringify(projection)) }));

const source = { id: 's_AAAAAAAAAA', kind: 'text', title: 'A study', origin: { fileName: 'study.txt' }, file: 'sources/s_AAAAAAAAAA.txt', text: { sha256: 'one' } } as unknown as Source;
const session = { runtimeStore: () => ({}), projectId: 'p' } as unknown as ProjectSession;
const view = setupView({ stubs: ['layout'] });

async function find(query: string): Promise<string> {
  const input = view.host.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return view.host.querySelector('.source-find')!.parentElement!.textContent!;
}

it.each([['repeated spaces', 'red   tide'], ['decomposed accents', 'cafe\u0301']])('finds a block through %s', async (_, query) => {
  i18n.loadAndActivate({ locale: 'en', messages: {} });
  await view.render(<SourceBlockReader session={session} source={source} annotations={[]} />);
  await vi.waitFor(() => expect(view.host.textContent).toContain('reached the'));
  const tools = await find(query);
  expect(tools).not.toContain('No matches');
  expect(tools).toContain('1 blocks');
});
