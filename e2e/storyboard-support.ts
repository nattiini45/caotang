/** What the storyboard specs share: the smallest picture, a board with one shot whose fields are open, and a screenplay scene's source. */

import type { Locator, Page } from '@playwright/test';

import { binderTitle, createProject, makeUnder, reopenProject } from './support.js';

/** A 1×1 PNG, the smallest picture the store will take. */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/** Opens the fields of the board's first shot, which keeps its default title, and returns its card. */
export async function editFirstShot(page: Page): Promise<Locator> {
  const card = page.getByRole('article', { name: 'Shot 1: New shot' });
  await card.getByRole('button', { name: 'Edit the fields of shot 1' }).click();
  return card;
}

/** A storyboard with one shot, whose fields are open in the editor; with `project`, in a new project of that name. */
export async function storyboardWithShot(page: Page, project?: string): Promise<Locator> {
  if (project !== undefined) await createProject(page, project);
  await makeUnder(page, 'Manuscript', 'New storyboard here');
  await makeUnder(page, 'Storyboard', 'New shot here');
  return editFirstShot(page);
}

/** Reloads, opens `project` from the projects list, and opens the first shot's fields on its storyboard again. */
export async function reopenFirstShot(page: Page, project: string): Promise<Locator> {
  await reopenProject(page, project);
  await binderTitle(page, 'Storyboard').click();
  return editFirstShot(page);
}

/** A new project with one screenplay scene, its Source tab open; returns the Fountain source field. */
export async function screenplaySource(page: Page, project: string): Promise<Locator> {
  await createProject(page, project);
  await makeUnder(page, 'Manuscript', 'New screenplay scene here');
  await page.getByRole('radio', { name: 'Source', exact: true }).click();
  return page.getByRole('textbox', { name: 'Fountain source' });
}
