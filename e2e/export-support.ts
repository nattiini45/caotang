/**
 * What the export dialog specs share (export-*.spec.ts): a storyboard with one shot or a screenplay scene made from the binder, the
 * Export dialog opened on that one node, and the compiled file. Not a spec file: it is imported.
 */

import type { Locator, Page } from '@playwright/test';

import type { ChosenFile } from './import-support.js';
import { binderTitle, createProject, downloadOf, makeUnder, newScene, openExport, waitForSaved, type Downloaded } from './support.js';
import { expect, test } from './test.js';

/** A 1×1 PNG with alpha, the smallest picture the store will take. */
export const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

/**
 * Fails every test of the calling spec on React's duplicate-key warning. The dialog's author and character-limit fields were both keyed
 * by the recipe's name ("Manuscript"), and a project could hold one recipe name twice for the picker.
 */
export function failOnDuplicateKeys(): void {
  const duplicateKeys = new WeakMap<Page, string[]>();
  test.beforeEach(({ page }) => {
    const seen: string[] = [];
    duplicateKeys.set(page, seen);
    page.on('console', (message) => {
      if (message.text().includes('Encountered two children with the same key')) seen.push(message.text());
    });
  });
  test.afterEach(({ page }) => {
    expect(duplicateKeys.get(page) ?? []).toEqual([]);
  });
}

/** Chapter 1 with one scene, "The Landing", and its two sentences saved. */
export async function manuscriptWithScene(page: Page): Promise<void> {
  await newScene(page, 'The Landing', { text: 'The boat came in with the tide. Nobody was on it.' });
}

/** The format radios the specs check, by the start of their names. */
export const CONTACT_SHEET = /^Storyboard contact sheet \(\.pdf\)/;
export const SCREENPLAY_PDF = /^Screenplay PDF \(\.pdf\)/;

/**
 * A new project whose first chapter holds a storyboard with one shot, its fields opened from the card: with `action`, the action line
 * is typed and the shot saved; with `picture`, that file is chosen for it and shown on the card.
 */
export async function storyboardWithShot(page: Page, project: string, shot: { readonly action: string } | { readonly picture: ChosenFile }): Promise<void> {
  await createProject(page, project);
  await makeUnder(page, 'Manuscript', 'New storyboard here');
  await makeUnder(page, 'Storyboard', 'New shot here');
  const card = page.getByRole('article', { name: 'Shot 1: New shot' });
  await card.getByRole('button', { name: 'Edit the fields of shot 1' }).click();
  if ('action' in shot) {
    await page.getByRole('textbox', { name: 'Action', exact: true }).fill(shot.action);
    await page.getByRole('button', { name: 'Save shot' }).click();
  } else {
    await page.getByLabel('Choose an image file for shot 1').setInputFiles(shot.picture);
    await expect(card.locator('img')).toBeVisible();
  }
}

/** A screenplay scene ("Untitled scene") in the first chapter, its Fountain source typed in and saved. */
export async function screenplayScene(page: Page, source: string): Promise<void> {
  await makeUnder(page, 'Manuscript', 'New screenplay scene here');
  await page.getByRole('radio', { name: 'Source', exact: true }).click();
  await page.getByRole('textbox', { name: 'Fountain source' }).fill(source);
  await waitForSaved(page);
}

/** Selects `title` in the binder and opens Export on “Only “title””, with the `format` radio checked when one is named. */
export async function exportOnly(page: Page, title: string, format?: RegExp): Promise<Locator> {
  await binderTitle(page, title).click();
  const dialog = await openExport(page);
  await dialog.getByRole('radio', { name: new RegExp(`^Only “${title}”`) }).check();
  if (format !== undefined) await dialog.getByRole('radio', { name: format }).check();
  return dialog;
}

/** The font files the page asks its own origin for from now on, without Vite's hash; the array fills as the requests are made. */
export function watchFonts(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (request) => {
    const name = new URL(request.url()).pathname.split('/').pop() ?? '';
    if (/\.(otf|ttf|woff2?)$/i.test(name)) seen.push(name.replace(/-[\w-]{8}(?=\.(woff|ttf))/, ''));
  });
  return seen;
}

/** Presses the dialog's Compile and reads the file it downloads (a PDF's operators with `.text('latin1')`). */
export async function compileIn(page: Page, dialog: Locator): Promise<Downloaded> {
  return downloadOf(page, () => dialog.getByRole('button', { name: 'Compile', exact: true }).click());
}

/** compileIn, with the file given as text, every byte of it ASCII: a PDF reads as its operators. */
export async function compileText(page: Page, dialog: Locator): Promise<string> {
  return (await compileIn(page, dialog)).text('latin1');
}

/** Export opened on the screenplay scene ("Untitled scene") alone, as a screenplay PDF. */
export const openScriptDialog = (page: Page): Promise<Locator> => exportOnly(page, 'Untitled scene', SCREENPLAY_PDF);

/** The app's own bundle of the open project, as bytes. */
export async function exportedBundle(page: Page): Promise<Uint8Array> {
  const bundle = await downloadOf(page, () => page.getByRole('button', { name: 'Export bundle', exact: true }).click());
  return new Uint8Array(bundle.bytes);
}
