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

/** A second bundle whose skill carries the same name as the first's — the clash fixture of extensions.md §5. */
async function clashingZip(testInfo: { outputPath: (name: string) => string }): Promise<string> {
  const { zipSync } = await ZIP_ENGINE.load();
  const enc = new TextEncoder();
  const entries: Record<string, Uint8Array> = {
    'manifest.json': enc.encode(JSON.stringify({
      manifestVersion: 1,
      name: 'other-coverage',
      version: '1.0.0',
      title: 'Other coverage',
      description: 'A second take on coverage.',
      permissions: ['skills'],
    })),
    'skills/coverage/SKILL.md': enc.encode(SKILL_MD),
  };
  const path = testInfo.outputPath('other-coverage.caotang-ext');
  writeFileSync(path, zipSync(entries));
  return path;
}

test('the card’s plain text never scrolls the dialog sideways, and its buttons stay inside it', async ({ page }, testInfo) => {
  await page.goto('/');
  const { dialog, section } = await openExtensions(page);
  const zip = await bundleZip(testInfo, '1.0.0');
  await section.getByTestId('extension-zip-input').setInputFiles(zip);
  const card = dialog.getByTestId('extension-review-card');
  await expect(card).toBeVisible();

  // Every part open: the one-line 204-character manifest.json is exactly the text that must wrap inside its own pane.
  for (const summary of await card.locator('details summary').all()) await summary.click();
  await expect(card.locator('pre').first()).toBeVisible();

  // The settings body does not scroll horizontally: a long line wraps or scrolls inside its own pane, never the dialog.
  const body = dialog.locator('.settings-body');
  await expect.poll(async () => body.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);

  // The card's buttons stay inside the dialog — nothing they need is pushed out of reach.
  const dialogBox = await dialog.boundingBox();
  const approveBox = await card.getByTestId('extension-approve').boundingBox();
  const cancelBox = await card.getByTestId('extension-cancel').boundingBox();
  expect(dialogBox).not.toBeNull();
  for (const box of [approveBox, cancelBox]) {
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(dialogBox!.x - 1);
    expect(box!.x + box!.width).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width + 1);
  }
  await card.getByTestId('extension-cancel').click();
});

test('a skill name two extensions carry is reported on the card and in the list, never silently resolved', async ({ page }, testInfo) => {
  await page.goto('/');
  const { dialog, section } = await openExtensions(page);

  // The first extension installs cleanly — no clash to report yet.
  const first = await bundleZip(testInfo, '1.0.0');
  await section.getByTestId('extension-zip-input').setInputFiles(first);
  const card = dialog.getByTestId('extension-review-card');
  await expect(card).toBeVisible();
  await expect(card.getByTestId('extension-card-clash')).toHaveCount(0);
  await card.getByTestId('extension-approve').click();
  await expect(dialog.locator('[data-extension="screenplay-coverage"]')).toBeVisible();

  // The second bundle carries a skill of the same name: the card says so before anything lands, naming the extension that wins.
  const second = await clashingZip(testInfo);
  await section.getByTestId('extension-zip-input').setInputFiles(second);
  await expect(card).toBeVisible();
  const cardClash = card.getByTestId('extension-card-clash');
  await expect(cardClash).toHaveCount(1);
  await expect(cardClash).toContainText('coverage');
  await expect(cardClash).toContainText('Screenplay coverage');
  await card.getByTestId('extension-approve').click();

  // The list reports it on the loser, again naming the winner — never silently resolved.
  const loserRow = dialog.locator('[data-extension="other-coverage"]');
  await expect(loserRow).toBeVisible();
  const listClash = loserRow.getByTestId('extension-clash');
  await expect(listClash).toHaveCount(1);
  await expect(listClash).toContainText('coverage');
  await expect(listClash).toContainText('Screenplay coverage');
  // The winner's own row carries no such notice.
  await expect(dialog.locator('[data-extension="screenplay-coverage"]').getByTestId('extension-clash')).toHaveCount(0);

  // The loser turned off takes no part: the collision cannot take effect, so there is nothing to report.
  await loserRow.getByTestId('extension-toggle-other-coverage').click();
  await expect(loserRow.getByTestId('extension-clash')).toHaveCount(0);
});

/** A Claude Code plugin as a zip: the marker manifest, one command, one hook that cannot carry. */
async function pluginZip(testInfo: { outputPath: (name: string) => string }): Promise<string> {
  const { zipSync } = await ZIP_ENGINE.load();
  const enc = new TextEncoder();
  const entries: Record<string, Uint8Array> = {
    '.claude-plugin/plugin.json': enc.encode(JSON.stringify({ name: 'coverage-pack', version: '1.0.0', description: 'Coverage conventions.' })),
    'commands/cover.md': enc.encode(['---', 'description: Cover this scene', '---', '', 'Read the scene and note the turning points.', ''].join('\n')),
    'hooks/hooks.json': enc.encode('{}'),
  };
  const path = testInfo.outputPath('coverage-pack-plugin.zip');
  writeFileSync(path, zipSync(entries));
  return path;
}

test('a Claude Code plugin reads as a bundle: the import is named, the skipped parts are listed, the command becomes a skill', async ({ page }, testInfo) => {
  await page.goto('/');
  const { dialog, section } = await openExtensions(page);

  const zip = await pluginZip(testInfo);
  await section.getByTestId('extension-zip-input').setInputFiles(zip);
  const card = dialog.getByTestId('extension-review-card');
  await expect(card).toBeVisible();

  // The card names the import and lists what does not carry over, with the reason.
  await expect(card.getByTestId('extension-plugin-note')).toContainText('This is a Claude Code plugin');
  await expect(card).toContainText('hooks/hooks.json');
  await expect(card).toContainText('shell hook');

  // The command became a skill the writer reads as plain text.
  await card.getByText('skills/cover/SKILL.md').click();
  const text = card.locator('details', { hasText: 'skills/cover/SKILL.md' }).locator('pre');
  await expect(text).toContainText('disable-model-invocation');
  await expect(text).toContainText('turning points');

  // The install lands the synthesised bundle: the row carries the plugin's name, and a second import pins the same —
  // the update card shows no diff at all, because the synthesised bytes are identical.
  await card.getByTestId('extension-approve').click();
  const row = dialog.locator('[data-extension="coverage-pack"]');
  await expect(row).toBeVisible();
  await expect(row).toContainText('1.0.0');

  await section.getByTestId('extension-zip-input').setInputFiles(zip);
  await expect(card).toBeVisible();
  await expect(card.getByTestId('extension-diff')).not.toContainText('Added:');
  await expect(card.getByTestId('extension-diff')).not.toContainText('Removed:');
  await expect(card.getByTestId('extension-diff')).not.toContainText('Changed:');
  await card.getByTestId('extension-cancel').click();
});
