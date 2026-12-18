/**
 * The folder file helpers the folder specs share (integrity-folder.spec.ts, media-storyboard-folder.spec.ts): writing or
 * removing a file in a folder held in the page's own storage, through the same file API the app writes with, and the status
 * line a finished folder save leaves. Not a spec file: it is imported.
 */

import { expect, type Locator, type Page } from '@playwright/test';

import { writerText } from './support.js';

/**
 * Writes a file in the folder `folder` through the file API (`name` may name a sub-folder, as `docs/n_….md`, which is made when
 * missing), or removes it when `text` is `null`: what another program would do. A folder no test has made yet is made.
 */
export async function writeFolderFile(page: Page, folder: string, name: string, text: string | null): Promise<void> {
  await page.evaluate(
    async ([dir, path, body]: readonly [string, string, string | null]) => {
      type Dir = {
        getDirectoryHandle(child: string, options?: { create: boolean }): Promise<Dir>;
        getFileHandle(child: string, options?: { create: boolean }): Promise<{ createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }> }>;
        removeEntry(child: string): Promise<void>;
      };
      // A folder no test has made yet is made, as another program would make it.
      let parent = (await (await navigator.storage.getDirectory()).getDirectoryHandle(dir, { create: true })) as unknown as Dir;
      const parts = path.split('/');
      const file = parts.pop() ?? path;
      for (const part of parts) parent = await parent.getDirectoryHandle(part, { create: true });
      if (body === null) {
        await parent.removeEntry(file);
        return;
      }
      const writable = await (await parent.getFileHandle(file, { create: true })).createWritable();
      await writable.write(body);
      await writable.close();
    },
    [folder, name, text] as const,
  );
}

/** The status line a finished folder save leaves; the folder name is writer text and is isolated, so the named form is a matcher. */
export function savedStatus(page: Page, folder?: string): Locator {
  const saved =
    folder === undefined ? 'Saved the project to the folder' : new RegExp(`Saved the project to the folder “${writerText(folder)}`);
  return page.getByRole('status').filter({ hasText: saved });
}

/**
 * Saves the open project to the folder, and waits for the save to say so. The workspace shows one status line, and a save before this one
 * left "Saved the project to the folder “…”" in it, so a test that saves into a second folder names that folder: the wait then holds
 * until this save has finished, rather than passing on the line the earlier save left.
 */
export async function saveToFolder(page: Page, folder?: string): Promise<void> {
  await page.getByRole('button', { name: 'Save to folder' }).click();
  await expect(savedStatus(page, folder)).toBeVisible();
}
