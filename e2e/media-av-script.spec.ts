import { expect, test, type Page } from '@playwright/test';

import { binderTitle, bodyOf, createProject, firstChapter, treeOf, waitForSaved } from './support.js';

const SCRIPT = [
  '# Episode one',
  '',
  '## Cold open',
  'Maya: Hello there.',
  'music: Theme starts [at 0:01] [0:03]',
  '',
  '## Main',
  'Narrator: And now the story continues.',
].join('\n');

async function makeEpisode(page: Page): Promise<void> {
  await binderTitle(page, await firstChapter(page)).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New show here' }).click();
  await page.keyboard.press('Escape');
  await expect(binderTitle(page, 'Untitled show')).toBeVisible();

  await binderTitle(page, 'Untitled show').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New episode here' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('region', { name: /Episode: Untitled episode/ })).toBeVisible();
}

test('a writer makes a show and an episode, writes its source, and reads its segments, timings and estimates', async ({ page }) => {
  await createProject(page, 'Signal');
  await makeEpisode(page);

  await expect(page.getByText('This episode is empty.')).toBeVisible();
  const episodeMode = page.getByRole('radio', { name: 'Episode' });
  await episodeMode.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Source' })).toHaveAttribute('aria-checked', 'true');
  const source = page.getByRole('textbox', { name: 'Episode source' });
  await expect(source).toBeVisible();
  await source.fill(SCRIPT);

  const episodeNode = () => treeOf(page).then((tree) => tree.find((node) => node.title === 'Untitled episode'));
  await expect.poll(async () => bodyOf(page, (await episodeNode())?.id ?? '')).toContain('<!-- lineId: sl_');
  await expect.poll(async () => bodyOf(page, (await episodeNode())?.id ?? '')).toContain('<!-- lineId: sc_');
  await waitForSaved(page);

  await page.getByRole('radio', { name: 'Source' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(episodeMode).toHaveAttribute('aria-checked', 'true');
  const view = page.getByRole('region', { name: /Episode: Untitled episode/ });
  await expect(view.getByRole('heading', { name: 'Cold open' })).toBeVisible();
  await expect(view.getByRole('heading', { name: 'Main' })).toBeVisible();
  await expect(view.getByText('Maya', { exact: true })).toBeVisible();
  await expect(view.getByText('Hello there.')).toBeVisible();
  await expect(view.getByText('Theme starts')).toBeVisible();
  await expect(view.getByText('And now the story continues.')).toBeVisible();
  await expect(view.locator('time[data-estimated]')).not.toHaveCount(0);
  await expect(view.locator('.av-total')).toContainText('≈');
  await expect(view.getByText('Total runtime', { exact: true })).toBeVisible();
});


test('a mint while Source is not showing leaves no stale caret behind', async ({ page }) => {
  await createProject(page, 'Signal');
  await makeEpisode(page);

  await page.getByRole('radio', { name: 'Source' }).click();
  const source = page.getByRole('textbox', { name: 'Episode source' });
  await source.fill('## Main\nNarrator: Start. [0:02]\n');
  const episodeNode = () => treeOf(page).then((tree) => tree.find((node) => node.title === 'Untitled episode'));
  await expect.poll(async () => bodyOf(page, (await episodeNode())?.id ?? '')).toContain('<!-- lineId: sl_');

  await source.evaluate((field) => {
    const area = field as HTMLTextAreaElement;
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  });
  await source.pressSequentially('Narrator: Again.');
  await page.getByRole('radio', { name: 'Episode' }).click();
  await expect.poll(async () => (((await bodyOf(page, (await episodeNode())?.id ?? '')) ?? '').match(/lineId: sl_/g) ?? []).length).toBe(2);

  await page.getByRole('radio', { name: 'Source' }).click();
  await source.evaluate((field) => {
    const area = field as HTMLTextAreaElement;
    area.focus();
    area.setSelectionRange(0, 0);
  });
  await source.pressSequentially('YZ');
  await expect(source).toHaveValue(/^YZ/);
});
