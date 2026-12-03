/**
 * The Twee import (dialogue-narrative.md §4). A Twine story format is a programming environment, so the import shows what it will
 * strip before it writes anything: cancelling leaves the project as it was, and confirming makes one container in one step.
 */

import { expect, test, type Page } from '@playwright/test';

import { binderTitle, createProject, traceNames, waitForSaved, writerText } from './support.js';

const PROJECT = 'Night Shift';

const TWEE = [
  ':: StoryTitle',
  'The Lantern',
  '',
  ':: StoryData',
  '{"ifid": "D674C58C-DEFA-4F70-B7A2-27742230C0FC", "format": "SugarCube", "format-version": "2.36.1", "start": "Gate"}',
  '',
  ':: Story JavaScript [script]',
  'setup.lamp = 3;',
  '',
  ':: Start',
  'The story opens here. [[Gate]]',
  '',
  ':: Gate',
  'The gate creaks.',
  '<<set $opened to true>>',
  '[[Enter the hall->The Hall]]',
  '',
  ':: The Hall',
  'A cold hall.',
  '',
].join('\n');

const HARLOWE = [
  ':: StoryData',
  '{"ifid": "D674C58C-DEFA-4F70-B7A2-27742230C0FC", "format": "Harlowe", "format-version": "3.3.8"}',
  '',
  ':: Start',
  'Go to [[the cellar->Cellar]].',
  '',
  ':: Cellar',
  'Damp.',
  '',
].join('\n');

async function chooseTwee(page: Page, name: string, text: string): Promise<void> {
  await page.locator('input[type="file"][aria-label="Twee file"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
}

test('a Twee story shows its report before anything is written, and cancelling writes nothing', async ({ page }) => {
  await createProject(page, PROJECT);
  await chooseTwee(page, 'lantern.twee', TWEE);

  const dialog = page.getByRole('dialog', { name: /Import “.*”/ });
  await expect(dialog).toBeVisible();
  const report = dialog.getByRole('list', { name: 'What the import does' });
  await expect(report).toContainText('Story format: SugarCube 2.');
  await expect(report).toContainText('3 passages will become knots, with 2 choices.');
  await expect(report).toContainText('1 logic block stripped — Twine story formats are programming environments.');
  await expect(report).toContainText('1 special passage skipped: Story JavaScript.');

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(binderTitle(page, 'The Lantern')).toHaveCount(0);
  expect(await traceNames(page)).not.toContain('dialogue.importInk');
});

test('confirming the report makes one dialogue container in one step', async ({ page }) => {
  await createProject(page, PROJECT);
  await chooseTwee(page, 'lantern.twee', TWEE);

  const dialog = page.getByRole('dialog', { name: /Import “.*”/ });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /^Import/ }).click();

  await expect(page.getByText(new RegExp(`Imported ${writerText('lantern.twee')} as one dialogue container: 3 knots, 2 choices, 1 logic block stripped\\.`))).toBeVisible();
  await waitForSaved(page);
  await expect(binderTitle(page, 'The Lantern')).toBeVisible();
  const names = await traceNames(page);
  expect(names.filter((name) => name === 'dialogue.importInk')).toHaveLength(1);
});

test('a Twee story can import into a new browser project (#391)', async ({ page }) => {
  await createProject(page, PROJECT);
  const originalId = await page.evaluate(() => (globalThis as unknown as { __caotang: { projectId(): string | null } }).__caotang.projectId());
  await chooseTwee(page, 'lantern.twee', TWEE);

  const dialog = page.getByRole('dialog', { name: /Import “.*”/ });
  await expect(dialog.getByRole('combobox', { name: 'Into' }).locator('option').first()).toHaveText('This project');
  await dialog.getByRole('combobox', { name: 'Into' }).selectOption('new-browser');
  await dialog.getByRole('textbox', { name: 'Project name' }).fill('Imported Lantern');
  await dialog.getByRole('button', { name: /^Import/ }).click();
  await expect(dialog).toBeHidden();
  await waitForSaved(page);

  expect(await page.evaluate(() => (globalThis as unknown as { __caotang: { projectId(): string | null } }).__caotang.projectId())).not.toBe(originalId);
  await expect(page.getByText(new RegExp(`Imported ${writerText('lantern.twee')} as one dialogue container: 3 knots, 2 choices, 1 logic block stripped\\.`))).toBeVisible();
  await expect(binderTitle(page, 'The Lantern')).toBeVisible();
  expect((await traceNames(page)).filter((name) => name === 'dialogue.importInk')).toHaveLength(1);
});

test('a Harlowe story keeps its links as choices', async ({ page }) => {
  await createProject(page, PROJECT);
  await chooseTwee(page, 'cellar.tw', HARLOWE);

  const dialog = page.getByRole('dialog', { name: /Import “.*”/ });
  const report = dialog.getByRole('list', { name: 'What the import does' });
  await expect(report).toContainText('Story format: Harlowe 3.3.8.');
  await expect(report).toContainText('2 passages will become knots, with 1 choice.');
  await expect(report).not.toContainText('structure only');
});

test('a file with no passage is refused before anything is written', async ({ page }) => {
  await createProject(page, PROJECT);
  await chooseTwee(page, 'empty.twee', ':: StoryTitle\nOnly a title\n');

  const dialog = page.getByRole('dialog', { name: /Import “.*”/ });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('has no passage to import');
  expect(await traceNames(page)).not.toContain('dialogue.importInk');
});


function twineHtml(name: string, ifid: string): string {
  return `<!doctype html><html><body><tw-storydata name="${name}" startnode="1" ifid="${ifid}" tags="library" format="Harlowe" format-version="3.3.8" hidden><tw-tag name="mystery" color="red"></tw-tag><script title="${name} script" type="text/twine-script">alert(1)</script><style title="${name} style" type="text/twine-css">a{color:red}</style><tw-passagedata pid="1" name="Start" position="1,2">Go to [[Next]].</tw-passagedata><tw-passagedata pid="2" name="Next" position="3,4">Done.</tw-passagedata></tw-storydata></body></html>`;
}

test('a published HTML archive offers its stories and imports the picked one without running scripts', async ({ page }) => {
  await createProject(page, PROJECT);
  await chooseTwee(page, 'library.html', `${twineHtml('First story', 'AAA')}${twineHtml('Second story', 'BBB')}`);

  const dialog = page.getByRole('dialog', { name: /Import “.*”/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('list', { name: 'Scripts and styles skipped' })).toContainText('Script “First story script”');
  await dialog.getByLabel('Story').selectOption({ label: 'Second story' });
  await expect(dialog.getByRole('tree', { name: 'Binder (proposed)' }).getByText('Second story')).toBeVisible();
  await dialog.getByRole('button', { name: /^Import/ }).click();

  await expect(page.getByText(/Imported .*library\.html.* as one dialogue container/)).toBeVisible();
  await expect(binderTitle(page, 'Second story')).toBeVisible();
  await expect(binderTitle(page, 'First story')).toHaveCount(0);
});
