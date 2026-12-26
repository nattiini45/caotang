import { ZIP_ENGINE } from '../packages/store/src/index.js';
import { VIDEO_TEMPLATE_IDS } from '../packages/video-prompt-pack/src/index.js';

import { compileIn, failOnDuplicateKeys, manuscriptWithScene } from './export-support.js';
import { createProject, makeUnder, openExport } from './support.js';
import { expect, test } from './test.js';

// React warns in the console when two siblings share a key. Every test here fails on that warning.
failOnDuplicateKeys();

/**
 * exporter.md §2 and §5 as the export dialog shows them: every format the exporter ships, grouped prose then media; the
 * recipe a compile names, with its title-page, contents and author settings saved to that recipe; a new recipe saved from
 * the dialog and listed in its picker; and a multi-file compile downloaded as one zip.
 */


test('the export dialog offers the prose formats, then the media formats, then the coherence report', async ({ page }) => {
  await createProject(page, 'Groups');
  await manuscriptWithScene(page);
  const dialog = await openExport(page);

  const prose = dialog.getByRole('group', { name: 'Prose' });
  const media = dialog.getByRole('group', { name: 'Media' });
  await expect(prose.getByRole('radio')).toHaveCount(8);
  await expect(prose.getByRole('radio', { name: /^Prose PDF \(\.pdf\)/ })).toBeVisible();
  await expect(prose.getByRole('radio', { name: /^Web article \(\.html\)/ })).toBeVisible();
  await expect(prose.getByRole('radio', { name: /^RSS feed \(\.rss\.xml\)/ })).toBeVisible();
  await expect(prose.getByRole('radio', { name: /^Atom feed \(\.atom\.xml\)/ })).toBeVisible();
  await expect(media.getByRole('radio')).toHaveCount(11);
  await expect(media.getByRole('radio', { name: /^Podcast feed \(.rss.xml\)/ })).toBeVisible();
  await expect(media.getByRole('radio', { name: /^Shot list \(\.xlsx\)/ })).toBeVisible();
  await expect(media.getByRole('radio', { name: /^Storyboard contact sheet \(\.pdf\)/ })).toBeVisible();
  await expect(media.getByRole('radio', { name: /^Fountain \(\.fountain\)/ })).toBeVisible();
  await expect(media.getByRole('radio', { name: /^Screenplay PDF \(\.pdf\)/ })).toBeVisible();
  await expect(media.getByRole('radio', { name: /^Prompt pack \(video\)/ })).toBeVisible();
  await expect(dialog.getByRole('group', { name: 'Review', exact: true }).getByRole('radio')).toHaveCount(2);
});

test('a recipe’s title-page setting is saved to the recipe, and is still off when the dialog opens again', async ({ page }) => {
  await createProject(page, 'Recipe Settings');
  await manuscriptWithScene(page);
  let dialog = await openExport(page);
  await expect(dialog.getByRole('combobox', { name: 'Recipe' })).toHaveValue('Manuscript');
  await dialog.getByRole('checkbox', { name: 'Title page' }).uncheck();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);

  dialog = await openExport(page);
  await expect(dialog.getByRole('checkbox', { name: 'Title page' })).not.toBeChecked();
});

test('settings saved as a new recipe are listed in the recipe picker and selected', async ({ page }) => {
  await createProject(page, 'New Recipe');
  await manuscriptWithScene(page);
  const dialog = await openExport(page);
  await dialog.getByRole('textbox', { name: 'Save these settings as a new recipe' }).fill('Beta read');
  await dialog.getByRole('button', { name: 'Save as recipe' }).click();

  const picker = dialog.getByRole('combobox', { name: 'Recipe' });
  await expect(picker).toHaveValue('Beta read');
  await expect(picker.locator('option')).toHaveText(['Manuscript', 'Beta read']);
});

test('a compile of the manuscript to EPUB downloads a non-empty book, named for the project', async ({ page }) => {
  await createProject(page, 'EPUB Book');
  await manuscriptWithScene(page);
  const dialog = await openExport(page);
  await dialog.getByRole('radio', { name: /^EPUB \(\.epub\)/ }).check();

  const book = await compileIn(page, dialog);
  expect(book.name).toBe('EPUB Book.epub');
  expect(book.bytes.length).toBeGreaterThan(0);
});

