import type { Page } from '@playwright/test';

import { newScene } from './support.js';

/** Starts a new codex entry from the Codex view and commits `name` with Enter; the entry's editor stays open. */
export async function newEntry(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'New entry' }).click();
  const field = page.getByRole('textbox', { name: 'Name', exact: true });
  await field.fill(name);
  await field.press('Enter');
}

/** Makes the codex entry `name` from the Codex tab, and goes back to the list of entries. */
export async function codexEntry(page: Page, name: string): Promise<void> {
  await page.getByRole('tab', { name: 'Codex' }).click();
  await newEntry(page, name);
  await page.getByRole('button', { name: '← All entries' }).click();
}

/** A chapter with one scene in it, made from the Binder tab, named and holding `text`, saved. */
export async function sceneWithText(page: Page, title: string, text: string): Promise<void> {
  await page.getByRole('tab', { name: 'Binder' }).click();
  await newScene(page, title, { text });
}

/** Opens the browser's project database at `version`: `open`, or the error's name (`VersionError` once the store is newer). */
export function browserStoreAt(page: Page, version: number): Promise<string> {
  return page.evaluate((target) => new Promise<string>((resolve) => {
    const request = (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB.open('caotang', target);
    request.onsuccess = () => { request.result.close(); resolve('open'); };
    request.onerror = () => resolve(request.error?.name ?? 'unknown');
  }), version);
}
