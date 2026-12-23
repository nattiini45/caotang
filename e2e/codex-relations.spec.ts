import { expect, test, type Page } from '@playwright/test';
import { browserStoreAt, newEntry } from './codex-support.js';
import { createProject, reopenProject, waitForSaved } from './support.js';

async function addEntry(page: Page, name: string): Promise<void> {
  const back = page.getByRole('button', { name: '← All entries' });
  if (await back.isVisible()) await back.click();
  await newEntry(page, name);
  await waitForSaved(page);
}

test('a relation is edited on the entry that states it and shows on the entry it links to', async ({ page }) => {
  test.setTimeout(90_000);
  await createProject(page, 'Harbour Ledger');
  const codex = page.getByRole('tab', { name: 'Codex' });
  await codex.click();
  await addEntry(page, 'Fenn');
  await addEntry(page, 'Mara');
  expect(await browserStoreAt(page, 6)).toBe('open');

  await page.getByRole('button', { name: '← All entries' }).click();
  await page.getByRole('button', { name: /^Fenn/ }).click();
  const relations = page.getByRole('region', { name: 'Relations' });
  await expect(relations).toContainText('This entry links to nothing yet.');
  const add = relations.getByRole('button', { name: 'Add relation' });
  await add.click();
  await relations.getByLabel('Linked entry').selectOption({ label: 'Mara' });
  await relations.getByLabel('Label', { exact: true }).fill('ally');
  await relations.getByRole('button', { name: 'Save relation' }).click();
  await expect(add).toBeFocused();
  await expect(relations).toContainText('ally');
  await waitForSaved(page);
  expect(await browserStoreAt(page, 8)).toBe('VersionError');

  await reopenProject(page, 'Harbour Ledger');
  await codex.click();
  await page.getByRole('button', { name: /^Fenn/ }).click();
  await expect(relations).toContainText('ally');
  const target = relations.getByRole('button', { name: 'Mara', exact: true });
  await target.click();

  const linked = page.getByRole('region', { name: 'Relations' });
  await expect(linked).toContainText('Linked from');
  await expect(linked.getByRole('button', { name: 'Fenn', exact: true })).toBeVisible();
  await expect(linked).toContainText('This entry links to nothing yet.');

  await linked.getByRole('button', { name: 'Fenn', exact: true }).click();
  const edit = relations.getByRole('button', { name: 'Edit relation to Mara' });
  await edit.click();
  await relations.getByLabel('Label', { exact: true }).fill('rival');
  await relations.getByRole('button', { name: 'Save relation' }).click();
  await expect(edit).toBeFocused();
  await expect(relations).toContainText('rival');
  await expect(relations).not.toContainText('ally');

  await page.getByRole('button', { name: '← All entries' }).click();
  await page.getByRole('button', { name: 'Graph', pressed: false }).click();
  const drawing = page.locator('svg.codex-graph-drawing');
  await expect(drawing).toBeVisible();
  const links = page.getByRole('list', { name: 'Entries and their links' });
  await expect(links).toContainText('Mara');
  const follow = links.getByRole('button', { name: 'Links to Mara.' });
  await follow.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 2, name: 'Mara' })).toBeVisible();
  await page.getByRole('button', { name: '← All entries' }).click();
  await page.getByRole('button', { name: 'List', pressed: false }).click();
  await page.getByRole('button', { name: /^Fenn/ }).click();

  await relations.getByRole('button', { name: 'Remove relation to Mara' }).click();
  await expect(add).toBeFocused();
  await expect(relations).toContainText('This entry links to nothing yet.');
  await waitForSaved(page);
  await reopenProject(page, 'Harbour Ledger');
  await codex.click();
  await page.getByRole('button', { name: /^Mara/ }).click();
  await expect(linked).not.toContainText('Linked from');
});

test('the graph counts one entry and one link in the singular', async ({ page }) => {
  await createProject(page, 'Count Ledger');
  const codex = page.getByRole('tab', { name: 'Codex' });
  await codex.click();
  for (const name of ['Fenn', 'Mara', 'Orla']) await addEntry(page, name);
  await page.getByRole('button', { name: '← All entries' }).click();
  await page.getByRole('button', { name: /^Fenn/ }).click();
  const relations = page.getByRole('region', { name: 'Relations' });
  await relations.getByRole('button', { name: 'Add relation' }).click();
  await relations.getByLabel('Linked entry').selectOption({ label: 'Mara' });
  await relations.getByRole('button', { name: 'Save relation' }).click();
  await expect(relations.getByRole('button', { name: 'Edit relation to Mara' })).toBeVisible();
  await page.getByRole('button', { name: '← All entries' }).click();
  await page.getByRole('button', { name: 'Graph', pressed: false }).click();
  await expect(page.getByText('3 entries with 1 link.', { exact: true })).toBeVisible();
  await expect(page.getByText('1 entry links to nothing.', { exact: true })).toBeVisible();
});
