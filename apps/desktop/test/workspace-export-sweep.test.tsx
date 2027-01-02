// @vitest-environment jsdom
/**
 * The workspace's bundle export keeps the picture sweep in the notice when the export itself comes to nothing
 * (pictures.md §6.5, mobile.md §6.2): the files the sweep removed are gone whether the bundle could not be made or
 * the file could not be saved, so the notice says what was removed either way.
 */
import { act, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  exportBundle: vi.fn(),
  saveDownloadedFile: vi.fn(),
  sweepBeforeExport: vi.fn(),
  sweepOfferBeforeExport: vi.fn(),
}));

vi.mock('../src/app/lifecycle.js', () => ({ exportBundle: mocks.exportBundle }));
vi.mock('../src/app/native-save.js', () => ({ saveDownloadedFile: mocks.saveDownloadedFile }));
vi.mock('../src/media/PictureStorage.js', () => ({
  // The offer is the only way to reach the hook's sweep-then-export path, so the stand-in draws its own button.
  ExportSweepOffer: ({ candidates, onSweepThenExport }: { readonly candidates: readonly unknown[] | null; readonly onSweepThenExport: () => void }) =>
    candidates === null ? null : <button type="button" onClick={onSweepThenExport}>Sweep and export</button>,
  sweepBeforeExport: mocks.sweepBeforeExport,
  sweepOfferBeforeExport: mocks.sweepOfferBeforeExport,
}));

import { useBundleExport } from '../src/components/workspace-export.js';
import { findButton, setupView } from './support/dom.js';
import { setupEnglish } from './support/i18n.js';

setupEnglish();

const view = setupView({ stubs: ['dialog', 'matchMedia', 'resizeObserver', 'raf', 'layout'] });

const SWEPT = 'Removed 2 unused files.';

function Probe({ report }: { readonly report: (message: { readonly text: string; readonly tone: string }) => void }): ReactNode {
  const { exportOffering, sweepDialog } = useBundleExport({} as never, {} as never, null, report as never);
  return (
    <>
      <button type="button" onClick={exportOffering}>Export bundle</button>
      {sweepDialog}
    </>
  );
}

/** Offers the sweep, takes it, and returns what the notice said once the export has come to nothing. */
async function sweepThenExport(): Promise<string> {
  const said: string[] = [];
  mocks.sweepOfferBeforeExport.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
  mocks.sweepBeforeExport.mockResolvedValue({ proceed: true, text: SWEPT });
  await view.render(<Probe report={(message) => said.push(message.text)} />);
  await act(async () => {
    findButton(document.body, 'Export bundle', { trim: true }).click();
  });
  await act(async () => {
    findButton(document.body, 'Sweep and export', { trim: true }).click();
  });
  for (let attempt = 0; attempt < 200 && said.length === 0; attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  expect(said, 'one notice').toHaveLength(1);
  return said[0] ?? '';
}

describe('a bundle export that comes to nothing after the sweep', () => {
  it('says what the sweep removed when the bundle could not be made', async () => {
    mocks.exportBundle.mockRejectedValue(new Error('the disk is full'));
    const said = await sweepThenExport();
    expect(said).toBe(`${SWEPT} The bundle could not be made: the disk is full`);
  }, 30_000);

  it('says what the sweep removed when the file could not be saved', async () => {
    mocks.exportBundle.mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]), filename: 'Harbour.caotang', notices: [] });
    mocks.saveDownloadedFile.mockResolvedValue('unavailable');
    const said = await sweepThenExport();
    expect(said.startsWith(`${SWEPT} `)).toBe(true);
    expect(said).toContain('incomplete file may be left');
  }, 30_000);
});
