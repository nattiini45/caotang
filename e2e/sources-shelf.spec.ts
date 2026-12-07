/**
 * The Sources shelf and PDF reader (sources-and-evidence.md §2.7, §13 slice 1): a PDF comes in through the file control, the shelf
 * lists it, and the reader paints its page with a selectable text layer. The extraction and import stay inside the browser session.
 */

import { expect, test } from '@playwright/test';

import { sourcePdfFixtureBytes } from '../apps/desktop/test/source-pdf/fixture.js';

import { countOf, createProject } from './support.js';

const fixture = { name: 'study.pdf', mimeType: 'application/pdf', buffer: Buffer.from(sourcePdfFixtureBytes()) };

test('the shelf imports a PDF, lists it, paints its page and finds its text', async ({ page }) => {
  await createProject(page, 'Source Book');
  await page.locator('#center-sources').click();
  await expect(page.getByRole('heading', { name: 'Nothing on the shelf yet.' })).toBeVisible();

  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([fixture]);
  await expect(page.getByRole('listbox', { name: 'Sources' })).toContainText('A Study');
  await expect(page.getByRole('listbox', { name: 'Sources' })).toContainText('Jane Doe · John Roe · 2020');
  await expect(page.getByRole('listbox', { name: 'Sources' })).toContainText('1 page');

  const canvas = page.locator('.source-page canvas');
  await expect(canvas).toBeVisible();
  await expect.poll(async () => canvas.evaluate((node) => (node as HTMLCanvasElement).width)).toBeGreaterThan(100);
  await expect(page.locator('.source-text-layer')).toContainText('The first line of the page.');
  await expect.poll(() => countOf(page, 'source.import')).toBe(1);

  await page.getByLabel('Find in source').fill('hyphenated');
  await expect(page.locator('.source-reader-tools')).toContainText('1 page');
  await page.getByLabel('Find in source').press('Enter');
  await expect(page.locator('.source-reader-tools')).toContainText('Page 1 of 1');
});

test('the same PDF is already on the shelf and the shelf filter uses title, author and year words', async ({ page }) => {
  await createProject(page, 'Source Search Book');
  await page.locator('#center-sources').click();
  const input = page.getByTestId('sources-file-input').locator('input[type="file"]');
  await input.setInputFiles([fixture]);
  await expect(page.getByRole('listbox', { name: 'Sources' })).toContainText('A Study');

  await input.setInputFiles([{ ...fixture, name: 'copy.pdf' }]);
  await expect(page.getByRole('listbox', { name: 'Sources' }).getByRole('option')).toHaveCount(1);
  await expect(page.locator('.status-line')).toContainText('1 file was already on the shelf.');

  await page.getByLabel('Search sources').fill('jane 2020');
  await expect(page.getByRole('listbox', { name: 'Sources' })).toContainText('A Study');
  await page.getByLabel('Search sources').fill('missing');
  await expect(page.getByRole('heading', { name: 'No sources match.' })).toBeVisible();
});