test('a prompt pack recipe keeps its vendor, and compiling it downloads the three packs as one zip', async ({ page }) => {
  await createProject(page, 'Pack Recipe');
  await makeUnder(page, 'Manuscript', 'New storyboard here');
  await makeUnder(page, 'Storyboard', 'New shot here');
  await page.getByRole('article', { name: 'Shot 1: New shot' }).getByRole('button', { name: 'Edit the fields of shot 1' }).click();
  await page.getByLabel('Prompt: camera').fill('Slow dolly-in');
  await page.getByLabel('Prompt: subject').fill('Elena');
  await page.getByLabel('Clip length, seconds').selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Save prompt' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved the prompt for' })).toBeVisible();
  const vendor = VIDEO_TEMPLATE_IDS[0] ?? '';

  let dialog = await openExport(page);
  await dialog.getByRole('radio', { name: /^Prompt pack \(video\)/ }).check();
  // A recipe for the pack with no vendor would only ever be refused, so it is not saved.
  await dialog.getByRole('textbox', { name: 'Save these settings as a new recipe' }).fill('Video pack');
  await dialog.getByRole('button', { name: 'Save as recipe' }).click();
  await expect(dialog.getByRole('alert')).toContainText('vendor template');
  await expect(dialog.getByRole('combobox', { name: 'Recipe' }).locator('option')).toHaveText(['Manuscript']);

  await dialog.getByLabel('Vendor template').selectOption(vendor);
  await dialog.getByRole('button', { name: 'Save as recipe' }).click();
  await expect(dialog.getByRole('combobox', { name: 'Recipe' })).toHaveValue('Video pack');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);

  // The recipe is chosen from the picker again: its format and its vendor come back with it.
  dialog = await openExport(page);
  await dialog.getByRole('combobox', { name: 'Recipe' }).selectOption('Video pack');
  await expect(dialog.getByRole('radio', { name: /^Prompt pack \(video\)/ })).toBeChecked();
  await expect(dialog.getByLabel('Vendor template')).toHaveValue(vendor);

  const pack = await compileIn(page, dialog);
  expect(pack.name).toBe('Video pack.zip');
  const { unzipSync } = await ZIP_ENGINE.load();
  const files = unzipSync(new Uint8Array(pack.bytes));
  const names = Object.keys(files);
  expect(names.map((name) => name.slice(name.lastIndexOf('.'))).sort()).toEqual(['.csv', '.json', '.md']);
  expect(names.every((name) => name.includes(vendor))).toBe(true);
  const json = names.find((name) => name.endsWith('.json')) ?? '';
  expect(() => JSON.parse(new TextDecoder().decode(files[json]))).not.toThrow();
});

test('the export dialog offers the templates, and an academic recipe keeps its title-page lines', async ({ page }) => {
  await createProject(page, 'Academic Template');
  await manuscriptWithScene(page);
  let dialog = await openExport(page);
  await expect(dialog.getByRole('combobox', { name: 'Template' })).toHaveValue('default');
  await dialog.getByRole('combobox', { name: 'Template' }).selectOption('academic');
  await dialog.getByRole('textbox', { name: 'Institution' }).fill('University of the Coast');
  await dialog.getByRole('textbox', { name: 'Institution' }).blur();
  await dialog.getByRole('textbox', { name: 'Course' }).fill('MA Creative Writing');
  await dialog.getByRole('textbox', { name: 'Course' }).blur();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);

  dialog = await openExport(page);
  await expect(dialog.getByRole('combobox', { name: 'Template' })).toHaveValue('academic');
  await expect(dialog.getByRole('textbox', { name: 'Institution' })).toHaveValue('University of the Coast');
  await dialog.getByRole('radio', { name: /^Markdown \(\.md\)/ }).check();
  const book = await compileIn(page, dialog);
  const text = new TextDecoder().decode(book.bytes);
  expect(text).toContain('# Academic Template');
  expect(text).toContain('University of the Coast');
  expect(text).toContain('MA Creative Writing');
});

test('a prose template chosen on a prompt-pack recipe keeps the saved vendor', async ({ page }) => {
  await createProject(page, 'Pack Layout');
  await manuscriptWithScene(page);
  let dialog = await openExport(page);
  const vendor = VIDEO_TEMPLATE_IDS[0] ?? '';
  await dialog.getByRole('radio', { name: /^Prompt pack \(video\)/ }).check();
  await dialog.getByLabel('Vendor template').selectOption(vendor);
  await dialog.getByRole('textbox', { name: 'Save these settings as a new recipe' }).fill('Video pack');
  await dialog.getByRole('button', { name: 'Save as recipe' }).click();
  await expect(dialog.getByRole('combobox', { name: 'Recipe' })).toHaveValue('Video pack');

  // Choosing a prose layout while the pack recipe is selected is temporary: it must not overwrite the saved vendor.
  await dialog.getByRole('radio', { name: /^Markdown \(\.md\)/ }).check();
  await expect(dialog.getByRole('combobox', { name: 'Template' })).toHaveValue('default');
  await dialog.getByRole('combobox', { name: 'Template' }).selectOption('academic');
  await dialog.getByRole('textbox', { name: 'Institution' }).fill('University of the Coast');
  await dialog.getByRole('textbox', { name: 'Institution' }).blur();
  const book = await compileIn(page, dialog);
  expect(new TextDecoder().decode(book.bytes)).toContain('University of the Coast');

  dialog = await openExport(page);
  await dialog.getByRole('combobox', { name: 'Recipe' }).selectOption('Video pack');
  await expect(dialog.getByRole('radio', { name: /^Prompt pack \(video\)/ })).toBeChecked();
  await expect(dialog.getByLabel('Vendor template')).toHaveValue(vendor);
});
