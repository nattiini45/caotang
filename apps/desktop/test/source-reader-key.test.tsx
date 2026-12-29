// @vitest-environment jsdom
/** The reader's passage menu answers the Menu key for a selection the page holds but has not announced yet. */
import { act } from 'react';
import { expect, it, vi } from 'vitest';

import type { Source } from '@caotang/sources';

import { SourceReader } from '../src/components/SourceReader.js';
import type { ProjectSession } from '../src/app/session.js';
import { setupView } from './support/dom.js';

const projection = { pages: [{ lines: ['alpha beta'], items: [{ line: 0, text: 'alpha', x: 0, y: 0, w: 0.3, h: 0.1 }, { line: 0, text: 'beta', x: 0.4, y: 0, w: 0.3, h: 0.1 }] }] };
vi.mock('../src/components/use-source-pdf.js', () => ({ useSourcePdf: () => ({ pdfDocument: null, projection, loadedSha: 'sha', viewport: { width: 100, height: 100, rotation: 0 }, loading: false }) }));

const source = { id: 's_AAAAAAAAAA', kind: 'pdf', title: 'A study', origin: { fileName: 'study.pdf' }, text: { sha256: 'sha' } } as unknown as Source;

const view = setupView({ stubs: ['dialog', 'layout'] });

it('opens on Shift+F10 pressed before the selection has been announced', async () => {
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  await view.render(<SourceReader session={{} as ProjectSession} source={source} annotations={[]} />);
  const layer = view.host.querySelector<HTMLElement>('.source-text-layer')!;
  const range = document.createRange();
  range.selectNodeContents(layer.querySelector('span')!);
  const key = new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true });
  await act(async () => {
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    layer.dispatchEvent(key);
  });
  expect(key.defaultPrevented).toBe(true);
  expect(document.querySelector('.source-passage-menu')?.textContent).toContain('Highlight');
});
