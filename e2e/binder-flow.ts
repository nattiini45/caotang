/**
 * The steps the binder, corkboard and furniture specs share beyond support.ts: a chapter of scenes or of cards made the way a writer
 * makes them, a reload back onto the binder tree, a goal, the daily target and a delete confirmed from the keyboard. Not a spec file:
 * it is imported.
 */

import { expect, type Locator, type Page } from '@playwright/test';

import { binderRow, card, createProject, newScene, openSettings, reopenProject } from './support.js';

/** A new project `name` whose Chapter 1, made from the empty manuscript, holds `scenes` made from the binder (each with `text`). */
export async function chapterWithScenes(page: Page, name: string, scenes: readonly string[], text?: string): Promise<void> {
  await createProject(page, name);
  await page.getByRole('button', { name: 'Create Chapter 1' }).click();
  await expect(binderRow(page, 'Chapter 1')).toBeVisible();
  for (const scene of scenes) {
    await newScene(page, scene, text === undefined ? {} : { text });
    await expect(binderRow(page, scene)).toBeVisible();
  }
}

/** Reloads, opens the project `name` from the projects screen, and waits for the Classic binder tree. */
export async function reopenToTree(page: Page, name: string): Promise<void> {
  await reopenProject(page, name);
  await expect(page.getByRole('tree', { name: 'Binder' })).toBeVisible();
}

/** Adds a goal of `words` words in the inspector's goals section. */
export async function addGoal(goals: Locator, words: string): Promise<void> {
  await goals.getByLabel('Inspector goal words').fill(words);
  await goals.getByRole('button', { name: 'Add goal' }).click();
}

/** Sets the daily target to `words` in Settings › Writing, opened from the projects screen, and closes Settings. */
export async function setDailyTarget(page: Page, words: number): Promise<void> {
  const settings = await openSettings(page, { goto: true });
  await settings.getByRole('button', { name: 'Writing' }).click();
  await settings.getByLabel('Daily target, in words (0 for none)').fill(String(words));
  await settings.getByRole('button', { name: 'Save writing settings' }).click();
  await expect(settings.getByText(/Saved\. The save delay/)).toBeVisible();
  await settings.getByRole('button', { name: 'Close' }).click();
}

/** Adds one card to the open corkboard with its New card, and names it. */
export async function addCard(page: Page, title: string): Promise<void> {
  await page.locator('.corkboard-head').getByRole('button', { name: 'New card' }).click();
  await page.getByRole('textbox', { name: 'Rename Untitled' }).fill(title);
  await page.keyboard.press('Enter');
  await expect(card(page, title)).toBeVisible();
}

/** Delete on the focused `title`, confirmed from the keyboard: Tab from Cancel to Delete, and Enter. */
export async function deleteByKeyboard(page: Page, title: string): Promise<void> {
  await page.keyboard.press('Delete');
  await expect(page.getByRole('dialog', { name: `Delete “${title}”?` })).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
}
