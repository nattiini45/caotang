import { expect, test, type Page } from '@playwright/test';

import { binderTitle, compile, countOf, createProject, projectWithScene } from './support.js';

/**
 * exporter.md §2, Per-scene styling: a document's Export style is Normal or Section. Section prints the scene's title as a heading in
 * the exports; Normal clears it. Each change is one `binder.setMeta`, so it is undoable.
 */

function inspector(page: Page) {
  return page.getByRole('complementary', { name: 'Inspector' });
}

/** A chapter with one scene that has words in it, the scene selected. */
async function selectedScene(page: Page): Promise<void> {
  await projectWithScene(page, 'Style Book', 'The Landing', 'The boat came in with the tide.');
  await binderTitle(page, 'The Landing').click();
}

/** Compiles the manuscript to Markdown from the Export dialog and returns the file's text. */
async function compiledMarkdown(page: Page): Promise<string> {
  return (await compile(page, { format: /^Markdown \(\.md\)/ })).text();
}

test('a scene starts as Normal, and Section prints its title in the export', async ({ page }) => {
  await selectedScene(page);
  const style = inspector(page).getByRole('combobox', { name: 'Export style' });
  await expect(style).toHaveValue('normal');
  expect(await compiledMarkdown(page)).not.toContain('### The Landing');

  await style.selectOption('section');
  await expect(style).toHaveValue('section');
  expect(await countOf(page, 'binder.setMeta')).toBe(1);
  expect(await compiledMarkdown(page)).toContain('### The Landing\n\nThe boat came in with the tide.');
});

test('Normal clears the style, and Undo brings Section back', async ({ page }) => {
  await selectedScene(page);
  const style = inspector(page).getByRole('combobox', { name: 'Export style' });

  await style.selectOption('section');
  await style.selectOption('normal');
  await expect(style).toHaveValue('normal');
  expect(await countOf(page, 'binder.setMeta')).toBe(2);

  // The focus leaves the select, so the chord is the app's undo.
  await binderTitle(page, 'The Landing').click();
  await page.keyboard.press('Control+z');
  await expect(style).toHaveValue('section');
});

test('a folder has no Export style', async ({ page }) => {
  await createProject(page, 'Folder Style');
  await page.getByRole('button', { name: 'Create Chapter 1' }).click();
  await expect(inspector(page).getByRole('heading', { name: 'Chapter 1' })).toBeVisible();
  await expect(inspector(page).getByRole('combobox', { name: 'Export style' })).toHaveCount(0);
});
