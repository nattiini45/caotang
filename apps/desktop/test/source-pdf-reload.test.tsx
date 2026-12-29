// @vitest-environment jsdom
/** A PDF the reader closed is never drawn again, even when the record it was opened for comes back before the next load lands. */
import { act, useRef, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import type { Source } from '@caotang/sources';

import { useSourcePdf } from '../src/components/use-source-pdf.js';
import type { ProjectSession } from '../src/app/session.js';
import { setupView } from './support/dom.js';

const pdf = vi.hoisted(() => ({ opened: 0, held: false, drawnClosed: 0, drawn: 0 }));
vi.mock('@caotang/store', async (original) => ({ ...(await original<object>()), readSourceFile: async () => new Uint8Array([1]) }));
vi.mock('../src/source-pdf/render.js', () => ({
  openSourcePdf: async () => {
    if (pdf.held) await new Promise<never>(() => {});
    pdf.opened += 1;
    const document = { closed: false, numPages: 1, destroy: async () => { document.closed = true; } };
    return document;
  },
  renderSourcePdfPage: async (document: { closed: boolean }) => {
    if (document.closed) pdf.drawnClosed += 1;
    else pdf.drawn += 1;
    return { width: 100, height: 100, rotation: 0 };
  },
}));

const session = { runtimeStore: () => ({}), projectId: 'p' } as unknown as ProjectSession;
const report = (): void => {};
const first = { id: 's_AAAAAAAAAA', kind: 'pdf', title: 'A study', file: 'sources/s_AAAAAAAAAA.pdf' } as unknown as Source;
const renamed = { ...first, title: 'A renamed study' } as Source;

function Reader({ source }: { readonly source: Source }): ReactNode {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useSourcePdf({ source, session, report, page: 1, zoom: 1, canvas });
  return <canvas ref={canvas} />;
}

const view = setupView();
afterEach(() => { vi.useRealTimers(); });

it('does not draw the closed file when the record returns before its replacement has opened', async () => {
  vi.useFakeTimers();
  await view.render(<Reader source={first} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(pdf.drawn).toBe(1);

  pdf.held = true;
  await view.render(<Reader source={renamed} />);
  await view.render(<Reader source={first} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });

  expect(pdf.drawnClosed).toBe(0);
});
