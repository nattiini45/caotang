import { expect, test, type Page } from '@playwright/test';

import { longSourcePdfFixtureBytes, sourcePdfFixtureBytes, twoPageSourcePdfFixtureBytes } from '../apps/desktop/test/source-pdf/fixture.js';

import { createProject, hook, waitForSaved } from './support.js';

/**
 * The manuscript's citation lookup (sources-and-evidence.md §5.6): a selection inside an inline `[@key, S. 1]` carries
 * *Go to source* in the selection menu, and the activation resolves key and page to the shelf's annotations — one
 * opens the reader at it, several open the picker, none opens the page with its note, and a key no source carries
 * says why nothing opened.
 */

const fixture = { name: 'study.pdf', mimeType: 'application/pdf', buffer: Buffer.from(sourcePdfFixtureBytes()) };
const longFixture = { name: 'long.pdf', mimeType: 'application/pdf', buffer: Buffer.from(longSourcePdfFixtureBytes()) };
const secondFixture = { name: 'two-pages.pdf', mimeType: 'application/pdf', buffer: Buffer.from(twoPageSourcePdfFixtureBytes()) };

async function importKeyedSource(page: Page, key: string, file = fixture, expectedText = 'The first line of the page.'): Promise<void> {
  await page.locator('#center-sources').click();
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([file]);
  await expect(page.locator('.source-text-layer')).toContainText(expectedText);
  const inspector = page.locator('.source-inspector');
  await inspector.getByLabel('Bibliography key').fill(key);
  await inspector.getByRole('button', { name: 'Save details' }).click();
  await expect(inspector.getByLabel('Bibliography key')).toHaveValue(key);
}

async function highlightSpan(page: Page, spanIndex: number): Promise<void> {
  const span = page.locator('.source-text-layer span').nth(spanIndex);
  // A writer selects a line they can see. Filling the details below leaves the line scrolled out of the shelf, and only Chromium's focus() scrolls it back.
  await span.scrollIntoViewIfNeeded();
  await span.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.locator('.source-text-layer').evaluate((node) => node.focus());
  // The reader learns of a selection a moment after the page holds it: its Highlight button says when it has.
  await expect(page.getByRole('button', { name: 'Highlight' })).toBeEnabled();
  await page.keyboard.press('Shift+F10');
  const item = page.getByRole('menuitem', { name: 'Highlight' });
  await expect(item).toBeVisible();
  await item.click();
}

async function writeSceneWithCitation(page: Page, citation: string): Promise<void> {
  await page.locator('#center-editor').click();
  await page.getByRole('button', { name: 'Create Chapter 1' }).click();
  await page.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await page.getByRole('textbox', { name: 'Rename Untitled' }).fill('The Mill');
  await page.keyboard.press('Enter');
  const surface = page.getByRole('textbox', { name: 'Document text' });
  await expect(page.locator('.caotang-editor')).toHaveAttribute('data-state', 'ready');
  await surface.fill(`A claim ${citation} in the scene.`);
  await waitForSaved(page);
}

async function selectCitationAndOpenMenu(page: Page): Promise<void> {
  const surface = page.getByRole('textbox', { name: 'Document text' });
  // The writer selects the citation mark itself — any overlap with it is enough.
  await surface.evaluate((element) => {
    const paragraph = element.querySelector('p');
    const text = paragraph?.firstChild;
    if (!(text instanceof Text)) return;
    const at = text.data.indexOf('[@');
    if (at === -1) return;
    const range = document.createRange();
    range.setStart(text, at + 2);
    range.setEnd(text, at + 8);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await surface.evaluate((element) => element.focus());
  // The editor learns of a selection a moment after the page holds it, and the menu opens only on a selection the editor has.
  await expect.poll(() => hook(page, 'selection')).not.toBeNull();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem', { name: 'Discuss selection' })).toBeVisible();
}

test('a selection without a citation carries no Go to source', async ({ page }) => {
  await createProject(page, 'Manuscript No Citation Book');
  await page.getByRole('button', { name: 'Create Chapter 1' }).click();
  await page.getByRole('toolbar', { name: 'Binder actions' }).getByRole('button', { name: 'New document' }).click();
  await page.getByRole('textbox', { name: 'Rename Untitled' }).fill('The Mill');
  await page.keyboard.press('Enter');
  const surface = page.getByRole('textbox', { name: 'Document text' });
  await expect(page.locator('.caotang-editor')).toHaveAttribute('data-state', 'ready');
  await surface.fill('A claim with no citation in it.');
  await waitForSaved(page);
  await surface.evaluate((element) => {
    const text = element.querySelector('p')?.firstChild;
    if (!(text instanceof Text)) return;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 6);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await surface.evaluate((element) => element.focus());
  await expect.poll(() => hook(page, 'selection')).not.toBeNull();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem', { name: 'Discuss selection' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Go to source' })).toHaveCount(0);
});

