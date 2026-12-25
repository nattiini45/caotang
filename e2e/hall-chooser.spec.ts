import { expect, test, type Page } from '@playwright/test';

import { hallOf } from './halls-support.js';
import { binderRow, binderTitle, createProject, traceNames, waitForSaved } from './support.js';

/**
 * Home's *What are you writing?* (halls.md §5.3, H-4): Blank stays first and default, so a name and Enter make exactly the project they
 * made before halls existed, and picking a hall makes its skeleton, its words for a few codex types and its start-here page as one
 * `hall.apply` — the create commits it before the writer sees the project, so a hall is never only a line in the manifest.
 *
 * The definitions are fetched files, not chunks: the chooser reads `halls/index.json` to list the halls and nothing else until one is
 * picked, so a project that stays Blank downloads no definition at all.
 */

/** Every `halls/` file the page asked for, in order. */
function watchHallFiles(page: Page): () => string[] {
  const asked: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/halls/')) asked.push(path.slice('/halls/'.length));
  });
  return () => [...asked];
}

/** The project's own words for codex types, read through the dev-only hook. */
async function labelsOf(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const caotang = (globalThis as unknown as { __caotang?: { codexTypeLabels(): Record<string, string> } }).__caotang;
    return caotang?.codexTypeLabels() ?? {};
  });
}

/** The chips' radios, in the order the form shows them: Blank first, then the halls from the index. */
async function chips(page: Page): Promise<string[]> {
  return page.locator('.hall-chooser input[name="hall"]').evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
}

for (const answer of ['with the halls', 'that they could not be read'] as const) {
  test(`a project row is drawn where it stays when the chooser answers ${answer}`, async ({ page }) => {
    await createProject(page, 'Steady Row');
    // Every place the row is shown at, one reading per frame.
    await page.addInitScript(() => {
      const tops: number[] = [];
      (window as unknown as { rowTops: number[] }).rowTops = tops;
      const read = (): void => {
        const row = document.querySelector('.project-row');
        if (row !== null && getComputedStyle(row).visibility === 'visible') {
          const top = row.getBoundingClientRect().top;
          if (tops.at(-1) !== top) tops.push(top);
        }
        requestAnimationFrame(read);
      };
      requestAnimationFrame(read);
    });
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/halls/index.json', async (route) => {
      await held;
      await (answer === 'with the halls' ? route.continue() : route.abort());
    });
    await page.reload();

    const chooser = page.locator('.hall-chooser');
    await expect(chooser.locator('.hall-chip')).toHaveCount(1);
    await expect(page.locator('.project-row')).toBeAttached();
    await page.evaluate(() => new Promise(requestAnimationFrame));
    release();
    await expect(answer === 'with the halls' ? chooser.locator('.hall-chip').nth(3) : chooser.locator('.hall-note').nth(1)).toBeAttached();
    await expect(page.getByRole('button', { name: 'Open', exact: true })).toBeVisible();
    await page.evaluate(() => new Promise(requestAnimationFrame));
    expect(await page.evaluate(() => (window as unknown as { rowTops: number[] }).rowTops)).toHaveLength(1);
  });
}

