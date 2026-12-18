/**
 * The Inspector's scene declarations (coherence.md §5.2), as the findings, knowledge and thread specs drive them: the disclosure, a
 * declared day, and the two declared scenes and the scan most findings tests start from.
 */

import { expect, type Page } from '@playwright/test';

import { binderRow, binderTitle, createProject, traceNames, waitForSaved } from './support.js';

/** The inspector's scene declarations, opened (the disclosure starts closed for each scene); for `scene`, selected in the binder first. */
export async function openDeclarations(page: Page, scene?: string): Promise<void> {
  if (scene !== undefined) await binderTitle(page, scene).click();
  const meta = page.getByTestId('scene-meta');
  if ((await meta.getAttribute('open')) === null) await meta.locator('summary').click();
}

/** Selects `scene` in the binder, declares its day offset, then types `text` into it and waits for the save. */
export async function declareDay(page: Page, scene: string, day: string, text: string): Promise<void> {
  await setDay(page, scene, day);
  await typeAndSave(page, text);
}

/** Declares `scene`'s day offset in its declarations. */
async function setDay(page: Page, scene: string, day: string): Promise<void> {
  await openDeclarations(page, scene);
  const field = page.getByRole('spinbutton', { name: 'Day offset' });
  await field.fill(day);
  await field.press('Enter');
}

/** Types `text` into the open scene and waits for the save. */
async function typeAndSave(page: Page, text: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Document text' }).click();
  await page.keyboard.type(text);
  await waitForSaved(page);
}

/** Runs the quick scan from the Findings tab. */
export async function scanManuscript(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'Findings' }).click();
  await page.getByRole('button', { name: 'Scan the manuscript' }).click();
}

/** A new project whose Chapter 1 holds `scenes`, built from the binder the way a writer would. */
export async function chapterWithScenes(page: Page, name: string, scenes: readonly string[] = ['Scene A', 'Scene B']): Promise<void> {
  await createProject(page, name);
  await page.getByRole('button', { name: 'Create Chapter 1' }).click();
  await expect(binderRow(page, 'Chapter 1')).toBeVisible();
  for (const scene of scenes) {
    await page.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
    await page.getByRole('textbox', { name: 'Rename Untitled' }).fill(scene);
    await page.keyboard.press('Enter');
    await expect(binderRow(page, scene)).toBeVisible();
  }
}

/**
 * Two declared scenes, each with a line to be read from, and a scan run over them: the state most findings tests start from.
 * Scene A is declared on day five and Scene B, which the binder lists after it, follows it but is declared on day one, so the
 * declared order breaks the declared days (an error); the binder order is no longer the day order (a note).
 */
export async function declaredAndScanned(page: Page, name: string): Promise<void> {
  await chapterWithScenes(page, name);
  await declareDay(page, 'Scene A', '5', 'The ferry was late, as always.');

  await setDay(page, 'Scene B', '1');
  await page.getByRole('combobox', { name: 'Add a scene this follows' }).selectOption({ label: 'Scene A' });
  await expect(page.getByRole('list', { name: 'Follows these scenes' })).toContainText('Scene A');
  await expect.poll(() => traceNames(page)).toContain('coherence.setSceneMeta');
  await typeAndSave(page, 'The lamp went out before the ferry came in.');

  await scanManuscript(page);
  await expect(page.getByRole('region', { name: 'Errors' })).toBeVisible();
  await expect(page.getByTestId('findings-open')).toHaveText('2 open');
}