test('one annotation on the locator page opens the reader at it', async ({ page }) => {
  await createProject(page, 'Manuscript Lookup Book');
  await importKeyedSource(page, 'doe2020');
  await expect(page.locator('.source-text-layer')).toContainText('The first line of the page.');
  await highlightSpan(page, 0);
  await expect(page.getByRole('list', { name: 'Annotations', exact: true })).toContainText('The first line of the page.');

  await writeSceneWithCitation(page, '[@doe2020, S. 1]');
  await selectCitationAndOpenMenu(page);
  const item = page.getByRole('menuitem', { name: 'Go to source' });
  await expect(item).toBeVisible();
  await item.click();

  // The centre switches to the shelf and the reader stands at the passage's page, its annotation visible.
  await expect(page.locator('.source-reader-pane')).toBeVisible({ timeout: 20000 });
  await expect(page.getByRole('list', { name: 'Annotations', exact: true })).toContainText('The first line of the page.');
  await expect(page.locator('.source-reader-tools')).toContainText('Page 1 of 1');
  // The chosen annotation's span reaches the reader, so the passage itself is highlighted and focused.
  await expect(page.locator('.source-text-layer [data-focus-passage]').first()).toBeVisible();
});

test('several annotations open the picker, and choosing one opens the page without writing anything', async ({ page }) => {
  await createProject(page, 'Manuscript Pick Book');
  await importKeyedSource(page, 'doe2020');
  await expect(page.locator('.source-text-layer')).toContainText('The first line of the page.');
  await highlightSpan(page, 0);
  await expect(page.getByRole('list', { name: 'Annotations', exact: true }).getByRole('listitem')).toHaveCount(1);
  await highlightSpan(page, 1);
  await expect(page.getByRole('list', { name: 'Annotations', exact: true }).getByRole('listitem')).toHaveCount(2);

  await writeSceneWithCitation(page, '[@doe2020, S. 1]');
  await selectCitationAndOpenMenu(page);
  await page.getByRole('menuitem', { name: 'Go to source' }).click();

  const picker = page.getByTestId('citation-evidence-picker');
  await expect(picker).toBeVisible();
  await expect(picker.getByTestId('citation-evidence-hit')).toHaveCount(2);
  await expect(picker).toContainText('Choosing one opens it in the reader.');
  // The second row, so a reader that always took the first annotation would show the other line.
  const second = await picker.getByTestId('citation-evidence-hit').nth(1).locator('.citation-evidence-line').innerText();
  await picker.locator('[role="option"][tabindex="0"]').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(picker).toBeHidden();

  await expect(page.locator('.source-reader-pane')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('.source-reader-tools')).toContainText('Page 1 of 1');
  await expect(page.locator('.source-text-layer [data-focus-passage]')).toHaveText(second);
  await expect(page.getByRole('list', { name: 'Annotations', exact: true }).getByRole('listitem')).toHaveCount(2);
});

test('a page without annotations opens with the nothing-highlighted note, and an unknown key says why nothing opened', async ({ page }) => {
  await createProject(page, 'Manuscript Empty Lookup Book');
  await importKeyedSource(page, 'doe2020');

  // The locator names a page the shelf carries no annotation for: the reader opens and the note says so.
  await writeSceneWithCitation(page, '[@doe2020, S. 1]');
  await selectCitationAndOpenMenu(page);
  await page.getByRole('menuitem', { name: 'Go to source' }).click();
  await expect(page.locator('.source-reader-pane')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('.status-line')).toContainText('Nothing is highlighted on this page yet.');

  // A key no source carries opens nothing and names the reason.
  await writeSceneWithCitation2(page);
  await selectCitationAndOpenMenu(page);
  await page.getByRole('menuitem', { name: 'Go to source' }).click();
  const refusal = page.getByTestId('editor-citation-refusal');
  await expect(refusal).toBeVisible();
  await expect(refusal).toContainText('No source on the shelf carries this citation');
});

test('a source read in blocks says why a page number cannot open a passage in it', async ({ page }) => {
  await createProject(page, 'Manuscript Block Source Book');
  await page.locator('#center-sources').click();
  await page.getByTestId('sources-file-input').locator('input[type="file"]').setInputFiles([{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('The first paragraph of the notes.\n\nThe second one.', 'utf8') }]);
  await expect(page.getByTestId('source-block-list')).toContainText('The first paragraph of the notes.');
  const inspector = page.locator('.source-inspector');
  await inspector.getByLabel('Bibliography key').fill('doe2020');
  await inspector.getByRole('button', { name: 'Save details' }).click();
  await expect(inspector.getByLabel('Bibliography key')).toHaveValue('doe2020');

  await writeSceneWithCitation(page, '[@doe2020, S. 1]');
  await selectCitationAndOpenMenu(page);
  await page.getByRole('menuitem', { name: 'Go to source' }).click();

  const refusal = page.getByTestId('editor-citation-refusal');
  await expect(refusal).toContainText('This source is read in blocks, not pages');
  await expect(page.locator('.source-reader-pane')).toHaveCount(0);
});

