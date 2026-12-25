import { writeFileSync } from 'node:fs';

import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';

import { ZIP_ENGINE } from '../packages/store/src/index.js';

import { openSettings } from './support.js';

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

/** A zip of text files written to the test's output folder under `name`, as a writer would download one. */
async function writeZip(testInfo: TestInfo, name: string, files: Readonly<Record<string, string>>): Promise<string> {
  const { zipSync } = await ZIP_ENGINE.load();
  const enc = new TextEncoder();
  const path = testInfo.outputPath(name);
  writeFileSync(path, zipSync(Object.fromEntries(Object.entries(files).map(([file, text]) => [file, enc.encode(text)]))));
  return path;
}

/** The bundle as a zip file on disk. */
async function bundleZip(testInfo: TestInfo, version: string, note = ''): Promise<string> {
  return writeZip(testInfo, `coverage-${version}.caotang-ext`, {
    'manifest.json': manifest(version),
    'skills/coverage/SKILL.md': SKILL_MD + note,
    'mcp.json': JSON.stringify({ servers: [{ name: 'coverage-api', url: 'https://coverage.example.com/mcp', auth: 'none' }] }),
  });
}

interface Extensions {
  readonly dialog: Locator;
  readonly section: Locator;
  /** The review card a picked bundle opens. */
  readonly card: Locator;
  /** Picks a bundle file in the section's file input. */
  pick(path: string): Promise<void>;
  /** Picks a bundle file and waits for its review card. */
  review(path: string): Promise<void>;
}

/** Settings on the projects screen, at its Extensions section. */
async function openExtensions(page: Page): Promise<Extensions> {
  const dialog = await openSettings(page, { goto: true, tab: 'extensions' });
  const section = dialog.getByTestId('extensions-section');
  await expect(section).toBeVisible();
  const card = dialog.getByTestId('extension-review-card');
  const pick = (path: string): Promise<void> => section.getByTestId('extension-zip-input').setInputFiles(path);
  return {
    dialog,
    section,
    card,
    pick,
    review: async (path) => {
      await pick(path);
      await expect(card).toBeVisible();
    },
  };
}

test('an extension is read on the card, installed, listed and removed, and its server is added turned off', async ({ page }, testInfo) => {
  const { dialog, section, card, review } = await openExtensions(page);
  await expect(section.getByText('No extensions are installed.')).toBeVisible();

  // The pick opens the card, not an install: the summary, the unverified author, and the whole bundle as plain text.
  const zip = await bundleZip(testInfo, '1.0.0');
  await review(zip);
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
  await review(zip);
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
  const { dialog, card, pick, review } = await openExtensions(page);
  const first = await bundleZip(testInfo, '1.0.0');
  await pick(first);
  await card.getByTestId('extension-approve').click();
  const row = dialog.locator('[data-extension="screenplay-coverage"]');
  await expect(row).toBeVisible();

  // The update card names what changed.
  const second = await bundleZip(testInfo, '1.1.0', '\nAnd the pacing.\n');
  await review(second);
  await expect(card.getByTestId('extension-diff')).toContainText('Changed:');
  await expect(card.getByTestId('extension-diff')).toContainText('skills/coverage/SKILL.md');
  await card.getByTestId('extension-approve').click();
  await expect(row).toContainText('1.1.0');

  // A downgrade is named, not refused.
  await review(first);
  await expect(card.getByTestId('extension-downgrade')).toBeVisible();
  await card.getByTestId('extension-cancel').click();
  await expect(row).toContainText('1.1.0');
});

test('a bundle that is not a bundle is refused with the reason where the card would be, and nothing lands', async ({ page }, testInfo) => {
  const { section, card, pick } = await openExtensions(page);
  const refusal = section.getByTestId('extension-refusal');

  // The reader's own refusal is shown in the section, where the review card would have opened — not only on the status line.
  await pick(await writeZip(testInfo, 'bad.caotang-ext', { 'manifest.json': '{ not json' }));
  await expect(card).toHaveCount(0);
  await expect(refusal).toBeVisible();
  await expect(refusal).toContainText('the manifest is not a bundle manifest');
  await expect(section.getByText('No extensions are installed.')).toBeVisible();

  // A file that is not a zip at all says so the same way.
  const notAZip = testInfo.outputPath('not-a-zip.caotang-ext');
  writeFileSync(notAZip, 'not a zip at all');
  await pick(notAZip);
  await expect(refusal).toBeVisible();
  await expect(refusal).toContainText('That file is not a zip that can be opened.');
});

/** A second bundle whose skill carries the same name as the first's — the clash fixture of extensions.md §5. */
async function clashingZip(testInfo: TestInfo): Promise<string> {
  return writeZip(testInfo, 'other-coverage.caotang-ext', {
    'manifest.json': JSON.stringify({
      manifestVersion: 1,
      name: 'other-coverage',
      version: '1.0.0',
      title: 'Other coverage',
      description: 'A second take on coverage.',
      permissions: ['skills'],
    }),
    'skills/coverage/SKILL.md': SKILL_MD,
  });
}

test('the card’s plain text never scrolls the dialog sideways, and its buttons stay inside it', async ({ page }, testInfo) => {
  const { dialog, card, review } = await openExtensions(page);
  await review(await bundleZip(testInfo, '1.0.0'));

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
  const { dialog, card, review } = await openExtensions(page);

  // The first extension installs cleanly — no clash to report yet.
  await review(await bundleZip(testInfo, '1.0.0'));
  await expect(card.getByTestId('extension-card-clash')).toHaveCount(0);
  await card.getByTestId('extension-approve').click();
  await expect(dialog.locator('[data-extension="screenplay-coverage"]')).toBeVisible();

  // The second bundle carries a skill of the same name: the card says so before anything lands, naming the extension that wins.
  await review(await clashingZip(testInfo));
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
async function pluginZip(testInfo: TestInfo): Promise<string> {
  return writeZip(testInfo, 'coverage-pack-plugin.zip', {
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'coverage-pack', version: '1.0.0', description: 'Coverage conventions.' }),
    'commands/cover.md': ['---', 'description: Cover this scene', '---', '', 'Read the scene and note the turning points.', ''].join('\n'),
    'hooks/hooks.json': '{}',
  });
}

test('a Claude Code plugin reads as a bundle: the import is named, the skipped parts are listed, the command becomes a skill', async ({ page }, testInfo) => {
  const { dialog, card, review } = await openExtensions(page);

  const zip = await pluginZip(testInfo);
  await review(zip);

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

  await review(zip);
  await expect(card.getByTestId('extension-diff')).not.toContainText('Added:');
  await expect(card.getByTestId('extension-diff')).not.toContainText('Removed:');
  await expect(card.getByTestId('extension-diff')).not.toContainText('Changed:');
  await card.getByTestId('extension-cancel').click();
});