test('a project row shows at once, beside the notice, when the hall chooser itself cannot be downloaded', async ({ page }) => {
  await createProject(page, 'Missing Chooser');
  // When the row is first shown and when the chooser's failure is on screen, each read once per frame.
  await page.addInitScript(() => {
    const times = { rowAt: 0, alertAt: 0 };
    (window as unknown as { chooserTimes: typeof times }).chooserTimes = times;
    const read = (): void => {
      const row = document.querySelector('.project-row');
      if (times.rowAt === 0 && row !== null && getComputedStyle(row).visibility === 'visible') times.rowAt = performance.now();
      if (times.alertAt === 0 && document.querySelector('.new-project [role="alert"]') !== null) times.alertAt = performance.now();
      requestAnimationFrame(read);
    };
    requestAnimationFrame(read);
  });
  await page.route('**/src/halls/hall-chooser-lazy.tsx*', (route) => route.abort());
  await page.reload();

  const notice = page.locator('.new-project').getByRole('alert');
  await expect(notice).toContainText('What are you writing? could not be loaded');
  await expect(notice.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(page.locator('.project-row')).toBeVisible();
  await page.waitForFunction(() => {
    const times = (window as unknown as { chooserTimes: { rowAt: number; alertAt: number } }).chooserTimes;
    return times.rowAt > 0 && times.alertAt > 0;
  });
  const times = await page.evaluate(() => (window as unknown as { chooserTimes: { rowAt: number; alertAt: number } }).chooserTimes);
  expect(times.alertAt).toBeGreaterThan(0);
  expect(times.rowAt).toBeGreaterThan(0);
  // The row does not wait for the five-second fallback: it is shown as the notice arrives.
  expect(Math.abs(times.alertAt - times.rowAt)).toBeLessThan(2500);
});

test('Enter on the name still makes a Blank project, and no hall definition is fetched for it', async ({ page }) => {
  const hallFiles = watchHallFiles(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Unchosen');
  await page.getByLabel('Project name').press('Enter');

  await expect(page.getByRole('tree', { name: 'Binder' }).or(page.getByTestId('modern-binder-bar')).first()).toBeVisible();
  await waitForSaved(page);

  expect(await hallOf(page)).toBeNull();
  expect(await labelsOf(page)).toEqual({});
  expect(await traceNames(page)).not.toContain('hall.apply');
  // The chooser may list the halls from the index; it fetches no definition, because nothing was chosen.
  expect(hallFiles().filter((file) => file !== 'index.json')).toEqual([]);
});

test('the chooser lists Blank first and the three halls from the index, in its order', async ({ page }) => {
  await page.goto('/');
  await expect.poll(async () => await chips(page)).toEqual(['__blank__', 'creative', 'study', 'professional']);
  await expect(page.getByRole('radio', { name: 'Blank' })).toBeChecked();
  await expect(page.getByRole('radio', { name: /^Creative Hall/ })).not.toBeChecked();
});

test('Study › Thesis writes its skeleton, its labels and its start-here page, as one hall.apply', async ({ page }) => {
  const hallFiles = watchHallFiles(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Study Project');
  await page.getByRole('radio', { name: /^Study Hall/ }).check();
  await expect(page.locator('.hall-starter select')).toHaveValue('thesis');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByTestId('modern-binder-bar').or(page.getByRole('tree', { name: 'Binder' })).first()).toBeVisible();
  await waitForSaved(page);

  expect(await hallOf(page)).toEqual({ id: 'study', version: 1, starter: 'thesis' });
  expect(await labelsOf(page)).toEqual({ subplot: 'Argument', character: 'Person' });
  expect(hallFiles()).toEqual(['index.json', 'study.json']);

  // The skeleton is in the binder, and the start-here page it placed in research is open in the editor.
  await expect(binderTitle(page, 'Introduction')).toBeVisible();
  await expect(binderTitle(page, 'Research question')).toHaveCount(1);
  await expect(page.getByRole('textbox', { name: 'Document text' })).not.toBeEmpty();

  const names = await traceNames(page);
  expect(names.filter((name) => name === 'hall.apply')).toHaveLength(1);
});

test('each hall makes a skeleton of its own, and a starter other than the default can be picked', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Project name').fill('Creative Project');
  await page.getByRole('radio', { name: /^Creative Hall/ }).check();
  await page.getByRole('button', { name: 'Create project' }).click();
  await waitForSaved(page);
  expect(await hallOf(page)).toEqual({ id: 'creative', version: 1, starter: 'novel' });
  await expect(binderTitle(page, 'Act 1')).toBeVisible();

  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects in this browser' })).toBeVisible();
  await page.getByLabel('Project name').fill('Essay Project');
  await page.getByRole('radio', { name: /^Study Hall/ }).check();
  await page.locator('.hall-starter select').selectOption('essay');
  await page.getByRole('button', { name: 'Create project' }).click();
  await waitForSaved(page);

  expect(await hallOf(page)).toEqual({ id: 'study', version: 1, starter: 'essay' });
  await expect(binderTitle(page, 'Essay')).toBeVisible();
  await expect(binderTitle(page, 'Argument')).toBeVisible();
});

test('Professional’s starter writes a report skeleton, and the project keeps it after a reload', async ({ page }) => {
  await createProject(page, 'Kept Hall');
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByLabel('Project name').fill('Report Project');
  await page.getByRole('radio', { name: /^Professional Hall/ }).check();
  await page.getByRole('button', { name: 'Create project' }).click();
  await waitForSaved(page);
  expect(await hallOf(page)).toEqual({ id: 'professional', version: 1, starter: 'report' });
  await expect(binderTitle(page, 'Report')).toBeVisible();

  await page.reload();
  expect(await hallOf(page)).toBeNull();
  await page.getByRole('listitem').filter({ hasText: 'Report Project' }).getByRole('button', { name: 'Open', exact: true }).click();
  await expect(binderRow(page, 'Report')).toBeVisible();
  expect(await hallOf(page)).toEqual({ id: 'professional', version: 1, starter: 'report' });
});