async function writeSceneWithCitation2(page: Page): Promise<void> {
  await page.locator('#center-editor').click();
  const surface = page.getByRole('textbox', { name: 'Document text' });
  await expect(page.locator('.caotang-editor')).toHaveAttribute('data-state', 'ready');
  await surface.fill('A claim [@nobody2019, S. 1] in the scene.');
  await waitForSaved(page);
}

test('a locator beyond the source page count is refused and opens nothing', async ({ page }) => {
  await createProject(page, 'Manuscript Out Of Range Book');
  await importKeyedSource(page, 'doe2020');
  await expect(page.locator('.source-text-layer')).toContainText('The first line of the page.');

  await writeSceneWithCitation(page, '[@doe2020, S. 42]');
  await selectCitationAndOpenMenu(page);
  await page.getByRole('menuitem', { name: 'Go to source' }).click();
  const refusal = page.getByTestId('editor-citation-refusal');
  await expect(refusal).toBeVisible();
  await expect(refusal).toContainText('This citation names a page this source does not have.');
  await expect(page.locator('.source-reader-pane')).toHaveCount(0);
  await expect(page.locator('.status-line')).not.toContainText('Nothing is highlighted on this page yet.');
});

test('reopening the shelf does not replay a citation landing', async ({ page }) => {
  await createProject(page, 'Manuscript Replay Book');
  await importKeyedSource(page, 'doe2020');
  await writeSceneWithCitation(page, '[@doe2020, S. 1]');
  await selectCitationAndOpenMenu(page);
  await page.getByRole('menuitem', { name: 'Go to source' }).click();
  await expect(page.locator('.source-reader-pane')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('.status-line')).toContainText('Nothing is highlighted on this page yet.');
  await page.locator('.status-line').getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.locator('.status-line')).toHaveCount(0);

  await page.locator('#center-editor').click();
  await expect(page.locator('.source-reader-pane')).toHaveCount(0);
  await page.locator('#center-sources').click();
  await expect(page.locator('.source-reader-pane')).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(500);
  await expect(page.locator('.status-line')).toHaveCount(0);
});

test('a below-fold passage is scrolled into view and focuses the page on arrival', async ({ page }) => {
  await createProject(page, 'Manuscript Below Fold Book');
  await importKeyedSource(page, 'long2020', longFixture, 'word0');
  const spans = page.locator('.source-text-layer span');
  const last = (await spans.count()) - 1;
  // Select the last line of the tall page and highlight it with the toolbar button: a highlight can live below the fold.
  await spans.nth(last).evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  const highlight = page.getByRole('button', { name: 'Highlight' });
  await expect(highlight).toBeEnabled();
  await highlight.click();
  await expect(page.getByRole('list', { name: 'Annotations', exact: true }).getByRole('listitem')).toHaveCount(1);

  await writeSceneWithCitation(page, '[@long2020, S. 1]');
  await selectCitationAndOpenMenu(page);
  await page.getByRole('menuitem', { name: 'Go to source' }).click();
  await expect(page.locator('.source-reader-pane')).toBeVisible({ timeout: 20000 });
  // A fresh reader draws the page in stages: the passage is brought into view and the text layer focused once the viewport is ready.
  await expect(page.locator('.source-text-layer [data-focus-passage]').first()).toBeInViewport();
  await expect(page.locator('.source-text-layer')).toBeFocused();
});

test('switching sources manually clears an empty-page landing', async ({ page }) => {
  await createProject(page, 'Manuscript Switch Sources Book');
  await importKeyedSource(page, 'doe2020');
  await importKeyedSource(page, 'other2021', secondFixture, 'Shared passage on every page.');
  await writeSceneWithCitation(page, '[@doe2020, S. 1]');
  await selectCitationAndOpenMenu(page);
  await page.getByRole('menuitem', { name: 'Go to source' }).click();
  await expect(page.locator('.source-reader-pane')).toBeVisible({ timeout: 20000 });
  await expect(page.locator('.status-line')).toContainText('Nothing is highlighted on this page yet.');
  await page.locator('.status-line').getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.locator('.status-line')).toHaveCount(0);

  // Highlight the page that had no annotation; the old empty-page request no longer describes it.
  await highlightSpan(page, 0);
  await expect(page.getByRole('list', { name: 'Annotations', exact: true }).getByRole('listitem')).toHaveCount(1);

  const shelf = page.getByRole('listbox', { name: 'Sources', exact: true });
  await shelf.getByRole('option', { name: /two-pages/ }).click();
  await expect(page.locator('.source-text-layer')).toContainText('Shared passage on every page.');
  await shelf.getByRole('option', { name: /A Study/ }).click();
  await expect(page.locator('.source-text-layer')).toContainText('The first line of the page.');
  await page.waitForTimeout(500);
  await expect(page.locator('.status-line')).toHaveCount(0);
});
