/**
 * Run recovery in the dev server (#591): Vite serves run-recovery.ts as a source module, and Chromium caches a failed module URL, so
 * the retry must ask for a fresh URL there too. Each failed attempt reaches the network with its own URL, and the next attempt after
 * the network is back gets a restore point without reloading the project.
 */

import { expect, test } from '@playwright/test';

import { agent } from './agent-page.js';
import { fakeEndpoint, planThenAnswer, useFakeEndpoint } from './endpoint.js';
import { createProject, newScene, waitForSaved } from './support.js';

test('a failed recovery load in the dev server can be retried without reloading the project', async ({ page }) => {
  test.setTimeout(90_000);
  await fakeEndpoint(page, planThenAnswer({ steps: [
    { tool: 'notes.append', params: { doc: 'Opening', text: 'A note after retry.' }, expect: 'The note is added' },
    { tool: 'notes.append', params: { doc: 'Opening', text: 'A second note after retry.' }, expect: 'The second note is added' },
  ] }));
  await useFakeEndpoint(page);
  await createProject(page, 'Dev Recovery Retry');
  await newScene(page, 'Opening');
  await waitForSaved(page);
  await agent(page).open();
  const urls: string[] = [];
  const recoveryRequest = /\/src\/app\/run-recovery\.ts(?:\?.*)?$/;
  await page.route(recoveryRequest, (route) => {
    urls.push(route.request().url());
    return route.abort('failed');
  });
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await agent(page).send('Add a note to Opening.');
    await page.locator('[data-testid="plan-card"].is-live').getByRole('button', { name: 'Approve plan', exact: true }).click();
    await expect.poll(() => urls.length).toBe(attempt);
    await expect(page.getByText(/The run’s restore point could not be saved/).last()).toBeVisible();
    await expect(page.getByTestId('checkpoint')).toHaveCount(0);
  }
  expect(new Set(urls).size).toBe(3);
  await page.unroute(recoveryRequest);
  await agent(page).send('Add a note to Opening.');
  await page.locator('[data-testid="plan-card"].is-live').getByRole('button', { name: 'Approve plan', exact: true }).click();
  await expect(page.getByTestId('checkpoint')).toBeVisible();
  await waitForSaved(page);
});
