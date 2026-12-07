/**
 * The dialogue coverage picker, in the app (storyboard.md §3.2). The writer selects words in a scene's stored text, covers them,
 * and the coverage is kept in the shot across a reload; a covered passage can be removed. The picker shows the text the scene
 * stores, so the words the coverage names are the words in the script.
 */

import { expect, test, type Page } from '@playwright/test';

import { binderTitle, createProject, firstChapter, waitForSaved } from './support.js';

const PROJECT = 'Cover Story';
const SCENE_TEXT = 'INT. LIGHTHOUSE - NIGHT\n\nThe lamp turns.\n';

/** Makes a node from the context menu of the row it goes under, and keeps its default title. */
async function makeUnder(page: Page, under: string, item: string): Promise<void> {
  // The media entries are on chapters, so "under the manuscript" is its first chapter, made when there is none.
  const parent = under === 'Manuscript' ? await firstChapter(page) : under;
  await binderTitle(page, parent).click({ button: 'right' });
  await page.getByRole('menu', { name: `Actions for ${parent}` }).getByRole('menuitem', { name: item }).click();
  await page.keyboard.press('Escape');
}

/** Reloads the page and opens the project from the projects list. */
async function reopen(page: Page): Promise<void> {
  await page.reload();
  await page.getByRole('listitem').filter({ hasText: PROJECT }).getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('tree', { name: 'Binder' })).toBeVisible();
}

test('the words a shot covers are selected in the script, kept across a reload, and can be removed', async ({ page }) => {
  await createProject(page, PROJECT);
  await makeUnder(page, 'Manuscript', 'New screenplay scene here');
  await page.getByRole('radio', { name: 'Source', exact: true }).click();
  await page.getByRole('textbox', { name: 'Fountain source' }).fill(SCENE_TEXT);
  await waitForSaved(page);

  await makeUnder(page, 'Manuscript', 'New storyboard here');
  await makeUnder(page, 'Storyboard', 'New shot here');
  await page.getByRole('article', { name: 'Shot 1: New shot' }).getByRole('button', { name: 'Edit the fields of shot 1' }).click();

  // The picker shows the scene's stored text, verbatim.
  const script = page.getByRole('textbox', { name: 'Script text' });
  await expect(script).toHaveValue(SCENE_TEXT);

  // Select the first words of the scene programmatically, then let a keyup carry them to the picker:
  // a mouse or keyboard selection's landing differs between runner OSes, while setSelectionRange is
  // exact, and the picker's own `onKeyUp` sync reads the area's selection as a writer's keys would.
  await script.evaluate((el: HTMLTextAreaElement) => {
    el.focus();
    el.setSelectionRange(0, 10);
    el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
  });
  await expect(page.getByText('10 characters selected.')).toBeVisible();
  await page.getByRole('button', { name: 'Cover the selected text' }).click();

  const covered = page.getByRole('list', { name: 'Covered script text' });
  await expect(covered).toContainText('INT.');

  await reopen(page);
  await binderTitle(page, 'Storyboard').click();
  await page.getByRole('article', { name: 'Shot 1: New shot' }).getByRole('button', { name: 'Edit the fields of shot 1' }).click();
  await expect(page.getByRole('list', { name: 'Covered script text' })).toContainText('INT.');

  await page.getByRole('button', { name: /^Remove the coverage of/ }).click();
  await expect(page.getByText('This shot covers no script text yet.')).toBeVisible();
});

test('a shot covers an AV script line, and both the shot and the episode show the coverage', async ({ page }) => {
  await createProject(page, PROJECT);
  await binderTitle(page, await firstChapter(page)).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New show here' }).click();
  await page.keyboard.press('Escape');
  await binderTitle(page, 'Untitled show').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New episode here' }).click();
  await page.keyboard.press('Escape');

  await page.getByRole('radio', { name: 'Source', exact: true }).click();
  await page.getByRole('textbox', { name: 'Episode source' }).fill('Maya: Hello there. [0:02]\n');
  await expect.poll(async () => page.evaluate(() => {
    const tree = (globalThis as unknown as { __caotang?: { tree(): { title: string; id: string }[] } }).__caotang?.tree() ?? [];
    const episode = tree.find((node) => node.title === 'Untitled episode');
    return episode === undefined ? '' : ((globalThis as unknown as { __caotang?: { body(id: string): string | null } }).__caotang?.body(episode.id) ?? '');
  })).toContain('<!-- lineId: sl_');
  await waitForSaved(page);

  await makeUnder(page, 'Manuscript', 'New storyboard here');
  await makeUnder(page, 'Storyboard', 'New shot here');
  await page.getByRole('article', { name: 'Shot 1: New shot' }).getByRole('button', { name: 'Edit the fields of shot 1' }).click();
  await page.getByLabel('Script to cover from').selectOption({ label: 'Untitled episode (episode)' });
  const script = page.getByRole('textbox', { name: 'Script text' });
  await script.evaluate((el: HTMLTextAreaElement) => {
    const at = el.value.indexOf('Hello there.');
    el.focus();
    el.setSelectionRange(at, at + 'Hello there.'.length);
    el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', bubbles: true }));
  });
  await page.getByRole('button', { name: 'Cover the selected text' }).click();
  await expect(page.getByRole('list', { name: 'Covered script text' })).toContainText('Hello there.');
  await expect(page.getByRole('article', { name: 'Shot 1: New shot' })).toContainText('1 line covered');

  await page.getByRole('button', { name: 'Expand Untitled show' }).click();
  await binderTitle(page, 'Untitled episode').click();
  const episode = page.getByRole('region', { name: /Episode: Untitled episode/ });
  await expect(episode.getByText('Hello there.')).toBeVisible();
  await expect(episode.locator('.av-covered')).toHaveText('Shot 1');
});
