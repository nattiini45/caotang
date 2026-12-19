/**
 * The open folder is watched by the main process, and a change another program makes reaches the renderer within the detection
 * budget (#403, desktop.md §External folder changes): the path is project-relative, and the temp writes an artifact save makes on
 * its way to a rename never arrive as changes.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { createProject, recentFolderId, withShell } from './shell.js';

/** The detection budget the issue names: from the write in another program to the renderer hearing about it. */
const BUDGET_MS = 500;
/** How long the temp-write spec keeps listening after the target arrives, so a later batch is still seen. */
const SETTLE_MS = 400;

interface Received {
  readonly paths: readonly string[];
  readonly at: number;
}

declare global {
  interface Window {
    folderChange?: Promise<Received>;
  }
}

/** Watches the folder `id`, as the app does, and resolves with the subscription once the main process has handed it out. */
async function watchFolder(page: Page, id: string): Promise<string> {
  return page.evaluate(async (folderId) => {
    const watched = await window.caotangDesktop!.folders.watch(folderId);
    if (!watched.ok) throw new Error(`The folder could not be watched: ${watched.error}`);
    return watched.value;
  }, id);
}

test('a change another program makes reaches the renderer within the detection budget', async () => {
  const dir = test.info().outputPath('Watched folder');
  await withShell(test.info().outputPath('profile'), async (electron) => {
    const page = await createProject(electron, dir, 'Fen Notebook');

    await watchFolder(page, await recentFolderId(page));
    await page.evaluate(() => {
      window.folderChange = new Promise<Received>((resolve) => {
        window.caotangDesktop!.folders.onChanged((change) => resolve({ paths: change.paths, at: Date.now() }));
      });
    });

    const before = await page.evaluate(() => Date.now());
    await writeFile(join(dir, 'docs', 'written-elsewhere.md'), 'Drafted in another program.');
    const received = await page.evaluate(() => window.folderChange);

    expect(received?.paths).toContain('docs/written-elsewhere.md');
    expect(received!.at - before).toBeLessThan(BUDGET_MS);
  });
});

test('the temp file of an artifact write never arrives as a change', async () => {
  const dir = test.info().outputPath('Quiet folder');
  await withShell(test.info().outputPath('profile'), async (electron) => {
    const page = await createProject(electron, dir, 'Lark Notebook');
    const id = await recentFolderId(page);
    await watchFolder(page, id);
    const paths = await page.evaluate(async ({ id, settleMs }) => {
      const api = window.caotangDesktop!.folders;
      const seen: string[] = [];
      // The listener stays open through the burst after the target arrives: a temp path that lands in a later batch is exactly
      // what this test is about, so stopping at the first batch would prove less than it claims.
      const done = new Promise<void>((resolve) => {
        let settling = false;
        const stop = api.onChanged((change) => {
          seen.push(...change.paths);
          if (!settling && seen.some((path) => path === 'docs/written-here.md')) {
            settling = true;
            setTimeout(() => {
              stop();
              resolve();
            }, settleMs);
          }
        });
      });
      await api.write(id, 'docs/written-here.md', new TextEncoder().encode('Saved by Caotang.'));
      await done;
      return seen;
    }, { id, settleMs: SETTLE_MS });
    expect(paths).toContain('docs/written-here.md');
    expect(paths.filter((path) => path.endsWith('.tmp'))).toEqual([]);
  });
});

test('an external edit is offered, and the writer reopening loads the folder’s version', async () => {
  const dir = test.info().outputPath('Offered folder');
  await withShell(test.info().outputPath('profile'), async (electron) => {
    const page = await createProject(electron, dir, 'Wren Notebook');

    // The app starts its watch without waiting for it, so the test waits for the subscription the main process hands out
    // before it writes: an edit made before the watcher exists is an edit nothing reports (pawcommit F5).
    await watchFolder(page, await recentFolderId(page));

    const manifest = join(dir, 'caotang.json');
    const onDisk = await readFile(manifest, 'utf8');
    await writeFile(manifest, onDisk.replace('Wren Notebook', 'Folder Version'));

    const offer = page.getByTestId('folder-change');
    await expect(offer).toBeVisible();
    await expect(offer).toContainText('changed outside Caotang');
    await expect(offer).toContainText('caotang.json');
    await offer.getByRole('button', { name: 'Reopen the folder’s version', exact: true }).click();
    await expect(page.getByText('Folder Version', { exact: true })).toBeVisible();
  });
});

test('a watch released after a later one arrived leaves the later watch running', async () => {
  const dir = test.info().outputPath('Shared folder');
  await withShell(test.info().outputPath('profile'), async (electron) => {
    const page = await createProject(electron, dir, 'Kestrel Notebook');

    // A reload is two holds in a row: the first is released after the second has already asked for its own subscription. Both get
    // their own id, so the release of the first takes nothing with it (pawcommit F1).
    const id = await recentFolderId(page);
    const first = await watchFolder(page, id);
    const second = await watchFolder(page, id);
    expect(first).not.toBe(second);
    await page.evaluate(async (released) => {
      const api = window.caotangDesktop!.folders;
      const watching = new Promise<string>((resolve) => {
        api.onChanged((change) => resolve(change.paths.join(',')));
      });
      await api.unwatch(released);
      window.folderChange = new Promise<Received>((resolve) => {
        void watching.then((paths) => resolve({ paths: paths.split(','), at: Date.now() }));
      });
    }, first);

    await writeFile(join(dir, 'docs', 'still-watched.md'), 'Written after the release.');
    const received = await page.evaluate(() => window.folderChange);
    expect(received?.paths).toContain('docs/still-watched.md');
  });
});
