import { writeFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

import { addDocument, createEmptyManifest, createProjectState, exportProjectZip } from '../packages/store/src/index.js';

/**
 * Carried extensions (extensions.md §7): a project may carry `.agents/extensions/<name>/` — the bundle here is written with one.
 * One the writer has not reviewed is never silently inactive: the banner names it, the review card opens over the carried bytes
 * saying the install is for every project and naming the project, and the approve click installs in app scope, after which the
 * banner is gone. Nothing reaches a network: the bundle is made in the test.
 */

const SKILL_MD = ['---', 'name: coverage', 'description: Write coverage notes for a scene.', '---', '', 'Cover the beats, then the tone.', ''].join('\n');

const MANIFEST = JSON.stringify({
  manifestVersion: 1,
  name: 'screenplay-coverage',
  version: '1.0.0',
  title: 'Screenplay coverage',
  description: 'Coverage notes for a screenplay.',
  permissions: ['skills'],
});

async function carriedBundle(path: string): Promise<void> {
  const now = new Date('2026-10-01T09:00:00.000Z');
  const state = createProjectState(createEmptyManifest('The Carried Book', now, { locale: 'en-US' }), { now });
  addDocument(state, { parentId: 'manuscript', title: 'Chapter 1', body: 'The keeper lit the lamp.\n', now });
  const enc = new TextEncoder();
  state.carriedExtensions.set('screenplay-coverage', [
    { path: 'manifest.json', bytes: enc.encode(MANIFEST) },
    { path: 'skills/coverage/SKILL.md', bytes: enc.encode(SKILL_MD) },
  ]);
  const bundle = await exportProjectZip(state, { now });
  writeFileSync(path, bundle.bytes);
}

async function openBundle(page: Page, path: string): Promise<void> {
  await page.goto('/');
  await page.getByTestId('bundle-input').setInputFiles(path);
  await expect(page.getByRole('heading', { name: 'The Carried Book', level: 1 })).toBeVisible();
}

test('a carried extension the writer has not reviewed is named in the banner, reviews over its own bytes, and installs in app scope', async ({ page }, testInfo) => {
  const path = testInfo.outputPath('carried.caotang');
  await carriedBundle(path);
  await openBundle(page, path);

  // The banner names it — never a silent inactivity.
  const banner = page.getByTestId('carried-extension-notice');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('This project includes the extension');
  await expect(banner).toContainText('which you have not reviewed.');

  // The review card opens over the carried bytes, saying what approving means and naming the project it came from.
  await banner.getByTestId('carried-review-screenplay-coverage').click();
  const dialog = page.getByTestId('carried-extension-dialog');
  await expect(dialog).toBeVisible();
  const card = dialog.getByTestId('extension-review-card');
  await expect(card).toBeVisible();
  await expect(card.getByTestId('extension-card-origin')).toContainText('travels with the project');
  await expect(card.getByTestId('extension-card-origin')).toContainText('for every project on this machine, not just this one');
  await card.getByText('skills/coverage/SKILL.md').click();
  await expect(card.locator('details', { hasText: 'Cover the beats' }).locator('pre')).toContainText('Cover the beats, then the tone.');

  // Approving installs in app scope: the banner is gone, and the extension is listed in Settings.
  await card.getByTestId('extension-approve').click();
  await expect(banner).toHaveCount(0);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByTestId('settings');
  await settings.locator('[data-section="extensions"]').click();
  await expect(settings.locator('[data-extension="screenplay-coverage"]')).toBeVisible();
  await settings.getByRole('button', { name: 'Close', exact: true }).click();

  // Reopening the project shows no banner: the carried pin matches the reviewed install.
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.getByTestId('bundle-input').setInputFiles(path);
  await expect(page.getByRole('heading', { name: 'The Carried Book', level: 1 })).toBeVisible();
  await expect(page.getByTestId('carried-extension-notice')).toHaveCount(0);
});

test('Escape closes the review card as its Cancel does, and Review opens it again', async ({ page }, testInfo) => {
  const path = testInfo.outputPath('carried-escape.caotang');
  await carriedBundle(path);
  await openBundle(page, path);

  const banner = page.getByTestId('carried-extension-notice');
  await expect(banner).toBeVisible();
  await banner.getByTestId('carried-review-screenplay-coverage').click();
  const dialog = page.getByTestId('carried-extension-dialog');
  await expect(dialog).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // Escape is the card's Cancel: the banner's Review opens the card again, over the same carried bytes.
  await banner.getByTestId('carried-review-screenplay-coverage').click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('extension-review-card')).toBeVisible();
});

test('a browser-imported project keeps its carried extension through a reload, and the banner is there when it is opened again', async ({ page }, testInfo) => {
  const path = testInfo.outputPath('carried-stored.caotang');
  await carriedBundle(path);
  await openBundle(page, path);
  await expect(page.getByTestId('carried-extension-notice')).toBeVisible();

  // No re-import: the stored browser project itself is opened again, and the banner must still be there (extensions.md §7).
  await page.reload();
  const row = page.getByRole('listitem').filter({ hasText: 'The Carried Book' });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('heading', { name: 'The Carried Book', level: 1 })).toBeVisible();
  const banner = page.getByTestId('carried-extension-notice');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('This project includes the extension');

  // The banner is in the layout, not over it: the binder's tree is fully below it, in both shells' in-flow strip.
  const bannerBox = await banner.boundingBox();
  const tree = page.getByRole('tree', { name: 'Binder' });
  await expect(tree).toBeVisible();
  const treeBox = await tree.boundingBox();
  expect(bannerBox).not.toBeNull();
  expect(treeBox).not.toBeNull();
  expect(bannerBox!.y + bannerBox!.height).toBeLessThanOrEqual(treeBox!.y + 1);
});
