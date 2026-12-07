import { expect, test, type Page } from '@playwright/test';

import { projectTrace } from './support.js';

/**
 * The review view (issue #75, agent-harness §8): a plan touching several documents shows **Review changes**, the dialog lists
 * every target with its word-level diff against the present text, **Leave out** adjusts the plan, and nothing is written
 * before **Approve** — and then only the kept items. A draft read in the dialog counts as previewed, so the approval no
 * longer waits for each scene to be opened in the editor (the preview rule itself is covered in test/review-model.test.ts).
 */

async function openSample(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Check for continuity problems', exact: true }).click();
  await expect(page.getByRole('tree', { name: 'Binder' })).toBeVisible();
  await expect(page.locator('.agent-report-text').first()).toBeVisible();
}

async function sendIntent(page: Page, intent: string): Promise<void> {
  const field = page.getByRole('combobox', { name: 'Intent' });
  await expect(field).toBeEnabled();
  await field.fill(intent);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

test('a multi-document plan reviews in one diff view, and leaving an item out keeps it unwritten', async ({ page }) => {
  // The demo fills several synopses in one batch on the built-in demo provider — a multi-document plan with no endpoint
  // setup at all.
  await openSample(page);
  await sendIntent(page, 'Fill in the synopses for Chapter 1.');

  const card = page.getByTestId('plan-card');
  await expect(card).toBeVisible();

  // Nothing is written yet: the review is a read, never an apply.
  expect((await projectTrace(page)).filter((name) => name === 'binder.setSynopsis')).toEqual([]);

  // Review changes opens the dialog, which lists every document the batch fills.
  await card.getByTestId('review-changes').click();
  const dialog = page.getByTestId('review-dialog');
  await expect(dialog).toBeVisible();
  const items = dialog.getByTestId('review-item');
  const count = await items.count();
  expect(count).toBeGreaterThanOrEqual(2);

  // The diff shows the new synopsis as inserted words against the previous text.
  const diff = dialog.getByTestId('review-diff');
  await expect(diff).toBeVisible();
  await expect(diff.locator('ins').first()).toBeVisible();

  // The arrow keys move through the list.
  await dialog.press('ArrowDown');
  await expect(items.nth(1)).toHaveAttribute('aria-selected', 'true');

  // Leaving the second item out adjusts the plan: the dialog closes with the edit.
  await dialog.getByTestId('review-leave-out').click();
  await expect(dialog).not.toBeVisible();
  await expect(card).toBeVisible();

  // Approve: only the kept items are written — one fewer than the batch listed. The edit re-previews
  // the card first, so the approval waits for the card to settle (Cancel live again) and the
  // synopsis batch to be drafted for the documents it kept, when the edit staled it.
  await expect(card.getByRole('button', { name: 'Cancel' })).toBeEnabled({ timeout: 15_000 });
  const retry = card.getByRole('button', { name: 'Retry draft' });
  if (await retry.isEnabled().catch(() => false)) {
    await retry.click();
    await expect(card.getByRole('button', { name: 'Cancel' })).toBeEnabled({ timeout: 15_000 });
  }
  const approveButton = card.locator('button.is-primary').first();
  await expect(approveButton).toBeEnabled({ timeout: 15_000 });
  await approveButton.click();

  // The approved card stays in the turn as its history; the checkpoint and the writes are what happened.
  await expect(page.getByTestId('checkpoint')).toBeVisible();
  const written = (await projectTrace(page)).filter((name) => name === 'binder.setSynopsis');
  expect(written.length).toBe(count - 1);
});

test('leaving an item out and cancelling writes nothing', async ({ page }) => {
  await openSample(page);
  await sendIntent(page, 'Fill in the synopses for Chapter 1.');

  const card = page.getByTestId('plan-card');
  await expect(card).toBeVisible();
  await card.getByTestId('review-changes').click();
  const dialog = page.getByTestId('review-dialog');
  await expect(dialog).toBeVisible();
  await dialog.press('ArrowDown');
  await dialog.getByTestId('review-leave-out').click();
  await expect(dialog).not.toBeVisible();

  // Cancel the edited card: no synopsis is written, not even the kept ones.
  await expect(card.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled({ timeout: 15_000 });
  await card.getByRole('button', { name: 'Cancel', exact: true }).click();
  // The cancelled card stays in the turn's history, but nothing is approvable any more — and nothing was
  // ever written: not the kept items, and not the one left out.
  await expect(card.locator('button.is-primary').first()).toBeDisabled();
  expect((await projectTrace(page)).filter((name) => name === 'binder.setSynopsis')).toEqual([]);
});
