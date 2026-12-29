import { expect, test, type Page } from '@playwright/test';

import { longSourcePdfFixtureBytes, sourcePdfFixtureBytes, twoPageSourcePdfFixtureBytes } from '../apps/desktop/test/source-pdf/fixture.js';

import { createProject, reopenProject, waitForSaved } from './support.js';

/**
 * The manuscript's citation lookup (sources-and-evidence.md §5.6): a selection inside an inline `[@key, S. 1]` carries
 * *Go to source* in the selection menu, and the activation resolves key and page to the shelf's annotations — one
 * opens the reader at it, several open the picker, none opens the page with its note, and a key no source carries
 * says why nothing opened.
 */

const fixture = { name: 'study.pdf', mimeType: 'application/pdf', buffer: Buffer.from(sourcePdfFixtureBytes()) };
const longFixture = { name: 'long.pdf', mimeType: 'application/pdf', buffer: Buffer.from(longSourcePdfFixtureBytes()) };
const secondFixture = { name: 'two-pages.pdf', mimeType: 'application/pdf', buffer: Buffer.from(twoPageSourcePdfFixtureBytes()) };

/** A two-page PDF with different words on each page, so that a passage can be found on one of them only. */
function distinctPagesFixture(): typeof fixture {
  const content = (lines: readonly string[]): string => {
    const body = lines.map((line, index) => `BT /F1 11 Tf 40 ${150 - index * 18} Td (${line}) Tj ET`).join('\n');
    return `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
  };
  const leaf = (at: number): string => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 7 0 R >> >> /Contents ${at} 0 R >>`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
    leaf(4),
    content(['The first page opens the study.', 'It ends on a quiet note.']),
    leaf(6),
    content(['The miller kept the ledger.', 'This is the second page.']),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let text = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const at = text.length;
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const table = text.length;
  const entries = offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${entries}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return { name: 'study.pdf', mimeType: 'application/pdf', buffer: Buffer.from(new TextEncoder().encode(text)) };
}

/** Swaps the pages of the stored reading text and dates its record, standing in for text another reader version wrote. */
async function storeSwappedPages(page: Page, key: string): Promise<boolean> {
  return page.evaluate(async (wanted) => {
    const done = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const db = await done(indexedDB.open('caotang'));
    const transaction = db.transaction('sourceArtifacts', 'readwrite');
    const store = transaction.objectStore('sourceArtifacts');
    const rows = await done(store.getAll()) as { path: string; bytes: Uint8Array }[];
    const shelf = rows.find((row) => row.path === 'sources.json');
    if (shelf === undefined || !new TextDecoder().decode(shelf.bytes).includes(wanted)) {
      db.close();
      return false;
    }
    for (const row of rows) {
      if (row.path !== 'sources.json' && !row.path.endsWith('.text.json')) continue;
      const json = JSON.parse(new TextDecoder().decode(row.bytes));
      if (row.path === 'sources.json') json.sources[0].text.sha256 = 'a'.repeat(64);
      else json.pages.reverse();
      row.bytes = new TextEncoder().encode(JSON.stringify(json));
      store.put(row);
    }
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
    });
    db.close();
    return true;
  }, key);
}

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
  await expect(page.locator('.source-reader-pane')).toBeVisible();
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

  await expect(page.locator('.source-reader-pane')).toBeVisible();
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
  await expect(page.locator('.source-reader-pane')).toBeVisible();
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
  await expect(page.locator('.source-reader-pane')).toBeVisible();
  await expect(page.locator('.status-line')).toContainText('Nothing is highlighted on this page yet.');
  await page.locator('.status-line').getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.locator('.status-line')).toHaveCount(0);

  await page.locator('#center-editor').click();
  await expect(page.locator('.source-reader-pane')).toHaveCount(0);
  await page.locator('#center-sources').click();
  await expect(page.locator('.source-reader-pane')).toBeVisible();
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
  await expect(page.locator('.source-reader-pane')).toBeVisible();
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
  await expect(page.locator('.source-reader-pane')).toBeVisible();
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

test('re-extracting turns the open reader to the page the highlight moved to', async ({ page }) => {
  await createProject(page, 'Manuscript Moved Page Book');
  await importKeyedSource(page, 'doe2020', distinctPagesFixture(), 'The first page opens the study.');
  // The key is written to the store after the field shows it; the rewrite waits until it is there.
  await expect.poll(() => storeSwappedPages(page, 'doe2020')).toBe(true);
  await reopenProject(page, 'Manuscript Moved Page Book');
  await page.locator('#center-sources').click();
  await expect(page.locator('.source-text-layer')).toContainText('The miller kept the ledger.');
  await highlightSpan(page, 0);
  await expect(page.getByRole('list', { name: 'Annotations', exact: true }).getByRole('listitem')).toHaveCount(1);
  await writeSceneWithCitation(page, '[@doe2020, S. 1]');
  await selectCitationAndOpenMenu(page);
  await page.getByRole('menuitem', { name: 'Go to source' }).click();
  const mark = page.locator('.source-text-layer [data-focus-passage]');
  await expect(mark).toContainText('The miller kept the ledger.');

  await page.getByRole('button', { name: 'Re-extract text' }).click();
  await page.getByRole('group', { name: 'Confirm re-extraction' }).getByRole('button', { name: 'Re-extract', exact: true }).click();
  await expect(page.locator('.source-reader-pane')).toContainText('Page 2 of 2');
  await expect(mark).toContainText('The miller kept the ledger.');
  // A page drawn from the closed file would report its failure a moment later.
  await page.waitForTimeout(500);
  await expect(page.locator('.status-line')).toHaveCount(0);
});

test('turning a page while a re-extraction is still loading shows no error', async ({ page }) => {
  await page.clock.install();
  await createProject(page, 'Manuscript Slow Reload Book');
  await importKeyedSource(page, 'doe2020', distinctPagesFixture(), 'The first page opens the study.');
  await expect.poll(() => storeSwappedPages(page, 'doe2020')).toBe(true);
  await reopenProject(page, 'Manuscript Slow Reload Book');
  await page.locator('#center-sources').click();
  await expect(page.locator('.source-text-layer')).toContainText('The miller kept the ledger.');

  // The reload after the re-extraction starts a new pdf.js worker; holding its script keeps the reload in flight.
  let held!: () => void;
  const reloading = new Promise<void>((resolve) => { held = resolve; });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/pdf\.worker\.min\.mjs$/, async (route) => {
    held();
    await gate;
    await route.continue();
  });
  await page.getByRole('button', { name: 'Re-extract text' }).click();
  await page.getByRole('group', { name: 'Confirm re-extraction' }).getByRole('button', { name: 'Re-extract', exact: true }).click();
  await reloading;
  await page.getByRole('button', { name: 'Next page' }).click();
  // The page is drawn on a short timer after the turn.
  await page.clock.runFor(500);
  release();
  await expect(page.locator('.source-text-layer')).toContainText('The miller kept the ledger.');
  await expect(page.locator('.status-line')).toHaveCount(0);
});
