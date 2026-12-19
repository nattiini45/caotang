import { expect, test } from '@playwright/test';

import { codexEntry } from './codex-support.js';
import { chapterWithScenes } from './scene-declarations.js';
import { binderTitle, traceNames, waitForSaved } from './support.js';

/**
 * The inspector's codex section (codex.md §8): attach a codex entry to the open document from the inspector, see the entries
 * the document mentions as chips, and open one of them in the codex tab. Each attach is the bus's `codex.attach`.
 */

test('an entry attached from the inspector is listed on the document, and a mention chip opens that entry in the codex', async ({
  page,
}) => {
  await chapterWithScenes(page, 'Codex Chips', ['The Harbour']);

  // The entry, made in the codex panel.
  await codexEntry(page, 'Elena');

  // Attached to the scene from the inspector, not from the codex panel.
  await page.getByRole('tab', { name: 'Binder' }).click();
  await binderTitle(page, 'The Harbour').click();
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await inspector.getByRole('combobox', { name: 'Attach a codex entry' }).selectOption({ label: 'Elena' });
  await expect(inspector.locator('[data-codex-attached="Elena"]')).toBeVisible();
  await expect.poll(() => traceNames(page)).toContain('codex.attach');

  // Her name in the text is a mention, shown as a chip with its count, under the same section.
  await page.getByRole('textbox', { name: 'Document text' }).click();
  await page.keyboard.type('Elena walked to the harbour.');
  await waitForSaved(page);
  const chip = inspector.locator('[data-mention="Elena"]');
  await expect(chip).toBeVisible();
  await expect(chip).toContainText('1');

  // The chip opens the entry in the codex tab.
  await chip.click();
  await expect(page.getByRole('tab', { name: 'Codex' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Elena');

  // Detaching is the same command, the other way round.
  await page.getByRole('tab', { name: 'Binder' }).click();
  await inspector.locator('[data-codex-attached="Elena"]').getByRole('button', { name: 'Detach Elena' }).click();
  await expect(inspector.locator('[data-codex-attached="Elena"]')).toHaveCount(0);
  await expect.poll(async () => (await traceNames(page)).filter((name) => name === 'codex.attach').length).toBe(2);
});
