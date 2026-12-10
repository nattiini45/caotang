import { expect, test, type Page } from '@playwright/test';

import { binderMenu, binderTitle, bodyOf, createProject, makeUnder, reopenProject, treeOf, waitForSaved } from './support.js';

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
  await makeUnder(page, 'Manuscript', 'New show here');
  await expect(binderTitle(page, 'Untitled show')).toBeVisible();

  await binderMenu(page, 'Untitled show', 'New episode here');
  await expect(page.getByRole('region', { name: /Episode: Untitled episode/ })).toBeVisible();
}

/** The stored source of the episode, or nothing while it has none. */
async function episodeBody(page: Page): Promise<string> {
  return (await bodyOf(page, (await treeOf(page)).find((node) => node.title === 'Untitled episode')?.id ?? '')) ?? '';
}

/** How many of the episode's lines have been given an id. */
async function mintedLines(page: Page): Promise<number> {
  return ((await episodeBody(page)).match(/lineId: sl_/g) ?? []).length;
}

test('a writer makes a show and an episode, writes its source, and reads its segments, timings and estimates', async ({ page }) => {
  await createProject(page, 'Signal');
  await makeEpisode(page);

  await expect(page.getByText('This episode is empty.')).toBeVisible();
  const episodeMode = page.getByRole('radio', { name: 'Episode' });
  await episodeMode.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Lines' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Source', exact: true })).toHaveAttribute('aria-checked', 'true');
  const source = page.getByRole('textbox', { name: 'Episode source' });
  await expect(source).toBeVisible();
  await source.fill(SCRIPT);

  await expect.poll(() => episodeBody(page)).toContain('<!-- lineId: sl_');
  await expect.poll(() => episodeBody(page)).toContain('<!-- lineId: sc_');
  await waitForSaved(page);

  await page.getByRole('radio', { name: 'Source', exact: true }).focus();
  await page.keyboard.press('ArrowLeft');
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


test('a writer edits one AV line without losing its timing or minted id', async ({ page }) => {
  await createProject(page, 'Signal');
  await makeEpisode(page);

  await page.getByRole('radio', { name: 'Source', exact: true }).click();
  await page.getByRole('textbox', { name: 'Episode source' }).fill(SCRIPT);
  await expect.poll(() => episodeBody(page)).toContain('<!-- lineId: sl_');
  const before = await episodeBody(page);
  const id = /Maya: Hello there\. <!-- lineId: (sl_[0-9A-Z]{10}) -->/.exec(before)?.[1];
  expect(id).toBeTruthy();

  await page.getByRole('radio', { name: 'Lines' }).click();
  const row = page.getByRole('textbox', { name: 'Line 4' });
  await expect(row).toHaveValue('Hello there.');
  await row.click();
  await row.press('ControlOrMeta+A');
  await row.pressSequentially('Welcome back.');
  await expect.poll(() => episodeBody(page)).toContain(`Maya: Welcome back. <!-- lineId: ${id} -->`);
  await waitForSaved(page);

  await page.getByRole('radio', { name: 'Episode' }).click();
  const view = page.getByRole('region', { name: /Episode: Untitled episode/ });
  await expect(view.getByText('Welcome back.')).toBeVisible();
});


test('a mint while Source is not showing leaves no stale caret behind', async ({ page }) => {
  await createProject(page, 'Signal');
  await makeEpisode(page);

  await page.getByRole('radio', { name: 'Source', exact: true }).click();
  const source = page.getByRole('textbox', { name: 'Episode source' });
  await source.fill('## Main\nNarrator: Start. [0:02]\n');
  await expect.poll(() => episodeBody(page)).toContain('<!-- lineId: sl_');

  await source.evaluate((field) => {
    const area = field as HTMLTextAreaElement;
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  });
  await source.pressSequentially('Narrator: Again.');
  await page.getByRole('radio', { name: 'Episode' }).click();
  await expect.poll(() => mintedLines(page)).toBe(2);

  await page.getByRole('radio', { name: 'Source', exact: true }).click();
  await source.evaluate((field) => {
    const area = field as HTMLTextAreaElement;
    area.focus();
    area.setSelectionRange(0, 0);
  });
  await source.pressSequentially('YZ');
  await expect(source).toHaveValue(/^YZ/);
});

test('a mint keeps the caret where several lines gained ids', async ({ page }) => {
  await createProject(page, 'Signal');
  await makeEpisode(page);

  await page.getByRole('radio', { name: 'Source', exact: true }).click();
  const source = page.getByRole('textbox', { name: 'Episode source' });
  await source.fill('## Main\nNarrator: One.\nNarrator: Two.\n');
  const at = '## Main\nNarrator:'.length;
  await source.evaluate((field, caret) => {
    const area = field as HTMLTextAreaElement;
    area.focus();
    area.setSelectionRange(caret, caret);
  }, at);
  await expect.poll(() => mintedLines(page)).toBe(2);

  await source.pressSequentially('X');
  await expect(source).toHaveValue(/^## Main\nNarrator:X/);
});

test('an episode keeps the text typed after an undo, across a reload', async ({ page }) => {
  await createProject(page, 'Undo Signal');
  await makeEpisode(page);

  await page.getByRole('radio', { name: 'Source', exact: true }).click();
  const source = page.getByRole('textbox', { name: 'Episode source' });

  await source.fill('## Main\nNarrator: First.\n');
  await expect.poll(() => episodeBody(page)).toContain('Narrator: First. <!-- lineId: sl_');
  await waitForSaved(page);

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(source).toHaveValue('');
  await expect.poll(() => episodeBody(page)).toBe('');

  await source.fill('## Main\nNarrator: Second.\n');
  await expect.poll(() => episodeBody(page)).toContain('Narrator: Second. <!-- lineId: sl_');
  await waitForSaved(page);

  await reopenProject(page, 'Undo Signal');
  await page.getByRole('button', { name: 'Expand Untitled show' }).click();
  await binderTitle(page, 'Untitled episode').click();
  await page.getByRole('radio', { name: 'Source', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Episode source' })).toHaveValue(/Narrator: Second\. <!-- lineId: sl_/);
});

test('the Findings scan reports an untimed segment and an unknown speaker in an AV episode', async ({ page }) => {
  await createProject(page, 'Signal');
  await makeEpisode(page);

  await page.getByRole('radio', { name: 'Source', exact: true }).click();
  await page.getByRole('textbox', { name: 'Episode source' }).fill('## Music\nmusic: Theme starts\n## Main\nMaya: Hello there. [0:02]\n');
  await waitForSaved(page);

  await page.getByRole('tab', { name: 'Findings' }).click();
  await page.getByRole('button', { name: 'Scan the manuscript' }).click();
  const findings = page.getByTestId('findings-panel');
  await expect(findings).toContainText(/The segment "\u2068?Music\u2069?" in the episode "\u2068?Untitled episode\u2069?" is untimed/);
  await expect(findings).toContainText(/The speaker "\u2068?Maya\u2069?" in the episode "\u2068?Untitled episode\u2069?" matches no codex character/);
});
