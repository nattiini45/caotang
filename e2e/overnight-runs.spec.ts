import { expect, test, type Page } from '@playwright/test';

import { fakeEndpoint, planThenAnswer, useFakeEndpoint } from './endpoint.js';
import { binderTitle, createProject, projectTrace, waitForSaved } from './support.js';

/**
 * An overnight run (agent-harness §14), as a writer meets it: the dialog that refuses to start without its hard
 * limits, two jobs running one after the other with everything staged, and the morning after — one staged task
 * applied, the other discarded, in the Review Inbox the writer already knows. The model is a fake endpoint; the
 * queue, the staging and the review are the app's own.
 */

async function nameIt(page: Page, title: string): Promise<void> {
  const field = page.getByRole('textbox', { name: 'Rename Untitled' });
  await expect(field).toBeFocused();
  await field.fill(title);
  await page.keyboard.press('Enter');
}

async function newChapter(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'New folder' }).click();
  await nameIt(page, title);
  await expect(binderTitle(page, title)).toBeVisible();
}

async function newScene(page: Page, title: string, text: string): Promise<void> {
  await page.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await nameIt(page, title);
  await page.getByRole('textbox', { name: 'Document text' }).fill(text);
  await waitForSaved(page);
}

test('two queued jobs stage overnight; the writer applies one and discards the other in the morning', async ({ page }) => {
  const plan = { steps: [{ tool: 'synopsis.fill', params: { docs: ['Scene one'], source: 'text', max_words: 20 }, expect: 'The scene has a synopsis' }] };
  await fakeEndpoint(page, planThenAnswer(plan, 'Done.', 'A synopsis drafted overnight.'));
  await useFakeEndpoint(page);
  await createProject(page, 'Overnight Book');
  await newChapter(page, 'Act one');
  await newScene(page, 'Scene one', 'Scene one has some text.');

  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const section = page.getByTestId('overnight-runs');
  await expect(section).toBeVisible();

  // Without a deadline the run is refused before anything is sent.
  await section.getByTestId('overnight-open').click();
  await page.getByTestId('overnight-jobs').fill('Synopsise scene one for the first job\nSynopsise scene one for the second job');
  await page.getByTestId('overnight-tokens').fill('100000');
  await page.getByTestId('overnight-start').click();
  await expect(page.getByRole('alert')).toContainText('deadline');

  // With both limits the run starts; the running state shows, then the report when the jobs are done.
  const deadline = new Date(Date.now() + 3_600_000);
  const pad = (n: number): string => String(n).padStart(2, '0');
  await page.getByTestId('overnight-deadline').fill(`${deadline.getFullYear()}-${pad(deadline.getMonth() + 1)}-${pad(deadline.getDate())}T${pad(deadline.getHours())}:${pad(deadline.getMinutes())}`);
  await page.getByTestId('overnight-start').click();
  await expect(page.getByRole('alert')).toHaveCount(0);

  const report = page.getByTestId('overnight-report');
  await expect(report).toBeVisible({ timeout: 60_000 });
  await expect(report).toContainText('finished', { timeout: 60_000 });

  // Nothing was applied while the writer was away: the trace shows no write, and both jobs wait in the Inbox.
  expect((await projectTrace(page)).filter((name) => name === 'binder.setSynopsis')).toHaveLength(0);
  const inbox = page.getByTestId('review-inbox');
  const rows = page.getByTestId('background-tasks').getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(inbox).toContainText('Synopsise scene one for the first job');

  // Apply the first, discard the second: exactly one write lands.
  await rows.first().getByRole('button', { name: /^Review/ }).click();
  const planCard = page.getByTestId('plan-card');
  await expect(planCard).toBeVisible();
  await planCard.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.getByTestId('checkpoint')).toBeVisible();

  await rows.nth(1).getByRole('button', { name: /^Dismiss/ }).click();
  const confirm = page.getByTestId('agent-confirm');
  if (await confirm.isVisible().catch(() => false)) await confirm.getByRole('button', { name: /confirm|yes|discard/i }).click();

  expect((await projectTrace(page)).filter((name) => name === 'binder.setSynopsis')).toHaveLength(1);
});
