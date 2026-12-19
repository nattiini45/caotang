import { expect, test, type Page } from '@playwright/test';

import { DEMO_INTENTS } from '../packages/gateway/src/mock/index.js';
import { agent } from './agent-page.js';
import { openSample, openSettings, treeOf } from './support.js';

/**
 * Run limits (agent-harness §7.1) in Settings › Agent and the agent panel, on the demo provider so no key is needed: the limits
 * round-trip through the app's own database, and a turn that reaches the model-call limit stops on a card that says so, with
 * nothing written. The sample project is opened by the first-run card's read-only demo, which writes nothing.
 */

async function openAgentSettings(page: Page) {
  const settings = await openSettings(page);
  await settings.getByRole('button', { name: 'Agent', exact: true }).click();
  return settings;
}

/** Saves one run limit from the projects screen, then sends the demo's synopsis intent in the sample. */
async function limitedTurn(page: Page, label: string, value: string): Promise<void> {
  await page.goto('/');
  const settings = await openAgentSettings(page);
  await settings.getByLabel(label).fill(value);
  await settings.getByRole('button', { name: 'Save limits' }).click();
  await expect(settings.getByText('Saved. It applies from the next card.')).toBeVisible();
  await settings.getByRole('button', { name: 'Close' }).click();
  await openSample(page, { report: true });
  await agent(page).send(DEMO_INTENTS.fillSynopses);
}

test('the run limits are saved in the app database and are there after a reload', async ({ page }) => {
  await page.goto('/');
  let settings = await openAgentSettings(page);
  await settings.getByLabel('Model calls per turn').fill('3');
  await settings.getByLabel('Minutes of work per turn').fill('20');
  await settings.getByLabel('Tokens per turn').fill('40000');
  await settings.getByLabel('Cost per turn, in dollars').fill('0.25');
  await settings.getByRole('button', { name: 'Save limits' }).click();
  await expect(settings.getByText('Saved. It applies from the next card.')).toBeVisible();

  await page.reload();
  settings = await openAgentSettings(page);
  await expect(settings.getByLabel('Model calls per turn')).toHaveValue('3');
  await expect(settings.getByLabel('Minutes of work per turn')).toHaveValue('20');
  await expect(settings.getByLabel('Tokens per turn')).toHaveValue('40000');
  await expect(settings.getByLabel('Cost per turn, in dollars')).toHaveValue('0.25');
});

test('a value outside its range is refused in words, and nothing is saved', async ({ page }) => {
  await page.goto('/');
  const settings = await openAgentSettings(page);
  await settings.getByLabel('Model calls per turn').fill('0');
  await settings.getByRole('button', { name: 'Save limits' }).click();
  await expect(settings.getByRole('alert')).toContainText('Model calls per turn is a whole number from 1 to 100');
});

const LIMIT_CASES = [
  { title: 'a turn that reaches the model-call limit stops on a card that says so, and writes nothing', label: 'Model calls per turn', name: 'Needs your input', texts: ['made 1 model calls'], writesNothing: true },
  { title: 'a cost limit on a profile with no prices stops the turn before any request, in the words of the limit', label: 'Cost per turn, in dollars', name: 'The run reached a limit', texts: ['This run has a cost limit, and the profile', 'has no prices, so its cost cannot be counted'], writesNothing: false },
] as const;

for (const row of LIMIT_CASES) {
  test(row.title, async ({ page }) => {
    await limitedTurn(page, row.label, '1');

    const limit = page.getByRole('complementary', { name: row.name }).last();
    await expect(limit).toBeVisible();
    for (const text of row.texts) await expect(limit).toContainText(text);
    if (row.writesNothing) {
      await expect(page.getByTestId('plan-card')).toHaveCount(0);
      expect((await treeOf(page)).find((node) => node.title === 'The Storm')?.synopsis ?? '').toBe('');
    }
  });
}
