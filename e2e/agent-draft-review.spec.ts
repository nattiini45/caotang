import { expect, test, type Page } from '@playwright/test';

import { fakeEndpoint, planThenAnswer, useFakeEndpoint, type FakeReply, type FakeRequest } from './endpoint.js';
import { binderTitle, waitForSaved } from './support.js';

/**
 * The review before the ghost, as the writer sees it (agent-harness §8): Settings › Agent holds both toggles, off by
 * default, with the extra-call cost beside them; with review on, the ghost lists the critic's notes with their quotes
 * highlighted in the draft, Revise with notes runs one round against only the ticked notes, and a malformed critique
 * is a keyed error beside a draft that is still shown. The model is the fake endpoint (endpoint.ts), never a provider.
 */

const FIRST = 'The cellar door stood open, though Anna had locked it twice.';
const REVISED = 'The cellar door stood shut, the lock turned twice, and still the draught came up the stairs.';
const TICKED = 'The brief says she locked it, yet the door stands open.';
const UNTICKED = 'The opening sentence slows the scene.';

async function openSample(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Check for continuity problems', exact: true }).click();
  await expect(page.getByRole('tree', { name: 'Binder' })).toBeVisible();
}

async function sendIntent(page: Page, intent: string): Promise<void> {
  const field = page.getByRole('combobox', { name: 'Intent' });
  await expect(field).toBeEnabled();
  await field.fill(intent);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

/** Turns Review drafts on in Settings › Agent, from the projects screen. */
async function reviewOn(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'Agent', exact: true }).click();
  await settings.getByTestId('agent-review-drafts').check();
  await expect(settings.getByText('Saved. It applies from the next card.')).toBeVisible();
  await settings.getByRole('button', { name: 'Close' }).click();
}

/** A fake endpoint that plans one scene.draft of The Friend, drafts FIRST, critiques it, and answers the revise round with REVISED. */
function reviewEndpoint(criticReply: string, seen?: FakeRequest[]): FakeReply {
  const plan = planThenAnswer(
    { steps: [{ tool: 'scene.draft', params: { doc: 'The Friend', instruction: 'Open the friend.', mode: 'draft' }, expect: 'The Friend holds a drafted opening' }] },
    'Done.',
  );
  return (request) => {
    seen?.push(request);
    if (request.system.startsWith('You are the critic for Caotang.')) return criticReply;
    if (request.system.startsWith('You are drafting prose')) {
      return request.user.includes('Revise it against these notes') ? REVISED : FIRST;
    }
    return plan(request);
  };
}

const CRITIQUE = JSON.stringify({
  notes: [
    { category: 'brief', severity: 'high', quote: 'stood open', note: TICKED },
    { category: 'pacing', severity: 'low', quote: 'twice', note: UNTICKED },
  ],
});

test('Settings › Agent shows both review toggles, off by default, with the extra-call cost stated', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.getByRole('button', { name: 'Agent', exact: true }).click();

  const review = settings.getByTestId('agent-review-drafts');
  const revise = settings.getByTestId('agent-auto-revise');
  await expect(review).not.toBeChecked();
  await expect(revise).not.toBeChecked();
  await expect(revise).toBeDisabled();
  await expect(settings.getByText('Each reviewed draft costs one extra model call for the critic, and a revision one more.')).toBeVisible();

  // Turning review on enables the revise toggle; turning it back off clears and disables it again.
  await review.check();
  await expect(revise).toBeEnabled();
  await revise.check();
  await expect(revise).toBeChecked();
  await review.uncheck();
  await expect(revise).not.toBeChecked();
  await expect(revise).toBeDisabled();
});

test('a reviewed draft shows the critic’s notes with their quotes highlighted, and Revise with notes runs one round against the ticked notes', async ({ page }) => {
  const seen: FakeRequest[] = [];
  await fakeEndpoint(page, reviewEndpoint(CRITIQUE, seen));
  await useFakeEndpoint(page);
  await reviewOn(page);
  await openSample(page);
  await binderTitle(page, 'The Friend').click();
  await expect(page.locator('.caotang-editor')).toHaveAttribute('data-state', 'ready');
  await sendIntent(page, 'Draft the opening of The Friend.');

  const bar = page.getByTestId('ghost-bar');
  await expect(bar).toBeVisible();
  // The critic's notes are listed with their quotes, and the quoted span is highlighted in the ghost's draft text.
  await expect(bar).toContainText(TICKED);
  await expect(bar).toContainText(UNTICKED);
  await expect(page.locator('.caotang-ghost-quote').first()).toHaveText('stood open');

  // Revise with notes is disabled until a note is ticked, and then runs one round against only the ticked note.
  const reviseButton = bar.getByTestId('ghost-revise');
  await expect(reviseButton).toBeDisabled();
  await bar.getByRole('checkbox').first().check();
  await expect(reviseButton).toBeEnabled();
  await reviseButton.click();

  // The round re-drafts against the ticked notes: the revised text is the draft the ghost then holds.
  await expect(page.locator('.caotang-editor')).toContainText(REVISED);
  // The revising brief carries the ticked note and never the unticked one.
  const revising = seen.find((request) => request.user.includes('Revise it against these notes'));
  expect(revising).toBeDefined();
  expect(revising?.user).toContain(TICKED);
  expect(revising?.user).not.toContain(UNTICKED);

  await bar.getByRole('button', { name: 'Apply', exact: true }).click();
  await waitForSaved(page);
  await expect(page.locator('.caotang-editor')).toContainText(REVISED);
});

test('a malformed critique is a keyed error on the ghost and the draft is still shown and applies', async ({ page }) => {
  await fakeEndpoint(page, reviewEndpoint('this is not json'));
  await useFakeEndpoint(page);
  await reviewOn(page);
  await openSample(page);
  await binderTitle(page, 'The Friend').click();
  await expect(page.locator('.caotang-editor')).toHaveAttribute('data-state', 'ready');
  await sendIntent(page, 'Draft the opening of The Friend.');

  const bar = page.getByTestId('ghost-bar');
  await expect(bar).toBeVisible();
  await expect(bar).toContainText('The review could not be read:');
  await expect(bar).toContainText('The draft is shown without it.');
  await expect(page.locator('.caotang-editor')).toContainText(FIRST);
  await bar.getByRole('button', { name: 'Apply', exact: true }).click();
  await waitForSaved(page);
  await expect(page.locator('.caotang-editor')).toContainText(FIRST);
});
