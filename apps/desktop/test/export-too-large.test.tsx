// @vitest-environment jsdom
/**
 * The export dialog says a file the app cannot hold was not written (mobile.md §6.2). A host that refuses a compile as
 * too large gets a failure beside Compile: the dialog stays open, nothing is announced as exported, and the writer is
 * told what to do next.
 */
import { act } from 'react';
import { MemoryIndexedDb, addDocument, createEmptyManifest, createProjectState, openRuntimeStore } from '@caotang/store';
import { describe, expect, it } from 'vitest';

import { ProjectSession } from '../src/app/session.js';
import { ExportDialog } from '../src/components/ExportDialog.js';
import { ReportContext } from '../src/components/shared/report.js';
import { findButton, setupView } from './support/dom.js';
import { setupEnglish } from './support/i18n.js';

setupEnglish();

const view = setupView({ stubs: ['dialog', 'matchMedia', 'resizeObserver', 'raf', 'layout'] });

/** A host that refuses every file as too large, the way the Android app refuses a file past its staging limit. */
function refusingHost(): void {
  (window as unknown as { caotangDesktop?: unknown }).caotangDesktop = {
    version: 9,
    os: {
      saveFile: async () => ({ ok: false, error: 'too-large' }),
      downloadsFiles: false,
    },
  };
}

async function session(): Promise<ProjectSession> {
  const state = createProjectState(createEmptyManifest('B8 export too large', new Date(), { locale: 'en-US' }));
  addDocument(state, { parentId: 'manuscript', title: 'The harbour', body: 'The boat came in.', id: 'n_B8TOOLARGE1', now: new Date() });
  return new ProjectSession({ store: await openRuntimeStore(new MemoryIndexedDb()), projectId: state.manifest.project.id, state, shadow: null });
}

/** Waits for the dialog's own failure line and returns its words. */
async function failure(seen: () => string): Promise<string> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const alert = document.querySelector('dialog .form-message[role="alert"]');
    if (alert !== null) return alert.textContent ?? '';
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`No failure beside Compile; ${seen()}`);
}

describe('an export the host refuses as too large', () => {
  it('fails beside Compile, closes nothing and announces no export', async () => {
    refusingHost();
    const reports: string[] = [];
    let closes = 0;
    await view.render(
      <ReportContext.Provider value={(message) => { reports.push(message.text); }}>
        <ExportDialog session={await session()} selection={null} onClose={() => { closes += 1; }} />
      </ReportContext.Provider>,
    );
    await act(async () => {
      findButton(document.body, 'Compile', { trim: true }).click();
    });
    const said = await failure(() => `closes=${closes} reports=${JSON.stringify(reports)} said=${JSON.stringify(document.querySelector('dialog .form-message')?.textContent ?? null)}`);
    expect(said).toContain('too large');
    expect(said).toContain('nothing was written');
    expect(closes).toBe(0);
    expect(reports).toEqual([]);
  }, 30_000);
});
