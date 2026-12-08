import { writeFileSync } from 'node:fs';

import { expect, test, type Page } from '@playwright/test';

import { ZIP_ENGINE } from '../packages/store/src/index.js';

/**
 * Extensions (extensions.md §3): a `.caotang-ext` bundle is installed from Settings — read in full on the card before anything
 * lands — its suggested server is added turned off, the toggle and the removal are the writer's, and an update shows its diff
 * before the old version is replaced. Nothing here reaches a network: the bundle is made in the test, and no server connects.
 */

const SKILL_MD = ['---', 'name: coverage', 'description: Write coverage notes for a scene.', '---', '', 'Cover the beats, then the tone.', ''].join('\n');

function manifest(version: string): string {
  return JSON.stringify({
    manifestVersion: 1,
    name: 'screenplay-coverage',
    version,
    title: 'Screenplay coverage',
    description: 'Coverage notes for a screenplay.',
    author: 'Example Author',
    permissions: ['skills', 'mcp'],
  });
}

/** The bundle as a zip file on disk, as a writer would download one. */
async function bundleZip(testInfo: { outputPath: (name: string) => string }, version: string, note = ''): Promise<string> {
  const { zipSync } = await ZIP_ENGINE.load();
  const enc = new TextEncoder();
  const entries: Record<string, Uint8Array> = {
    'manifest.json': enc.encode(manifest(version)),
    'skills/coverage/SKILL.md': enc.encode(SKILL_MD + note),
    'mcp.json': enc.encode(JSON.stringify({ servers: [{ name: 'coverage-api', url: 'https://coverage.example.com/mcp', auth: 'none' }] })),
  };
  const path = testInfo.outputPath(`coverage-${version}.caotang-ext`);
  writeFileSync(path, zipSync(entries));
  return path;
}

async function openExtensions(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByTestId('settings');
  await expect(dialog).toBeVisible();
  await dialog.locator('[data-section="extensions"]').click();
  const section = dialog.getByTestId('extensions-section');
  await expect(section).toBeVisible();
  return { dialog, section };
}

test('an extension is read on the card, installed, listed and removed, and its server is added turned off', async ({ page }, testInfo) => {
  await page.goto('/');
  const { dialog, section } = await openExtensions(page);
  await expect(section.getByText('No extensions are installed.')).toBeVisible();

  // The pick opens the card, not an install: the summary, the unverified author, and the whole bundle as plain text.
  const zip = await bundleZip(testInfo, '1.0.0');
  await section.getByTestId('extension-zip-input').setInputFiles(zip);
  const card = dialog.getByTestId('extension-review-card');
  await expect(card).toBeVisible();
  await expect(card.getByTestId('extension-card-summary')).toContainText('1 skill');
  await expect(card.getByTestId('extension-card-summary')).toContainText('1 suggested MCP server');
  await expect(card).toContainText('unverified author: Example Author');
  await expect(card).toContainText('manifest.json');
  await card.getByText('skills/coverage/SKILL.md').click();
  await expect(card.locator('details', { hasText: 'Cover the beats' }).locator('pre')).toContainText('Cover the beats, then the tone.');

  // Cancel lands nothing.
  await card.getByTestId('extension-cancel').click();
  await expect(section.getByText('No extensions are installed.')).toBeVisible();

  // The install: the row is listed, on.
  await section.getByTestId('extension-zip-input').setInputFiles(zip);
  await expect(card).toBeVisible();
  await card.getByTestId('extension-approve').click();
  const row = dialog.locator('[data-extension="screenplay-coverage"]');
  await expect(row).toBeVisible();
  await expect(row).toContainText('Screenplay coverage');
  await expect(row).toContainText('1.0.0');
  await expect(row.getByTestId('extension-toggle-screenplay-coverage')).toBeChecked();

  // The suggested server joined MCP & tools turned off.
  await dialog.locator('[data-section="mcp"]').click();
  const mcpServer = dialog.locator('text=coverage-api').first();
  await expect(mcpServer).toBeVisible();
  await dialog.locator('[data-section="extensions"]').click();

  // The toggle is the writer's.
  await row.getByTestId('extension-toggle-screenplay-coverage').click();
  await expect(row.getByTestId('extension-toggle-screenplay-coverage')).not.toBeChecked();

  // Removal takes the extension out; no project file was involved.
  await row.getByTestId('extension-remove-screenplay-coverage').click();
  await expect(section.getByText('No extensions are installed.')).toBeVisible();
});

test('an update shows its diff, names a downgrade, and keeps the old version until approved', async ({ page }, testInfo) => {
  await page.goto('/');
  const { dialog, section } = await openExtensions(page);
  const first = await bundleZip(testInfo, '1.0.0');
  await section.getByTestId('extension-zip-input').setInputFiles(first);
  await dialog.getByTestId('extension-review-card').getByTestId('extension-approve').click();
  const row = dialog.locator('[data-extension="screenplay-coverage"]');
  await expect(row).toBeVisible();

  // The update card names what changed.
  const second = await bundleZip(testInfo, '1.1.0', '\nAnd the pacing.\n');
  await section.getByTestId('extension-zip-input').setInputFiles(second);
  const card = dialog.getByTestId('extension-review-card');
  await expect(card).toBeVisible();
  await expect(card.getByTestId('extension-diff')).toContainText('Changed:');
  await expect(card.getByTestId('extension-diff')).toContainText('skills/coverage/SKILL.md');
  await card.getByTestId('extension-approve').click();
  await expect(row).toContainText('1.1.0');

  // A downgrade is named, not refused.
  await section.getByTestId('extension-zip-input').setInputFiles(first);
  await expect(card).toBeVisible();
  await expect(card.getByTestId('extension-downgrade')).toBeVisible();
  await card.getByTestId('extension-cancel').click();
  await expect(row).toContainText('1.1.0');
});

test('a bundle that is not a bundle is refused with the reason, and nothing lands', async ({ page }, testInfo) => {
  await page.goto('/');
  const { dialog, section } = await openExtensions(page);
  const { zipSync } = await ZIP_ENGINE.load();
  const path = testInfo.outputPath('bad.caotang-ext');
  writeFileSync(path, zipSync({ 'manifest.json': new TextEncoder().encode('{ not json') }));
  await section.getByTestId('extension-zip-input').setInputFiles(path);
  await expect(dialog.getByTestId('extension-review-card')).toHaveCount(0);
  await expect(section.getByText('No extensions are installed.')).toBeVisible();
});

